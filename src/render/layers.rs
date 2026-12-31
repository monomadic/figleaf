use super::{Instances, Preparation, Problem, Renderer, edges, pipeline};
use crate::{Canvas, Color, Error, Rect, text::Backend};
use std::ops::Range;
use wgpu::{Device, Queue, TextureFormat};

/// Solid rectangles inserted at canvas item boundaries. Intended for large
/// changing runs such as graphs, bars and meters on plain UNORM targets.
pub struct RectBatch {
    pipeline: wgpu::RenderPipeline,
    instances: Instances,
    size: [f32; 2],
    ready: bool,
    scale: f32,
    runs: Vec<(usize, Range<u32>)>,
    prepared: Vec<(usize, Range<u32>)>,
}

impl RectBatch {
    /// Use ordinary shapes on sRGB targets where translucent fills need
    /// Figleaf's linear-light blend compensation.
    pub fn new(device: &Device, format: TextureFormat) -> Result<Self, Error> {
        if format.is_srgb() {
            return Err(Error("rectangle batches need a non-sRGB target"));
        }
        let stride = size_of::<[f32; 14]>();
        Ok(Self {
            pipeline: pipeline(
                device,
                "figleaf rectangles",
                include_str!("rectangles.wgsl"),
                format,
                stride,
                &wgpu::vertex_attr_array![0=>Float32x4,1=>Float32x4,2=>Float32x4,3=>Float32x2],
            ),
            instances: Instances::new(device, "figleaf rectangles", stride),
            size: [0.; 2],
            ready: false,
            scale: 0.,
            runs: Vec::new(),
            prepared: Vec::new(),
        })
    }

    /// Start a new list using the same physical target and scale as the canvas.
    pub fn clear(&mut self, target: [u32; 2], scale: f32) {
        self.size = target.map(|v| v as f32);
        self.scale = scale;
        self.ready = false;
        self.instances.bytes.clear();
        self.runs.clear();
    }

    /// Insert before item `at` (usually `canvas.items().len()` during construction).
    /// Use nondecreasing indices and logical units. Equal indices form one draw.
    pub fn push(&mut self, at: usize, rect: Rect, color: Color, clip: Rect) {
        if self.ready {
            // Appending after prepare is uncommon. Normally clear() allows
            // immediate reuse of the spare allocation left by upload().
            self.instances.bytes.clone_from(&self.instances.uploaded);
            self.ready = false;
        }
        let i = (self.instances.bytes.len() / self.instances.stride) as u32;
        if let Some((last, range)) = self.runs.last_mut()
            && *last == at
        {
            range.end += 1;
        } else {
            self.runs.push((at, i..i + 1));
        }
        let [x, y, u, v] = edges(rect, self.scale);
        let [l, t, r, b] = edges(clip, self.scale);
        let [w, h] = self.size;
        self.instances.push(&[
            x, y, u, v, l, t, r, b, color[0], color[1], color[2], color[3], w, h,
        ]);
    }

    pub fn len(&self) -> usize {
        self.runs.last().map_or(0, |(_, range)| range.end as usize)
    }
    pub fn is_empty(&self) -> bool {
        self.runs.is_empty()
    }

    /// Upload after building the list. Moving a run across a canvas item
    /// changes paint order even when the instance bytes are identical.
    pub fn prepare(&mut self, device: &Device, queue: &Queue) -> Result<Preparation, Error> {
        if self.ready {
            return Ok(Preparation::default());
        }
        if self.scale <= 0. || !self.scale.is_finite() || self.size.contains(&0.) {
            return Err(Error("invalid scale or target size"));
        }
        if self.runs.windows(2).any(|pair| pair[0].0 > pair[1].0) {
            return Err(Error("rectangle batches are out of canvas order"));
        }
        if self.instances.bytes.len().next_power_of_two() as u64 > device.limits().max_buffer_size {
            return Err(Error("rectangle batch exceeds buffer limit"));
        }
        let uploaded = self.instances.upload(device, queue);
        let changed = uploaded.is_some() || self.prepared != self.runs;
        self.prepared.clone_from(&self.runs);
        self.ready = true;
        Ok(Preparation {
            changed,
            uploaded_bytes: uploaded.unwrap_or(0),
            textures_created: 0,
        })
    }

