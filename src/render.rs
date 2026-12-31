//! Draws a [`Canvas`] with the host's wgpu device, inside the host's render pass.
//!
//! ```ignore
//! let mut renderer = Renderer::new(&device, surface_format);
//! // each frame, or whenever the UI changes:
//! renderer.prepare(&device, &queue, &canvas, [width, height], scale, &mut text)?;
//! renderer.draw(&mut pass);
//! ```
//!
//! Colours blend in the target's own space. On a plain `Rgba8Unorm` or
//! `Bgra8Unorm` target that is encoded sRGB, which is how Figma blends. On an
//! `*Srgb` target colours are converted first and the hardware blends in
//! linear light, so each translucent colour (and each composite's result) is
//! drawn with the colour and alpha that give Figma's value over black and
//! over white. Translucent black is exact over any ground; other colours come
//! near Figma between those grounds (white at 9% over sRGB 0x20 reads about
//! 10 levels darker), since blending cannot read the ground. Inside a
//! composite everything blends in encoded sRGB, as Figma does.
use crate::{
    Canvas, Color, Error, Rect,
    paint::{Item, Mode, Outline},
    path,
    text::{self, Backend},
};
use std::{
    borrow::Cow,
    collections::HashMap,
    ops::Range,
    sync::{Arc, Mutex, PoisonError},
};

mod composite;
mod images;
mod layers;
pub use layers::{CachedLayer, RectBatch};
mod masked;
mod rich;

const SHAPE_STRIDE: usize = 256;
const TEXT_STRIDE: usize = 112;

/// What a `prepare` call did. An unchanged canvas uploads nothing and reports
/// `changed: false`, so the host can skip the redraw.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Preparation {
    pub changed: bool,
    pub uploaded_bytes: u64,
    pub textures_created: u32,
}

/// A canvas item that was left out, by index, and why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Problem {
    pub item: usize,
    pub reason: &'static str,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct MaskKey {
    string: String,
    style: [u32; 4],
    scale: u32,
    /// Inner shadow offset and blur; the colour is applied when drawing.
    shadow: Option<[u32; 3]>,
    /// Drop shadow blur; the offset and colour are applied when drawing.
    drop: Option<u32>,
}

/// Cached line layout for plain text, keyed independently of its paint position.
#[derive(Clone, PartialEq, Eq, Hash)]
struct WrapKey {
    string: String,
    style: [u32; 4],
    width: u32,
    ellipsize: bool,
}

fn style_bits(s: text::Style) -> [u32; 4] {
    [
        s.font as u32,
        s.size.to_bits(),
        s.line_height.to_bits(),
        s.letter_spacing.to_bits(),
    ]
}

struct Mask {
    id: u64,
    group: wgpu::BindGroup,
    /// Where the inner shadow falls on the glyphs, when the text has one.
    shadow: Option<wgpu::BindGroup>,
    /// The blurred glyphs for a drop shadow: mask, its size, and how many
    /// pixels it reaches beyond the text's own mask on every side.
    drop: Option<(wgpu::BindGroup, [u32; 2], u32)>,
    size: [u32; 2],
    advance: f32,
    /// From the top of the line to the baseline, in logical units.
    baseline: f32,
}

struct MaskSlot {
    mask: Result<Mask, &'static str>,
    used: bool,
}

/// One thing a canvas item draws: a run of shape instances, or a line of text
/// as one instance with its mask (and the mask's identity, for change
/// detection).
enum Draw {
    Composite(wgpu::BindGroup, u64),
    Scope(composite::Scope),
    Shapes(Range<u32>),
    Image(Range<u32>, wgpu::BindGroup, u64),
    Text(u32, wgpu::BindGroup, u64),
    /// Text followed by its inner shadow, which is the next instance.
    ShadowedText(u32, wgpu::BindGroup, u64, wgpu::BindGroup),
}

/// What one plain shape wrote last prepare, so an identical shape at the same
/// buffer offsets can copy its bytes instead of being encoded again.
///
/// Every value a shape encodes is either its own (and so equal when the shape
/// is), the prepare's target and scale (part of the cache key), or an offset
/// into a buffer (equal when every buffer starts where it did). So equal shape
/// plus equal starting offsets means equal bytes. Shapes with image or pattern
/// paints are never cached: they also touch texture slots.
struct CachedShape {
    shape: crate::Shape,
    /// Byte lengths of the shape, transform, clip, edge and gradient buffers
    /// before and after the shape was encoded.
    starts: [usize; 5],
    ends: [usize; 5],
    draws: Vec<Range<u32>>,
}

struct Instances {
    buffer: wgpu::Buffer,
    capacity: usize,
    stride: usize,
    bytes: Vec<u8>,
    uploaded: Vec<u8>,
    label: &'static str,
}

impl Instances {
    fn buffer(device: &wgpu::Device, label: &'static str, size: usize) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some(label),
            size: size as u64,
            usage: wgpu::BufferUsages::VERTEX
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::STORAGE,
            mapped_at_creation: false,
        })
    }
    fn new(device: &wgpu::Device, label: &'static str, stride: usize) -> Self {
        Self {
            buffer: Self::buffer(device, label, stride),
            capacity: stride,
            stride,
            bytes: Vec::new(),
            uploaded: Vec::new(),
            label,
        }
    }
    fn push(&mut self, values: &[f32]) {
        let start = self.bytes.len();
        self.bytes.resize(start + values.len() * 4, 0);
        for (out, v) in self.bytes[start..]
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(values)
        {
            *out = v.to_le_bytes();
        }
    }
    /// Uploads if the bytes differ from the last upload. Returns the bytes
    /// written, or `None` when nothing changed.
    fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) -> Option<u64> {
        if self.bytes == self.uploaded {
            return None;
        }
        let len = self.bytes.len();
        let mut written = 0;
        if len > self.capacity {
            self.capacity = len.next_power_of_two();
            self.buffer = Self::buffer(device, self.label, self.capacity);
            // A replacement buffer has no unchanged prefix.
            queue.write_buffer(&self.buffer, 0, &self.bytes);
            written = len;
        } else {
            // Coalesce adjacent dirty records. Bound the number of staging
            // allocations even for a pathological alternating edit pattern.
            let mut start = None;
            let mut writes = 0;
            let mut write = |range: Range<usize>| {
                written += range.len();
                queue.write_buffer(&self.buffer, range.start as u64, &self.bytes[range]);
            };
            for (i, record) in self.bytes.chunks(self.stride).enumerate() {
                let offset = i * self.stride;
                if self.uploaded.get(offset..offset + record.len()) != Some(record) {
                    start.get_or_insert(offset);
                    if writes == 15 {
                        break;
                    }
                } else if let Some(from) = start.take() {
                    write(from..offset);
                    writes += 1;
                }
            }
            if let Some(from) = start {
                write(from..len);
            }
        }
        // Shrinking to a prefix changes the draw even when no write was needed.
        std::mem::swap(&mut self.bytes, &mut self.uploaded);
        Some(written as u64)
    }
}

/// The pipelines that draw into one target format.
#[derive(Clone)]
struct Pipelines {
    shape: wgpu::RenderPipeline,
    text: wgpu::RenderPipeline,
    composite: wgpu::RenderPipeline,
    scope: wgpu::RenderPipeline,
}

/// Pipelines by target format. A renderer shares these with the renderers
/// that draw its masks, patterns and composite scopes offscreen, so rebuilding
/// one of those compiles nothing.
#[derive(Default)]
struct PipelineCache {
    sets: HashMap<wgpu::TextureFormat, Pipelines>,
    /// Composite operations between intermediate canvases.
    operation: Option<wgpu::RenderPipeline>,
}

type Shared = Arc<Mutex<PipelineCache>>;

/// Offscreen results kept while their input stays on the canvas. They are
/// found by content, trying the item's last index first, so adding or removing
/// an earlier item rebuilds nothing.
struct Pool<K, V> {
    slots: Vec<Slot<K, V>>,
}

struct Slot<K, V> {
    key: K,
    value: V,
    index: usize,
    used: bool,
}

impl<K, V> Pool<K, V> {
    fn new() -> Self {
        Self { slots: Vec::new() }
    }
    fn begin(&mut self) {
        for slot in &mut self.slots {
            slot.used = false;
        }
    }
    fn find(&mut self, index: usize, same: impl Fn(&K) -> bool) -> Option<&V> {
        let at = self
            .slots
            .iter()
            .position(|s| s.index == index && same(&s.key))
            .or_else(|| self.slots.iter().position(|s| same(&s.key)))?;
        let slot = &mut self.slots[at];
        slot.used = true;
        slot.index = index;
        Some(&slot.value)
    }
    fn insert(&mut self, index: usize, key: K, value: V) {
        self.slots.push(Slot {
            key,
            value,
            index,
            used: true,
        });
    }
    /// Drops what the canvas no longer holds.
    fn sweep(&mut self) {
        self.slots.retain(|s| s.used);
    }
}

