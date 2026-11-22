//! Times `Renderer::prepare` on a made-up panel: what an unchanged canvas
//! costs, and what it costs to change a composite, change a mask, or add an
//! item ahead of them. Synthetic: no text, and not a design from Figma.
//!
//!     cargo run --release --example prepare_timing --features wgpu
//!
//! Times are CPU time spent in `prepare`, in milliseconds; `tex` is the number
//! of textures it created.
mod support;
use figleaf::{
    Canvas, Composite, Mask, MaskType, Rect, Shadow, Shape, StrokeAlign, VectorPath, WindingRule,
    hex, hexa, render::Renderer, text::NoText,
};
use std::time::Instant;

/// `shapes` shadowed rounded rectangles and 20 vectors, then a translucent
/// composite and a masked scope.
fn panel(shapes: usize, opacity: f32, mask_width: f32) -> Canvas {
    let mut c = Canvas::new();
    for i in 0..shapes {
        let at = [(i % 20) as f32 * 30., (i / 20) as f32 * 30.];
        c.shape(
            Shape::rect(Rect::new(at[0], at[1], 24., 24.))
                .radius(6.)
                .fill(hex(0x34C759))
                .stroke(1., hexa(0x00000040), StrokeAlign::Inside)
                .shadow(Shadow::drop(hexa(0x00000033), [0., 2.], 4.)),
        );
    }
    for i in 0..20 {
        let mut path = VectorPath::new(WindingRule::NonZero).move_to([24., 12.]);
        for k in 1..24 {
            let angle = k as f32 * 0.26;
            let reach = 12. * (1. - 0.3 * (k % 2) as f32);
            path = path.line_to([12. + reach * angle.cos(), 12. + reach * angle.sin()]);
        }
        let rect = Rect::new(i as f32 * 30., 320., 24., 24.);
        c.shape(Shape::vector(rect, vec![path.close()]).fill(hex(0xFFFFFF)));
    }
    let mut inner = Canvas::new();
    inner.shape(
        Shape::rect(Rect::new(20., 400., 200., 60.))
            .radius(8.)
            .fill(hex(0xFF0000)),
    );
    c.composite(Composite::new(inner).opacity(opacity));
    let mut mask = Canvas::new();
    mask.shape(Shape::ellipse(Rect::new(300., 400., mask_width, 60.)).fill(hex(0xFFFFFF)));
    let mut content = Canvas::new();
    content.shape(Shape::rect(Rect::new(300., 400., 100., 60.)).fill(hex(0x0000FF)));
    c.masked(Mask::new(MaskType::Alpha, mask), content);
    c
}

fn main() {
    let gpu = support::Gpu::new();
    let start = Instant::now();
    let mut renderer = Renderer::new(&gpu.device, gpu.format);
    let created = start.elapsed().as_secs_f64() * 1e3;
    println!("{:34} {created:8.2}", "Renderer::new");
    for (target, scale) in [([600, 500], 1.), ([2880, 1800], 2.)] {
        println!("target {}x{} at scale {scale}", target[0], target[1]);
        let mut time = |name: &str, canvas: &Canvas| {
            let start = Instant::now();
            let report = renderer
                .prepare(&gpu.device, &gpu.queue, canvas, target, scale, &mut NoText)
                .unwrap();
            let ms = start.elapsed().as_secs_f64() * 1e3;
            assert!(renderer.problems().is_empty());
            println!(
                "  {name:32} {ms:8.2}  changed={:<5} bytes={:<7} tex={}",
                report.changed, report.uploaded_bytes, report.textures_created
            );
        };
        time("first prepare", &panel(200, 0.5, 100.));
        time("unchanged", &panel(200, 0.5, 100.));
        time("composite opacity changed", &panel(200, 0.6, 100.));
        time("mask geometry changed", &panel(200, 0.6, 110.));
        time("one shape added before scopes", &panel(201, 0.6, 110.));
        let mut plain = Canvas::new();
        for i in 0..2000 {
            let rect = Rect::new((i % 50) as f32 * 10., (i / 50) as f32 * 10., 8., 8.);
            plain.shape(Shape::rect(rect).radius(2.).fill(hex(0x34C759)));
        }
        time("2000 plain rectangles", &plain);
        time("2000 plain rectangles, unchanged", &plain);
    }
}
