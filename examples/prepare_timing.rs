//! Times `Renderer::prepare` on a made-up panel: what an unchanged canvas
//! costs, and what it costs to change a composite, change a mask, or add an
//! item ahead of them. Synthetic: no text, and not a design from Figma.
//!
//!     cargo run --release --example prepare_timing --features wgpu
//!
//! Times are CPU time spent in `prepare`, in milliseconds; `tex` is the number
//! of textures it created.
//!
//! The steady-state section re-prepares an UNCHANGED canvas many times, as a
//! host does every frame, and reports the median per frame and per shape — a
//! host's per-frame floor. Each case is a shape mix a host really draws: a
//! filled rect (a host's plain box), a filled rect with an inside stroke (a
//! framed panel or mark), and one with a stroke and a drop shadow.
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
    steady_state(&gpu, &mut renderer);
}

/// `n` shapes of one kind, in a grid.
fn many(n: usize, kind: usize) -> Canvas {
    let mut c = Canvas::new();
    for i in 0..n {
        let rect = Rect::new((i % 50) as f32 * 30., (i / 50) as f32 * 30., 24., 24.);
        let s = Shape::rect(rect).radius(6.).fill(hexa(0x000000AD));
        c.shape(match kind {
            0 => s,
            1 => s.stroke(1., hexa(0xFFFFFF1C), StrokeAlign::Inside),
            _ => s
                .stroke(1., hexa(0xFFFFFF1C), StrokeAlign::Inside)
                .shadow(Shadow::drop(hexa(0x00000066), [0., 0.], 8.)),
        });
    }
    c
}

/// The shapes of Switchblade's clip info drawer as it draws them (24): the
/// glass, two pills with their count wells (inner shadow, outside stroke),
/// four marks, six hairlines and three keycaps.
fn drawer() -> Canvas {
    let mut c = Canvas::new();
    let ink = hexa(0xFFFFFF1C);
    c.shape(
        Shape::rect(Rect::new(40., 80., 340., 617.))
            .radii([18., 0., 0., 18.])
            .fill(hexa(0x000000AD))
            .stroke(1., ink, StrokeAlign::Inside),
    );
    for (i, w) in [137.5, 81.7].into_iter().enumerate() {
        let y = 200. + i as f32 * 60.;
        c.shape(
            Shape::rect(Rect::new(62., y, w, 26.))
                .radius(13.)
                .fill(hex(0xFFFFFF)),
        );
        c.shape(
            Shape::rect(Rect::new(62. + w - 24., y + 5.5, 18.7, 15.))
                .radius(7.5)
                .fill(hex(0xDDDDDD))
                .stroke(1., hexa(0x00000033), StrokeAlign::Outside)
                .shadow(Shadow::inner(hexa(0x00000040), [0., 1.], 2.9)),
        );
    }
    for (i, w) in [51.9, 51.3, 45.1, 38.3].into_iter().enumerate() {
        c.shape(
            Shape::rect(Rect::new(62. + i as f32 * 58., 150., w, 18.))
                .radius(3.5)
                .fill(hex(0x000000))
                .stroke(1.5, hex(0xFFFFFF), StrokeAlign::Inside),
        );
    }
    for i in 0..6 {
        c.shape(Shape::rect(Rect::new(62., 320. + i as f32 * 31., 278., 1.)).fill(ink));
    }
    for i in 0..3 {
        let x = 62. + i as f32 * 40.;
        c.shape(
            Shape::rect(Rect::new(x, 662., 23.8, 22.))
                .radius(5.)
                .fill(hexa(0x00000066)),
        );
        c.shape(
            Shape::rect(Rect::new(x, 660., 23.8, 22.))
                .radius(5.)
                .fill(hex(0x1C1C1E))
                .stroke(1., ink, StrokeAlign::Inside),
        );
        c.shape(
            Shape::rect(Rect::new(x + 2.8, 661., 18.3, 1.))
                .radius(0.5)
                .fill(ink),
        );
    }
    c
}

/// Median µs for one prepare of an unchanged `canvas`.
fn per_frame(gpu: &support::Gpu, renderer: &mut Renderer, canvas: &Canvas, n: usize) -> f64 {
    let (target, scale) = ([2880, 1800], 2.);
    renderer
        .prepare(&gpu.device, &gpu.queue, canvas, target, scale, &mut NoText)
        .unwrap();
    let reps = (200_000 / n).clamp(50, 5000);
    let mut samples: Vec<f64> = (0..15)
        .map(|_| {
            let start = Instant::now();
            for _ in 0..reps {
                let report = renderer
                    .prepare(&gpu.device, &gpu.queue, canvas, target, scale, &mut NoText)
                    .unwrap();
                assert!(!report.changed && report.uploaded_bytes == 0);
            }
            start.elapsed().as_secs_f64() * 1e6 / reps as f64
        })
        .collect();
    samples.sort_by(f64::total_cmp);
    samples[samples.len() / 2]
}

fn steady_state(gpu: &support::Gpu, renderer: &mut Renderer) {
    let (target, scale) = ([2880, 1800], 2.);
    println!(
        "steady state, unchanged canvas, {}x{} at scale {scale}",
        target[0], target[1]
    );
    println!("  {:34} {:>10} {:>10}", "case", "µs/frame", "µs/shape");
    for (kind, name) in [
        (0, "fill"),
        (1, "fill + stroke"),
        (2, "fill + stroke + shadow"),
    ] {
        for n in [24, 200, 2000] {
            let canvas = many(n, kind);
            let us = per_frame(gpu, renderer, &canvas, n);
            println!(
                "  {:34} {us:10.1} {:10.3}",
                format!("{n} × {name}"),
                us / n as f64
            );
        }
    }
    let us = per_frame(gpu, renderer, &drawer(), 24);
    println!(
        "  {:34} {us:10.1} {:10.3}",
        "Switchblade info drawer (24)",
        us / 24.
    );

    // The other side of the cache: every shape changes every frame (a fade),
    // so nothing is reused and every shape is cached again.
    println!("every shape changed every frame");
    for n in [24, 2000] {
        let frames = [many(n, 1), many_tinted(n, 0xFFFFFF40)];
        let reps = (200_000 / n).clamp(50, 5000);
        let mut samples: Vec<f64> = (0..15)
            .map(|_| {
                let start = Instant::now();
                for i in 0..reps {
                    renderer
                        .prepare(
                            &gpu.device,
                            &gpu.queue,
                            &frames[i % 2],
                            target,
                            scale,
                            &mut NoText,
                        )
                        .unwrap();
                }
                start.elapsed().as_secs_f64() * 1e6 / reps as f64
            })
            .collect();
        samples.sort_by(f64::total_cmp);
        let us = samples[samples.len() / 2];
        println!(
            "  {:34} {us:10.1} {:10.3}",
            format!("{n} × fill + stroke"),
            us / n as f64
        );
    }
}

/// `many(n, 1)` with another stroke colour: every shape differs.
fn many_tinted(n: usize, stroke: u32) -> Canvas {
    let mut c = Canvas::new();
    for i in 0..n {
        let rect = Rect::new((i % 50) as f32 * 30., (i / 50) as f32 * 30., 24., 24.);
        c.shape(Shape::rect(rect).radius(6.).fill(hexa(0x000000AD)).stroke(
            1.,
            hexa(stroke),
            StrokeAlign::Inside,
        ));
    }
    c
}
