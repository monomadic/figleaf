# Smaller figleaf exports

**Proposal, not yet a task.** Let an export leave out the design's own icon artwork when the app supplies every icon. On Abner's one-window controls that artwork is 70,818 of 383,530 bytes of generated Rust (18%), and removing it is the only change measured here that shrinks compiled output. Sharing code between variants of a component shortens the source by 11% and leaves the compiled output unchanged; it is not recommended.

This document measures length only. Nothing here measures how easy the output is to read, compile time, or the size of a linked app.

## Measurements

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

### What the numbers do not show

- **Linked size.** The objects keep every public function, which a linked app might discard. One stripped release build of Abner with and without the fallbacks is the number that would justify this work, and it has not been made.
- **Compile time, frame time, allocations, pixels.** Not measured.
- **Shared functions.** The variant prototype used macros, which expand to the same functions: the MIR matched after normalizing file locations (original against macros, required against both). It says nothing about real shared functions taking a style record, which could compile smaller or slower.
- **A safe variant saving.** The prototype put every differing string and number in a slot. Array lengths and indices carry meaning, so a generator that only shares typed differences (colors, opacity, strokes, radii) would save less than the 41,334 bytes above.
- **Integration.** The required-input prototype changes what the caller passes and was not built into Abner.

## Proposal: leave out icon artwork the app replaces

Today `export --inputs` makes every text and every icon an input ([exporter.js](../plugin/exporter.js), `addInput` and the `artworkFrom` branch). Each icon is `Option<&Canvas>`, and `None` draws the design's artwork from a fallback branch inside `draw_selection`. A host that always passes its own icons carries that artwork for nothing.

Add one flag to [cli.js](../plugin/cli.js), offered the same way in the plugin. `--host-icons` is suggested, beside `--host-fonts`. With it:

- Each icon input is `&Canvas`, and the fallback branch is not emitted.
- A module with icon inputs has no `Default`, since there is no artwork to default to. A module with only text inputs keeps it.
- Everything else is unchanged: text inputs, text measurement, icon bounds, transforms, clipping, fonts, layer order and named boxes.
- `export` and `export --inputs` without the flag emit exactly what they emit now.

A host that wants Figma's artwork for one icon exports that icon as its own piece and passes the canvas in. That keeps the choice per icon without a rule in the exporter for which layers are replaceable. It has not been tried on Abner.

### An alternative

Emit each icon's artwork as its own public function and make the input required. A host that never calls the function loses it at link time; one that wants it calls it. This needs no flag and helps the binary, but the source stays as long as it is, and it changes what `--inputs` emits today. The flag is preferred because it shortens the source too. The linked build above would settle how much either one saves in the binary.

### Before changing what is emitted

Abner's `scripts/one-window-controls.py` reads the emitted drawing statements to build its `ITEMS` table. Any change to statement shapes breaks it. The exporter should return which node became which item, and each item's opacity, so the host stops reading generated Rust. This is worth doing whatever happens to the flag.

That mapping has to say what an icon slot is, because a slot's item count belongs to the host. `Canvas::append_at` adds every item on the canvas it is given: none for an empty canvas, one for a single shape, many for artwork. A flat table of item indices is right only when each icon canvas holds exactly one item. Abner's `ITEMS` is built on that assumption ("given every icon"), which is why its `art` helper passes an unpainted rectangle for an empty slot and not an empty canvas. An empty canvas would shift every later index by one, silently.

So the mapping should be a list in paint order with two kinds of entry:

- a drawn layer: its node, always one item;
- an icon slot: its node and its input's name, as many items as the canvas passed for it.

A host then either keeps every icon canvas to one item and reads the list as a flat table, as Abner does, or adds up `items().len()` of the canvases it passes to find where later entries start. The generated documentation for an icon input should say that a blank icon is one unpainted shape for a host that uses the mapping, and may be an empty canvas otherwise. An icon inside a clipping frame goes through a canvas of its own first and counts the same.

Abner's script also stops on two shapes it cannot name: a mask, and a group drawn beside other items. The mapping should cover them or name them as not covered, not leave them out.

### Checking it

- Exporter tests for an icon input, an icon inside a clip, a module with text inputs only, and unchanged output without the flag. These are synthetic.
- One equivalence test: draw with the old fallback artwork passed in as the icon and compare with the current export's output for `None`.
- Regenerate Abner's controls and look at them in the app, including a blank icon and a label set late.
- A mapping test with icon canvases of no items, one item and several, checking that the entries after each slot still name the right nodes.
- The linked build, before and after.

### Host work, not part of this change

Abner's `parts.rs` macros would pass references instead of wrapping canvases in `Some`, and its script would use the returned mapping. Both need a separate instruction.

## Not recommended: sharing code between variants

The experiment looked at 14 named families and grouped modules whose Rust matched once comments were removed and literals replaced by slots.

| Scope | Compatible members |
|---|---|
| Layout and paint | clip / clip_on, caption / caption_on, flag / flag_on, stage / stage_on / stage_failed |
| Layout only | key / key_off, tab_on / tab, panel_on / panel, row / row_on, sound / sound_on |

That is 19 of 65 modules in nine groups. The other 46 stayed independent. The stage family shows why: hover adds grip and remove icons, off omits the icon, landing adds a key label, and forcing all six through one tree would complicate sizing and hit testing.

Doing this properly means a batch entry point that sees sibling snapshots, capturing layout and paint as data before printing Rust, comparing them structurally, and emitting a family enum with a shared function. That is a large addition to a small exporter, for a tenth of the source on a third of one host's modules and no measured compiled gain. Shared functions also make each module harder to read alone and to paste into a host.

Reopen it if a prototype with real shared functions, on the three matching stage states, shows a smaller linked binary or a faster build.

## Separate ideas

Neither is included in the numbers above.

- **Return the solved boxes from drawing.** Abner's `parts.rs` calls layout for hit boxes after drawing has already solved it. A drawing entry point that returns the boxes would save the second solve. This is about run time, not code size, and could be its own task.
- **A flag to leave out layer-path comments.** It would cut 11% of the source for almost no work. The comments are how a reader finds the Figma layer, so this only suits output nobody reads.
- **Common imports in a batch.** A host that concatenates many exports repeats the same `use` line in each module. Small, and not measured.

Style tables read by shared drawing helpers were also considered. They lead towards a scene interpreter, which figleaf does not do.

## Next steps

1. Build Abner linked and stripped, with and without the fallback branches, using the prototype output.
2. Have the exporter return the node-to-item mapping.
3. If step 1 shows a saving worth having, add the flag with the tests above and put it in TASKS.md.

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