pub struct Renderer {
    format: wgpu::TextureFormat,
    shared: Shared,
    composite_pipeline: wgpu::RenderPipeline,
    scope_pipeline: wgpu::RenderPipeline,
    scope_cache: Pool<composite::Key, composite::Scope>,
    rich_cache: Pool<(crate::Text, f32), Result<crate::Composite, Error>>,
    /// Laid-out text drawn as plain shapes, by text (box at the origin where
    /// it can be moved) and scale.
    flat_cache: Pool<(crate::Text, f32), Option<std::sync::Arc<Canvas>>>,
    /// Where each host item begins among the prepared items, with the total
    /// last; empty when they map one to one.
    spans: Vec<usize>,
    /// Resolved automatic line heights, by string and style.
    natural_heights: std::collections::HashMap<(String, [u32; 4]), f32>,
    failed_scopes: HashMap<usize, (String, &'static str)>,
    composites: Pool<masked::Key, (wgpu::BindGroup, u64)>,
    failed_composites: HashMap<usize, masked::Failure>,
    linear: bool,
    shape_pipeline: wgpu::RenderPipeline,
    images: Vec<images::Slot>,
    image_upload: Option<images::Upload>,
    spare_image: Option<(wgpu::Texture, wgpu::BindGroup)>,
    failed_images: HashMap<String, (&'static str, bool)>,
    empty_image: wgpu::BindGroup,
    text_pipeline: wgpu::RenderPipeline,
    view: wgpu::Buffer,
    view_group: wgpu::BindGroup,
    viewport: [u32; 2],
    shapes: Instances,
    texts: Instances,
    path_edges: Instances,
    clip_data: Instances,
    gradient_data: Instances,
    text_clip_group: wgpu::BindGroup,
    transforms: Instances,
    path_group: wgpu::BindGroup,
    masks: HashMap<MaskKey, MaskSlot>,
    next_mask: u64,
    /// One entry per canvas item: empty for items that draw nothing, and one
    /// draw per line for text.
    draws: Vec<Vec<Draw>>,
    /// Line breaks of wrapped text, kept while the text stays on the canvas.
    wraps: HashMap<WrapKey, (Result<Vec<String>, &'static str>, bool)>,
    order: Vec<u64>,
    /// Per canvas item, what an unchanged plain shape can reuse.
    shape_cache: Vec<Option<CachedShape>>,
    /// The target and scale the cache was built at.
    cache_key: Option<([u32; 2], u32)>,
    /// False until a prepare finishes: only then do the uploaded bytes hold
    /// what the cache describes.
    cache_valid: bool,
    /// This prepare's order, built in place and swapped with `order`.
    next_order: Vec<u64>,
    problems: Vec<Problem>,
}

fn pipeline(
    device: &wgpu::Device,
    label: &'static str,
    source: &str,
    format: wgpu::TextureFormat,
    stride: usize,
    attributes: &[wgpu::VertexAttribute],
) -> wgpu::RenderPipeline {
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some(label),
        source: wgpu::ShaderSource::Wgsl(source.into()),
    });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: None,
        vertex: wgpu::VertexState {
            module: &shader,
            entry_point: Some("vs"),
            compilation_options: Default::default(),
            buffers: &[Some(wgpu::VertexBufferLayout {
                array_stride: stride as u64,
                step_mode: wgpu::VertexStepMode::Instance,
                attributes,
            })],
        },
        fragment: Some(wgpu::FragmentState {
            module: &shader,
            entry_point: Some("fs"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

fn edges(r: Rect, scale: f32) -> [f32; 4] {
    [
        r.x * scale,
        r.y * scale,
        (r.x + r.w) * scale,
        (r.y + r.h) * scale,
    ]
}

fn to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

impl Renderer {
    /// `format` is the format of the view the host's pass draws into. The pass
    /// must be single-sampled and need no depth test from these pipelines.
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        Self::with_pipelines(device, format, Shared::default())
    }

    fn pipelines(device: &wgpu::Device, format: wgpu::TextureFormat) -> Pipelines {
        let shape = pipeline(
            device,
            "figleaf shapes",
            &format!(
                "{}\n{}",
                include_str!("render/clips.wgsl"),
                include_str!("render/shapes.wgsl")
            ),
            format,
            SHAPE_STRIDE,
            &wgpu::vertex_attr_array![0=>Float32x4,1=>Float32x4,2=>Float32x4,3=>Float32x4,4=>Float32x4,5=>Float32x4,6=>Float32x4,7=>Float32x4,8=>Float32x4,9=>Float32x4,10=>Float32x4,11=>Float32x4,12=>Uint32x4,13=>Uint32x4,14=>Float32x4,15=>Float32x4],
        );
        let text = pipeline(
            device,
            "figleaf text",
            &format!(
                "{}\n{}",
                include_str!("render/clips.wgsl"),
                include_str!("render/text.wgsl")
            ),
            format,
            TEXT_STRIDE,
            &wgpu::vertex_attr_array![0=>Float32x4,1=>Float32x4,2=>Float32x4,3=>Float32x4,4=>Float32x4,5=>Float32x4,6=>Float32x4],
        );
        Pipelines {
            shape,
            text,
            composite: masked::pipeline(device, format),
            scope: composite::pipeline(device, format, true),
        }
    }

    /// A renderer whose pipelines come from `shared`, compiled only for a
    /// format it has not drawn into before.
    fn with_pipelines(device: &wgpu::Device, format: wgpu::TextureFormat, shared: Shared) -> Self {
        let Pipelines {
            shape: shape_pipeline,
            text: text_pipeline,
            composite: composite_pipeline,
            scope: scope_pipeline,
        } = shared
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .sets
            .entry(format)
            .or_insert_with(|| Self::pipelines(device, format))
            .clone();
        let empty_image = images::group(
            device,
            &shape_pipeline,
            &images::texture(device, [1, 1]).create_view(&Default::default()),
        );
        let view = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("figleaf viewport"),
            size: 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let view_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &shape_pipeline.get_bind_group_layout(0),
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: view.as_entire_binding(),
            }],
        });
        let path_edges = Instances::new(device, "figleaf vector edges", 32);
        let transforms = Instances::new(device, "figleaf transforms", 80);
        let gradient_data = Instances::new(device, "figleaf gradients", 16);
        let clip_data = Instances::new(device, "figleaf clips", 16);
        let text_clip_group = Self::text_clip_group(device, &text_pipeline, &clip_data.buffer);
        let path_group = Self::path_group(
            device,
            &shape_pipeline,
            &path_edges.buffer,
            &transforms.buffer,
            &clip_data.buffer,
            &gradient_data.buffer,
        );
        Self {
            format,
            shared,
            composite_pipeline,
            scope_pipeline,
            scope_cache: Pool::new(),
            rich_cache: Pool::new(),
            flat_cache: Pool::new(),
            spans: Vec::new(),
            natural_heights: Default::default(),
            failed_scopes: HashMap::new(),
            composites: Pool::new(),
            failed_composites: HashMap::new(),
            clip_data,
            gradient_data,
            text_clip_group,
            path_edges,
            transforms,
            path_group,
            linear: format.is_srgb(),
            shape_pipeline,
            images: Vec::new(),
            image_upload: None,
            spare_image: None,
            failed_images: HashMap::new(),
            empty_image,
            text_pipeline,
            view,
            view_group,
            viewport: [0; 2],
            shapes: Instances::new(device, "figleaf shape instances", SHAPE_STRIDE),
            texts: Instances::new(device, "figleaf text instances", TEXT_STRIDE),
            masks: HashMap::new(),
            next_mask: 0,
            draws: Vec::new(),
            wraps: HashMap::new(),
            order: Vec::new(),
            shape_cache: Vec::new(),
            cache_key: None,
            cache_valid: false,
            next_order: Vec::new(),
            problems: Vec::new(),
        }
    }

    /// Items the last `prepare` left out. Nothing is dropped without a line here.
    pub fn problems(&self) -> &[Problem] {
        &self.problems
    }

    fn color(&self, c: Color) -> [f32; 4] {
        if self.linear {
            [to_linear(c[0]), to_linear(c[1]), to_linear(c[2]), c[3]]
        } else {
            c
        }
    }

