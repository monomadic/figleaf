//! Times `Renderer::prepare` for a column of text labels that move a little
//! each frame, as they do while a host's window is resized. Synthetic.
//!
//!     cargo run --release --example text_timing --features wgpu,text-coretext
//!
//! Per case: median milliseconds per `prepare` and textures created per frame.
mod support;
use figleaf::{
    Canvas, Rect, Text,
    render::Renderer,
    text::{FontSource, coretext::CoreText},
};
use std::time::Instant;

const LABELS: usize = 14;

fn column(string: &str, line_height: f32, shift: f32) -> Canvas {
    let mut c = Canvas::new();
    for i in 0..LABELS {
        let rect = Rect::new(20. + shift, 20. + 24. * i as f32, 400., 20.);
        c.text(Text::new(format!("{string} {i}"), rect).size(13., line_height));
    }
    c
}

fn main() {
    let gpu = support::Gpu::new();
    let fonts = [
        include_bytes!("../fonts/JetBrainsMono-wght-2.211.ttf").as_slice(),
        include_bytes!("../fonts/NotoSansMath.ttf").as_slice(),
        include_bytes!("../fonts/NotoSansHebrew.ttf").as_slice(),
    ];
    let cases = [
        ("ascii", "Mira Vale - Extended Mix", 16.),
        ("latin, non-ascii", "Mira Vale · Éxtended Mix —", 16.),
        ("automatic line height", "Mira Vale - Extended Mix", 0.),
        ("symbol through fallback", "Mira Vale ∑ Extended Mix", 16.),
        ("another script (laid out)", "Mira Vale שלום", 16.),
    ];
    println!(
        "{:26} {:>10} {:>10}",
        "14 labels, moved each frame", "ms", "textures"
    );
    for (name, string, line_height) in cases {
        let sources = fonts.map(|bytes| Some(FontSource { bytes, axes: &[] }));
        let mut text = CoreText::new(&sources)
            .unwrap()
            .with_fallback_fonts(&[1, 2])
            .unwrap();
        let mut renderer = Renderer::new(&gpu.device, gpu.format);
        let (mut times, mut textures) = (Vec::new(), 0);
        for frame in 0..21 {
            let canvas = column(string, line_height, frame as f32);
            let started = Instant::now();
            let report = renderer
                .prepare(
                    &gpu.device,
                    &gpu.queue,
                    &canvas,
                    [2560, 1448],
                    2.,
                    &mut text,
                )
                .unwrap();
            assert!(renderer.problems().is_empty(), "{:?}", renderer.problems());
            if frame > 0 {
                times.push(started.elapsed().as_secs_f64() * 1000.);
                textures += report.textures_created;
            }
        }
        times.sort_by(f64::total_cmp);
        println!(
            "{name:26} {:10.2} {:10.1}",
            times[times.len() / 2],
            textures as f64 / 20.
        );
    }
}
