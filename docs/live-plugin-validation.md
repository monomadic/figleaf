# Live plugin validation — 2026-11-22

The owner ran the development plugin on Abner's **Switch / Off** and supplied
its generated Rust. The shared snapshot/CLI exporter reproduced that control.
The agent captured the adjacent panels through Figma MCP, compiled their Rust,
rendered them with CoreText/Metal and reviewed them beside Figma screenshots.
The owner subsequently supplied live-plugin output for **Processor settings**;
its root comment identifies `594:6053` and its layout contains all 51 nodes.
This confirms Desktop generation for that panel. The owner also supplied the
55-node rail export; after rustfmt, it exactly matches the compiled/rendered
CLI output. The owner reproduced the Processor info rejection in Desktop.
Pasted output does not establish Copy-button behavior or selection/page
invalidation, which still require explicit observation.

| Selection | Nodes | Result |
| --- | ---: | --- |
| [Switch / Off](https://www.figma.com/design/oDvZ81OLuzewiI2oLcqeVU?node-id=594-6059) | 3 | Compiles and renders; [comparison](live-switch-compare.png). |
| [Processor settings](https://www.figma.com/design/oDvZ81OLuzewiI2oLcqeVU?node-id=594-6053) | 51 | Compiles and renders; [comparison](live-settings-compare.png). |
| [Processors rail](https://www.figma.com/design/oDvZ81OLuzewiI2oLcqeVU?node-id=594-5925) | 55 | Compiles and renders; [comparison](live-rail-compare.png). |
| [Processor info](https://www.figma.com/design/oDvZ81OLuzewiI2oLcqeVU?node-id=594-6111) | — | Refuses all output: Description (`596:5935`) contains two U+2028 line separators, currently unsupported. |

Comparisons place Figma left and figleaf right, at 2× viewing zoom. Layout and
appearance look consistent; text rasterization differs. This is not a
pixel-identical claim. Settings has an authored width of 290 but Figma render
bounds of 289: the example keeps the authored layout and trims the transparent
right edge to those bounds. Black is the comparison backdrop.

All three successful renders report no `Renderer::problems`. Preparing each
unchanged canvas again reports `changed: false`, zero uploaded bytes and zero
created textures. The example supplies JetBrains Mono Regular and host-provided
variable SF Pro Regular/Bold; SF Pro is not bundled.

## Reproduce

Snapshots are `plugin/live-{switch,settings,rail,info}-snapshot.json`; the three
successful exports are `examples/generated/live_*.rs`. For example:

```sh
node plugin/cli.js export plugin/live-settings-snapshot.json
cargo run --example live_validation --features wgpu,text-coretext --locked -- /path/to/SF-Pro.ttf
```

The example writes renders and comparisons to `out/live-*.png`. It needs a
working Metal adapter; the restricted sandbox exposed none, while execution
outside the sandbox succeeded. Snapshot hash mismatches during multi-part
capture were rejected rather than joined; the saved snapshots passed the join
checks. The initial Switchblade Filters capture did not produce a stable joined
snapshot and is not counted as validation.

## Fix and remaining checks

Code review found that Generate after an error left old diagnostics visible
during the next request. The UI now clears those diagnostics and its error
styling immediately; a synthetic UI regression test covers this transition.
Reload the development plugin to use the rebuilt bundle. This fix has not yet
been observed in the live Desktop plugin.

The live Processor info rejection originally listed the same invalid source
again as a case-transformation failure. The exporter now names the unsupported
code point (`U+2028`) and skips duplicate transformed-text validation when the
source already fails. CLI replay of the saved panel reports one layer-specific
error and no Rust; synthetic regression coverage includes repeated separators
and oversized source text.

Copying, selection/page changes, edits during generation,
multiple variable modes, image decoding/failures, patterns, masks, compositing
and blur still need live UI evidence. The U+2028 description remains a known
compatibility gap; no text was rewritten or silently omitted. Task 3 stays open.