    /// Gets the canvas ready to draw into a target of `target` physical pixels,
    /// with `scale` physical pixels per logical unit. Text is rasterized by
    /// `text` the first time a string is seen in a style and kept while it
    /// stays on the canvas. Mask scopes render to cached offscreen targets here;
    /// this submits their GPU work before the host encodes its drawing pass.
    pub fn prepare(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        canvas: &Canvas,
        target: [u32; 2],
        scale: f32,
        text: &mut dyn Backend,
    ) -> Result<Preparation, Error> {
        if !scale.is_finite() || scale <= 0. || target.contains(&0) {
            return Err(Error("invalid scale or target size"));
        }
        let laid_out = |item: &Item| matches!(item, Item::Text(t) if t.needs_layout());
        self.spans.clear();
        if !canvas.items().iter().any(laid_out) {
            self.flat_cache.slots.clear();
            return self.prepare_expanded(device, queue, canvas, target, scale, text);
        }
        // Laid-out text with no effects of its own is drawn as the shapes it
        // comes to, among the other items, instead of through an offscreen
        // scope the size of the target. `spans` records where each of the
        // host's items begins in the expanded list.
        self.flat_cache.begin();
        let mut expanded = Canvas::new();
        for (index, item) in canvas.items().iter().enumerate() {
            self.spans.push(expanded.items().len());
            let shapes = match item {
                Item::Text(t) if t.needs_layout() => {
                    rich::flat(&mut self.flat_cache, index, t, scale, text)
                }
                _ => None,
            };
            match shapes {
                Some(shapes) => shapes.items().iter().for_each(|s| expanded.push(s.clone())),
                None => expanded.push(item.clone()),
            }
        }
        self.spans.push(expanded.items().len());
        self.flat_cache.sweep();
        let report = self.prepare_expanded(device, queue, &expanded, target, scale, text);
        // Problems name the host's item, once.
        for problem in &mut self.problems {
            problem.item = self.spans.partition_point(|start| *start <= problem.item) - 1;
        }
        self.problems.dedup();
        report
    }

