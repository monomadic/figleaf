use super::*;
use crate::{BlendMode, Composite, Paint, Shape, Transform};

pub(super) struct Key {
    snapshot: Composite,
    target: [u32; 2],
    scale: f32,
}
pub(super) fn pipeline(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
    present: bool,
) -> wgpu::RenderPipeline {
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("figleaf compositing"),
        source: wgpu::ShaderSource::Wgsl(include_str!("composite.wgsl").into()),
    });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("figleaf compositing"),
        layout: None,
        vertex: wgpu::VertexState {
            module: &shader,
            entry_point: Some(if present { "vs_present" } else { "vs" }),
            compilation_options: Default::default(),
            buffers: &[],
        },
        fragment: Some(wgpu::FragmentState {
            module: &shader,
            entry_point: Some(if present { "fs_present" } else { "fs" }),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: present.then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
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
#[derive(Clone)]
struct Surface {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
}
/// What a scope presents, kept with its cache key.
#[derive(Clone)]
pub(super) struct Scope {
    group: wgpu::BindGroup,
    pub(super) id: u64,
    /// The target pixels it covers.
    region: Rect,
}
impl Scope {
    pub(super) fn draw(&self, pipeline: &wgpu::RenderPipeline, pass: &mut wgpu::RenderPass<'_>) {
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.draw(0..6, 0..1);
    }
}
fn join(a: Option<Rect>, b: Option<Rect>) -> Option<Rect> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.union(b)),
        (a, b) => a.or(b),
    }
}
struct Engine<'a> {
    device: &'a wgpu::Device,
    queue: &'a wgpu::Queue,
    text: &'a mut dyn Backend,
    report: &'a mut Preparation,
    shared: Shared,
    pipeline: wgpu::RenderPipeline,
    target: [u32; 2],
    scale: f32,
    pixels: u64,
    sample_work: u64,
}
impl Engine<'_> {
    fn surface(&mut self) -> Result<Surface, Error> {
        self.pixels += u64::from(self.target[0]) * u64::from(self.target[1]);
        if self.pixels > 64_000_000 {
            return Err(Error("compositing exceeds 64 million intermediate pixels"));
        }
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("figleaf composite canvas"),
            size: wgpu::Extent3d {
                width: self.target[0],
                height: self.target[1],
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        self.report.textures_created += 1;
        self.report.changed = true;
        Ok(Surface { texture, view })
    }
    fn parameters(&mut self, values: [f32; 24]) -> wgpu::Buffer {
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("figleaf composite parameters"),
            size: 96,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        self.queue
            .write_buffer(&buffer, 0, &values.map(f32::to_le_bytes).concat());
        self.report.uploaded_bytes += 96;
        buffer
    }
    fn group(
        &mut self,
        pipeline: &wgpu::RenderPipeline,
        s: &Surface,
        b: &Surface,
        mask: &Surface,
        values: [f32; 24],
    ) -> wgpu::BindGroup {
        let buffer = self.parameters(values);
        let sampler = self.device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&s.view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&b.view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&mask.view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::Sampler(&sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: buffer.as_entire_binding(),
                },
            ],
        })
    }
    /// Binds a finished scope for drawing over `region` of the host's target.
    fn presented(
        &mut self,
        pipeline: &wgpu::RenderPipeline,
        out: &Surface,
        region: Rect,
        target: [u32; 2],
        linear: bool,
    ) -> wgpu::BindGroup {
        let mut p = [0.; 24];
        p[1] = f32::from(linear);
        p[4..6].copy_from_slice(&target.map(|v| v as f32));
        p[16..20].copy_from_slice(&[region.x, region.y, region.w, region.h]);
        let buffer = self.parameters(p);
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&out.view),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: buffer.as_entire_binding(),
                },
            ],
        })
    }
    fn pass(
        &mut self,
        s: &Surface,
        b: &Surface,
        mask: &Surface,
        values: [f32; 24],
    ) -> Result<Surface, Error> {
        let taps = match values[0] as u32 {
            2 => (2 * values[2].abs().ceil() as u64 + 1).pow(2),
            3 | 8 | 9 => 2 * (values[2] * 3.).ceil() as u64 + 1,
            _ => 1,
        };
        self.sample_work += u64::from(self.target[0]) * u64::from(self.target[1]) * taps;
        if self.sample_work > 256_000_000 {
            return Err(Error("compositing filter work budget exceeded"));
        }
        let out = self.surface()?;
        let pipeline = self.pipeline.clone();
        let group = self.group(&pipeline, s, b, mask, values);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("figleaf composite operation"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &out.view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        }
        self.queue.submit([encoder.finish()]);
        Ok(out)
    }
    fn start(&mut self, initial: Option<&Surface>) -> Result<Surface, Error> {
        let out = self.surface()?;
        let mut encoder = self.device.create_command_encoder(&Default::default());
        if let Some(src) = initial {
            encoder.copy_texture_to_texture(
                src.texture.as_image_copy(),
                out.texture.as_image_copy(),
                wgpu::Extent3d {
                    width: self.target[0],
                    height: self.target[1],
                    depth_or_array_layers: 1,
                },
            );
        } else {
            let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &out.view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
        }
        self.queue.submit([encoder.finish()]);
        Ok(out)
    }
    fn prepared(&mut self, canvas: &Canvas) -> Result<Renderer, Error> {
        let mut renderer = Renderer::with_pipelines(
            self.device,
            wgpu::TextureFormat::Rgba8Unorm,
            self.shared.clone(),
        );
        let report = renderer.prepare(
            self.device,
            self.queue,
            canvas,
            self.target,
            self.scale,
            self.text,
        )?;
        self.report.uploaded_bytes += report.uploaded_bytes;
        self.report.textures_created += report.textures_created;
        if let Some(problem) = renderer.problems().first() {
            return Err(Error(problem.reason));
        }
        Ok(renderer)
    }
    fn ordinary(&mut self, canvas: &Canvas, out: &Surface) -> Result<(), Error> {
        if canvas.items().is_empty() {
            return Ok(());
        }
        let renderer = self.prepared(canvas)?;
        let mut encoder = self.device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &out.view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Load,
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            renderer.draw(&mut pass);
        }
        self.queue.submit([encoder.finish()]);
        Ok(())
    }
    /// The scope an item needs, or `None` where the ordinary renderer draws it.
    fn scope(&mut self, item: &Item) -> Result<Option<Composite>, Error> {
        Ok(match item {
            Item::Composite(c) => Some(c.clone()),
            Item::Shape(s) if needs_scope(s) => Some(shape_scope(s)?),
            // Blended glyph paints need this scope's backdrop. Other text
            // keeps the ordinary cached preparation path.
            Item::Text(t)
                if t.stroke_blend_modes
                    .iter()
                    .chain(&t.fill_blend_modes)
                    .chain(t.runs.iter().flat_map(|r| &r.fill_blend_modes))
                    .any(|mode| *mode != BlendMode::Normal) =>
            {
                Some(super::rich::build(t, self.scale, self.text)?)
            }
            _ => None,
        })
    }
    /// The target pixels `canvas` paints, from the quads it is drawn with.
    fn painted(&mut self, canvas: &Canvas, depth: usize) -> Result<Option<Rect>, Error> {
        if depth > 8 {
            return Err(Error("composite nesting exceeds eight levels"));
        }
        let mut bounds = None;
        let mut ordinary = Canvas::new();
        for item in canvas.items() {
            if let Item::Masked(m) = item {
                bounds = join(bounds, self.painted(&m.content, depth + 1)?);
            } else if let Some(c) = self.scope(item)? {
                bounds = join(bounds, self.reach(&c, depth + 1)?);
            } else {
                match item {
                    Item::Shape(s) => ordinary.shape(s.clone()),
                    Item::Text(t) => ordinary.text(t.clone()),
                    Item::Masked(_) | Item::Composite(_) => unreachable!(),
                };
            }
        }
        if !ordinary.items().is_empty() {
            let renderer = self.prepared(&ordinary)?;
            bounds = join(bounds, renderer.painted());
        }
        let screen = Rect::new(0., 0., self.target[0] as f32, self.target[1] as f32);
        Ok(bounds
            .map(|b| b.intersect(screen))
            .filter(|b| b.w > 0. && b.h > 0.))
    }
    /// The target pixels a composite and its effects can change.
    fn reach(&mut self, c: &Composite, depth: usize) -> Result<Option<Rect>, Error> {
        validate_scope(c, self.scale)?;
        let m = c.effect_transform.0;
        let scale = self.scale;
        // A filter's two passes run along the transformed axes.
        let around = |b: Rect, radius: f32| {
            let [x, y] = [0, 1].map(|i| radius * scale * (m[i][0].abs() + m[i][1].abs()) + 1.);
            Rect::new(b.x - x, b.y - y, b.w + 2. * x, b.h + 2. * y)
        };
        let mut boundary = None;
        if let Some((_, clip)) = &c.background_blur {
            let local = match &clip.geometry {
                crate::ClipGeometry::RoundedRect { rect, .. } => *rect,
                crate::ClipGeometry::Paths(paths) => crate::path::bounds(paths)?,
            };
            let b = clip.transform.bounds(local);
            boundary =
                Some(Rect::new(b.x * scale, b.y * scale, b.w * scale, b.h * scale).inflate(1.));
        }
        let filters: Vec<_> = c
            .shadows
            .iter()
            .filter(|s| !s.inner)
            .map(|s| {
                let offset =
                    [0, 1].map(|i| (m[i][0] * s.offset[0] + m[i][1] * s.offset[1]) * scale);
                (offset, s.spread.max(0.) + s.blur * 1.5)
            })
            .collect();
        let grow = |b: Rect| {
            let mut all = b;
            for (offset, radius) in &filters {
                let s = around(b, *radius);
                all = all.union(Rect::new(s.x + offset[0], s.y + offset[1], s.w, s.h));
            }
            c.layer_blur.map_or(all, |r| around(all, r * 1.5))
        };
        // Filter kernels round their radius up to a whole pixel, twice.
        let content = self.painted(&c.content, depth)?;
        Ok(join(content.map(|b| grow(b).inflate(2.)), boundary))
    }
    fn run(
        &mut self,
        canvas: &Canvas,
        initial: Option<&Surface>,
        depth: usize,
    ) -> Result<Surface, Error> {
        if depth > 8 {
            return Err(Error("composite nesting exceeds eight levels"));
        }
        let mut out = self.start(initial)?;
        let mut ordinary = Canvas::new();
        for item in canvas.items() {
            if let Item::Masked(m) = item {
                self.ordinary(&ordinary, &out)?;
                ordinary.clear();
                let mask = self.run(&m.mask.source()?, None, depth + 1)?;
                let content = self.run(&m.content, Some(&out), depth + 1)?;
                let mut p = [0.; 24];
                p[0] = 7.;
                p[1] = f32::from(m.mask.kind == crate::MaskType::Luminance);
                p[2] = m.mask.opacity;
                out = self.pass(&content, &out, &mask, p)?;
                continue;
            }
            let composite = self.scope(item)?;
            if let Some(c) = composite {
                self.ordinary(&ordinary, &out)?;
                ordinary.clear();
                out = self.compose(&c, &out, depth + 1)?;
            } else {
                match item {
                    Item::Shape(s) => {
                        ordinary.shape(s.clone());
                    }
                    Item::Text(t) => {
                        ordinary.text(t.clone());
                    }
                    Item::Masked(m) => {
                        ordinary.masked(m.mask.clone(), m.content.clone());
                    }
                    Item::Composite(_) => unreachable!(),
                }
            }
        }
        self.ordinary(&ordinary, &out)?;
        Ok(out)
    }
    fn shadow(
        &mut self,
        source: &Surface,
        backdrop: &Surface,
        c: &Composite,
        index: usize,
    ) -> Result<Surface, Error> {
        let s = c.shadows[index];
        let m = c.effect_transform.0;
        let unit = c.effect_transform.max_scale();
        let scale = self.scale * unit;
        let spread = if s.inner { -s.spread } else { s.spread };
        let mut filtered = source.clone();
        let x = [m[0][0] / unit, m[1][0] / unit];
        let y = [m[0][1] / unit, m[1][1] / unit];
        if spread != 0. {
            let mut p = [0.; 24];
            p[0] = 2.;
            p[2] = spread * scale;
            p[4..8].copy_from_slice(&[x[0], x[1], y[0], y[1]]);
            filtered = self.pass(&filtered, source, source, p)?;
        }
        if s.blur > 0. {
            for direction in [x, y] {
                let mut p = [0.; 24];
                p[0] = 3.;
                p[2] = s.blur * scale / 2.;
                p[4] = direction[0];
                p[5] = direction[1];
                filtered = self.pass(&filtered, source, source, p)?;
            }
        }
        let mut p = [0.; 24];
        p[0] = 4.;
        p[1] = c.shadow_blend_modes.get(index).copied().unwrap_or_default() as u32 as f32;
        p[4] = (m[0][0] * s.offset[0] + m[0][1] * s.offset[1]) * self.scale;
        p[5] = (m[1][0] * s.offset[0] + m[1][1] * s.offset[1]) * self.scale;
        p[8..12].copy_from_slice(&s.color);
        p[12] = f32::from(s.inner);
        p[13] = f32::from(s.behind);
        self.pass(&filtered, backdrop, source, p)
    }
    fn blur(
        &mut self,
        source: &Surface,
        radius: f32,
        transform: Transform,
        boundary: Option<&crate::Clip>,
    ) -> Result<Surface, Error> {
        let mut out = source.clone();
        if radius == 0. {
            return Ok(out);
        }
        let unit = transform.max_scale();
        let m = transform.0;
        for direction in [
            [m[0][0] / unit, m[1][0] / unit],
            [m[0][1] / unit, m[1][1] / unit],
        ] {
            let mut p = [0.; 24];
            p[0] = 8.;
            // Separate Gaussian approximations for the layer and bounded backdrop
            // kernels, checked beside the saved Figma fixture (not pixel exact).
            p[2] = radius * self.scale * unit / if boundary.is_some() { 3. } else { 2. };
            if let Some(boundary) = boundary {
                p[0] = 9.;
                let inv = boundary.transform.inverse()?.0;
                p[8..11].copy_from_slice(&inv[0]);
                p[12..15].copy_from_slice(&inv[1]);
                let bounds = match &boundary.geometry {
                    crate::ClipGeometry::RoundedRect { rect, .. } => *rect,
                    crate::ClipGeometry::Paths(paths) => crate::path::bounds(paths)?,
                };
                p[16..20].copy_from_slice(&[bounds.x, bounds.y, bounds.w, bounds.h]);
                p[20] = self.scale;
            }
            p[4..6].copy_from_slice(&direction);
            out = self.pass(&out, source, source, p)?;
        }
        Ok(out)
    }
    fn coverage(&mut self, clips: &[crate::Clip], depth: usize) -> Result<Surface, Error> {
        let mut shape = Shape::rect(Rect::new(
            0.,
            0.,
            self.target[0] as f32 / self.scale,
            self.target[1] as f32 / self.scale,
        ))
        .fill([1.; 4]);
        shape.clips = clips.to_vec();
        let mut canvas = Canvas::new();
        canvas.shape(shape);
        self.run(&canvas, None, depth)
    }
    fn compose(&mut self, c: &Composite, b: &Surface, depth: usize) -> Result<Surface, Error> {
        validate_scope(c, self.scale)?;
        let pass_through = c.blend_mode == BlendMode::PassThrough && c.layer_blur.is_none();
        let backdrop = if let Some((radius, boundary)) = &c.background_blur {
            let blurred = self.blur(b, *radius, c.effect_transform, Some(boundary))?;
            let mask = self.coverage(std::slice::from_ref(boundary), depth)?;
            let mut p = [0.; 24];
            p[0] = 6.;
            p[1] = 1.;
            self.pass(&blurred, b, &mask, p)?
        } else {
            b.clone()
        };
        let source = if !pass_through || !c.shadows.is_empty() {
            Some(self.run(&c.content, None, depth)?)
        } else {
            None
        };
        let mut out = if pass_through {
            backdrop.clone()
        } else {
            self.start(None)?
        };
        for (i, s) in c.shadows.iter().enumerate() {
            if !s.inner {
                out = self.shadow(source.as_ref().expect("shadow source"), &out, c, i)?;
            }
        }
        out = if pass_through {
            self.run(&c.content, Some(&out), depth)?
        } else {
            let src = source.as_ref().expect("isolated source");
            self.pass(
                src,
                &out,
                src,
                [
                    0., 0., 1., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.,
                    0., 0., 0., 0.,
                ],
            )?
        };
        for (i, s) in c.shadows.iter().enumerate() {
            if s.inner {
                out = self.shadow(source.as_ref().expect("shadow source"), &out, c, i)?;
            }
        }
        if let Some(radius) = c.layer_blur {
            out = self.blur(&out, radius, c.effect_transform, None)?;
        }
        if !pass_through && c.background_blur.is_none() {
            if !c.clips.is_empty() {
                let mask = self.coverage(&c.clips, depth)?;
                let mut p = [0.; 24];
                p[0] = 6.;
                out = self.pass(&out, b, &mask, p)?;
            }
            let mut p = [0.; 24];
            p[1] = c.blend_mode as u32 as f32;
            p[2] = c.opacity;
            return self.pass(&out, b, &out, p);
        }
        // Finish against the filtered backdrop before applying layer opacity once.
        if !pass_through {
            let mut p = [0.; 24];
            p[1] = c.blend_mode as u32 as f32;
            p[2] = 1.;
            out = self.pass(&out, &backdrop, &out, p)?;
        }
        if !c.clips.is_empty() {
            let mask = self.coverage(&c.clips, depth)?;
            let mut p = [0.; 24];
            p[0] = 6.;
            p[1] = 1.;
            out = self.pass(&out, b, &mask, p)?;
        }
        let mut p = [0.; 24];
        p[0] = 1.;
        p[2] = c.opacity;
        self.pass(&out, b, &out, p)
    }
}
pub(super) fn needs_scope(s: &Shape) -> bool {
    s.opacity != 1.
        || s.fill_blend_modes
            .iter()
            .chain(&s.stroke_blend_modes)
            .any(|m| *m != BlendMode::Normal)
}
pub(super) fn shape_scope(s: &Shape) -> Result<Composite, Error> {
    if let Some(reason) = s.problem() {
        return Err(Error(reason));
    }
    let mut base = s.clone();
    base.opacity = 1.;
    base.fill_blend_modes.clear();
    base.stroke_blend_modes.clear();
    let mut content = Canvas::new();
    if s.fill_blend_modes
        .iter()
        .chain(&s.stroke_blend_modes)
        .all(|m| *m == BlendMode::Normal)
    {
        content.shape(base);
        return Ok(Composite::new(content).opacity(s.opacity));
    }
    base.shadows.clear();
    for (i, paint) in s.fills.iter().enumerate() {
        let mut shape = base.clone();
        shape.fills = vec![paint.clone()];
        shape.stroke = None;
        shape.stroke_paints.clear();
        shape.stroke_weights = None;
        shape.stroke_geometry = None;
        shape.stroke_paths = None;
        shape.dash_pattern.clear();
        shape.path_stroke = Default::default();
        let mut one = Canvas::new();
        one.shape(shape);
        content.composite(
            Composite::new(one).blend_mode(s.fill_blend_modes.get(i).copied().unwrap_or_default()),
        );
    }
    let strokes = if s.stroke_paints.is_empty() {
        s.stroke
            .map(|s| vec![Paint::Solid(s.color)])
            .unwrap_or_default()
    } else {
        s.stroke_paints.clone()
    };
    for (i, paint) in strokes.into_iter().enumerate() {
        let mut shape = base.clone();
        shape.fills.clear();
        shape.stroke_paints = vec![paint];
        let mut one = Canvas::new();
        one.shape(shape);
        content.composite(
            Composite::new(one)
                .blend_mode(s.stroke_blend_modes.get(i).copied().unwrap_or_default()),
        );
    }
    let mut result = Composite::new(content)
        .blend_mode(BlendMode::PassThrough)
        .opacity(s.opacity)
        .effect_transform(s.transform);
    result.shadows = s.shadows.clone();
    result.clips = s.clips.clone();
    if let Some(clip) = s.clip {
        result
            .clips
            .push(crate::Clip::rounded_rect(clip.rect, clip.radii).transform(s.clip_transform));
    }
    Ok(result)
}
fn validate_scope(c: &Composite, scale: f32) -> Result<(), Error> {
    if !c.opacity.is_finite()
        || !(0. ..=1.).contains(&c.opacity)
        || c.shadows.len() > 16
        || c.shadow_blend_modes.len() > c.shadows.len()
        || c.shadow_blend_modes.contains(&BlendMode::PassThrough)
    {
        return Err(Error("invalid composite opacity or effects"));
    }
    if c.clips.len() > 128 {
        return Err(Error("composite clip stack exceeds 128 clips"));
    }
    for clip in &c.clips {
        clip.validate()?;
    }
    c.effect_transform.inverse()?;
    let scale = scale * c.effect_transform.max_scale();
    for radius in c
        .layer_blur
        .iter()
        .chain(c.background_blur.iter().map(|(r, _)| r))
    {
        if !radius.is_finite() || *radius < 0. || radius * scale * 1.5 > 128. {
            return Err(Error("blur radius exceeds filter limits"));
        }
    }
    if let Some((_, boundary)) = &c.background_blur {
        boundary.validate()?;
    }
    for s in &c.shadows {
        if s.color
            .iter()
            .chain(&s.offset)
            .chain([&s.blur, &s.spread])
            .any(|v| !v.is_finite())
            || s.blur < 0.
            || s.blur * scale * 1.5 > 128.
            || s.spread.abs() * scale > 32.
            || s.offset.iter().any(|v| v.abs() * scale > 1e7)
        {
            return Err(Error("container shadow exceeds filter limits"));
        }
    }
    Ok(())
}
pub(super) fn validate(
    canvas: &Canvas,
    depth: usize,
    count: &mut usize,
    scale: f32,
) -> Result<(), Error> {
    if depth > 8 {
        return Err(Error("composite nesting exceeds eight levels"));
    }
    for item in canvas.items() {
        match item {
            Item::Composite(c) => {
                *count += 1;
                if *count > 128 {
                    return Err(Error("canvas exceeds 128 composite scopes"));
                }
                validate_scope(c, scale)?;
                validate(&c.content, depth + 1, count, scale)?;
            }
            Item::Shape(s) => {
                if needs_scope(s) {
                    *count += 1;
                    if s.fill_blend_modes
                        .iter()
                        .chain(&s.stroke_blend_modes)
                        .any(|m| *m != BlendMode::Normal)
                    {
                        *count += s.fills.len()
                            + s.stroke_paints.len().max(usize::from(s.stroke.is_some()));
                    }
                    if *count > 128 {
                        return Err(Error("canvas exceeds 128 composite scopes"));
                    }
                }
                for paint in s.fills.iter().chain(&s.stroke_paints) {
                    if let Paint::Pattern(p) = paint {
                        validate(&p.source, depth + 1, count, scale)?;
                    }
                }
            }
            Item::Text(t) if t.needs_layout() => {
                *count += 1;
                if *count > 128 {
                    return Err(Error("canvas exceeds 128 composite scopes"));
                }
            }
            Item::Masked(m) => {
                validate(&m.mask.canvas, depth + 1, count, scale)?;
                validate(&m.content, depth + 1, count, scale)?;
            }
            _ => {}
        }
    }
    Ok(())
}
impl Renderer {
    /// The target pixels the last prepare draws on, from its instances' quads.
    fn painted(&self) -> Option<Rect> {
        let floats = |bytes: &[u8]| {
            let (values, _) = bytes.as_chunks::<4>();
            values
                .iter()
                .map(|v| f32::from_le_bytes(*v))
                .collect::<Vec<_>>()
        };
        let shapes = self
            .shapes
            .uploaded
            .as_chunks::<SHAPE_STRIDE>()
            .0
            .iter()
            .map(|i| {
                let q = floats(&i[112..128]);
                Rect::new(q[0], q[1], q[2] - q[0], q[3] - q[1])
            });
        let texts =
            self.texts
                .uploaded
                .as_chunks::<TEXT_STRIDE>()
                .0
                .iter()
                .map(|i| {
                    let v = floats(&i[..80]);
                    Transform::new([[v[12], v[13], v[14]], [v[16], v[17], v[18]]])
                        .bounds(Rect::new(v[0], v[1], v[2] - v[0], v[3] - v[1]))
                });
        // Rich text is a scope of its own.
        let scopes = self.draws.iter().flatten().filter_map(|d| match d {
            Draw::Scope(scope) => Some(scope.region),
            _ => None,
        });
        shapes.chain(texts).chain(scopes).reduce(Rect::union)
    }
    #[allow(clippy::too_many_arguments)]
    pub(super) fn prepare_scope(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        c: &Composite,
        index: usize,
        target: [u32; 2],
        scale: f32,
        text: &mut dyn Backend,
        report: &mut Preparation,
    ) -> Result<(), Error> {
        if c.background_blur.is_some() {
            return Err(Error(
                "background blur requires an enclosing composite canvas",
            ));
        }
        if c.blend_mode != BlendMode::Normal {
            return Err(Error(
                "root blend requires an enclosing isolated composite canvas",
            ));
        }
        if let Some(scope) = self.scope_cache.find(index, |k| {
            k.snapshot == *c && k.target == target && k.scale == scale
        }) {
            self.draws[index].push(Draw::Scope(scope.clone()));
            return Ok(());
        }
        let signature = format!("{c:?}:{target:?}:{scale}");
        if let Some((old, reason)) = self.failed_scopes.get(&index)
            && old == &signature
        {
            return Err(Error(reason));
        }
        let result = (|| {
            validate_scope(c, scale)?;
            validate(&c.content, 0, &mut 0, scale)?;
            masked::validate(&c.content, 0, &mut 0)?;
            let operation = self
                .shared
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .operation
                .get_or_insert_with(|| pipeline(device, wgpu::TextureFormat::Rgba8Unorm, false))
                .clone();
            let mut engine = Engine {
                device,
                queue,
                text,
                report,
                shared: self.shared.clone(),
                pipeline: operation,
                target,
                scale,
                pixels: 0,
                sample_work: 0,
            };
            // Every texture and filter pass is the size of what the scope can
            // change, so a small group costs the same in any window.
            let screen = Rect::new(0., 0., target[0] as f32, target[1] as f32);
            let r = engine.reach(c, 0)?.unwrap_or_default().intersect(screen);
            // Even: edges are antialiased from differences across 2 x 2 pixels,
            // which must group as they do in the whole target.
            let [x, y] = [r.x, r.y].map(|v| (v / 2.).floor() * 2.);
            let size = [(r.x + r.w).ceil() - x, (r.y + r.h).ceil() - y].map(|v| v.max(1.));
            let region = Rect::new(x, y, size[0], size[1]);
            engine.target = size.map(|v| v as u32);
            if engine
                .target
                .iter()
                .any(|v| *v > device.limits().max_texture_dimension_2d)
            {
                return Err(Error("composite target exceeds texture limits"));
            }
            let mut moved = Canvas::new();
            moved.composite(c.clone());
            moved.translate([-x / scale, -y / scale]);
            let Some(Item::Composite(moved)) = moved.items().first() else {
                unreachable!()
            };
            let clear = engine.start(None)?;
            let out = engine.compose(moved, &clear, 0)?;
            let group = engine.presented(&self.scope_pipeline, &out, region, target, self.linear);
            Ok((group, region))
        })();
        match result {
            Ok((group, region)) => {
                self.next_mask += 1;
                self.failed_scopes.remove(&index);
                let scope = Scope {
                    group,
                    id: self.next_mask,
                    region,
                };
                self.scope_cache.insert(
                    index,
                    Key {
                        snapshot: c.clone(),
                        target,
                        scale,
                    },
                    scope.clone(),
                );
                self.draws[index].push(Draw::Scope(scope));
                Ok(())
            }
            Err(e) => {
                self.failed_scopes.insert(index, (signature, e.0));
                Err(e)
            }
        }
    }
}
