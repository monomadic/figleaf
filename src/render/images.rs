use super::*;
use crate::image::TexturePaint;

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Source {
    Pixels(crate::Image),
    Pattern(Canvas, [u32; 2], f32),
}
pub(super) struct Slot {
    pub source: Source,
    pub group: wgpu::BindGroup,
    pub texture: wgpu::Texture,
    pub id: u64,
    pub used: bool,
}
pub(super) fn group(
    device: &wgpu::Device,
    pipeline: &wgpu::RenderPipeline,
    view: &wgpu::TextureView,
) -> wgpu::BindGroup {
    let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        address_mode_u: wgpu::AddressMode::Repeat,
        address_mode_v: wgpu::AddressMode::Repeat,
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        ..Default::default()
    });
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("figleaf image"),
        layout: &pipeline.get_bind_group_layout(2),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(view),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::Sampler(&sampler),
            },
        ],
    })
}
pub(super) fn texture(device: &wgpu::Device, size: [u32; 2]) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("figleaf image paint"),
        size: wgpu::Extent3d {
            width: size[0],
            height: size[1],
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING
            | wgpu::TextureUsages::COPY_DST
            | wgpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    })
}
impl Renderer {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn prepare_image(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        paint: TexturePaint<'_>,
        scale: f32,
        text: &mut dyn Backend,
        report: &mut Preparation,
    ) -> Result<(wgpu::BindGroup, u64), Error> {
        let (source, size) = match paint {
            TexturePaint::Image(p) => (Source::Pixels(p.image.clone()), p.image.size),
            TexturePaint::Pattern(p) => {
                let scale = scale * p.scaling_factor;
                let size = p.size.map(|v| (v * scale).ceil() as u32);
                (Source::Pattern(p.source.clone(), size, scale), size)
            }
        };
        if size.contains(&0)
            || size
                .iter()
                .any(|v| *v > device.limits().max_texture_dimension_2d)
            || u64::from(size[0]) * u64::from(size[1]) > 16_000_000
        {
            return Err(Error("image/pattern texture size limit exceeded"));
        }
        if let Some(slot) = self.images.iter_mut().find(|s| s.source == source) {
            slot.used = true;
            return Ok((slot.group.clone(), slot.id));
        }
        let signature = matches!(source, Source::Pattern(..)).then(|| format!("{source:?}"));
        if let Some(failure) = signature
            .as_ref()
            .and_then(|key| self.failed_images.get_mut(key))
        {
            failure.1 = true;
            return Err(Error(failure.0));
        }
        let used_pixels: u64 = self
            .images
            .iter()
            .filter(|s| s.used)
            .map(|s| match &s.source {
                Source::Pixels(i) => i.size,
                Source::Pattern(_, size, _) => *size,
            })
            .map(|s| u64::from(s[0]) * u64::from(s[1]))
            .sum();
        if used_pixels + u64::from(size[0]) * u64::from(size[1]) > 32_000_000 {
            return Err(Error("image/pattern pixel budget exceeded"));
        }
        let reusable = matches!(source, Source::Pixels(_))
            && self
                .spare_image
                .as_ref()
                .is_some_and(|(tex, _)| [tex.width(), tex.height()] == size);
        let (texture, group) = if reusable {
            self.spare_image.take().unwrap()
        } else {
            let texture = images::texture(device, size);
            let view = texture.create_view(&Default::default());
            report.textures_created += 1;
            let group = images::group(device, &self.shape_pipeline, &view);
            (texture, group)
        };
        report.changed = true;
        match &source {
            Source::Pixels(image) => {
                let pixels = upload_pixels(&image.rgba);
                let layout = wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(size[0] * 4),
                    rows_per_image: Some(size[1]),
                };
                // Keep small paints on the normal queue path. A separate
                // transfer submission only pays off for larger images.
                let staged = reusable
                    && pixels.len() >= 256 * 1024
                    && (size[0] * 4).is_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
                    && pixels.len() as u64 <= device.limits().max_buffer_size
                    && self
                        .image_upload
                        .get_or_insert_with(|| Upload::new(device, pixels.len()))
                        .write(device, queue, &texture, layout, &pixels);
                if !staged {
                    queue.write_texture(texture.as_image_copy(), &pixels, layout, texture.size());
                }
                report.uploaded_bytes += pixels.len() as u64;
            }
            Source::Pattern(canvas, _, scale) => {
                let view = texture.create_view(&Default::default());
                let mut renderer = Renderer::with_pipelines(
                    device,
                    wgpu::TextureFormat::Rgba8Unorm,
                    self.shared.clone(),
                );
                let prepared = renderer.prepare(device, queue, canvas, size, *scale, text)?;
                report.uploaded_bytes += prepared.uploaded_bytes;
                report.textures_created += prepared.textures_created;
                if let Some(problem) = renderer.problems().first() {
                    self.failed_images.insert(
                        signature.expect("pattern signature"),
                        (problem.reason, true),
                    );
                    return Err(Error(problem.reason));
                }
                let mut encoder = device.create_command_encoder(&Default::default());
                {
                    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                        label: Some("figleaf pattern tile"),
                        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                            view: &view,
                            resolve_target: None,
                            depth_slice: None,
                            ops: wgpu::Operations {
                                load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                                store: wgpu::StoreOp::Store,
                            },
                        })],
                        ..Default::default()
                    });
                    renderer.draw(&mut pass);
                }
                queue.submit([encoder.finish()]);
            }
        }
        self.next_mask += 1;
        let id = self.next_mask;
        self.images.push(Slot {
            source,
            texture,
            group: group.clone(),
            id,
            used: true,
        });
        Ok((group, id))
    }
}