    /// `prepare`, for a canvas whose items are drawn one for one.
    fn prepare_expanded(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        canvas: &Canvas,
        target: [u32; 2],
        scale: f32,
        text: &mut dyn Backend,
    ) -> Result<Preparation, Error> {
        if !scale.is_finite() || scale <= 0. || target.contains(&0) {
            return Err(Error("invalid scale or target size"));
        }
        let mut report = Preparation::default();
        // Read once: `device.limits()` is a lookup through wgpu's registry,
        // and the per-shape buffer checks below would otherwise make it
        // several times per shape.
        let limits = device.limits();
        let max_binding = limits.max_storage_buffer_binding_size as usize;
        if self.viewport != target {
            let linear = f32::from(u8::from(self.linear));
            let size = [target[0] as f32, target[1] as f32, linear, 0.];
            queue.write_buffer(&self.view, 0, &size.map(f32::to_le_bytes).concat());
            self.viewport = target;
            report.changed = true;
            report.uploaded_bytes += 16;
        }
        let screen = Rect::new(0., 0., target[0] as f32, target[1] as f32);
        let clip_px = |clip: Option<Rect>| {
            let e = clip.map_or([0., 0., screen.w, screen.h], |c| edges(c, scale));
            Rect::new(e[0], e[1], e[2] - e[0], e[3] - e[1]).intersect(screen)
        };
        let outline = |o: Outline| (edges(o.rect, scale), o.radii.map(|r| r * scale));

        self.shapes.bytes.clear();
        self.texts.bytes.clear();
        self.path_edges.bytes.clear();
        self.clip_data.bytes.clear();
        self.gradient_data.bytes.clear();
        self.transforms.bytes.clear();
        // Each item's draw list keeps its allocation from the last prepare.
        self.draws.truncate(canvas.items().len());
        for d in &mut self.draws {
            d.clear();
        }
        self.draws.resize_with(canvas.items().len(), Vec::new);
        self.problems.clear();
        for failure in self.failed_images.values_mut() {
            failure.1 = false;
        }
        for slot in &mut self.images {
            slot.used = false;
        }
        for slot in self.masks.values_mut() {
            slot.used = false;
        }
        for slot in self.wraps.values_mut() {
            slot.1 = false;
        }
        let scope_problem = composite::validate(canvas, 0, &mut 0, scale).err();
        let mut mask_count = 0;
        let mask_problem = masked::validate(canvas, 0, &mut mask_count)
            .err()
            .or_else(|| {
                (mask_count > 0
                    && (target.iter().any(|d| *d > limits.max_texture_dimension_2d)
                        || u64::from(target[0]) * u64::from(target[1]) * mask_count as u64
                            > 32_000_000))
                    .then_some(Error("mask target pixel budget exceeded"))
            });
        self.failed_composites
            .retain(|index, _| matches!(canvas.items().get(*index), Some(Item::Masked(_))));
        self.composites.begin();
        self.rich_cache.begin();
        self.scope_cache.begin();
        self.failed_scopes
            .retain(|i, _| match canvas.items().get(*i) {
                Some(Item::Composite(_)) => true,
                Some(Item::Shape(s)) => composite::needs_scope(s),
                Some(Item::Text(t)) => t.needs_layout(),
                _ => false,
            });
        // Per-shape scratch, reused for every shape of this prepare.
        let mut layers = Vec::new();
        let mut prepared = Vec::new();
        let unscale = crate::Transform::IDENTITY.pixels(scale, scale).inverse();
        let key = (target, scale.to_bits());
        if !self.cache_valid || self.cache_key != Some(key) {
            self.shape_cache.clear();
        }
        self.cache_valid = false;
        self.cache_key = Some(key);
        self.shape_cache.truncate(canvas.items().len());
        self.shape_cache.resize_with(canvas.items().len(), || None);
        for (index, item) in canvas.items().iter().enumerate() {
            // Taken before anything can `continue`: an item drawn through a
            // scope or a mask must not leave an older shape's entry behind,
            // or a later frame with that shape back here would copy whatever
            // the last upload holds at its old offsets.
            let cached = self.shape_cache[index].take();
            let scope = match item {
                Item::Composite(c) => Some(Ok(Cow::Borrowed(c))),
                Item::Text(t) if t.needs_layout() => {
                    Some(rich::prepare(&mut self.rich_cache, index, t, scale, text).map(Cow::Owned))
                }
                Item::Shape(s) if composite::needs_scope(s) => {
                    Some(composite::shape_scope(s).map(Cow::Owned))
                }
                _ => None,
            };
            if let Some(scope) = scope {
                let result = scope.and_then(|c| {
                    if let Some(e) = &scope_problem {
                        return Err(Error(e.0));
                    }
                    self.prepare_scope(device, queue, &c, index, target, scale, text, &mut report)
                });
                if let Err(e) = result {
                    self.problems.push(Problem {
                        item: index,
                        reason: e.0,
                    });
                }
                continue;
            }
            if let Item::Masked(masked) = item {
                let result = if let Some(e) = &mask_problem {
                    Err(Error(e.0))
                } else {
                    self.prepare_masked(
                        device,
                        queue,
                        masked,
                        index,
                        target,
                        scale,
                        text,
                        &mut report,
                    )
                };
                if let Err(e) = result {
                    self.problems.push(Problem {
                        item: index,
                        reason: e.0,
                    });
                }
                continue;
            }
            // An unchanged plain shape at unchanged offsets: copy last
            // prepare's bytes. Otherwise it is encoded below and cached again.
            let starts = self.offsets();
            let problems_before = self.problems.len();
            if let (Item::Shape(shape), Some(c)) = (item, cached)
                && c.shape == *shape
                && self.reuse(&c)
            {
                self.draws[index].extend(c.draws.iter().cloned().map(Draw::Shapes));
                self.shape_cache[index] = Some(c);
                continue;
            }
            let clips = match item {
                Item::Masked(_) | Item::Composite(_) => unreachable!(),
                Item::Shape(s) => &s.clips,
                Item::Text(t) => &t.clips,
            };
            let (clip_range, stack_bounds) =
                match self.prepare_clips(max_binding, clips, scale, screen) {
                    Ok(value) => value,
                    Err(e) => {
                        self.problems.push(Problem {
                            item: index,
                            reason: e.0,
                        });
                        continue;
                    }
                };
            match item {
                Item::Masked(_) | Item::Composite(_) => unreachable!(),
                Item::Shape(shape) => {
                    if let Some(reason) = shape.problem() {
                        self.problems.push(Problem {
                            item: index,
                            reason,
                        });
                        continue;
                    }
                    if let Some(e) = &mask_problem
                        && shape
                            .fills
                            .iter()
                            .chain(&shape.stroke_paints)
                            .any(|p| matches!(p, crate::Paint::Pattern(_)))
                    {
                        self.problems.push(Problem {
                            item: index,
                            reason: e.0,
                        });
                        continue;
                    }
                    let image_start = self.shapes.bytes.len();
                    layers.clear();
                    prepared.clear();
                    shape.layers_unchecked(&mut layers);
                    let gradient_bytes: usize = layers
                        .iter()
                        .filter_map(|l| l.ramp)
                        .map(|r| 32 + r.count * 32)
                        .sum();
                    if (self.gradient_data.bytes.len() + gradient_bytes).next_power_of_two()
                        > max_binding
                    {
                        self.problems.push(Problem {
                            item: index,
                            reason: "gradient buffer limit exceeded",
                        });
                        continue;
                    }
                    let mut pending_edges = Vec::new();
                    let mut path_error = None;
                    let mut path_work = 0.;
                    let edge_start = self.path_edges.bytes.len() / 32;
                    for l in &layers {
                        let mut ranges = [[0.; 4]; 3];
                        let mut bounds = None;
                        let primitive = if let Some(geometry) = l.primitive {
                            match geometry.render_paths(
                                shape.rect,
                                shape.radii[0],
                                l.vector_stroke.and(shape.stroke),
                            ) {
                                Ok(paths) => Some(paths),
                                Err(e) => {
                                    path_error = Some(e.0);
                                    break;
                                }
                            }
                        } else if l.vector_stroke.is_some() && l.vector_paths.is_none() {
                            Some(vec![path::primitive_path(
                                shape.rect,
                                shape.radii,
                                shape.ellipse,
                            )])
                        } else {
                            None
                        };
                        if let Some(paths) = l.vector_paths.or(primitive.as_deref()) {
                            let groups = if l.path_shadow.is_some() {
                                let stroked = if let Some(outlines) = &shape.stroke_geometry {
                                    Ok([outlines.clone(), Vec::new(), Vec::new()])
                                } else if let Some(stroke) = shape.stroke {
                                    path::stroke_outlines(
                                        shape.stroke_paths.as_deref().unwrap_or(paths),
                                        stroke.width,
                                        shape.path_stroke,
                                        stroke.align,
                                        scale * shape.transform.max_scale(),
                                        &shape.dash_pattern,
                                    )
                                } else {
                                    Ok(Default::default())
                                };
                                stroked.map(|[closed, open, _]| [paths.to_vec(), closed, open])
                            } else if let Some(outlines) = l.stroke_geometry {
                                // Centered resolved brushes need only their actual outline.
                                // An unused fill domain can be much larger and would inflate
                                // coverage work (or reject otherwise small brush marks).
                                let domain = if l
                                    .vector_stroke
                                    .is_some_and(|(s, _)| s.align != crate::StrokeAlign::Center)
                                {
                                    paths.to_vec()
                                } else {
                                    Vec::new()
                                };
                                Ok([outlines.to_vec(), Vec::new(), domain])
                            } else if let Some((stroke, style)) = l.vector_stroke {
                                path::stroke_outlines(
                                    paths,
                                    stroke.width,
                                    style,
                                    stroke.align,
                                    scale * shape.transform.max_scale(),
                                    l.dash_pattern,
                                )
                            } else {
                                Ok([paths.to_vec(), Vec::new(), Vec::new()])
                            };
                            let result = groups.and_then(|mut groups| {
                                // Resolved fill regions supply holes/orientation when the
                                // caller provides separate network centerlines.
                                if l.vector_stroke.is_some() && shape.stroke_paths.is_some() {
                                    groups[2] = shape.vector_paths.clone().unwrap_or_default();
                                }
                                let mut all = Vec::new();
                                for (i, group) in groups.iter().enumerate() {
                                    let edges = path::flatten_transformed(
                                        group,
                                        if primitive.is_some() {
                                            [0.; 2]
                                        } else {
                                            l.vector_origin
                                        },
                                        scale,
                                        if l.path_shadow.is_some() {
                                            crate::Transform::IDENTITY
                                        } else {
                                            l.transform
                                        },
                                    )?;
                                    ranges[i] = [
                                        (edge_start + pending_edges.len() + all.len()) as f32,
                                        edges.len() as f32,
                                        0.,
                                        0.,
                                    ];
                                    all.extend(edges);
                                }
                                Ok(all)
                            });
                            match result {
                                Err(e) => {
                                    path_error = Some(e.0);
                                    break;
                                }
                                Ok(edges) => {
                                    // Actual outline bounds include every cap and miter tip.
                                    let mut lo = [f32::INFINITY; 2];
                                    let mut hi = [f32::NEG_INFINITY; 2];
                                    for e in &edges {
                                        for p in
                                            [[e.points[0], e.points[1]], [e.points[2], e.points[3]]]
                                        {
                                            for i in 0..2 {
                                                lo[i] = lo[i].min(p[i]);
                                                hi[i] = hi[i].max(p[i]);
                                            }
                                        }
                                    }
                                    let r = if edges.is_empty() {
                                        Rect::default()
                                    } else {
                                        Rect::new(lo[0], lo[1], hi[0] - lo[0], hi[1] - lo[1])
                                    };
                                    let extent = if l.path_shadow.is_some() {
                                        {
                                            let e = l.extent();
                                            Rect::new(
                                                e.x * scale,
                                                e.y * scale,
                                                e.w * scale,
                                                e.h * scale,
                                            )
                                        }
                                    } else {
                                        r
                                    };
                                    let visible = extent
                                        .inflate(1.)
                                        .intersect(clip_px(
                                            l.clip.map(|c| l.clip_transform.bounds(c.rect)),
                                        ))
                                        .intersect(stack_bounds);
                                    let work = f64::from(visible.w.ceil())
                                        * f64::from(visible.h.ceil())
                                        * edges.len() as f64
                                        * if l.path_shadow.is_some() { 4. } else { 16. };
                                    path_work += work;
                                    if path_work > 512_000_000. {
                                        path_error = Some("vector coverage work limit exceeded");
                                        break;
                                    }
                                    bounds = if l.path_shadow.is_some() {
                                        None
                                    } else {
                                        Some(r)
                                    };
                                    if pending_edges.len() + edges.len() > 8192 {
                                        path_error = Some("vector exceeds 8192 flattened edges");
                                        break;
                                    }
                                    pending_edges.extend(edges);
                                }
                            }
                        }
                        prepared.push((ranges, bounds));
                    }
                    if pending_edges.len() > 8192 {
                        path_error = Some("vector exceeds 8192 flattened edges");
                    }
                    let limit = (max_binding).min(32 * 1024 * 1024);
                    if ((edge_start + pending_edges.len()) * 32)
                        .max(32)
                        .next_power_of_two()
                        > limit
                    {
                        path_error = Some("vector edge buffer limit exceeded");
                    }
                    if let Some(reason) = path_error {
                        self.problems.push(Problem {
                            item: index,
                            reason,
                        });
                        continue;
                    }
                    for edge in pending_edges {
                        self.path_edges.push(&edge.points);
                        self.path_edges.push(&[
                            f32::from(edge.even_odd),
                            f32::from(edge.end_region),
                            0.,
                            0.,
                        ]);
                    }
                    // Almost every shape is untransformed: its inverse is the
                    // scale's, worked out once per prepare.
                    let invert = |t: crate::Transform| {
                        if t == crate::Transform::IDENTITY {
                            unscale.as_ref().copied().map_err(|e| Error(e.0))
                        } else {
                            t.pixels(scale, scale).inverse()
                        }
                    };
                    let inverse = invert(shape.transform);
                    let clip_inverse = invert(shape.clip_transform);
                    let (inverse, clip_inverse) = match (inverse, clip_inverse) {
                        (Ok(a), Ok(b))
                            if layers.iter().all(|l| {
                                l.extent().validate().is_ok()
                                    && l.clip.is_none_or(|c| {
                                        l.clip_transform.bounds(c.rect).validate().is_ok()
                                    })
                            }) =>
                        {
                            (a, b)
                        }
                        _ => {
                            self.problems.push(Problem {
                                item: index,
                                reason: "invalid transformed geometry",
                            });
                            continue;
                        }
                    };
                    let transform_index = self.transforms.bytes.len() / 80;
                    if (self.transforms.bytes.len() + 80).next_power_of_two() > max_binding {
                        self.problems.push(Problem {
                            item: index,
                            reason: "transform buffer limit exceeded",
                        });
                        continue;
                    }
                    for m in [inverse, clip_inverse] {
                        let linear_identity = m.0[0][0] == 1.
                            && m.0[0][1] == 0.
                            && m.0[1][0] == 0.
                            && m.0[1][1] == 1.;
                        self.transforms.push(&[
                            m.0[0][0],
                            m.0[0][1],
                            m.0[0][2],
                            f32::from(!linear_identity),
                        ]);
                        self.transforms.push(&[m.0[1][0], m.0[1][1], m.0[1][2], 0.]);
                    }
                    self.transforms.push(&clip_range);
                    for (l, &(ranges, path_bounds)) in layers.iter().zip(&prepared) {
                        let path_range = (l.vector_paths.is_some()
                            || l.primitive.is_some()
                            || l.vector_stroke.is_some())
                        .then_some(ranges[0]);
                        let clip = clip_px(l.clip.map(|c| l.clip_transform.bounds(c.rect)))
                            .intersect(stack_bounds);
                        // The clip's own outline, for its antialiased edge.
                        const OPEN: [f32; 4] = [-1e6, -1e6, 1e6, 1e6];
                        let (clip_rect, clip_radii) = l.clip.map_or((OPEN, [0.; 4]), outline);
                        let e =
                            path_bounds.map_or_else(|| edges(l.extent(), scale), |r| edges(r, 1.));
                        // One spare pixel for the antialiased edge.
                        let quad = Rect::new(
                            e[0].floor() - 1.,
                            e[1].floor() - 1.,
                            e[2].ceil() - e[0].floor() + 2.,
                            e[3].ceil() - e[1].floor() + 2.,
                        )
                        .intersect(clip);
                        if quad.w <= 0. || quad.h <= 0. {
                            continue;
                        }
                        let (a_rect, a_radii) = outline(l.a);
                        let (b_rect, b_radii) = l.b.map_or(([0.; 4], [-1.; 4]), outline);
                        let mode = match l.mode {
                            Mode::Band => 0.,
                            Mode::Drop => 1.,
                            Mode::Inner => 2.,
                        };
                        // A ramp keeps its stops as Figma has them; the
                        // shader blends them and then converts.
                        let color = match l.ramp {
                            Some(_) => l.color,
                            None => self.color(l.color),
                        };
                        self.shapes.push(&l.path_shadow.map_or(a_rect, |s| {
                            [
                                s.spread * scale,
                                s.offset[0] * scale,
                                s.offset[1] * scale,
                                f32::from(s.behind),
                            ]
                        }));
                        self.shapes.push(&if path_range.is_some() {
                            ranges[1]
                        } else {
                            a_radii
                        });
                        self.shapes.push(&path_range.unwrap_or(b_rect));
                        self.shapes.push(&if path_range.is_some() {
                            ranges[2]
                        } else {
                            b_radii
                        });
                        self.shapes.push(&color);
                        self.shapes.push(&[
                            l.sigma * scale,
                            l.vector_stroke.map_or(mode, |(s, _)| match s.align {
                                crate::StrokeAlign::Center => 0.,
                                crate::StrokeAlign::Inside => 1.,
                                crate::StrokeAlign::Outside => 2.,
                            }),
                            if l.path_shadow.is_some() {
                                5.
                            } else if l.vector_stroke.is_some() {
                                4.
                            } else if path_range.is_some() {
                                3.
                            } else if l.line {
                                2.
                            } else {
                                f32::from(u8::from(l.ellipse))
                            },
                            if l.path_shadow.is_some() {
                                let align = l.shadow_stroke.map_or(0., |s| match s.align {
                                    crate::StrokeAlign::Center => 0.,
                                    crate::StrokeAlign::Inside => 1.,
                                    crate::StrokeAlign::Outside => 2.,
                                });
                                align + 4. * f32::from(l.shadow_has_fill)
                            } else {
                                if l.texture.is_some() {
                                    2.
                                } else {
                                    f32::from(u8::from(l.ramp.is_some()))
                                }
                            },
                        ]);
                        self.shapes.push(&clip_rect);
                        self.shapes.push(&edges(quad, 1.));
                        self.shapes.push(&clip_radii);
                        let image = if let Some(paint) = l.texture {
                            let transform_scale = shape.transform.max_scale();
                            match self.prepare_image(
                                device,
                                queue,
                                paint,
                                scale * transform_scale,
                                text,
                                &mut report,
                            ) {
                                Ok(image) => Some(image),
                                Err(e) => {
                                    self.problems.push(Problem {
                                        item: index,
                                        reason: e.0,
                                    });
                                    self.draws[index].clear();
                                    self.shapes.bytes.truncate(image_start);
                                    break;
                                }
                            }
                        } else {
                            None
                        };
                        if let Some(paint) = l.texture {
                            let (map, params) = paint
                                .mapping(shape.rect)
                                .expect("validated texture mapping");
                            for (i, [x, y, c]) in map.0.into_iter().enumerate() {
                                let a = x / scale;
                                let b = y / scale;
                                self.shapes.push(&[
                                    a * inverse.0[0][0] + b * inverse.0[1][0],
                                    a * inverse.0[0][1] + b * inverse.0[1][1],
                                    c + a * inverse.0[0][2] + b * inverse.0[1][2],
                                    if i == 0 { transform_index as f32 } else { 0. },
                                ]);
                            }
                            self.shapes.push(&params);
                            self.shapes.bytes.extend_from_slice(&[0; 32]);
                        } else {
                            match l.ramp {
                                Some(ramp) => {
                                    let start = self.gradient_data.bytes.len() / 16;
                                    for (row, metadata) in
                                        [(ramp.axis, ramp.kind), (ramp.axis_y, ramp.count as f32)]
                                    {
                                        let [x, y, c] = row;
                                        let a = x / scale;
                                        let b = y / scale;
                                        self.gradient_data.push(&[
                                            a * inverse.0[0][0] + b * inverse.0[1][0],
                                            a * inverse.0[0][1] + b * inverse.0[1][1],
                                            c + a * inverse.0[0][2] + b * inverse.0[1][2],
                                            metadata,
                                        ]);
                                    }
                                    for stop in &ramp.stops[..ramp.count] {
                                        self.gradient_data.push(&[stop.offset, 0., 0., 0.]);
                                        self.gradient_data.push(
                                            &stop
                                                .color
                                                .map(|v| ((v * 255.).round() as u8) as f32 / 255.),
                                        );
                                    }
                                    self.shapes.push(&[
                                        start as f32,
                                        0.,
                                        0.,
                                        transform_index as f32,
                                    ]);
                                    self.shapes.bytes.extend_from_slice(&[0; 64]);
                                }
                                None => {
                                    self.shapes.push(&[0., 0., 0., transform_index as f32]);
                                    self.shapes.bytes.extend_from_slice(&[0; 64]);
                                }
                            }
                        }
                        self.shapes.push(&l.a.radii_y.map(|v| v * scale));
                        self.shapes
                            .push(&l.b.map_or([0.; 4], |b| b.radii_y.map(|v| v * scale)));
                        let end = (self.shapes.bytes.len() / SHAPE_STRIDE) as u32;
                        self.draws[index].push(match image {
                            Some((group, id)) => Draw::Image(end - 1..end, group, id),
                            None => Draw::Shapes(end - 1..end),
                        });
                    }
                    let textured =
                        shape.fills.iter().chain(&shape.stroke_paints).any(|p| {
                            matches!(p, crate::Paint::Image(_) | crate::Paint::Pattern(_))
                        });
                    if !textured && self.problems.len() == problems_before {
                        let draws = self.draws[index]
                            .iter()
                            .filter_map(|d| match d {
                                Draw::Shapes(r) => Some(r.clone()),
                                _ => None,
                            })
                            .collect();
                        self.shape_cache[index] = Some(CachedShape {
                            shape: shape.clone(),
                            starts,
                            ends: self.offsets(),
                            draws,
                        });
                    }
                }
                Item::Text(t) => {
                    // Automatic line height: the tallest of the fonts the
                    // string uses (a fallback font can be taller), resolved
                    // once per string and style so the text keeps to cached
                    // masks instead of being laid out again.
                    let resolved;
                    let t = if t.line_height == 0. {
                        let style = t.style();
                        let key = (t.string.clone(), style_bits(style));
                        let height = match self.natural_heights.get(&key) {
                            Some(height) => Ok(*height),
                            None => {
                                let mut run = text::TextRun::new(t.string.as_str());
                                run.style = style;
                                text.resolve_fonts(&[run]).and_then(|runs| {
                                    runs.iter().try_fold(0f32, |tallest, run| {
                                        Ok(tallest.max(text.natural_line_height(run.style)?))
                                    })
                                })
                            }
                        };
                        match height {
                            Ok(height) => {
                                if self.natural_heights.len() >= 4096 {
                                    self.natural_heights.clear();
                                }
                                self.natural_heights.insert(key, height);
                                resolved = crate::Text {
                                    line_height: height,
                                    ..t.clone()
                                };
                                &resolved
                            }
                            Err(e) => {
                                self.problems.push(Problem {
                                    item: index,
                                    reason: e.0,
                                });
                                continue;
                            }
                        }
                    } else {
                        t
                    };
                    if let Err(e) = t
                        .transform
                        .inverse()
                        .and_then(|_| t.clip_transform.inverse())
                    {
                        self.problems.push(Problem {
                            item: index,
                            reason: e.0,
                        });
                        continue;
                    }
                    let raster_scale = (scale * t.transform.max_scale()).max(scale).max(0.5);
                    let forward = t.transform.pixels(raster_scale, scale);
                    let clip_inverse = match t.clip_transform.pixels(raster_scale, scale).inverse()
                    {
                        Ok(m) => m,
                        Err(e) => {
                            self.problems.push(Problem {
                                item: index,
                                reason: e.0,
                            });
                            continue;
                        }
                    };
                    let mut text_transforms =
                        [forward, clip_inverse].map(|m| m.0.map(|r| [r[0], r[1], r[2], 0.]));
                    text_transforms[0][0][3] = clip_range[0];
                    text_transforms[0][1][3] = clip_range[1];
                    let text_clip = t
                        .clip
                        .map_or([-1e7, -1e7, 1e7, 1e7], |r| edges(r, raster_scale));
                    if t.string.is_empty() || t.color[3] <= 0. {
                        continue;
                    }
                    let mut problem = None;
                    if t.rect.validate().is_err()
                        || t.transform.bounds(t.rect).validate().is_err()
                        || t.clip.is_some_and(|c| {
                            c.validate().is_err() || t.clip_transform.bounds(c).validate().is_err()
                        })
                    {
                        problem = Some("invalid rectangle");
                    } else if [t.inner_shadow, t.drop_shadow].iter().flatten().any(
                        |(c, o, blur)| {
                            !c.iter().chain(o).all(|v| v.is_finite()) || !(0. ..=64.).contains(blur)
                        },
                    ) {
                        problem = Some("invalid text shadow");
                    }
                    let ellipsize = t.uses_single_line_truncation();
                    if ellipsize && let Err(error) = text::validate_truncation(t.rect.h, None) {
                        problem.get_or_insert(error.0);
                    }
                    let lines = match problem {
                        Some(_) => Vec::new(),
                        None if !t.wrap && !ellipsize => vec![t.string.clone()],
                        None => {
                            let key = WrapKey {
                                string: t.string.clone(),
                                style: style_bits(t.style()),
                                width: t.rect.w.to_bits(),
                                ellipsize,
                            };
                            let slot = self.wraps.entry(key).or_insert_with(|| {
                                let lines = if ellipsize {
                                    ellipsized_line(text, t)
                                } else {
                                    text::wrap(text, &t.string, t.style(), t.rect.w).map(|lines| {
                                        lines.into_iter().map(|line| line.text).collect()
                                    })
                                }
                                .map_err(|e| e.0);
                                (lines, true)
                            });
                            slot.1 = true;
                            match &slot.0 {
                                Ok(lines) => lines.clone(),
                                Err(reason) => {
                                    problem = Some(reason);
                                    Vec::new()
                                }
                            }
                        }
                    };
                    for (n, line) in lines.iter().enumerate() {
                        if line.is_empty() {
                            continue;
                        }
                        let key = MaskKey {
                            string: line.clone(),
                            style: style_bits(t.style()),
                            scale: raster_scale.to_bits(),
                            shadow: t
                                .inner_shadow
                                .map(|(_, o, blur)| [o[0], o[1], blur].map(f32::to_bits)),
                            drop: t.drop_shadow.map(|(.., blur)| blur.to_bits()),
                        };
                        if !self.masks.contains_key(&key) {
                            let mask = match raster(text, line, t.style(), raster_scale) {
                                Ok(m) => {
                                    report.textures_created += 1;
                                    report.uploaded_bytes += m.alpha.len() as u64;
                                    self.next_mask += 1;
                                    let size = [m.width, m.height];
                                    let shadow = t.inner_shadow.map(|(_, offset, blur)| {
                                        let offset = offset.map(|v| v * raster_scale);
                                        let alpha = inner_shadow(
                                            &m.alpha,
                                            size,
                                            offset,
                                            blur / 2. * raster_scale,
                                        );
                                        report.uploaded_bytes += alpha.len() as u64;
                                        self.upload_mask(device, queue, size, &alpha)
                                    });
                                    let drop = t.drop_shadow.map(|(.., blur)| {
                                        let (alpha, size, pad) =
                                            drop_shadow(&m.alpha, size, blur / 2. * raster_scale);
                                        report.uploaded_bytes += alpha.len() as u64;
                                        (self.upload_mask(device, queue, size, &alpha), size, pad)
                                    });
                                    Ok(Mask {
                                        id: self.next_mask,
                                        shadow,
                                        drop,
                                        group: self.upload_mask(device, queue, size, &m.alpha),
                                        size: [m.width, m.height],
                                        advance: m.metrics.advance as f32,
                                        baseline: m.metrics.baseline as f32,
                                    })
                                }
                                Err(e) => Err(e.0),
                            };
                            self.masks
                                .insert(key.clone(), MaskSlot { mask, used: true });
                        }
                        let slot = self.masks.get_mut(&key).unwrap();
                        slot.used = true;
                        let mask = match &slot.mask {
                            Ok(mask) => mask,
                            Err(reason) => {
                                problem = Some(reason);
                                break;
                            }
                        };
                        let mut origin = t.line_origin(mask.advance, n, lines.len());
                        // Figma sets the baseline on a whole logical pixel.
                        let baseline = origin[1] + mask.baseline;
                        origin[1] += baseline.round() - baseline;
                        let origin = origin.map(|v| (v * raster_scale).round());
                        let rect = [
                            origin[0],
                            origin[1],
                            origin[0] + mask.size[0] as f32,
                            origin[1] + mask.size[1] as f32,
                        ];
                        let (id, group, shadow, drop) = (
                            mask.id,
                            mask.group.clone(),
                            mask.shadow.clone(),
                            mask.drop.clone(),
                        );
                        // The drop shadow is its own mask, drawn first.
                        if let (Some((group, size, pad)), Some((color, offset, _))) =
                            (drop, t.drop_shadow)
                        {
                            let at = [0, 1].map(|i| {
                                origin[i] + (offset[i] * raster_scale).round() - pad as f32
                            });
                            let instance = (self.texts.bytes.len() / TEXT_STRIDE) as u32;
                            let color = self.color(color);
                            self.texts.push(&[
                                at[0],
                                at[1],
                                at[0] + size[0] as f32,
                                at[1] + size[1] as f32,
                            ]);
                            self.texts.push(&text_clip);
                            self.texts.push(&color);
                            for rows in text_transforms {
                                for row in rows {
                                    self.texts.push(&row);
                                }
                            }
                            self.draws[index].push(Draw::Text(instance, group, id));
                        }
                        let instance = (self.texts.bytes.len() / TEXT_STRIDE) as u32;
                        let color = self.color(t.color);
                        self.texts.push(&rect);
                        self.texts.push(&text_clip);
                        self.texts.push(&color);
                        for rows in text_transforms {
                            for row in rows {
                                self.texts.push(&row);
                            }
                        }
                        let draw = match (shadow, t.inner_shadow) {
                            (Some(shadow), Some((shadow_color, ..))) => {
                                let color = self.color(shadow_color);
                                self.texts.push(&rect);
                                self.texts.push(&text_clip);
                                self.texts.push(&color);
                                for rows in text_transforms {
                                    for row in rows {
                                        self.texts.push(&row);
                                    }
                                }
                                Draw::ShadowedText(instance, group, id, shadow)
                            }
                            _ => Draw::Text(instance, group, id),
                        };
                        self.draws[index].push(draw);
                    }
                    // A text with a line that can't be drawn is left out whole.
                    if let Some(reason) = problem {
                        self.draws[index].clear();
                        self.problems.push(Problem {
                            item: index,
                            reason,
                        });
                    }
                }
            }
        }
        let mut order = std::mem::take(&mut self.next_order);
        order.clear();
        order.extend(
            self.draws
                .iter()
                .enumerate()
                .flat_map(|(item, draws)| {
                    draws.iter().map(move |d| match d {
                        Draw::Image(r, _, id) => [item as u64, 5, *id, u64::from(r.start)],
                        Draw::Scope(scope) => [item as u64, 6, scope.id, 0],
                        Draw::Composite(_, id) => [item as u64, 4, *id, 0],
                        Draw::Shapes(r) => [item as u64, 1, u64::from(r.start), u64::from(r.end)],
                        Draw::Text(instance, _, id) => [item as u64, 2, u64::from(*instance), *id],
                        Draw::ShadowedText(instance, _, id, _) => {
                            [item as u64, 3, u64::from(*instance), *id]
                        }
                    })
                })
                .flatten(),
        );
        // Recycle only after every paint has had a chance to match its old
        // slot. Reusing it earlier would corrupt later items on reordering.
        let mut retired = None;
        self.images.retain(|s| {
            if !s.used && matches!(s.source, images::Source::Pixels(_)) {
                retired = Some((s.texture.clone(), s.group.clone()));
            }
            s.used
        });
        if retired.is_some() {
            self.spare_image = retired;
        }
        if let Some((texture, _)) = &self.spare_image {
            let size = [texture.width(), texture.height()];
            if !self
                .images
                .iter()
                .any(|s| matches!(&s.source, images::Source::Pixels(image) if image.size == size))
            {
                self.spare_image = None;
            }
        }
        if self.spare_image.is_none() {
            self.image_upload = None;
        }
        self.failed_images.retain(|_, failure| failure.1);
        self.masks.retain(|_, slot| slot.used);
        self.wraps.retain(|_, slot| slot.1);
        self.rich_cache.sweep();
        // A canvas-wide problem prepares no scopes; keep theirs for when it clears.
        if scope_problem.is_none() {
            self.scope_cache.sweep();
        }
        if mask_problem.is_none() {
            self.composites.sweep();
        }

        let gradient_capacity = self.gradient_data.capacity;
        let gradients_uploaded = self.gradient_data.upload(device, queue);
        let transform_capacity = self.transforms.capacity;
        let transforms_uploaded = self.transforms.upload(device, queue);
        let clip_capacity = self.clip_data.capacity;
        let clips_uploaded = self.clip_data.upload(device, queue);
        if clip_capacity != self.clip_data.capacity {
            self.text_clip_group =
                Self::text_clip_group(device, &self.text_pipeline, &self.clip_data.buffer);
        }
        let capacity = self.path_edges.capacity;
        let paths_uploaded = self.path_edges.upload(device, queue);
        if gradient_capacity != self.gradient_data.capacity
            || capacity != self.path_edges.capacity
            || transform_capacity != self.transforms.capacity
            || clip_capacity != self.clip_data.capacity
        {
            self.path_group = Self::path_group(
                device,
                &self.shape_pipeline,
                &self.path_edges.buffer,
                &self.transforms.buffer,
                &self.clip_data.buffer,
                &self.gradient_data.buffer,
            );
        }
        for uploaded in [
            gradients_uploaded,
            clips_uploaded,
            paths_uploaded,
            transforms_uploaded,
            self.shapes.upload(device, queue),
            self.texts.upload(device, queue),
        ]
        .into_iter()
        .flatten()
        {
            report.uploaded_bytes += uploaded;
            report.changed = true;
        }
        report.changed |= report.textures_created > 0 || order != self.order;
        self.next_order = std::mem::replace(&mut self.order, order);
        self.cache_valid = true;
        Ok(report)
    }

