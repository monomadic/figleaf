# figleaf reference

What each part of figleaf draws, what the Figma plugin exports for it, and how
it was checked. Start with the [README](../README.md) for how to use figleaf in
an app; come here to look up one feature.

## Checked beside Figma

These controls were written from the values Figma reports and checked
against Figma. In each pair Figma's export is on the left and
figleaf is on the right.

The switch from the Abner design system ([examples/abner_switch.rs](../examples/abner_switch.rs)),
enlarged 6x:

![Figma beside figleaf: switch](abner-switch-compare.png)

The ON/OFF switch from the same file ([examples/abner_onoff.rs](../examples/abner_onoff.rs)),
enlarged 4x:

![Figma beside figleaf: ON/OFF switch](abner-onoff-on-compare.png)

A segmented control from the Abner Timeline file ([examples/full_range.rs](../examples/full_range.rs)),
enlarged 3x:

![Figma beside figleaf: segmented control](full-range-compare.png)

Switchblade's tag pill, all twenty variants
([examples/switchblade_tags.rs](../examples/switchblade_tags.rs)), enlarged 2x:

![Figma beside figleaf: tag pills](switchblade-tags-compare.png)

Abner's button bar ([examples/abner_button_bar.rs](../examples/abner_button_bar.rs)),
Figma on the left:

![Figma beside figleaf: button bar](abner-button-bar-compare.png)

Fills, strokes, clips and layout land on the same pixels; shadows are within
4/255; curved edges are antialiased slightly differently; glyph edges differ
because Figma does not rasterize text with CoreText. What has and has not
been checked is in [TASKS.md](../TASKS.md).

## Paint

```rust
use figleaf::{Canvas, Rect, Shadow, Shape, StrokeAlign, Text, hex, hexa};

let mut canvas = Canvas::new();
// Track: 44x24, corner radius 12, fill #34C759.
canvas.shape(Shape::rect(Rect::new(0., 0., 44., 24.)).radius(12.).fill(hex(0x34C759)));
// Knob: 20x20 ellipse, white, drop shadow X0 Y2 blur 4 at #000 20%.
canvas.shape(
    Shape::ellipse(Rect::new(22., 2., 20., 20.))
        .fill(hex(0xFFFFFF))
        .stroke(0.5, hexa(0x0000000A), StrokeAlign::Outside)
        .shadow(Shadow::drop(hexa(0x00000033), [0., 2.], 4.)),
);
canvas.text(Text::new("Sync to grid", Rect::new(56., 4., 120., 16.)).size(13., 16.));
```

| Figma | figleaf |
| --- | --- |
| Rectangle, corner radius, per-corner radii | `Shape::rect(..).radius(..)` / `.radii([tl, tr, br, bl])` |
| Ellipse | `Shape::ellipse(..)` |
| Fill (solid) | `.fill(hex(0xRRGGBB))`, `hexa(0xRRGGBBAA)` |
| Fill (linear gradient), paint opacity | `.gradient(LinearGradient::transform([a, b, tx]).stop(0., color).stop(1., color).opacity(0.5))` |
| Several fills | call `.fill(..)` / `.gradient(..)` once per fill, bottom first |
| Stroke, inside / center / outside | `.stroke(width, color, StrokeAlign::..)` |
| Individual frame borders, top / right / bottom / left | `.strokes([top, right, bottom, left], color, StrokeAlign::..)` |
| Drop shadow X, Y, blur, spread | `.shadow(Shadow::drop(color, [x, y], blur).spread(s))` |
| "Show behind transparent areas" | `.show_behind()` |
| Inner shadow | `.shadow(Shadow::inner(color, [x, y], blur))` |
| A vector's straight stroke with round caps (icons) | `Shape::line(from, to, width).fill(color)` |
| Clip content on a frame | `.intersect_clip(Clip::rounded_rect(rect, radii))` |
| Text, size / line height, alignment | `Text::new(..).size(13., 16.).align(..)` |
| Letter spacing (pixels) | `.letter_spacing(0.7)` |
| Fixed-width text box, line breaks | `.wrap()`; `text::wrap(..)` gives the lines, for the height |
| Inner shadow on text | `.inner_shadow(color, [x, y], blur)` |
| Drop shadow on text | `.drop_shadow(color, [x, y], blur)` |

figleaf draws a text field's look but does not edit text. For the host's
caret and selection, `text::caret_offsets(backend, string, style)` gives the
distance from the start of the line to each place a caret can stand.

Colours are straight-alpha encoded sRGB, the numbers Figma shows.

Individual borders use one continuous ring with elliptical corner contours,
including zero-width sides. `cargo run --example frame_borders --features wgpu`
renders synthetic rounded cases. Abner's button-bar example now uses a real
bottom border and was reviewed beside its saved Figma export; unequal rounded
border widths have synthetic validation only. No new dependencies were added.

## Affine transforms

`Shape::transform` and `Text::transform` take Figma's two matrix rows:
`Transform::new([[a, c, tx], [b, d, ty]])`. Geometry, borders, gradients and
supported effects stay in local coordinates. `parent.compose(child)` applies
the child first, then the parent. Rotation, reflection, nonuniform scale and
skew work on primitives, filled paths and text; singular/non-finite matrices
are reported in `Renderer::problems`.

Plain `.clip(...)` remains in canvas coordinates. Single-clip helpers remain
available, including `clip_transformed`. For nested clips, both `Shape` and
`Text` accept repeated `.intersect_clip(Clip::rounded_rect(rect, radii).transform(m))`
calls. Radii are top-left, top-right, bottom-right, bottom-left. Clips have
independent transforms and are intersected without replacing any ancestor.
`Clip::paths(paths)` supports arbitrary vector regions and winding-rule holes;
regions union within a clip, while separate clips intersect. An empty path clip
clips everything out. The plugin preserves every frame clip inside the selection;
Figma masks use scoped compositing, described below.

Clip stacks apply to fills, strokes, gradients, text and their supported shadows.
They share coverage samples, so duplicate clips do not compound edge opacity.
Limits are 128 clips and 8,192 flattened edges per item, plus a coverage-work and
GPU-buffer budget; invalid or excessive clips report `Renderer::problems` and
suppress the whole item. No new dependencies.

`cargo run --example clipping --all-features` renders generated code beside
[Figma](clipping-compare.png): unequal corners, crossing rotated rounded
clips and clipped text (mean 1.01/255 at 2×, largest 121/255 on text).
A second render uses a circular path clip for the same reference. Path holes,
region unions, invalid geometry, shadows and caching have synthetic tests.

Run `cargo run --example affine --features wgpu` for rotation/reflection/skew
beside Figma ([comparison](affine-compare.png)): mean difference 0.23/255,
maximum 78/255 at an edge. Nonuniform scale, transformed text/effects, nested
composition and cache behavior have synthetic tests. Text rasterizes at the
maximum magnification, within the existing backend limits (including 4× scale),
and samples its transformed mask with bilinear filtering. No new dependencies;
GPU storage adds 64 bytes per shape and 64 per text instance.

## Vector paths

`Shape::vector(rect, paths)` paints local-coordinate `VectorPath` regions with
solid/gradient fills and the existing rectangular/rounded clips. Paths
have `move_to`, `line_to`, `quadratic_to`, `cubic_to`, and `close` builders.
`WindingRule::NonZero` and `EvenOdd` preserve holes; `None` preserves explicitly
unfilled network branches. Open filled contours close implicitly. Regions are
unioned before each fill, so overlaps do not accumulate opacity.

