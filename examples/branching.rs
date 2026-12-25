//! Branching strokes: the exported centerlines beside the outlines Figma
//! resolved for the same networks.
mod support;
mod generated {
    include!("generated/branching.rs");
}
#[allow(clippy::approx_constant)] // outlines at 45 degrees
mod reference {
    include!("generated/branching_expected.rs");
}
use figleaf::{Canvas, render::Renderer, text::NoText};
fn main() {
    let gpu = support::Gpu::new();
    let mut renderer = Renderer::new(&gpu.device, gpu.format);
    let mut shot = |draw: fn(&mut Canvas)| {
        let mut canvas = Canvas::new();
        draw(&mut canvas);
        let image = gpu.render(&mut renderer, &canvas, [640, 580], 2., [1.; 4], &mut NoText);
        assert!(renderer.problems().is_empty(), "{:?}", renderer.problems());
        image
    };
    let expected = shot(reference::draw_selection);
    let actual = shot(generated::draw_selection);
    std::fs::create_dir_all("out").unwrap();
    support::compare(&expected, &actual, [255; 3], 1, "out/branching-compare.png");
}