    fn text_clip_group(
        device: &wgpu::Device,
        pipeline: &wgpu::RenderPipeline,
        buffer: &wgpu::Buffer,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("figleaf text clips"),
            layout: &pipeline.get_bind_group_layout(1),
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.as_entire_binding(),
            }],
        })
    }

    /// Byte lengths of the buffers a plain shape writes, in `CachedShape` order.
    fn offsets(&self) -> [usize; 5] {
        [
            self.shapes.bytes.len(),
            self.transforms.bytes.len(),
            self.clip_data.bytes.len(),
            self.path_edges.bytes.len(),
            self.gradient_data.bytes.len(),
        ]
    }

    /// Copies `cached`'s bytes from the last upload, if every buffer is where
    /// it was and the last upload still holds them. False leaves nothing
    /// written.
    fn reuse(&mut self, cached: &CachedShape) -> bool {
        if self.offsets() != cached.starts {
            return false;
        }
        let buffers = [
            &mut self.shapes,
            &mut self.transforms,
            &mut self.clip_data,
            &mut self.path_edges,
            &mut self.gradient_data,
        ];
        if buffers
            .iter()
            .zip(cached.ends)
            .any(|(b, end)| b.uploaded.len() < end)
        {
            return false;
        }
        for ((b, start), end) in buffers.into_iter().zip(cached.starts).zip(cached.ends) {
            b.bytes.extend_from_slice(&b.uploaded[start..end]);
        }
        true
    }

    fn prepare_clips(
        &mut self,
        max_binding: usize,
        clips: &[crate::Clip],
        scale: f32,
        screen: Rect,
    ) -> Result<([f32; 4], Rect), Error> {
        if clips.len() > 128 {
            return Err(Error("clip stack exceeds 128 clips"));
        }
        if clips.is_empty() {
            return Ok((
                [(self.clip_data.bytes.len() / 16) as f32, 0., 0., 0.],
                screen,
            ));
        }
        let mut data = Vec::new();
        let mut visible = screen;
        let mut total = 0;
        for clip in clips {
            let edges = clip.edges(scale)?;
            total += edges.len();
            if total > 8192 {
                return Err(Error("clip stack exceeds 8192 flattened edges"));
            }
            let mut lo = [f32::INFINITY; 2];
            let mut hi = [f32::NEG_INFINITY; 2];
            for edge in &edges {
                for p in [
                    [edge.points[0], edge.points[1]],
                    [edge.points[2], edge.points[3]],
                ] {
                    for i in 0..2 {
                        lo[i] = lo[i].min(p[i]);
                        hi[i] = hi[i].max(p[i]);
                    }
                }
            }
            let bounds = if edges.is_empty() {
                Rect::default()
            } else {
                Rect::new(lo[0], lo[1], hi[0] - lo[0], hi[1] - lo[1])
            };
            bounds.validate()?;
            visible = visible.intersect(bounds.inflate(1.));
            data.push([edges.len() as f32, 0., 0., 0.]);
            data.push([bounds.x, bounds.y, bounds.x + bounds.w, bounds.y + bounds.h]);
            for edge in edges {
                data.push(edge.points);
                data.push([f32::from(edge.even_odd), f32::from(edge.end_region), 0., 0.]);
            }
        }
        if f64::from(visible.w.ceil()) * f64::from(visible.h.ceil()) * total as f64 * 16.
            > 512_000_000.
        {
            return Err(Error("clip coverage work limit exceeded"));
        }
        if (self.clip_data.bytes.len() + data.len() * 16)
            .max(16)
            .next_power_of_two()
            > max_binding
        {
            return Err(Error("clip buffer limit exceeded"));
        }
        let range = [
            (self.clip_data.bytes.len() / 16) as f32,
            clips.len() as f32,
            0.,
            0.,
        ];
        for row in data {
            self.clip_data.push(&row);
        }
        Ok((range, visible))
    }

    fn path_group(
        device: &wgpu::Device,
        pipeline: &wgpu::RenderPipeline,
        buffer: &wgpu::Buffer,
        transforms: &wgpu::Buffer,
        clips: &wgpu::Buffer,
        gradients: &wgpu::Buffer,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("figleaf vector edges"),
            layout: &pipeline.get_bind_group_layout(1),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: transforms.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: clips.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: gradients.as_entire_binding(),
                },
            ],
        })
    }

    fn upload_mask(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        [width, height]: [u32; 2],
        alpha: &[u8],
    ) -> wgpu::BindGroup {
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("figleaf text mask"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::R8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            alpha,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width),
                rows_per_image: Some(height),
            },
            size,
        );
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.text_pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(
                        &texture.create_view(&Default::default()),
                    ),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: self.view.as_entire_binding(),
                },
            ],
        })
    }

    /// Draws what the last `prepare` saw, over whatever the pass already holds.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        self.draw_prepared(pass, 0..self.draws.len());
    }

    /// Draws only the canvas items in `items`, by index. A host with its own
    /// ordered display list uses this to put its drawing between ours. This
    /// sets the pipeline, bind groups 0/1/2 and vertex buffer 0; the host restores
    /// its own afterwards. The scissor rectangle is left as the host set it.
    pub fn draw_items(&self, pass: &mut wgpu::RenderPass<'_>, items: Range<usize>) {
        let items = match self.spans.len().checked_sub(1) {
            Some(count) => self.spans[items.start.min(count)]..self.spans[items.end.min(count)],
            None => items,
        };
        self.draw_prepared(pass, items);
    }

    fn draw_prepared(&self, pass: &mut wgpu::RenderPass<'_>, items: Range<usize>) {
        let end = items.end.min(self.draws.len());
        let mut run: Option<Range<u32>> = None;
        let flush = |pass: &mut wgpu::RenderPass<'_>, run: &mut Option<Range<u32>>| {
            if let Some(range) = run.take() {
                pass.set_pipeline(&self.shape_pipeline);
                pass.set_bind_group(0, &self.view_group, &[]);
                pass.set_bind_group(1, &self.path_group, &[]);
                pass.set_bind_group(2, &self.empty_image, &[]);
                pass.set_vertex_buffer(0, self.shapes.buffer.slice(..));
                pass.draw(0..6, range);
            }
        };
        for draw in self.draws[items.start.min(end)..end].iter().flatten() {
            match draw {
                Draw::Image(range, group, _) => {
                    flush(pass, &mut run);
                    pass.set_pipeline(&self.shape_pipeline);
                    pass.set_bind_group(0, &self.view_group, &[]);
                    pass.set_bind_group(1, &self.path_group, &[]);
                    pass.set_bind_group(2, group, &[]);
                    pass.set_vertex_buffer(0, self.shapes.buffer.slice(..));
                    pass.draw(0..6, range.clone());
                }
                Draw::Scope(scope) => {
                    flush(pass, &mut run);
                    scope.draw(&self.scope_pipeline, pass);
                }
                Draw::Composite(group, _) => {
                    flush(pass, &mut run);
                    pass.set_pipeline(&self.composite_pipeline);
                    pass.set_bind_group(0, group, &[]);
                    pass.draw(0..3, 0..1);
                }
                // Instances of consecutive shapes are contiguous.
                Draw::Shapes(range) => match &mut run {
                    Some(open) if open.end == range.start => open.end = range.end,
                    _ => {
                        flush(pass, &mut run);
                        run = Some(range.clone());
                    }
                },
                Draw::Text(instance, group, _) | Draw::ShadowedText(instance, group, ..) => {
                    flush(pass, &mut run);
                    pass.set_pipeline(&self.text_pipeline);
                    pass.set_bind_group(1, &self.text_clip_group, &[]);
                    pass.set_bind_group(0, group, &[]);
                    pass.set_vertex_buffer(0, self.texts.buffer.slice(..));
                    pass.draw(0..6, *instance..*instance + 1);
                    if let Draw::ShadowedText(.., shadow) = draw {
                        pass.set_bind_group(0, shadow, &[]);
                        pass.draw(0..6, *instance + 1..*instance + 2);
                    }
                }
            }
        }
        flush(pass, &mut run);
    }
}

