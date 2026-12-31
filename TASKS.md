# Tasks

figleaf is a small paint library and layout solver for native Rust interfaces
built from Figma designs. Work on the first unmet item below unless the owner
changes priorities. Extend the library/renderer and plugin together where applicable.
Completed implementation notes and comparisons are in the
[progress archive](docs/progress-archive.md); dated claims there are historical.

[Streaming image uploads](docs/REFERENCE.md#image-and-pattern-paints).
Borrow opaque pixels and recycle replaced textures and upload buffers.
Checked with synthetic images and yt-download playback.

[Cached layers and live rectangles](docs/REFERENCE.md#cached-exports-and-live-rectangles)
(2026-12-31). Reuse an exported base, stream clipped rectangles and update
dirty buffer ranges. Checked with synthetic data and Broadlands.

[Smaller exports](docs/smaller-exports.md) (2026-12-23): compact layout and
border generation, host icons, shared imports, item mappings and one-pass
drawing with hit boxes. Abner uses these for the one-window controls.

Auto-width text sizes to its words (2026-12-23): a text Figma draws at the size
of its words exports although its layout sizing reads fixed or fill, instead of
being refused. Checked on two live layers of Abner's pipeline
(`live-wire-snapshot.json`, `live-node-snapshot.json`): Figma's sizes equal their
words'. Auto-height text in a plain frame follows the same rule, synthetic only.

Empty frames take a size (2026-12-23): a selected frame with nothing visible in
it exports `selection_layout` and a `size` like any other, instead of its
authored size only. Tests synthetic. Found on Abner's timeline.

Inputs, names and branches (2026-12-23): `export --inputs` lets the app pass
each text and icon, `node` names the solved boxes, and strokes whose segments
branch export as centerlines. The branch rule was read from outlines Figma
resolved for 21 networks and checked against them (`examples/branching.rs`);
the inputs tests are synthetic. Found on Abner's one-window controls.

See-through colours on sRGB targets (2026-12-20): each translucent shape,
text run and composite result is drawn with the colour and alpha that give
Figma's encoded-sRGB blend over black and white, generalising the old
black-only correction (white at 9% over black read 85, Figma shows 23). Between
those grounds it is close, not exact. The CLI's `export --host-fonts` exports
text Figma flagged as a missing font in the MCP session. Tests synthetic.

Responsive groups (2026-12-20): groups export inside responsive layouts. Their
children keep constraints against the containing frame and the group's bounds
are their union; a group in auto layout moves as one fixed item. Found on a
filter toolbar's Toggle sidebar. Static exports also stopped offsetting
group children twice: Figma gives their transforms relative to the container
frame, not the group. Tests are synthetic, from Figma's documented rules. Rotated
and flipped groups followed the same day: their box is measured in their own
orientation.

Scaled icons in fixed frames (2026-11-20): a stretch/scale constraint only
counts as resizing when the parent can resize, so component icons (a vector set
to scale inside a fixed 7x7 frame) export inside auto layout.

Exporting without the plugin (2026-11-20): `plugin/snapshot.js` snapshots a
hierarchy through Figma's MCP `use_figma` and `node plugin/cli.js export` runs
the plugin's exporter on it, so an agent can export without Figma Desktop.
Checked on Switchblade's Tag pill; image fills still need the plugin
([steps and limits](plugin/README.md#exporting-without-the-plugin)).

Placing an exported piece (2026-11-20): `Canvas::append_at(piece, offset)`
moves a whole canvas, clips, effects and masks included; checked pixel for
pixel against writing the same piece at the offset by hand, not against Figma.

Slots and flips (2026-12-13): component `SLOT` nodes export as frames, and
flipped layers in auto layout export `Node::flip_vertical()`; found on Abner
v2's HeaderBar (flipped window-control ellipses, icon slots). The window
controls' snapshot lands where Figma draws them (bounds, not pixels); the
whole HeaderBar has not been exported end to end yet.

Text without scopes (2026-11-28): Latin text beyond ASCII and automatic line
heights draw from cached masks, and laid-out text with no effect of its own
is drawn as shapes among the host's items instead of through an offscreen
scope per string; found from trakjak, where fourteen such labels cost 27 ms a
frame on resize. `cargo run --release --example text_timing --features
wgpu,text-coretext` times it (synthetic): about 20 ms before, 0.03 ms after.
The fourteen text examples compared beside Figma print the same differences
before and after. Still through a target-sized scope: text with a shadow or a
blend mode.

## Ordered queue — 2026-11-24

1. **Text completeness — completed 2026-11-20 within the documented scope.**
   Unicode, mixed text, paragraphs, lists/OpenType, decorations, paints and strokes
   now have renderer and plugin output. See the [completion evidence and boundaries](docs/progress-archive.md#text-completeness--2026-11-20)
   and [final comparison](docs/text-completeness-compare.png). Unsupported color fonts,
   keycap sequences, layout controls and advanced font options still hard-error.

2. **Responsive layout export and solver — completed 2026-11-21 within the
   documented scope.** Nested stacks, wrapping, measured text, constraints,
   baseline alignment, stroke-inclusive minima, grids and fixed-size rotated
   children now export solver calls. See the [completion evidence and boundaries](docs/progress-archive.md#responsive-layout-completion--2026-11-21)
   and [three-size grid comparison](docs/responsive-grid-360-compare.png).
   Rotated hug/fill dimensions, rotated constraint/baseline combinations and
   spans mixing hug with fractional tracks still hard-error, along with the
   previously documented group/resolved-geometry and cyclic layout exceptions.

3. **Live plugin validation.** Run the development plugin inside Figma Desktop
   against representative complete panels, including text, variables in different
   modes, images/patterns, masks, compositing and blur. Exercise selection/page
   changes, edits during generation, asset failures, diagnostics and copying code.
   **Done when:** copied Rust compiles and renders beside the selected designs;
   unsupported descendants produce layer-specific errors and no partial output;
   stale results clear correctly. Record actual live evidence separately from
   mocked UI tests. The plugin must still only display Rust and write no files.
   **Partial evidence 2026-11-22:** owner-supplied Switch / Off, 51-node
   Processor settings and 55-node rail output; two whole Abner panels compiled/
   rendered beside Figma. Owner also confirmed Processor info's rejection.
   Retry diagnostics clear immediately; invalid text names its code points
   without a duplicate case-transformation error. Native U+2028 support now lets
   the 13-node Processor info export and render beside Figma. Desktop lifecycle
   checks remain open. See the
   [validation record](docs/live-plugin-validation.md).

4. **Renderer performance and host integration.** Measure realistic panels at
   multiple sizes/scales, both unchanged and changing text, geometry and effects.
   Profile full-target composite intermediates and nested filters before choosing
   optimizations. Document resource limits, backdrop ownership, font provisioning,
   render-pass integration and dependency/version usage. Add repeatable CI checks
   where the required platform/adapter is available.
   **Done when:** reproducible timings and allocation/upload counts establish
   practical limits, unchanged canvases upload nothing, and a small standalone
   host example demonstrates the integration. Changes to other apps need separate
   authorization; do not turn this into pixel-exactness research.
   **Partial 2026-11-23:** `cargo run --release --example prepare_timing
   --features wgpu` times a synthetic panel (no text, not a Figma design).
   Offscreen renderers now share the parent's pipelines, and composite, mask
   and rich-text caches are found by content instead of item index. On an M4
   Pro a changed composite fell from 4.4–7.5 ms to 0.7–1.4 ms, a changed mask
   from 7.3 ms to 0.5–0.7 ms, and adding an item ahead of both from 10 ms to
   0.3 ms with no textures created. Realistic panels, text, intermediate sizes
   and the host example are still open.
   **Steady state 2026-11-24:** the same example now re-prepares UNCHANGED
   canvases (fills, fill + stroke, fill + stroke + shadow, at 24/200/2000
   shapes, and Switchblade's 24-shape info drawer) and reports the median per
   frame and per shape — a host's per-frame floor. Per-shape overhead was
   cut 2.9–3.9× with identical output (a plain rect 0.55 → 0.15 µs, the drawer
   16.5 → 5.0 µs; M-series laptop on battery): `Shape::problem` checks
   finiteness without collecting, the renderer validates each shape once
   (`layers_unchecked`), per-shape scratch and per-item draw lists are
   reused, `device.limits()` is read once per prepare, untransformed shapes
   share one inverse, and layers are no longer moved out of their scratch.
   **Then:** an unchanged plain shape at unchanged buffer offsets now copies
   last prepare's bytes instead of being encoded (`CachedShape`; textured
   shapes and shapes with problems are never cached). An entry is dropped as
   soon as its place holds anything else, since its bytes last one prepare. Unchanged canvases are
   8–11× faster than before either pass (a plain rect ~0.07 µs, the drawer
   1.8 µs); a canvas whose every shape changes each frame pays ~40% more than
   without the cache (0.26 → 0.36 µs per shape) for the compare and clone.
   `reused_shapes_draw_exactly_what_fresh_ones_do` checks the cache against a
   fresh renderer. Not yet: shapes after an inserted or removed one miss,
   because their offsets moved — relative offsets would let them hit too.
   **Suggested 2026-11-24, most valuable first; measure each before changing it:**
   - `cargo clippy --features wgpu --locked -- -D warnings` fails: `is_rtl_char`
     (`src/text.rs`) is unused without `text-coretext`. Fix it and add that
     feature combination to the checks in AGENTS.md and to CI.
   - Cold `Renderer::new` takes about 300–350 ms, mostly pipeline creation.
   - Mask textures are the full target size even for a small mask. (Composites
     take only the area they reach since 2026-12-23.)
   - Text has no glyph atlas; time changing text before deciding on one.
   - Vector coverage is recomputed per fragment every frame.

5. **Generated code and plugin ergonomics.** Suggested 2026-11-24 from reading
   the exporter's output, not from host feedback; confirm each with a host
   before building it. Most valuable first:
   - Changing text needs a hand edit that the next export overwrites. Let the
     generated function take such strings as parameters.
   - Solved rectangles are read as `boxes[N]`; name them after their layers.
   - Layout calls spell out values that equal the defaults.
   - Images are emitted as inline `vec![…]` byte literals, which swamp the file.
   - Any page edit clears the plugin's output, even outside the selection.
   - Errors collect node ids the UI never uses; link them to the layer.
   **Done when:** a re-export of a panel with run-time text and hit testing
   replaces its file with no hand edits, checked in the standalone host example.
   The plugin still only displays Rust.

6. **Structure, without changing behaviour.** Suggested 2026-11-24. Do each
   before the next feature that would grow the same code; most valuable first:
   - `exportHierarchy` in `plugin/exporter.js` is one 739-line function with
     many lines over 160 characters. Split it by node type.
   - `Renderer::prepare` is about 890 lines. Split it by item kind.
   - The supported-character table exists in both JS and Rust. Generate one
     from the other, or test that they agree.
   - `tests/render.rs` is very large; split it by feature.
   - Fixtures sit beside the plugin's source; move them to their own directory.
   - `Cargo.toml` has one `[[example]]` block per example.
   **Done when:** each split leaves the checks in AGENTS.md and the generated
   fixtures unchanged.

7. **Remaining paint and geometry exceptions.** Prioritize cases blocking real
   designs: isolated stroke vertices, dashed or inside/outside branching strokes, rounded vector vertices,
   per-vertex joins and per-region paints; unequal dashed borders and remaining
   primitive effects; progressive/duplicate blurs and background blur on
   groups/text/lines; vector-mask sources requiring resolved outlines; image
   adjustments, pattern limitations and additional brush types.
   **Done when:** each accepted case has native rendering, plugin output, invalid
   input tests and a reviewed Figma comparison. Track completion by case rather
   than declaring all geometry finished. Keep resource caps unless evidence
   justifies changing them; do not replace unsupported content with bitmaps.

8. **Portability and output formats.** Add an optional non-CoreText text backend,
   wide-gamut/Display P3 handling and multisampled render targets as concrete
   consumers require them.
   **Done when:** each supported backend/format has integration tests and visual
   evidence; dependency and size costs are documented. Default builds stay
   dependency-free.

## Current support and boundaries

- **Paint API/renderer:** primitives, paths, transforms, clipping, masks,
  resolved smoothed/complex stroke geometry, multiple paints, gradients,
  images/patterns, flattened opacity, blend modes, shadows and normal blur.
  Support has explicit exceptions and resource limits; see the [reference](docs/REFERENCE.md).
- **Text/layout:** supported BMP scripts with explicit styled runs/fallback through CoreText, wrapping
  and text shadows;
  fixed/hug/fill stacks and grids, fixed-size rotated children, and horizontal/vertical wrapping. Text measurement is
  supplied by the caller. Remaining text styling and layout semantics are above.
- **Plugin:** static selected-hierarchy Rust output, resolved variable values
  and embedded image data. Responsive selections include solver calls. Live bindings, interactions and
  component state remain unsupported. See [plugin limits](plugin/README.md).
- **Compositing:** the enclosing exported canvas supplies the backdrop. Existing
  host pixels and ancestors outside the selection are not implicitly included.
  Filtering/antialiasing remain approximate; supported does not mean pixel-identical.

## Validation still to close

Feature fixtures have generated-code compilation, synthetic tests and saved
Figma comparisons. These do not establish whole-panel coverage or live plugin
behavior. Live Desktop execution, variable-mode resolution and the full image/UI
lifecycle remain explicit checks under item 3. Unequal rounded borders and some
layout combinations still lack direct Figma comparisons. Interactive performance
and broader host configurations remain unmeasured under item 4.

For each implementation: compile generated Rust, exercise malformed/degenerate
inputs and unchanged uploads, run the visual example and inspect it beside Figma.
Anything undrawable must appear in `Renderer::problems`; the plugin emits no
partial Rust. Run the checks in [AGENTS.md](AGENTS.md), plus plugin tests and
bundle freshness checks when plugin code changes. Keep synthetic, Figma-reference
and live-app evidence clearly distinguished.

## Out of scope

No Figma file importer, package/file format, scene/widget runtime, input handling,
or live variable/theme runtime. The host owns state, events and its render pass.
No plugin filesystem writes, raster fallbacks or unrelated host-app changes.