    /// Draw the prepared canvas and the interleaved rectangles once, in order.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, renderer: &Renderer) {
        let mut first = 0;
        for (at, range) in &self.prepared {
            renderer.draw_items(pass, first..*at);
            pass.set_pipeline(&self.pipeline);
            pass.set_vertex_buffer(0, self.instances.buffer.slice(..));
            pass.draw(0..6, range.clone());
            first = *at;
        }
        renderer.draw_items(pass, first..usize::MAX);
    }
}

/// A cached full-target base layer. The host supplies an equality key for all
/// drawing inputs (including font changes). A small revision number works for
/// generated exports. Target dimensions, scale and clear color are tracked here.
pub struct CachedLayer<K> {
    renderer: Renderer,
    copy: wgpu::RenderPipeline,
    image: Option<Image>,
    key: Option<(K, f32)>,
    items: usize,
}

struct Image {
    size: [u32; 2],
    view: wgpu::TextureView,
    bindings: wgpu::BindGroup,
    clear: Option<wgpu::Color>,
}

impl<K: Clone + PartialEq> CachedLayer<K> {
    pub fn new(device: &Device, format: TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("figleaf cached layer"),
            source: wgpu::ShaderSource::Wgsl(
                r#"
                @group(0) @binding(0) var base: texture_2d<f32>;
                @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
                    let points = array(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
                    return vec4f(points[i],0,1);
                }
                @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
                    return textureLoad(base, vec2i(p.xy), 0);
                }
            "#
                .into(),
            ),
        });
        // Replace the target, including alpha, just as the original clear
        // and draws would. Blending a second time darkens transparent windows.
        let copy = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("figleaf cached layer"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        Self {
            renderer: Renderer::new(device, format),
            copy,
            image: None,
            key: None,
            items: 0,
        }
    }

    /// Build the canvas only on a cache miss. A successful prepare still
    /// needs a refresh before drawing, even if an earlier frame was skipped.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare(
        &mut self,
        device: &Device,
        queue: &Queue,
        key: &K,
        target: [u32; 2],
        scale: f32,
        text: &mut dyn Backend,
        build: impl FnOnce(&K) -> Result<Canvas, Error>,
    ) -> Result<Preparation, Error> {
        let same_size = self
            .image
            .as_ref()
            .is_some_and(|image| image.size == target);
        if same_size
            && self
                .key
                .as_ref()
                .is_some_and(|(old, s)| *s == scale && old == key)
        {
            return Ok(Preparation::default());
        }
        let canvas = build(key)?;
        self.key = None;
        let mut report = self
            .renderer
            .prepare(device, queue, &canvas, target, scale, text)?;
        if !same_size {
            let view = device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("figleaf cached layer"),
                    size: wgpu::Extent3d {
                        width: target[0],
                        height: target[1],
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: self.renderer.format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                        | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default());
            let bindings = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: None,
                layout: &self.copy.get_bind_group_layout(0),
                entries: &[wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&view),
                }],
            });
            self.image = Some(Image {
                size: target,
                view,
                bindings,
                clear: None,
            });
            report.textures_created += 1;
        }
        self.image.as_mut().unwrap().clear = None;
        self.items = canvas.items().len();
        self.key = Some((key.clone(), scale));
        report.changed = true;
        Ok(report)
    }

    pub fn problems(&self) -> &[Problem] {
        self.renderer.problems()
    }

    pub fn item_count(&self) -> usize {
        self.items
    }

    /// Encode a refresh only when dirty. Call before opening the output pass,
    /// on an encoder that will be submitted. Returns whether a pass was added.
    pub fn refresh(&mut self, encoder: &mut wgpu::CommandEncoder, clear: wgpu::Color) -> bool {
        let image = self
            .image
            .as_mut()
            .expect("prepare the layer before refreshing");
        if image.clear == Some(clear) {
            return false;
        }
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("figleaf cached layer"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &image.view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(clear),
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        self.renderer.draw(&mut pass);
        image.clear = Some(clear);
        true
    }

    /// Replace the output with the base layer before drawing live items.
    /// Use the full target viewport and scissor.
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        let image = self
            .image
            .as_ref()
            .expect("prepare the layer before drawing");
        assert!(image.clear.is_some(), "refresh the layer before drawing");
        pass.set_pipeline(&self.copy);
        pass.set_bind_group(0, &image.bindings, &[]);
        pass.draw(0..3, 0..1);
    }
}