/// Reuse rich text's grapheme-aware fit, then paint the result as a glyph mask.
fn ellipsized_line(backend: &mut dyn Backend, t: &crate::Text) -> Result<Vec<String>, Error> {
    let runs = t.layout_source()?;
    // A single line always remains visible, regardless of the validated box height.
    text::layout_text(
        backend,
        &runs,
        [t.rect.w, 0.],
        false,
        text::ParagraphStyle::default(),
        t.text_truncation,
        None,
    )
    .map(|lines| {
        lines
            .into_iter()
            .map(|line| line.runs.into_iter().map(|run| run.text).collect())
            .collect()
    })
}

/// One line as a mask just wide enough for it.
fn raster(
    backend: &mut dyn Backend,
    string: &str,
    style: text::Style,
    scale: f32,
) -> Result<text::Mask, Error> {
    let measured = backend.measure(string, style)?;
    if !measured.advance.is_finite() || measured.advance < 0. {
        return Err(Error("text backend violated mask or metric limits"));
    }
    // One spare unit keeps the last glyph's antialiased edge.
    let width = (measured.advance.ceil() as f32 + 1.).clamp(1., text::MAX_WIDTH);
    let mask = backend.raster(string, style, width, scale)?;
    let expected = text::validate(string, style, width, scale)?;
    if [mask.width, mask.height] != expected
        || mask.alpha.len() != expected[0] as usize * expected[1] as usize
        || !mask.metrics.advance.is_finite()
        || mask.metrics.lines != 1
    {
        return Err(Error("text backend violated mask or metric limits"));
    }
    Ok(mask)
}

