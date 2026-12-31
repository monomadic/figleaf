//! Reuse a responsive export behind a live graph. Run with
//! `cargo run --example cached_export --features wgpu`.
mod support;
mod generated {
    include!("generated/responsive_layout.rs");
}
use figleaf::{
    Canvas, Rect, Shape, hex,
    render::{CachedLayer, RectBatch, Renderer},
    text::NoText,
};

fn main() -> Result<(), figleaf::Error> {
    let gpu = support::Gpu::new();
    let (device, queue) = (&gpu.device, &gpu.queue);
    let mut base = CachedLayer::new(device, gpu.format);
    let mut bars = RectBatch::new(device, gpu.format)?;
    let mut live = Renderer::new(device, gpu.format);
    let size = [960, 720];
    let layout = Some([480., 360.]);
    let plot = generated::selection_layout(layout)?[generated::node::MAIN_REMAINING_SPACE];
    std::fs::create_dir_all("out").unwrap();

    for frame in 0..2 {
        let report = base.prepare(
            device,
            queue,
            &layout,
            size,
            2.,
            &mut NoText,
            |dimensions| {
                let mut export = Canvas::new();
                generated::draw_selection(&mut export, *dimensions)?;
                Ok(export)
            },
        )?;
        assert_eq!(report.changed, frame == 0);
        assert!(base.problems().is_empty());
        let mut overlay = Canvas::new();
        bars.clear(size, 2.);
        for i in 0..80 {
            let phase = (i + frame * 4) as f32;
            let height =
                plot.h * (0.46 + 0.22 * (phase * 0.25).sin() + 0.11 * (phase * 0.77).cos());
            let step = plot.w / 80.;
            let bar = Rect::new(
                plot.x + i as f32 * step,
                plot.y + plot.h - height,
                step - 1.,
                height,
            );
            bars.push(overlay.items().len(), bar, hex(0x643e28), plot);
        }
        overlay.shape(
            Shape::rect(Rect::new(plot.x + plot.w / 2., plot.y, 1., plot.h)).fill(hex(0xffffff)),
        );
        bars.prepare(device, queue)?;
        live.prepare(device, queue, &overlay, size, 2., &mut NoText)?;
        assert!(live.problems().is_empty());
        let image = gpu.capture(size, |encoder, view| {
            assert_eq!(base.refresh(encoder, wgpu::Color::WHITE), frame == 0);
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view,
                    resolve_target: None,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::WHITE),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            base.draw(&mut pass);
            bars.draw(&mut pass, &live);
        });
        support::save(&format!("out/cached-export-{frame}.png"), &image);
    }
    Ok(())
}