// Opaque RGBA already has the exact bytes required for filtered sampling.
// Reduce packed words so this check vectorizes even for an odd pixel count.
fn upload_pixels(rgba: &[u8]) -> std::borrow::Cow<'_, [u8]> {
    use std::borrow::Cow;
    let mask = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .fold(u32::MAX, |bits, p| bits & u32::from_ne_bytes(*p));
    if mask.to_ne_bytes()[3] == 255 {
        return Cow::Borrowed(rgba);
    }
    let mut pixels = rgba.to_vec();
    for p in pixels.as_chunks_mut::<4>().0 {
        let a = u16::from(p[3]);
        for c in &mut p[..3] {
            *c = ((u16::from(*c) * a + 127) / 255) as u8;
        }
    }
    Cow::Owned(pixels)
}

#[test]
fn opaque_bytes_are_borrowed_and_partial_alpha_is_exact() {
    for count in [1, 15, 17, 1280 * 720] {
        let mut pixels = [71, 153, 255, 255].repeat(count);
        assert!(matches!(
            upload_pixels(&pixels),
            std::borrow::Cow::Borrowed(_)
        ));
        pixels[count * 4 - 1] = 128;
        let uploaded = upload_pixels(&pixels);
        assert_eq!(&uploaded[..count * 4 - 4], &pixels[..count * 4 - 4]);
        assert_eq!(&uploaded[count * 4 - 4..], &[36, 77, 128, 128]);
    }
}

// One remappable transfer buffer for repeated, aligned image updates. If a
// previous submission still owns it, use the ordinary queue upload instead.
pub(super) struct Upload {
    buffer: wgpu::Buffer,
    ready: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Upload {
    fn new(device: &wgpu::Device, len: usize) -> Self {
        Self {
            buffer: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("figleaf image upload"),
                size: len as u64,
                usage: wgpu::BufferUsages::MAP_WRITE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: true,
            }),
            ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
        }
    }

    fn write(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        texture: &wgpu::Texture,
        layout: wgpu::TexelCopyBufferLayout,
        pixels: &[u8],
    ) -> bool {
        use std::sync::atomic::Ordering;
        if self.buffer.size() != pixels.len() as u64 {
            *self = Self::new(device, pixels.len());
        }
        // Offscreen hosts may have no intervening queue submissions to
        // dispatch the previous map callback. Never wait for the GPU.
        if !self.ready.load(Ordering::Acquire) {
            let _ = device.poll(wgpu::PollType::Poll);
        }
        if !self.ready.swap(false, Ordering::Acquire) {
            return false;
        }
        let Ok(mut mapped) = self.buffer.get_mapped_range_mut(..) else {
            return false;
        };
        mapped.copy_from_slice(pixels);
        drop(mapped);
        self.buffer.unmap();
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_texture(
            wgpu::TexelCopyBufferInfo {
                buffer: &self.buffer,
                layout,
            },
            texture.as_image_copy(),
            texture.size(),
        );
        let ready = self.ready.clone();
        encoder.map_buffer_on_submit(&self.buffer, wgpu::MapMode::Write, .., move |result| {
            ready.store(result.is_ok(), Ordering::Release);
        });
        queue.submit([encoder.finish()]);
        true
    }
}