/// Gaussian blur of a `w` by `h` field; beyond it counts as `edge`.
fn blur(src: &[f32], w: usize, h: usize, sigma: f32, edge: f32) -> Vec<f32> {
    let radius = (3. * sigma).ceil() as isize;
    let kernel: Vec<f32> = (-radius..=radius)
        .map(|i| (-((i * i) as f32) / (2. * sigma * sigma)).exp())
        .collect();
    let total: f32 = kernel.iter().sum();
    let pass = |src: &[f32], horizontal: bool| -> Vec<f32> {
        let mut out = vec![0.; src.len()];
        for y in 0..h as isize {
            for x in 0..w as isize {
                let mut sum = 0.;
                for (k, weight) in kernel.iter().enumerate() {
                    let d = k as isize - radius;
                    let (sx, sy) = if horizontal { (x + d, y) } else { (x, y + d) };
                    let inside = sx >= 0 && sy >= 0 && sx < w as isize && sy < h as isize;
                    let v = if inside {
                        src[sy as usize * w + sx as usize]
                    } else {
                        edge
                    };
                    sum += weight * v;
                }
                out[y as usize * w + x as usize] = sum / total;
            }
        }
        out
    };
    pass(&pass(src, true), false)
}

/// The glyphs blurred for a drop shadow, in a mask `pad` pixels larger on
/// every side so the blur has room. Returns the mask, its size and `pad`.
fn drop_shadow(alpha: &[u8], [w, h]: [u32; 2], sigma: f32) -> (Vec<u8>, [u32; 2], u32) {
    let (w, h) = (w as usize, h as usize);
    let pad = if sigma >= 0.25 {
        (3. * sigma).ceil() as usize
    } else {
        0
    };
    let (pw, ph) = (w + 2 * pad, h + 2 * pad);
    let mut field = vec![0f32; pw * ph];
    for y in 0..h {
        for x in 0..w {
            field[(y + pad) * pw + x + pad] = f32::from(alpha[y * w + x]) / 255.;
        }
    }
    if sigma >= 0.25 {
        field = blur(&field, pw, ph, sigma, 0.);
    }
    let out = field.iter().map(|v| (v * 255.).round() as u8).collect();
    (out, [pw as u32, ph as u32], pad as u32)
}