The plugin reads Figma's resolved `fillGeometry` plus unfilled `vectorPaths`.
Per-region paint overrides remain hard errors. Solid path
strokes are supported as described below. Run `cargo run --example vector_paths --features wgpu` for the person
icon from [Switchblade's design](https://www.figma.com/design/p01oYypZrTOjxe4Pi2Ytxe?node-id=336-1230).
Its bound color was explicitly resolved for the saved fixture. The plugin now resolves bindings in the consumer’s active
mode and records their provenance in comments. Figma's 4× export is left, generated Rust's render right:

![Person vector comparison](vector-person-compare.png)

Reviewed at 4×: mean channel difference 0.82/255, maximum 29/255 at an edge.
Other winding/curve cases have synthetic tests. No new dependencies: the CPU
subdivides curves to 0.125 physical-pixel tolerance and the GPU uses 4×4 coverage
samples. This is intended for small UI vectors, not large illustrations. Limits
are 256 regions, 4,096 commands, 8,192 subdivided edges per shape, and 32 MiB of
scene edge storage (or the device limit). A shape exceeding 512 million estimated
edge/sample checks is reported in `Renderer::problems`, as are invalid paths
and unsupported styles. Unchanged geometry uploads nothing. `Layer` now borrows
its source vector paths; hosts consuming layers must retain the source shapes.

## Path strokes

Vectors accept `.stroke(width, color, StrokeAlign::Inside/Center/Outside)`,
`.stroke_cap(StrokeCap::Butt/Square/Round)`,
`.stroke_join(StrokeJoin::Miter/Bevel/Round)`, and `.stroke_miter_limit(ratio)`
(the SVG ratio, default 4, minimum 1). Closed contours use their winding rules
for inside/outside alignment, including holes; open contours use centered strokes.
Strokes are formed in local coordinates before affine transformation. Overlaps
within one stroke are unioned before applying opacity. Fill and stroke remain
separate paints. `stroke_paths(paths)` supplies independent centerlines for a
network whose resolved filled regions differ from its stroked edges.

The plugin traces vector networks exactly once and exports native stroke calls,
including curved segments and centered, undashed branches (plugin/README.md,
"Path strokes"). Isolated network vertices,
per-vertex join overrides and rounded vector vertices
remain hard errors in the native centerline export. Resolved styled outlines and
path shadows are supported as described below.

`cargo run --example path_strokes --features wgpu` renders generated plugin code
beside Figma's 2× export ([comparison](path-strokes-compare.png)): curved caps,
acute joins, thick aligned strokes and holes; mean channel difference 0.07/255,
maximum 72/255 at an edge. Miter-limit changes, zero-length round/square caps,
transforms, clipping, alpha and caching also have synthetic GPU tests.

The optional `wgpu` feature now includes `tiny-skia-path` 0.11.4 for curve
stroking, adding three crates (`tiny-skia-path`, `strict-num`, `arrayref`), about
280 KiB of installed Rust source. Linked size depends on the host's build.
Default builds still have no dependencies. Stroke expansion shares the existing
4,096-command / 8,192-edge and GPU work limits; exceeding them reports a problem
rather than omitting part of a shape.

## Dashes and endpoints

`.dash_pattern(vec![12., 8.])` accepts Figma's alternating dash/gap lengths.
Patterns fit each segment with a dash centered on its vertices; adjacent pieces
join across corners. Odd sequences repeat; zero entries follow Figma's evaluated
pattern behavior, and empty/all-zero patterns draw solid strokes. Curves remain
curves throughout dash splitting. Rectangles (including rounded corners), ellipses,
and vector paths support dashed uniform strokes. Unequal dashed borders, dashed
effects, and dashes on the legacy `Shape::line` helper produce errors; use a
stroked `Shape::vector` for dashed lines, as the plugin does.

`StrokeCap` also has `ArrowLines`, `ArrowEquilateral`, `TriangleFilled`,
`DiamondFilled`, and `CircleFilled`. Set a node-wide cap with `.stroke_cap(...)`,
or override each open path's endpoints with `VectorPath::start_cap(...)` and
`end_cap(...)`. Decorations follow endpoint tangents and stroke width before
transforms; triangle shafts are shortened, and decorations are unioned with the
stroke before opacity. Closed contours have joins instead of decorations.

The plugin emits these calls, including different caps at a vector's two ends.
Unsupported/missing endpoint styles, mixed joins and dashed branching networks
still fail closed in native centerline export. A decorated zero-length path reports that it has no
tangent. Patterns allow at most 32 finite, nonnegative entries; dash subdivision
and stroke outlines retain explicit command, region, edge and GPU work limits.

`cargo run --example dashed_endpoints --features wgpu` renders generated code
beside Figma ([comparison](dashed-endpoints-compare.png)): curved dash caps,
aligned closed paths, all five decorations, mixed endpoints and primitive borders.
Mean channel difference is 0.12/255; the largest local difference is 232/255 near
a curved decorated endpoint. Synthetic tests also cover reflected arrows, shaft
trimming, dash phase, opacity, malformed patterns and unchanged-canvas uploads.
No additional dependencies were added for this task.

## Layout

```rust
use figleaf::layout::{Align, Node, Sizing, Tree};

// A row: 12 padding, label left, switch right, centred vertically.
let mut tree = Tree::new(Node::row().padding(12.).align(Align::SpaceBetween, Align::Center));
let label = tree.add(tree.root(), Node::fixed([120., 16.]));
let switch = tree.add(tree.root(), Node::fixed([44., 24.]));

let solved = tree.solve([320., 48.])?;   // on every resize
let where_the_switch_goes = solved[switch];
```

Covers horizontal and vertical auto layout, wrapping (`.wrap(gap_between_lines)`),
padding, gap, alignment including space-between, fixed / hug / fill sizing, min
and max sizes, and absolutely positioned children. Supplied root sizes are clamped
to the root min/max. `solve_natural` sizes a hugging root to its content. Text
can be measured through `Tree::solve_measured([width, height], callback)`:
root axes use `Some(value)` or `None` for natural sizing. The callback receives a
leaf ID and optional width; use `Text::measure(backend, width)` for text leaves.
Intrinsic widths are resolved first, then heights at final widths, before parent
hug heights and sibling positions are arranged. The host owns the text and backend.

## Drawing

With the `wgpu` feature the renderer draws inside the host's own render pass:

```rust
let mut renderer = figleaf::render::Renderer::new(&device, surface_format);
// when the UI changes:
let report = renderer.prepare(&device, &queue, &canvas, [width_px, height_px], scale, &mut text)?;
// in the host's pass:
renderer.draw(&mut pass);
```

A host that keeps its own ordered list of things to draw can call
`renderer.draw_items(&mut pass, range)` to put its drawing between ours.

An unchanged canvas uploads nothing and reports `changed: false`. Anything
that could not be drawn is listed by `renderer.problems()`; nothing is dropped
silently. A host on another renderer can call `Shape::layers` and draw the
coverage layers itself.

Text needs a backend. `text-coretext` (macOS, needs clang) rasterizes with
CoreText from font bytes you supply; `text::NoText` is for hosts with none.

### Cached exports and live rectangles

Run `cargo run --example cached_export --features wgpu` for a [working
example](../examples/cached_export.rs). It draws an existing generated
responsive layout once behind two different frames of a synthetic graph.
Both helpers use the host device and queue and require the `wgpu` feature.

1. Keep a `CachedLayer<K>` for the full background. Give `prepare` a key
   describing everything that changes the drawing, including data, theme and
   font revisions. Small revision keys are cheap. A display list with value
   equality also works. The layer clones its key on a miss. Target size and
   scale invalidate automatically. Build the exported canvas inside the
   closure so a cache hit skips layout, preparation and drawing. Read
   `problems()` just as for a regular renderer.
2. For a plain UNORM target, call `RectBatch::clear(size, scale)` at the
   start of each frame. Append solid, axis-aligned rectangles with logical
   bounds, straight RGBA and a rectangular clip. Use the current foreground
   canvas item count as the first argument to `push`. Adjacent rectangles
   at one boundary share a draw. Use regular shapes for other fills, effects,
   rounded corners and sRGB targets. The exporter cannot infer which parts
   of an arbitrary selection the host intends to animate.
3. Prepare the batch and foreground renderer. After acquiring the output,
   call `base.refresh(encoder, clear)` before the output pass. This encodes
   a pass on a cache miss or clear-color change. Submit that encoder. A
   skipped acquire before refresh leaves the update pending. In a full-size
   output pass with the default scissor, call `base.draw(pass)` first. It
   replaces all pixels including alpha, so it belongs at the bottom.
   `batch.draw(pass, &foreground)` then draws both rectangles and intervening
   canvas items, preserving labels and cursors. Use `foreground.draw(pass)`
   alone if there is no batch.

All renderers now upload changed buffer records in contiguous runs. After
15 separate writes in a buffer, any further edits share one trailing write.
Growth beyond capacity requires one full upload. Removing a suffix or changing
only the paint order can report `changed: true` with zero bytes uploaded.
Each rectangle instance uses 56 bytes. The cached texture uses four bytes
per physical pixel on RGBA8/BGRA8 and still costs a full-screen read on a hit.

## Shapes and geometry

### Ellipse arcs, polygons and stars

`Shape::ellipse_arc(rect, ArcData::new(start, end, inner_radius))` retains
Figma's angles in radians (clockwise from +x) and inner-radius ratio 0–1.
The signed sweep is `end - start`: zero is empty, one full turn makes a ring,
and an inner radius of 1 leaves only the arc stroke. Open arc strokes retain
inside/center/outside alignment and caps. `Shape::polygon(rect, point_count)`
and `Shape::star(rect, point_count, inner_radius)` retain the inspector's
ellipse-inscribed vertices; `.radius(r)` rounds convex and concave corners,
clamping where adjacent corners meet. Counts are limited to 3–256.

These parameters lower to shared vector geometry for fills, gradients, strokes,
dashes, transforms and clipping, with no new dependencies. Rounded arc corners,
primitive effects and individual borders remain errors. Inside open-arc strokes
whose offset reaches the ellipse's minimum curvature radius also fail explicitly.
`Primitive::paths` exposes the generated paths in rectangle coordinates.

`cargo run --example primitives --features wgpu` renders plugin-generated code
beside [Figma's reference](primitives-compare.png): sectors, partial/full
rings, open-arc alignment, polygons, rounded/clamped stars and dashed borders.
Mean difference 0.23/255 at 1×, largest 224/255 near rounded-star dashes.
Dense strokes remain subject to the renderer’s coverage-work budget;
other edge cases have synthetic tests.

### Resolved boolean geometry

The plugin exports union, subtract, intersect and exclude nodes as their resolved
`Shape::vector` contours, including holes, nested operations and empty results.
Operands supply geometry; they are not painted again. Their variable bindings
are still verified and recorded. This is a static snapshot of Figma's result,
not a boolean-operation engine or scene runtime.

`Shape::stroke_geometry(paths)` supplies resolved outlines alongside `.stroke(...)`.
The outlines already contain caps, joins and dashes. Like Figma's `strokeGeometry`,
inside/outside outlines must be expanded to twice the nominal width; the renderer
masks them against the vector fill, including its holes. Regions paint once even
where outlines overlap. Mixing resolved outlines with centerline styles is an error.
Unsupported effects and paints still hard-error; missing geometry never falls
back to operands or a bounding box. No new dependencies.

`cargo run --example booleans --features wgpu` renders plugin-generated code
beside [Figma's export](booleans-compare.png): all four operations, aligned
and dashed outlines, a nested reflected gradient and an empty intersection.
Mean difference 0.22/255 at 1×; other validation and caching cases are synthetic.


## Corner smoothing

The plugin preserves Figma's smoothed rectangles, frames and rounded paths as
resolved `VectorPath` contours, with resolved stroke outlines for borders and
`Clip::paths` for clipped children. Smoothing values remain in code comments;
changing a radius or smoothing value requires exporting the geometry again.
There is no parametric squircle approximation or new dependency.

Vector paths now support drop and inner shadows, including spread, transformed
outlines and stroke-only silhouettes. They use the existing signed-distance
blur approximation, not an exact Gaussian convolution; overlapping contours and
narrow features can differ from Figma. Container shadows use explicit composite canvases.
Missing fill/stroke geometry and unsupported effects block the entire export.

Run `cargo run --example smoothing --features wgpu` for the generated fixture.
[Figma beside figleaf](smoothing-compare.png) covers smoothing 0/0.6/1,
unequal frame borders and clipping, rounded stars/polygons, and shadows at 2×.
Mean channel difference is 0.78/255; visible shadow-edge differences remain.
Synthetic tests cover holes, reflected stroke-only shadows, invalid inputs and
unchanged-canvas uploads.


## Masks

`canvas.masked(Mask::new(MaskType::Alpha, mask_canvas), content_canvas)` adds
one atomic paint operation. `Vector` uses filled/stroked shape outlines,
ignoring nonzero paint alpha; `Alpha` uses rendered opacity; `Luminance` uses
perceived brightness in encoded sRGB. `Mask::opacity(value)` applies mask-layer
opacity. Both canvases use their containing canvas’s coordinates. Nested scopes
intersect, and overlapping content is composited before masking once.

`prepare` renders changed scopes into two offscreen GPU textures and submits
that work before the host’s render pass. `draw` and `draw_items` retain their
existing API; a scope is one item. Unchanged scopes reuse their textures and
upload nothing. No new dependencies; default builds remain dependency-free.
Limits: eight nested scopes, 32 scopes and 32 million target pixels summed over
scopes (two RGBA textures per scope), plus device texture limits. Invalid content
suppresses its entire scope and appears in `Renderer::problems`.

The plugin preserves sibling scope, mask replacements, clipping-frame breaks,
and nested intersections. Supported shapes, gradients, shadows and text work
in alpha/luminance masks. Vector masks containing text or other masks still
hard-error; normal blurs use composite canvases.
Run `cargo run --example masks --features wgpu` for the generated fixture:
[Figma beside figleaf](masks-compare.png), mean 0.20/255 at 2×. The comparison
covers rounded/elliptical boundaries, primary-color luminance, mask opacity,
transparent vector paints, gradients, nesting and clipping-frame scope breaks.
Synthetic tests also cover holes, strokes, reflected geometry, text and caching.


## Variable-width and brush strokes

The plugin exports WEDGE, TAPER, QUARTER_TAPER, EYE, MIRRORED_TAPER and CUSTOM
width profiles through Figma’s resolved `strokeGeometry`. HEIST and BLOCKBUSTER
stretch brushes (either direction) and dynamic strokes use the same mechanism.
Profile/brush parameters stay in comments; editing them requires re-exporting.
There is no brush simulation, texture fallback or new dependency.

`Shape::stroke_geometry(paths)` already draws these filled outlines, preserving
holes, overlap opacity, transforms, clips and supported shadows. The nominal
stroke width does not widen the baked outline again. Centered outlines now omit
the unused fill domain from coverage work; inside/outside outlines retain it.

Scatter/custom brushes and other brush names remain hard errors. Positive-width
styled strokes require nonempty resolved outlines; aligned open/mixed networks
remain unsupported. Missing contours never fall
back to constant width. Existing paint, path-size and renderer work limits apply.
`cargo run --example complex_strokes --features wgpu` renders generated Rust
[beside Figma](complex-strokes-compare.png): every nonuniform preset, a custom
profile, both supported brushes, dynamic geometry, reflection, shear and opacity.
Mean difference is 0.12/255 at 1×; synthetic tests cover tips, holes, clipping,
nominal-width independence, invalid data and unchanged uploads.


## Multiple and gradient strokes

`Shape::stroke_paints(Vec<Paint>)` replaces the stroke color with up to 32 ordered
solid/gradient paints, bottom to top. They share the shape’s stroke width,
alignment, individual border weights and path styling, as in Figma. Call it after
`.stroke(...)` or `.strokes(...)`; an empty list uses the legacy stroke color.
`stroke_gradient(width, gradient, align)` sets a single gradient stroke.

Gradient coordinates use the shape’s local box and follow its affine transform.
An axis along a zero-height line works; an axis spanning a zero-sized dimension
is rejected. The plugin uses resolved outlines for gradient/multi-paint LINE
nodes, preserving Figma’s supplied placement. Native vector paths, resolved
outlines, individual borders, dashes and masks retain stroke paint stacks.
Gradients allow 1–64 stops; image and pattern strokes use the same geometry.
No new dependencies or shader variants.

`cargo run --example stroke_paints --features wgpu` renders generated Rust
[beside Figma](stroke-paints-compare.png), mean 0.19/255 at 2×: solid/gradient
stacks, alignments, an ellipse, unequal borders, a line, transformed dashes and
variable-width/smoothed outlines. Synthetic tests cover paint order, gradient
coordinates, invalid stacks, vector masks and unchanged-canvas uploads.

## Radial, angular and diamond gradients

`Gradient::radial(matrix)`, `Gradient::angular(matrix)` and
`Gradient::diamond(matrix)` take the full two-row Figma `gradientTransform`.
Use `.stop(position, color)` and `.opacity(value)`, then `.gradient(..)` for
fills or `.stroke_gradient(width, gradient, align)` for borders. Explicit paint
stacks use `Paint::Gradient(..)`. `LinearGradient` remains a compatible alias.
All four types accept 1–64 stops, including repeated positions for hard edges.
Nonlinear gradients require a nonzero box and an invertible transform.

Stops live in a reusable GPU storage buffer; unchanged canvases upload nothing.
Linear hard edges retain pixel-width filtering; nonlinear gradients use 4×4
samples per pixel. Figma dithering is not reproduced.
`cargo run --example gradients --features wgpu` renders plugin-generated Rust
[beside Figma](gradients-compare.png): identity and sheared transforms,
translucent stops, borders and a 64-stop strip. Visually checked at 1×; mean
channel difference 0.58/255. Synthetic tests cover rejection and upload caching.

## Image and pattern paints

`Image::new([width, height], rgba_bytes)` holds immutable, shared straight-alpha
sRGB RGBA8 pixels supplied by the host; no decoder or I/O dependency is added.
Use `.paint(Paint::Image(ImagePaint::new(image).scale_mode(ImageScaleMode::Fit)))`.
Modes are `Fill` (default), `Fit`, `Crop(Transform)` and `Tile(scaling_factor)`;
`.rotation(degrees)` accepts quarter turns outside Crop. Crop takes Figma’s
full image transform. Paint opacity and image alpha are preserved.

For streaming frames, pass an `Arc<[u8]>` to `Image::new` to share host
storage. Only reuse the allocation once `Arc::get_mut` succeeds. Supply
valid alpha bytes even for opaque video. Figleaf borrows opaque pixels
for upload and premultiplies translucent pixels in a separate buffer.

The renderer keeps one retired image texture and bind group while a
matching size is in use. Repeated updates of at least 256 KiB with a
256-byte-aligned row stride can also reuse one mapped transfer buffer.
This path submits a buffer-to-texture copy during preparation. A busy
buffer or an incompatible layout falls back to `Queue::write_texture`.
Each changed image still needs a CPU-to-GPU transfer. There is no
additional submission for unchanged images.

`Pattern::new(source_canvas, [width, height])` repeats native figleaf drawing.
It supports `.scaling_factor(..)`, `.spacing([x, y])` (fractions of tile size),
`.tile_type(TileType::Rectangular/HorizontalHexagonal/VerticalHexagonal)`,
horizontal/vertical alignment and opacity. Use `Paint::Pattern(..)` in fills
or stroke paint stacks. The renderer caches the native source in an offscreen
tile at the requested drawing scale; no Figma raster fallback is involved.

Images and pattern tiles share shape/path coverage, clips, transforms and masks.
Unchanged sources upload nothing; invalid sources report problems and suppress
the whole shape. Limits: 16 million pixels per texture, 32 million active pixels
per renderer, plus device limits and the existing eight-level/32-scope budget.
Negative pattern spacing is unsupported.

`cargo run --example images --features wgpu` renders plugin-generated Rust
[beside Figma](images-compare.png): placement modes, quarter turns, crop
transparency, rounded clips, image borders and all three pattern layouts. Mean
channel difference is 2.37/255 at 1×; bilinear image edges are softer than this
Figma export. Synthetic tests cover errors, placement, staggering and caching.

## Flattened opacity, blending and container shadows

`canvas.composite(Composite::new(content).opacity(0.5))` paints an atomic canvas,
then applies opacity once. Overlapping children do not become darker from
repeated opacity. `Shape::opacity` also flattens that shape’s paints/effects in
the renderer. This is a paint operation, with no scene or widget runtime.

`Composite::blend_mode(BlendMode::Multiply)` and the other Figma blend modes
blend against earlier content inside an enclosing composite. `Normal` isolates
children; `PassThrough` exposes the enclosing backdrop, including when opacity
is reduced. Shape paints use `.fill_blend(mode)` after adding a fill and
`.stroke_blend_modes(vec![..])` after configuring the stroke paints.

The outer composite is isolated and draws normally into the host render pass.
It cannot read existing host pixels; a non-normal root mode reports a problem.
Include the intended backdrop in the enclosing canvas. `draw_items` treats a
composite as one atomic item. Internal blending uses encoded sRGB; presentation
converts to the host’s target format. No new dependencies.

Container `.shadow(..)` effects use the completed content’s alpha silhouette,
including holes and clipped children. Drop/inner shadows, spread, transformed
offsets, effect blend modes, and ancestor clips are supported. Gaussian shadow
filtering is approximate.

Cached scopes upload nothing when unchanged. Invalid scopes report a problem
and draw no partial content. Limits: eight nesting levels, 128 composite scopes (including paint scopes),
64 million intermediate pixels, 256 million filter samples, and device limits.
Both budgets count only the target pixels the root composite paints or its
effects reach, so a small group costs the same in a window of any size.
Shadow spread is limited to 32 physical pixels and the blur kernel to a
128-pixel radius, after the effect transform and render scale.

`cargo run --example compositing --features wgpu` renders generated Rust
[beside Figma](compositing-compare.png): all blend modes, opacity, isolation,
pass-through against a colored sibling backdrop, paint blending and container
shadows. Mean channel difference: 0.72/255 at 1×; shadow edges still differ.
The saved Figma blend swatches and synthetic overlap/mask/cache cases are tested.


## Layer and background blur

`Composite::layer_blur(radius)` filters completed premultiplied content, including
its effects, before layer opacity and ancestor clipping. A blurred Pass Through
scope isolates its content. `Composite::background_blur(radius, boundary)` filters
earlier content inside an enclosing composite, then paints the foreground sharply.
The boundary is a canvas-space `Clip` (rounded rectangle or paths, including holes);
it is independent of fill alpha. Background sampling clamps to its local bounds.
Use `.effect_transform(..)` for local blur axes and scale, and transform the
boundary separately like other clips. Root background blur reports a problem:
include the intended backdrop in an enclosing canvas, not in the host render target.

Both filters use cached separable Gaussian passes; no dependencies were added.
The existing composite resource limits apply. Invalid/negative/nonfinite radii,
excessive filter work and invalid boundaries report problems without partial output.
The plugin exports normal blur radii and resolved boundaries, including bindings;
zero-opacity fills do not activate background blur. Progressive/duplicate blurs,
and background blur on groups, text or lines still hard-error.

`cargo run --example blur --features wgpu` renders plugin-generated Rust
[beside Figma](blur-compare.png), mean 1.81/255 at 1×. Filtering is approximate;
background boundary edges differ by up to 38/255 in this fixture. Tests cover transformed kernels, premultiplied transparency,
clipping, masks, holes, backdrop changes, invalid input and zero unchanged uploads.


## Mixed-style text

Use `Text::rich(vec![..], rect)` with `text::TextRun::new("text")` runs, each
with `.font(index)`, `.size(size, line_height)`, `.letter_spacing(pixels)` and
`.color(color)`. Layer alignment, wrapping, transforms, clips and shadows still
apply; the plain-text style setters do not override explicit run styles.
`text::layout_runs` returns measured lines for hosts that need text dimensions.

CoreText shapes each attributed line as a whole, preserving shared baselines
and shaping across style boundaries. Fonts and variable axes remain explicitly
supplied by the host; missing glyphs/fonts reject the whole layer. Custom text
backends opt into `measure_runs`/`raster_runs`; their defaults report unsupported
styled text. Cached colored glyph bitmaps use the existing image/composite
renderer, with no new dependencies or runtime asset loading.

Limits remain 512 UTF-8 bytes, 128 runs, the Unicode profile below and
explicit or automatic line heights. The plugin verifies contiguous Figma ranges and resolves
bindings inside runs; it emits native text calls, never exported text images.

`cargo run --example text_runs --all-features` renders generated Rust
[beside Figma](text-runs-compare.png): regular/bold fonts, colors, mixed sizes,
tracking and wrapping. Mean channel difference is 1.42/255 at 2×; glyph edges
still differ. Synthetic tests cover UTF-8 boundaries, empty paragraphs, font
failures, invalid styles, shared metrics and unchanged uploads.


## Automatic line height

`Text::auto_line_height()` and `text::TextRun::auto_line_height()` select Auto
(stored as zero in `Style::line_height`). CoreText resolves it from the supplied
font instance’s ascent, descent and leading, including the selected size/axes.
There is no guessed size multiplier. Runs resolve before wrapping; each line
uses its participating runs’ heights, and empty paragraphs retain their font’s
height. Alignment and caching use the resolved block height.

Hosts can use `text::resolve_style`/`resolve_runs` before measuring or validating
styles, or `layout_runs` for measured paragraphs. Plain `Text::origin` helpers
require an explicit/resolved height. Custom backends must implement
`natural_line_height` and the styled-text rendering methods for this renderer
path; unsupported or invalid metrics and missing fonts report problems.
The plugin emits `.auto_line_height()` for Figma Auto instead of baking a height.

### Which text is cached, and which is laid out

Plain text in the Latin scope (accents, dashes, a middle dot, arrows and
mathematical operators included), with an explicit or automatic line height,
is drawn from cached masks: moving it or resizing the target costs no
rasterizing and no textures. Automatic height on this path is the tallest
natural height among the fonts the string uses, resolved once per string and
style.

Text that needs layout (other scripts, symbols outside the Latin scope,
emoji, styled runs, decorations, text case, lists, paragraph spacing, strokes
and paint stacks) is laid out and rasterized once, then drawn as line images
or glyph outlines among the host's other items. It keeps its item index for
`draw_items` and `problems`. Moving it costs nothing more while its box sits
on whole pixels (x a whole physical pixel, y a whole unit) and has no
transform; elsewhere it is built again where it lands.

Only text with an effect of its own still goes through an offscreen scope the
size of the target, redrawn whenever it moves or the target changes: a drop
or inner shadow, or a blend mode on a fill or stroke.

`cargo run --release --example text_timing --features wgpu,text-coretext`
times moved labels (synthetic, not a Figma design). On an M-series Mac at
2560 × 1448, fourteen moved labels cost 0.01–0.03 ms in every case it lists.
Until 2026-11-28 any non-ASCII character, any automatic line height and all
laid-out text took the offscreen scope, at about 20 ms for the same labels.
The fourteen text comparisons beside Figma in this document give the same
differences before and after that change.

`cargo run --example auto_height --all-features` renders generated Rust
[beside Figma](auto-height-compare.png): plain/mixed fonts and sizes, wrapping,
blank paragraphs and centered alignment. Mean channel difference: 2.58/255 at
2×; small mixed-size baseline differences remain. Synthetic tests cover font
metrics, empty lines, invalid backends, missing fonts and unchanged uploads.


## Paragraph spacing and indentation

U+2028 line separators force a new line within the same paragraph. They preserve
styled runs and direction without adding paragraph spacing, first-line indents
or another list marker. Repeated/trailing separators preserve empty lines, and
ellipsis truncation stops at the forced break. The plugin preserves U+2028 in
Rust strings. [Processor info beside Figma](live-info-compare.png) verifies the
real panel; synthetic tests cover wrapping, lists and truncation. U+2029 remains
unsupported. Single-line backend measurement still rejects line separators;
use the paragraph layout API or a text box.

`Text::paragraph_spacing(pixels)` adds space between newline-delimited paragraphs,
including empty ones, without adding space after soft wraps or after the final
paragraph. `Text::paragraph_indent(pixels)` insets only each paragraph’s first
line; wrapping uses the reduced first-line width and full continuation widths.
Center/right alignment uses that line’s available width. Vertical alignment
includes paragraph gaps in the block height.

Styled runs can override either setting with the same builders; unset values
inherit the text layer. Runs within one paragraph, including its terminating
newline, must agree on paragraph settings. Conflicts fail closed. Spacing and
indentation must be finite and nonnegative, and indentation must leave positive
line width. Lists have their own spacing and nesting settings below; hanging
punctuation remains unsupported.

`text::layout_paragraphs(.., ParagraphStyle { spacing, indent })` exposes the same
layout to hosts. `RunLine` carries `indent`, `available_width` and `spacing_after`;
sum `height + spacing_after` for the block height. `layout_runs` uses zero layer
defaults while retaining run overrides. Cached rendering uploads nothing when
unchanged, and updates when paragraph settings change. No new dependencies.

`cargo run --example paragraphs --all-features` renders plugin-generated Rust
[beside Figma](paragraphs-compare.png), mean 0.57/255 at 2×. The fixture covers
wrapping, empty paragraphs, centered alignment and different settings per
paragraph. Glyph edges still differ. Synthetic tests cover right/bottom alignment,
trailing breaks, conflicts, invalid values and cache invalidation.


## Text decorations and case

`Text` and `text::TextRun` accept `.text_decoration(TextDecoration::Underline)`
or `Strikethrough`, and `.text_case(TextCase::Upper)`, `Lower`, or `Title`.
Defaults are `None` and `Original`. On rich text, set these on each run.
Case resolves before measurement and wrapping without changing the source string;
title case capitalizes word initials while preserving remaining letters, with
word context retained across run boundaries. Simple Latin casing preserves `ß`
in uppercase; transformations outside the supported character/byte limits fail.

CoreText uses font metrics for solid, automatic-color/offset/thickness decorations,
matching the continuous automatic lines in the reference. Decorations share run color, transforms, clipping and
shadows. Custom underlines also support solid, dotted and wavy styles, pixel or
font-size percentage thickness/offset, solid color overrides, and skip-ink.
Use `.text_decoration_style(TextDecorationStyle::Wavy)`,
`.text_decoration_thickness(DecorationValue::Pixels(2.))`,
`.text_decoration_offset(DecorationValue::Percent(20.))`,
`.text_decoration_color(color)` and `.text_decoration_skip_ink(false)`.
These setters are on both `Text` and `TextRun`; types live in `text`. Automatic
color follows the run paints. Zero thickness hides the underline. Custom settings
require underline; custom strikethrough remains an error.

Custom underlines use separate contours behind the glyphs, so offsets can extend
outside the line box (explicit clipping still applies). Skip-ink subtracts gaps
where glyph ink intersects the decoration, using CoreGraphics on macOS 13+.
Older systems report unsupported skip-ink. Thickness is bounded to 128 logical
units and offsets to ±2048; excess geometry reports a renderer problem. Custom
backends must opt in with `validate_decoration` and return decoration contours
from `outline_runs`; bitmap-only calls reject custom decorations.
[Custom underline comparison](custom-decorations-compare.png) comes from
`cargo run --example custom_decorations --all-features`, with 12 live Figma cases.
Small edge and skip-gap differences remain. No new dependencies. `cargo run --example decorations --all-features`
renders [generated code beside Figma](decorations-compare.png); glyph and
antialiasing differences remain. Tests cover style boundaries, measurement,
wrapping, invalid transformed text and unchanged-canvas uploads.


## Ending truncation and maximum lines

Use `.text_truncation(text::TextTruncation::Ending)` on `Text`, optionally with
`.max_lines(n)`. Disabled truncation is the default; a stored line limit has no
effect until Ending is enabled. Limits must be positive integers up to 10 million.
The plugin emits these settings for fixed-height and maximum-line text layers,
including Figma’s legacy `TRUNCATE` auto-resize value, while retaining the source.

The final visible line is refitted from its remaining paragraph with `…`. The
ellipsis inherits the first omitted character’s font/color, without decoration.
Wrapping, paragraph gaps/indents, case and alignment use the resulting line
metrics. Height visibility follows line midpoints and always retains a first
line, matching the checked Figma cases; a tiny box can therefore overflow its
height or ellipsis width. Use an explicit clip when the host needs clipping.
`text::layout_text` exposes the same measured lines for host sizing.

[Generated Rust beside Figma](truncation-compare.png) covers partial heights,
auto-height maximum lines, mixed styles, paragraph gaps and untruncated exact fits
(mean difference 1.31/255 at 2×; glyph edges still differ). Tests also cover UTF-8,
invalid limits, hidden missing fonts and unchanged uploads. Missing ellipsis glyphs
or exhausted text budgets report errors; there is no three-dot or bitmap fallback.


## Text fills and strokes

`Text::paints(vec![Paint::...])` replaces the default solid color with a paint
stack; `TextRun::paints` does the same for a rich-text range. Paints use the
whole text box, so gradients and images retain their coordinates across runs
and wrapped lines. Solid, linear/radial/angular/diamond gradient, image and
pattern paints reuse the shape renderer. An empty stack means no fill.

Use `.stroke(width, color, StrokeAlign::Inside/Center/Outside)` on the text
layer, optionally followed by `.stroke_paints(vec![...])` and
`.stroke_blend_modes(vec![...])`. Strokes cover the combined glyph silhouette
and follow fills. The host still supplies text and fonts, not exported outlines.
CoreText provides shaped contours through `Backend::outline_runs`; custom
backends must opt in or report unsupported. Call `resolve_runs` before requesting
outlines directly. Colored `raster_runs` rejects explicit paint stacks.

Basic decorations can share the paints. Existing shaping, fallback, wrapping,
truncation, transforms, clips and text shadows still apply. Outlines are split
only where coverage is disjoint; holes and translucent overlaps stay together.
There are no new dependencies. Native extraction is bounded at 65,536 commands
per line; each connected group retains the existing vector and GPU work limits.
An excessive group reports a renderer problem rather than approximating it.

The plugin emits these native text calls and reads mixed-range image assets
into memory. Text also supports dashes, cap/join/miter settings and per-fill/per-stroke
blend modes; mixed fills set modes per run. Blended text belongs inside an enclosing
`Composite` that owns its backdrop. Resolved variable-width/dynamic/brush strokes
use `.stroke_geometry(..)` in fixed text-box coordinates. These exported silhouettes
must be regenerated if the host changes the text, font or layout; ordinary strokes
continue to use native glyph outlines.

`cargo run --example text_paints --all-features --locked` renders generated Rust
[beside Figma](text-paints-compare.png): 14 editable text cases covering
holes, fill stacks, aligned/gradient/stacked strokes, underline, wrapped and
mixed-run gradients, image fills, all gradient types and translucent overlaps.
The 2× comparison was visually reviewed; mean channel difference is 1.05/255,
with differences at glyph edges and image sampling. This is not pixel parity.
Pattern paints and failure/cache behavior also use synthetic tests.

## Script-aware text and explicit fallback

CoreText shapes host-supplied Unicode text, including Greek/Cyrillic, Hebrew/Arabic,
Indic, Southeast Asian and CJK text. CoreFoundation supplies grapheme boundaries
and Unicode line-break opportunities, including dictionary breaks; emergency
wrapping and truncation keep clusters intact. Paragraph direction survives soft
wraps and mixed Latin/RTL lines. RTL ending ellipses retain the final wrapped word
and can hang beyond the box, as in the checked Figma export.

Use `CoreText::new(&sources)?.with_fallback_fonts(&[1, 2])?` for an ordered list of
host-supplied slots, or `.with_fallback_for(primary, &[...])?` for a face-specific
chain. Resolution keeps complete graphemes and joining-script words in one font,
before automatic line-height measurement. A missing primary font, exhausted chain
or run budget is an error. No system-font lookup, guessed weight or new dependency.
Custom backends opt into `text_boundaries` and `resolve_fonts`; Latin defaults
remain available. `layout_text` exposes the same shaped lines used by rendering.

The exporter retains Unicode and explicit font/style slots. Figma does not expose
its implicit glyph fallback chain, so generated comments require host provisioning
rather than inventing fallback faces. Supplementary-plane symbols, monochrome emoji,
variation selectors and ZWJ sequences are accepted when the supplied font covers
complete graphemes. Color fonts, keycap emoji (a confirmed CoreText mismatch),
explicit bidi controls, soft hyphens, non-Latin case conversion, Unicode
noncharacters and font changes inside a grapheme remain hard errors. Scalar `caret_offsets` stays
Latin-only; this adds no input runtime. Existing byte/run/bitmap budgets still apply.

[Generated comparison](scripts-compare.png) was reviewed beside Figma: Greek,
Cyrillic, Devanagari conjuncts, combining accents, Arabic with English/numbers,
RTL truncation and explicit mixed fonts. Mean difference is 1.53/255 at 2×; font
rasterization differs. CJK punctuation and Thai dictionary boundaries have tests,
not visual-parity evidence. Fallback matches explicitly assigned font pixels in
tests, including unchanged uploads and failed-chain caching. Pinned OFL Noto
reference fonts add 1.60 MB to tests/examples only (see `fonts/Noto.NOTICE.txt`);
default builds remain dependency-free and do not embed these fonts.


## Lists and OpenType styling

Use `.list_options(text::ListOptions::Unordered)` or `Ordered`, `.indentation(1..=5)`,
`.list_spacing(pixels)` and `.hanging_list(true)` on `Text` or each `TextRun`,
with `.wrap()` on the text layer. List options default to level 1. Paragraphs
retain their source strings; the layout result carries separate `ListMarker`s
and baseline offsets. Wrapped continuation lines have no marker. Ordered counters
cycle through decimal, alphabetic and Roman numbering by nesting level, resume
when returning to a parent, and restart after ordinary paragraphs. List spacing
replaces paragraph spacing between list items. Marker style and baseline come
from the list's initial style, matching the mixed-style reference. As in Figma,
plain paragraphs retain stored indentation levels without a visible list inset.

`.open_type_features(vec![text::OpenTypeFeature::new(*b"liga", false)])` sets
explicit boolean overrides; tags are lowercase OpenType tags. Features follow
runs through fallback, measurement, wrapping, truncation, bitmap and outline
rendering. `TextCase::SmallCaps` and `SmallCapsForced` request real `smcp` and
`smcp` + `c2sc` features. CoreText checks the supplied font's GSUB/GPOS (or kern)
tables; missing features report errors instead of substituting scaled capitals.
Custom backends must opt into `validate_open_type_features`.

Limits are 64 unique overrides and the existing 64 cached font-instance budget,
now including feature combinations. Vertical/random features and
explicitly enabled kerning with nonzero tracking remain hard errors. Default
kerning is retained at zero tracking; the previous zero-valued kern attribute
incorrectly disabled it. Other text/resource limits still apply.

`cargo run --example lists_opentype --all-features --locked` renders the
[12-case Figma comparison](lists-opentype-compare.png): bullets, all five
numbering levels, hanging lists, spacing, double digits, mixed styles, truncation
and Source Serif 4 small caps. Reviewed at 2×; mean channel difference 0.56/255,
with edge and pixel-position differences remaining. Explicit feature on/off
coverage is synthetic (ligatures, metrics, outlines, cache invalidation and
unsupported fonts); Figma's plugin feature map is read-only. No new dependencies.
The bundled Source Serif 4 font adds 1,209,508 bytes to test/example assets only;
it is not embedded in the library (see `fonts/SourceSerif4.NOTICE.txt`).

## RTL lists, decoration and tracking

Arabic/Hebrew paragraphs retain CoreText bidi ordering, joining and tracking,
including mixed Latin/numeral runs. Tracking is removed at the visual line end;
decorations use shaped visual spans, so one logical style can decorate disjoint
pieces without drawing across intervening text. RTL underlines use outlines for
skip-ink (macOS 13+); bitmap-only callers must use `outline_runs` instead.

Lists mirror markers to the leading right edge and preserve RTL nesting, hanging
markers, paragraph indentation, wrapping and truncation. Alignment remains the
physical left/center/right setting. Fonts and variable axes are host-supplied;
the Hebrew example explicitly selects weight 400 and width 100.

`cargo run --example rtl_text --all-features --locked` renders the
[18-case Figma comparison](rtl-text-compare.png). Arabic/Hebrew tracking,
underline/strike/waves, mixed styles, wrapped lists, nesting, hanging markers and
left alignment were inspected. Glyph/edge differences remain, including unexpected
extra counter glyphs in the Figma export; native counters use the supplied font.
Automatic decoration-color inheritance across mixed fills is not represented:
the plugin rejects that combination and requires explicit decoration colors.
Synthetic tests cover disjoint spans, retained insets, truncation and zero-upload
caching. The pinned OFL Hebrew font adds 112,640 test/example bytes; no dependency
or default-build size increase. Explicit bidi controls remain unsupported.

## Text completeness checkpoint

Automatic decorations inherit the last styled paint in a continuous decoration;
explicit decoration colors override it. Inherited paints survive wrapping and fallback.
Text paint blends use the enclosing backdrop, including mixed fill stacks and strokes.
`cargo run --example text_completeness --all-features --locked` renders
[18 cases beside Figma](text-completeness-compare.png): supplementary math/music,
monochrome emoji clusters, mixed/gradient decorations, blended paints, dashed and
aligned strokes, miter limits and resolved variable-width/dynamic strokes. The 2×
images were visually reviewed (mean channel difference 0.32/255); this is not pixel
parity. Independent opaque cells are rendered separately to respect the existing
64-million intermediate-pixel limit. The fixture adds 3,122,328 bytes of pinned OFL
Noto Emoji/Music/Math font assets, used only by tests/examples; library dependencies
and default builds are unchanged. Brush-text geometry has synthetic exporter coverage;
the live fixture covers variable-width and dynamic strokes. Full plugin UI validation
and remaining responsive layout semantics remain separate roadmap tasks. Vertical/random OpenType features
and explicitly enabled kerning with nonzero tracking still report unsupported.

## Responsive plugin output

Selections containing auto layout now generate `selection_layout(size)` and
`draw_selection(canvas, size, ..) -> Result<(), figleaf::Error>`. Pass
`Some([width, height])` to resize the root or `None` for authored/hug root sizing.
Layout is solved before drawing, so invalid sizes leave the caller's canvas intact.
`node` names the boxes `selection_layout` returns after their layers.
The host still owns resize events, state and render passes; no scene runtime or
new dependencies are introduced.

Responsive export covers nested horizontal/vertical stacks, fixed/hug/fill,
min/max, padding, nonnegative gaps, start/center/end/space-between alignment,
hidden-child exclusion and absolute/plain children with resize constraints. Solved bounds
also drive paints and clips. Fixed-height text can wrap inside a solved width;
text-based hug/automatic-height measurement, grids and fixed-size rotations are supported below.
Groups follow Figma's rules: their children keep their constraints against the
containing frame and the group's bounds are the union of where they land
(`layout::group_bounds`), measured in the group's own orientation when it is
rotated or flipped. A group inside auto layout moves as one fixed item, its
layers rotating with it, so they must keep their size. Fill/hug groups and a
group selected as the root hard-error.
Vertical baseline alignment, negative gaps, scaled/skewed nodes,
patterns sourced inside the selection and resizing of
resolved path/stroke geometry give hard
export errors. Static exports retain their previous transform/geometry support.

`cargo run --example responsive_layout --all-features --locked` renders one
export at [280](responsive-layout-280-compare.png),
[480](responsive-layout-480-compare.png) and
[720](responsive-layout-720-compare.png) pixels wide. All 17 rectangles at
all three sizes match live Figma captures; the simple solid-color comparisons
were visually reviewed. This is fixture evidence, not universal layout parity
or live development-plugin UI validation. The example also checks zero uploads
on an unchanged canvas. The solver now redistributes competing fill min/max
bounds correctly and includes fill-child minima in counter-axis hug sizing.

### Width-dependent text measurement

Responsive selections with hug/auto-sized text additionally take the host's font
slots and `&mut dyn text::Backend`. Their generated size argument is
`[Option<f32>; 2]`: `[Some(320.), None]` supplies width while letting the panel hug
its measured height. Selections without measured text retain the previous
`Option<[f32; 2]>` signature. Generated `selection_layout` and drawing functions
return errors before appending paint if measurement fails.

`Text::measure` shares the renderer's plain/rich text source, paragraph layout,
shaping, fallback, automatic line heights and line limits. Paints/effects do not
inflate layout dimensions. The general solver callback retains no scene or font
state and adds no dependencies. Use the same source text/styles and backend for
measurement and rendering; unsupported fonts/limits are errors, not authored-height
fallbacks. Horizontal wrapped-stack export is supported.

`cargo run --example responsive_text --all-features --locked` compares one generated
hierarchy at [320](responsive-text-320-compare.png),
[480](responsive-text-480-compare.png) and
[640](responsive-text-640-compare.png) pixels wide. All ten node rectangles match
the live Figma captures; panel heights are 616, 496 and 424. The 2× comparisons were
visually reviewed, with normal glyph rasterization differences (mean channel
difference 2.04, 1.87 and 1.75/255). Synthetic tests cover measurement failures,
line limits and unchanged uploads. This does not claim pixel parity or live plugin UI
validation. Reopen the local development plugin after updating its bundled code.

### Stroke-inclusive responsive layout

`layout::Node::strokes_included_in_layout(true)` reserves a frame's visible
inside strokes in addition to its padding. Use `stroke_weight` or
`stroke_weights([top, right, bottom, left])` and `stroke_align`, matching the
painted frame. Center/outside strokes do not reserve space. Pass zero weights
when all stroke paints are hidden or absent; visible zero-opacity strokes count.
Auto-layout frames expand to at least their padding plus included inside borders,
even when the host size or explicit maximum is smaller. Fill children reserve
this space first, then share the remainder subject to their explicit min/max.
Multiple paints reserve the width once. Child strokes do not add margins, and
absolute children keep their authored offsets.

The plugin emits these settings automatically. Border space participates in
hug/fill sizing and width-dependent text measurement without new dependencies.
`cargo run --example responsive_strokes --all-features --locked` renders the
[reviewed comparison](responsive-strokes-240-compare.png). Ten rectangles
match live Figma at two widths; the simple solid-border rendering was checked at
240 pixels. Synthetic tests additionally cover measured text and absolute offsets.
This is bounded fixture evidence, not live development-plugin UI validation.

### Wrapped responsive layout

Horizontal wrapping exports `Node::wrap(row_gap)` and
`counter_axis_align_content(AlignContent::Auto | SpaceBetween)`. Each row solves
fixed/hug/fill widths and min/max independently. Wrapped height follows the rows,
including width-dependent text measurement and inside borders. Absolute and
hidden children do not participate in row breaking.

Automatic track placement follows counter-axis alignment. When every flow child
fills vertically, tracks start at their minimum heights and share spare height;
authored fill heights do not inflate tracks. Space-between distributes spare
height between rows (zero gap when overflowing); a single row follows alignment.
Negative row/column gaps still hard-error.

`cargo run --example responsive_wrap --all-features --locked` compares generated
Rust at [240](responsive-wrap-240-compare.png),
[360](responsive-wrap-360-compare.png) and
[480](responsive-wrap-480-compare.png) pixels wide. All 16 rectangles match
live Figma captures; all three solid-shape renders were visually reviewed and
unchanged canvases upload nothing. Nested measured text is covered synthetically;
this does not claim complete layout parity or live plugin UI validation.

### Responsive resize constraints

`Node::constraints(horizontal, vertical)` accepts `Constraint::{Min, Center,
Max, Stretch, Scale}`. Constraints apply to plain-frame children and absolute
children of auto layout, relative to the parent's authored size and full bounds
(padding and borders do not shift the reference). In-flow auto-layout children
continue to use sizing and alignment. Keep authored sizes/offsets unchanged
between solves; each solve starts from that reference, so resizing does not drift.

Stretch preserves the starting offset and changes size by the parent's delta;
scale changes offset and size proportionally. Size limits still apply. Measured
text uses the constrained width and retains center/end anchors after measurement.
Stretch/scale require fixed sizing on the affected axis. A zero authored parent
size cannot be scaled, and negative stretch spans (flipped geometry) return errors.
The plugin also rejects constraint-driven resizing of resolved paths/strokes,
counting a stretch/scale constraint as resizing only when the parent's own size
can change; inside a fixed-size frame the geometry keeps its authored size.

Plain selections with non-default descendant constraints now generate responsive
Rust even without auto layout. `cargo run --example responsive_constraints
--all-features --locked` checks all nine rectangles against Figma at
[240](responsive-constraints-240-compare.png),
[300](responsive-constraints-300-compare.png) and
[420](responsive-constraints-420-compare.png) pixels wide. All three renders
were visually reviewed; unchanged canvases upload nothing. Measured-text anchoring
and invalid sizes have synthetic tests. This is fixture evidence, not live plugin
UI validation or universal layout parity.

### Responsive baseline alignment

Horizontal rows use `layout::Align::Baseline` on the counter axis. Their hug
height includes both the largest distance above the first baseline and the
largest extent below it. Wrapped rows align each track separately. Containers
inherit the first text baseline in child order; boxes without text use the bottom
edge. Padding, inside borders and nested layout offsets remain part of the solve.

A host can supply `Node::first_baseline` directly, or mark text nodes with
`measure_baseline()` and use `Tree::solve_measured_with_baselines`. The callback
returns `layout::Measurement { size, first_baseline }` at the final solved width,
including for fixed-size text. `Text::measure_with_baseline` uses the same line
layout and fonts as rendering, rounds the line baseline to logical pixels for
alignment, and accepts an optional fixed height for vertical alignment/truncation.
Missing or non-finite baseline measurements return errors. The original
`solve_measured` size-only API remains unchanged.

The plugin emits these measurements for text participating in baseline alignment,
including text within nested containers. Fill-height dependencies, vertical
baseline stacks and baseline text with vertically stretching/scaling constraints
remain hard errors. The host still owns fonts and state; no dependency was added.

`cargo run --example responsive_baseline --all-features --locked` checks all 12
rectangles against live Figma at [240](responsive-baseline-240-compare.png) and
[400](responsive-baseline-400-compare.png) pixels wide. Both comparisons were
visually reviewed: positions match and small font-rasterization differences
remain. Tests cover native font metrics, empty/blank first lines, nested baselines,
failed measurement and unchanged-canvas caching. This is fixture evidence, not
live development-plugin UI validation or universal text parity.

### Vertical wrapped responsive layout

`Node::column().wrap(column_gap)` flows down, then starts a new column.
Fixed/hug/fill sizes, min/max, inside borders, absolute children, automatic
stretching and space-between track distribution use the same settings as rows.
Vertical wrapping introduces height-to-width dependencies: the solver repeats
width placement, text measurement and height placement until both track membership
and boxes settle. It retains no layout state between calls and adds no dependency.
Non-converging dependencies or those requiring more than 64 passes return an error
before generated drawing appends any paint. Measurement callbacks can be called
more than once and must return consistent metrics for the same width.

The plugin and snapshot CLI share the exporter and accept vertical wrapping.
`cargo run --example responsive_vertical_wrap --all-features --locked` compares
16 rectangles at heights [240](responsive-vertical-wrap-240-compare.png),
[360](responsive-vertical-wrap-360-compare.png) and
[480](responsive-vertical-wrap-480-compare.png) with live Figma captures. All three
renders were visually reviewed; unchanged canvases upload nothing. Nested hug
propagation, width-dependent text and a deliberately oscillating layout are
synthetic tests, not whole-panel or live plugin UI validation.

### Implicit frame minima

Padding and visible included inside borders set a per-axis minimum for auto-layout
frames. Fixed, hug, fill, wrapping and measured layout use this same minimum;
center/outside strokes do not contribute. Overflowing children remain governed by
frame clipping. Responsive frame inside borders paint after children so overflow
does not cover the border.

`cargo run --example responsive_border_min --all-features --locked` compares
[160×80](responsive-border-min-160-compare.png), [70×50](responsive-border-min-70-compare.png)
and [requested 2×3](responsive-border-min-2-compare.png) layouts to Figma. The last
expands to 20×20. All nine captured rectangles and three renders match this fixture;
unchanged canvases upload nothing. Synthetic tests cover explicit maximum conflicts,
fill redistribution and wrapped minimum sizes. This is bounded fixture evidence.

### Grids and rotated layout children

```rust
use figleaf::layout::{Node, Tree, GridTrack, Sizing, Align};
let mut tree = Tree::new(Node::grid(
    vec![GridTrack::Fixed(80.), GridTrack::Flex(1.), GridTrack::Flex(2.)],
    vec![GridTrack::Hug, GridTrack::Flex(1.)],
).size([360., 220.]).padding(16.).grid_gaps(12., 14.));
let child = tree.add(tree.root(), Node::fixed([60., 28.])
    .rotation(30.).grid_cell(0, 0, 1, 1));
let solved = tree.solve([480., 260.])?;
let local_box = figleaf::Rect::new(0., 0., solved[child].w, solved[child].h);
let transform = solved.transform(child);
# Ok::<(), figleaf::Error>(())
```

Tracks are columns then rows; gaps follow the same order. Fractional tracks
share remaining inner space by weight; fixed tracks keep their pixel size even
if the grid overflows. Hug tracks include non-fill content and fill minima.
Spanning content distributes any deficit equally among its hug tracks.
`grid_cell(column, row, column_span, row_span)` uses zero-based anchors and
positive spans. `grid_align(horizontal, vertical)` accepts Min, Center or Max;
Figma AUTO means Min. Fill respects min/max within its cell. Empty hug tracks
are zero. A hug axis cannot contain fractional tracks, and spans combining hug
and fractional tracks fail rather than approximate the interaction.

`rotation(degrees)` uses Figma's positive counter-clockwise convention. Rotated
nodes require fixed local dimensions and min constraints, without baseline
coupling. Stacks, wrapping and grids reserve their axis-aligned envelope;
children inside a rotated frame still solve in its local dimensions. Absolute
positions name the local origin. `Solved[id]` gives the root-relative local origin
and local dimensions; `Solved::transform(id)` also includes ancestor rotations.
Apply that transform to a shape at `(0, 0)` rather than treating its rectangle
as an axis-aligned world box. `flip_vertical()` is Figma's Flip vertical,
applied before the rotation (Flip horizontal exports as `rotation(180.)` plus a
vertical flip); it follows the rotation rules. Scaled/skewed responsive nodes
remain unsupported.

`cargo run --example responsive_grid --all-features --locked` renders a shared
plugin export at [280×180](responsive-grid-280-compare.png),
[360×220](responsive-grid-360-compare.png) and [480×260](responsive-grid-480-compare.png).
All nine local origins/sizes agree with Figma within 0.005 pixels (Figma absolute
transforms lose precision far from the page origin). All three images were
visually inspected; mean channel differences are 0.18, 0.16 and 0.15/255.
Repeated preparation uploads nothing. Grid text measurement and malformed inputs
have synthetic tests; the visual fixture covers nested fill, unequal fractions,
spans, limited fill alignment, rotation and stroke-inclusive padding.
