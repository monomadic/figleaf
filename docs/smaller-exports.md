# Smaller Figleaf exports

Abner’s one-window controls now use [compact exports and host icons](../plugin/README.md#compact-exports). Regenerating the 65 controls reduced Rust source by **34.3%**. Rebuilding the 63 controls in the layout test took **49.7% less time**. Cache hits took about the same time. Variant sharing remains deferred.

## Implemented measurements

Abner `97ff979` before and `734e082` after, Figleaf based on `2d05689` with the changes in this revision. Apple Silicon macOS, rustc 1.98.1. The source column counts only `src/app/controls.rs`. Both versions use the same 83,401-byte compressed Figma snapshots.

| Build | Generated lines | Source bytes | Without full-line comments | Stripped executable bytes | Mach-O __text bytes |
|---|---:|---:|---:|---:|---:|
| Original | 5,282 | 383,530 | 339,937 | 30,458,312 | 17,591,016 |
| Shared fonts only | 5,282 | 383,530 | 339,937 | 29,913,440 | 17,587,356 |
| Shared fonts and compact controls | 3,894 | 251,950 | 211,445 | 29,830,656 | 17,529,960 |

The linked reduction was **627,656 bytes (2.06%)**. The fonts-only build saved 544,872 bytes. The control changes saved a further **82,784 bytes** with the same font storage. Binary alignment and compiler decisions affect those differences. Searching for each full font payload confirmed that the original contained two copies each of JetBrains Mono Medium and Regular, versus one each in both updated builds. The duplicate payload alone was 540,540 bytes. The instruction section is only one part of the executable.

The original and repeat baseline were built in the same disposable Abner directory during the initial investigation. Both had the same file size and instruction section size. I used that directory again for the implemented and fonts-only builds, with the original Cargo release profile and sibling Figleaf dependency. Source archives had no Git metadata. The fonts-only build used the updated library with the original generated controls and adapter. Measurements used the following commands for each build.

```sh
cargo build --offline --locked --release --bin abner
strip -o abner.stripped target/release/abner
wc -lc src/app/controls.rs
wc -c abner.stripped
size -m abner.stripped
```

Regenerating with `python3 scripts/one-window-controls.py` produced identical output on repeat, SHA-256 `8ee812e6b2a334962bb308658fb1459bb0c168bd60d206bce95673503efe035d`. All 65 item tables and 65 opacity tables matched the original.

### Layout time and equivalence

A separate optimized harness compiled both adapters and generated modules into the same process. It used Abner’s CoreText backend and the 63 cases from `every_exported_control_solves_at_its_size_in_figma`. Solved rectangles, complete Figleaf canvases, item mappings and opacity vectors compared equal case by case. This checks drawing commands, not rendered pixels or all possible labels and sizes.

| Time per 63-control batch | Original median (range) | Updated median (range) |
|---|---:|---:|
| Rebuild parts | 49.388 ms (48.383–50.202) | 24.829 ms (24.367–25.082) |
| Reuse cached parts | 6.309 µs (6.225–6.427) | 6.261 µs (6.091–6.398) |

For each mode, alternate which adapter runs first, discard one warm-up pair, then take the median of 21 paired batch averages. Each rebuild sample clears the parts cache before each of 50 batches. Each reuse sample runs 2,000 batches without clearing. Keep font caches warm and consume the resulting parts through Rust’s black_box. Ranges are the minimum and maximum sample averages. Other tests ran during part of the experiment. These numbers measure control construction and lookup only. No claim about frame rate, launch time or compile time follows from them.

## What changed

- **One solve.** Compact responsive exports have `draw_with_layout`, which returns the rectangles just used for drawing. Abner stores these for hit testing. Standalone compact exports also keep a `draw_selection` wrapper. The existing default and `--inputs` modes stay compatible.
- **Defaults and borders.** The generator omits setters that reproduce constructor defaults. A stack starts at Hug, but calling `size` makes both axes Fixed. The exporter only skips Fixed after that step. `Canvas::frame_background` draws the background and shadows once and returns the inside border for painting after the children.
- **Fonts.** Abner’s text atlas and CoreText backend share two static byte slices.
- **Host icons.** `--host-icons` implies inputs. A required borrowed canvas replaces each eligible icon, including inside clips. Text-only input structs retain their defaults. Keep ordinary `--inputs` when the host needs the design’s fallback.
- **Mapping and imports.** `--json --module-body` separates common imports from the child module. Abner imports once, uses the exporter’s paint order instead of parsing Rust, and indexes original opacity by returned node ID. It removes layer opacity before export to apply control fades once. The JSON opacity values describe the snapshot actually passed to Figleaf.

A layer entry contributes one top-level item. Frame backgrounds and borders can share a node. A mask or composite contributes one group. Icon slots contribute the number of items in the supplied canvas, so Abner keeps an unpainted shape in each blank slot. Synthetic tests exercise zero, one and several items, late text, fallback equivalence and clipping.

## Deferred work

Variant sharing is excluded from the implemented figures. In an earlier experiment a shared Rust function for stage, stage_on and stage_failed saved 16,175 source bytes and 16,640 linked bytes over a host-icons prototype. That saving is specific to the prototype. Hover adds grip and remove icons, off omits the icon and landing adds a key label. No automatic family matcher, style interpreter or comment stripping was added.

## Historical source and object experiment

The sections below preserve the original experiment for comparison. They use an older prototype that dropped all input defaults. Its object files retain public functions and cannot predict linked savings. The production implementation retains text-only defaults.

Abner `97ff979`, figleaf `6a93d4e`, Apple Silicon macOS, rustc 1.98.1. The 65 components were regenerated from Abner's 83,401-byte compressed snapshot bundle in a temporary copy. The output matched the committed `src/app/controls.rs` byte for byte (SHA-256 `b1f40a790d145ff353fd4f744a76dd296d430979b79a269196aed01381fa786e`). This covers the controls alone, not Abner's handwritten adapter.

| Generated Rust | Lines | Bytes | Saved | Bytes without full-line comments | Object `__TEXT` | Object `__DATA` |
|---|---:|---:|---:|---:|---:|---:|
| Original | 5,282 | 383,530 | — | 339,937 | 613,864 | 7,296 |
| Variant macros | 4,721 | 342,196 | 10.8% | 305,348 | 613,866 | 5,952 |
| Required inputs | 4,092 | 305,699 | 20.3% | 264,662 | 550,526 | 7,296 |
| Both | 3,648 | 272,005 | 29.1% | 237,506 | 550,520 | 5,952 |

"Required inputs" removes two things. Counted separately on the same file:

| Removed | Count | Bytes |
|---|---:|---:|
| Icon fallback branches (the design's artwork, drawn when the app passes `None`) | 36 | 70,818 |
| `impl Default for Inputs` (the design's words, and `None` for each icon) | 56 | 6,725 |
| `Option<&Canvas>` becoming `&Canvas` | 36 | 288 |
| Total | | 77,831 |

So 91% of the saving is icon artwork. The defaults are small and cost nothing worth removing. The object-text saving (63,338 bytes, 10%) was measured for the two together, not for each.

For scale: full-line comments, mostly Figma layer paths, are 43,593 bytes of the original. That is more than variant sharing saves.

The experiment looked at 14 named families and grouped modules whose Rust matched once comments were removed and literals replaced by slots.

| Scope | Compatible members |
|---|---|
| Layout and paint | clip / clip_on, caption / caption_on, flag / flag_on, stage / stage_on / stage_failed |
| Layout only | key / key_off, tab_on / tab, panel_on / panel, row / row_on, sound / sound_on |

That is 19 of 65 modules in nine groups. The other 46 stayed independent. The stage family shows why: hover adds grip and remove icons, off omits the icon, landing adds a key label, and forcing all six through one tree would complicate sizing and hit testing.

## Reproducing the source experiment

A record of how the tables were made, tied to the two commits named under Measurements; it will not run against later exporter output. Run this benchmark-only Python script from the Abner checkout above. It writes to a fresh temporary directory. Its regular expressions depend on this exact exporter output. They are unsuitable for a general Rust generator. `prod` makes the required-input version; the split table counts its three substitutions one at a time. The macro prototype drops internal comments and leaves some outer documentation comments on macro calls, which rustc warns about. A real emitter should attach those comments inside the expansion.

```python
import re,pathlib,collections
s=pathlib.Path('src/app/controls.rs').read_text()
mods=dict(re.findall(r'(?ms)^pub mod (\w+) \{\n(.*?)^\}\n(?=\n/// Figma|\Z)',s))
print(len(mods))
families='file button key segment tab panel row clip sound caption flag stage found primary'.split()
def clean(t):return re.sub(r'(?m)^ *//.*\n','',t)
pat=r'"(?:[^"\\]|\\.)*"|(?<![\w.])\d+(?:\.\d+)?(?:f32)?\b'
def group(kind):
 g=collections.defaultdict(list)
 for n,t in mods.items():
  f=n.split('_')[0]
  if f not in families:continue
  b=clean(t)
  if kind=='layout':b=b[b.index('pub fn selection_layout'):b.index('pub fn draw_selection')]
  g[f,re.sub(pat,'@',b)].append(n)
 return [v for v in g.values() if len(v)>1]
for k in ['all','layout']:print(k,group(k))
import tempfile
D=pathlib.Path(tempfile.mkdtemp())
print(D)
def report(name,t):
 print(name,len(t.encode()),t.count('\n'),len(clean(t).encode()))
 (D/(name+'.rs')).write_text(t)
def span(n):return 'pub mod '+n+' {\n'+mods[n]+'}\n'
def combine(src):
 used=set()
 for k in ['all','layout']:
  for g in group(k):
   g=[n for n in g if n not in used]
   if len(g)<2:continue
   used.update(g)
   def part(n):
    x=span(n)
    return x[x.index('pub fn selection_layout'):x.index('pub fn draw_selection')] if k=='layout' else x
   vals=[re.findall(pat,clean(part(n))) for n in g]
   changes=[i for i,col in enumerate(zip(*vals)) if len(set(col))>1]
   it=iter(range(len(vals[0])))
   def rep(m):
    i=next(it)
    return '$v'+str(i) if i in changes else m[0]
   body=re.sub(pat,rep,clean(part(g[0])))
   args=['$v%d:literal'%i for i in changes]
   if k=='all':
    body=body.replace('pub mod '+g[0]+' {','pub mod $name {',1)
    args.insert(0,'$name:ident')
   macro='emit_'+g[0]
   pre='macro_rules! '+macro+' { ('+', '.join(args)+') => {\n'+body+'}; }\n'
   for n,v in zip(g,vals):
    a=([n] if k=='all' else [])+[v[i] for i in changes]
    call=macro+'!('+', '.join(a)+');\n'
    orig=span(n)
    new=orig.replace(part(n),call)
    src=src.replace(orig,new)
   src=src.replace('#![allow(clippy::all)]\n', '#![allow(clippy::all)]\n'+pre,1)
 return src
def prod(t):
 t=re.sub(r"(?ms)^impl Default for Inputs<'_> \{.*?^\}\n",'',t)
 t=re.sub(r'(?ms)^    if let Some\(icon\) = inputs\.(\w+) \{\n(.*?)^    \} else \{.*?^    \}\n',lambda m:m[2].replace('icon.clone()', 'inputs.'+m[1]+'.clone()'),t)
 t=t.replace("Option<&'a Canvas>","&'a Canvas")
 return t
report('base',s)
report('shared',combine(s))
report('production',prod(s))
report('both',prod(combine(s)))
```

After building Abner, use its matching Figleaf dependency and set D to the printed directory. The following commands use the same optimization settings as the table.

```sh
for f in base shared production both; do
  rustc --edition 2024 --crate-name controls --crate-type lib --emit obj \
    -C opt-level=3 -C codegen-units=1 -A unused_doc_comments \
    -L dependency=target/debug/deps --extern figleaf="$FIGLEAF_RLIB" \
    "$D/$f.rs" -o "$D/$f.o"
done
size "$D"/*.o
```

For the structural check, replace the object and optimization flags with `--emit mir`, write separate .mir files, normalize source file paths and line/column spans, then diff each pair.

## One-window follow-up with 102 controls

**Keep compact generation.** Abner c829f92 and Figleaf ee84a0a reproduced the committed module twice from the 156,305-byte archive with host fonts, host icons, compact JSON and module bodies. The archive SHA-256 was `dfcfd3f056f607b27d5297b90a9412d0f33569e9a6dddbc0e9f76f9b41f70734`.

An isolated 42-line opt-in experiment grouped responsive module bodies with identical input types, fonts, layout, node indices, item order, opacity tables and drawing instructions after factoring out four-float paint literals. Wrappers retained local input types and forwarded varying arrays. Seven controls qualified across three families (stage/on/failed, chapter/on and step_missed/file). The remaining 95 stayed independent, including stage_hover with extra slots.

| All 102 controls | Compact | Shared |
|---|---:|---:|
| Rust bytes including wrappers | 501,436 | 482,102 |
| Rust lines | 7,209 | 7,024 |
| Stripped harness bytes | 1,233,040 | 1,216,504 |
| Fresh harness compilation, seconds | 5.263 | 5.030 |
| Median construction per batch, ms | 54.256 | 54.494 |

Apple Silicon, rustc 1.98.1, edition 2024, opt-level 3, same prebuilt release dependencies, one clean compilation per mode and strip on copies. Construction used CoreText with JetBrains Mono Regular, a common example label, blank icon slots, width 620 for responsive controls and default fixed sizes. Discard one warm-up, then take the median of 301 batches with black_box. These figures describe the harness alone. A single build pair cannot establish a speedup.

All module headers and node index tables matched. The seven candidates plus stage_hover matched solved rectangles, canvas item sequences, opacity and offscreen RGBA pixels with empty and filled icons. Tested 244, 320 and 380 points for stages and chapters, 410, 486 and 546 for steps, plus 492, 540 and 620 for all eight. Both versions rejected a long message at 160 on step_missed. Abner already reserves 410 for narrow message rows.

The prototype depends on the exact spelling of emitted Rust. Shipping it would require a structural matcher in the exporter, stable per-variant mappings and permanent fallback and pixel tests. A 3.86% source reduction and 1.34% smaller isolated executable with no observed construction benefit do not justify that cost. The experiment adds no production option.