/// Coverage of an inner shadow on glyphs: inside the glyph, wherever the
/// blurred, shifted outside of the glyph reaches. `sigma` and `offset` are in
/// mask pixels; beyond the mask counts as outside.
fn inner_shadow(alpha: &[u8], [w, h]: [u32; 2], offset: [f32; 2], sigma: f32) -> Vec<u8> {
    let (w, h) = (w as usize, h as usize);
    // How much of each pixel is outside the glyph.
    let mut outside: Vec<f32> = alpha.iter().map(|a| 1. - f32::from(*a) / 255.).collect();
    if sigma >= 0.25 {
        outside = blur(&outside, w, h, sigma, 1.);
    }
    let sample = |x: isize, y: isize| {
        if x >= 0 && y >= 0 && x < w as isize && y < h as isize {
            outside[y as usize * w + x as usize]
        } else {
            1.
        }
    };
    let mut out = vec![0u8; alpha.len()];
    for y in 0..h {
        for x in 0..w {
            // The shadow at a pixel is the outside as it was `offset` back.
            let (fx, fy) = (x as f32 - offset[0], y as f32 - offset[1]);
            let (x0, y0) = (fx.floor(), fy.floor());
            let (tx, ty) = (fx - x0, fy - y0);
            let (x0, y0) = (x0 as isize, y0 as isize);
            let top = sample(x0, y0) * (1. - tx) + sample(x0 + 1, y0) * tx;
            let bottom = sample(x0, y0 + 1) * (1. - tx) + sample(x0 + 1, y0 + 1) * tx;
            let shade = top * (1. - ty) + bottom * ty;
            let glyph = f32::from(alpha[y * w + x]) / 255.;
            out[y * w + x] = (glyph * shade * 255.).round() as u8;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_inner_shadow_stays_inside_the_glyph_and_follows_its_offset() {
        // A 6x6 solid block in a 10x10 mask, shadow pushed 2 down, no blur.
        let mut alpha = vec![0u8; 100];
        for y in 2..8 {
            for x in 2..8 {
                alpha[y * 10 + x] = 255;
            }
        }
        let shadow = inner_shadow(&alpha, [10, 10], [0., 2.], 0.);
        let at = |x: usize, y: usize| shadow[y * 10 + x];
        assert_eq!((at(4, 2), at(4, 3), at(4, 4), at(4, 7)), (255, 255, 0, 0));
        assert_eq!((at(4, 1), at(1, 4), at(4, 8)), (0, 0, 0));
        // Blurred, it fades into the block instead of stopping.
        let soft = inner_shadow(&alpha, [10, 10], [0., 2.], 1.);
        let at = |x: usize, y: usize| soft[y * 10 + x];
        assert!(at(4, 2) > at(4, 4) && at(4, 4) > at(4, 6) && at(4, 1) == 0);
    }

    #[test]
    fn a_drop_shadow_mask_grows_by_its_blur_and_keeps_the_ink() {
        let alpha = vec![255u8; 16];
        let (sharp, size, pad) = drop_shadow(&alpha, [4, 4], 0.);
        assert_eq!((sharp, size, pad), (alpha.clone(), [4, 4], 0));
        let (soft, size, pad) = drop_shadow(&alpha, [4, 4], 1.);
        assert_eq!((size, pad), ([10, 10], 3));
        let at = |x: usize, y: usize| soft[y * 10 + x];
        assert!(at(5, 5) > at(3, 5) && at(3, 5) > at(1, 5) && at(1, 5) > 0);
        // Blurring spreads the ink without losing much of it.
        let total: u32 = soft.iter().map(|v| u32::from(*v)).sum();
        assert!(
            (total as f32 - 16. * 255.).abs() < 16. * 255. * 0.05,
            "{total}"
        );
    }
}
