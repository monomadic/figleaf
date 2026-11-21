//! Abner exports captured 2026-11-22, beside Figma. SF Pro remains host-supplied.
//! cargo run --example live_validation --features wgpu,text-coretext -- /path/to/SF-Pro.ttf
mod support;
mod switch {
    include!("generated/live_switch.rs");
}
mod settings {
    include!("generated/live_settings.rs");
}
mod info {
    include!("generated/live_info.rs");
}
mod rail {
    include!("generated/live_rail.rs");
}
use figleaf::{
    Canvas,
    render::Renderer,
    text::{Axis, FontSource, coretext::CoreText},
};
fn main() {
    let font_path = std::env::args()
        .nth(1)
        .expect("Pass the path to SF-Pro.ttf (the variable SF Pro font)");
    let sf = std::fs::read(font_path).unwrap();
    let mut backend = CoreText::new(&[
        Some(FontSource {
            bytes: include_bytes!("../fonts/JetBrainsMono-wght-2.211.ttf"),
            axes: &[Axis {
                tag: *b"wght",
                value: 400.,
            }],
        }),
        Some(FontSource {
            bytes: &sf,
            axes: &[Axis {
                tag: *b"wght",
                value: 400.,
            }],
        }),
        Some(FontSource {
            bytes: &sf,
            axes: &[Axis {
                tag: *b"wght",
                value: 700.,
            }],
        }),
        Some(FontSource {
            bytes: include_bytes!("../fonts/JetBrainsMono-wght-2.211.ttf"),
            axes: &[Axis {
                tag: *b"wght",
                value: 700.,
            }],
        }),
    ])
    .unwrap();
    let gpu = support::Gpu::new();
    let mut renderer = Renderer::new(&gpu.device, gpu.format);
    for (name, size) in [
        ("switch", [62, 27]),
        // Figma's render bounds trim one transparent pixel from the 290-wide root.
        ("settings", [289, 531]),
        ("rail", [280, 717]),
        ("info", [289, 177]),
    ] {
        let mut canvas = Canvas::new();
        match name {
            "switch" => {
                switch::draw_selection(&mut canvas, [None, None], [0], &mut backend).unwrap()
            }
            "settings" => {
                settings::draw_selection(&mut canvas, [None, None], [0, 1], &mut backend).unwrap()
            }
            "info" => {
                info::draw_selection(&mut canvas, [None, None], [0, 3], &mut backend).unwrap()
            }
            _ => rail::draw_selection(&mut canvas, [None, None], [0, 2, 1], &mut backend).unwrap(),
        }
        let actual = gpu.render(
            &mut renderer,
            &canvas,
            size,
            1.,
            [0., 0., 0., 1.],
            &mut backend,
        );
        assert!(
            renderer.problems().is_empty(),
            "{name}: {:?}",
            renderer.problems()
        );
        let report = renderer
            .prepare(&gpu.device, &gpu.queue, &canvas, size, 1., &mut backend)
            .unwrap();
        assert!(!report.changed && report.uploaded_bytes == 0 && report.textures_created == 0);
        std::fs::create_dir_all("out").unwrap();
        support::save(&format!("out/live-{name}.png"), &actual);
        let reference = support::load(&format!("docs/figma/live-{name}.png")).unwrap();
        support::compare(
            &reference,
            &actual,
            [0; 3],
            2,
            &format!("out/live-{name}-compare.png"),
        );
        println!(
            "{name}: render passed; unchanged upload bytes {}",
            report.uploaded_bytes
        );
    }
}
