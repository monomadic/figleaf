const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { exportHierarchy } = require('./exporter');
const solid = { type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1, blendMode: 'NORMAL' };
function node(props = {}) {
  return { id: '1:1', name: 'Rectangle', type: 'RECTANGLE', visible: true, opacity: 1, blendMode: 'NORMAL', relativeTransform: [[1,0,0],[0,1,0]], width: 100, height: 40, fills: [solid], strokes: [], effects: [], cornerSmoothing: 0, topLeftRadius: 0, topRightRadius: 0, bottomLeftRadius: 0, bottomRightRadius: 0, strokeTopWeight: 0, strokeRightWeight: 0, strokeBottomWeight: 0, strokeLeftWeight: 0, strokeAlign: 'INSIDE', strokeJoin: 'MITER', strokeCap:'NONE', strokeMiterLimit:4, ...props };
}
function text(props = {}) {
  return node({ type:'TEXT', name:'Label', characters:'Hello "Rust" \\ world', fontName:{family:'Inter',style:'Regular'}, fontSize:12, lineHeight:{unit:'PIXELS',value:16}, letterSpacing:{unit:'PIXELS',value:0}, textCase:'ORIGINAL', textDecoration:'NONE', textAlignHorizontal:'LEFT', textAlignVertical:'CENTER', ...props });
}
function fixture() {
  return node({ type:'FRAME', name:'Frame', relativeTransform:[[1,0,500],[0,1,200]], clipsContent:true, fills:[], strokes:[solid], strokeBottomWeight:1, children:[
    node({name:'Pill', relativeTransform:[[-1,0.25,33],[0,1.5,4]], width:30, height:20, topLeftRadius:8,topRightRadius:8,bottomLeftRadius:8,bottomRightRadius:8, fills:[solid,{type:'GRADIENT_LINEAR', opacity:0.5, gradientTransform:[[1,0,0],[0,1,0]], gradientStops:[{position:0,color:{r:0,g:0,b:1,a:1}},{position:1,color:{r:0,g:1,b:0,a:0}}]}], effects:[{type:'DROP_SHADOW',color:{r:0,g:0,b:0,a:0.2},offset:{x:0,y:2},radius:4,spread:0}]}),
    text({relativeTransform:[[1,0,35],[0,1,4]],width:60,height:20}),
    node({type:'VECTOR',name:'Curved path',fillGeometry:[{windingRule:'EVENODD',data:'M0 0 Q5 -5 10 0 C15 5 15 15 10 20 L0 20 Z M2 4 L8 4 L8 10 L2 10 Z'}],vectorPaths:[{windingRule:'NONE',data:'M10 20 L15 25 L20 20'}]}),
    node({name:'Dot',type:'ELLIPSE',width:8,height:8,relativeTransform:[[1,0,90],[0,1,30]]}),
    node({type:'LINE',name:'Line',width:10,height:0,fills:[],strokes:[solid],strokeWeight:2,strokeCap:'ROUND',relativeTransform:[[0,-1,15],[1,0,15]]}),
  ] });
}
test('deterministic complete hierarchy and Rust compilation', () => {
  const result = exportHierarchy([fixture()]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.code, exportHierarchy([fixture()]).code);
  assert.match(result.code, /strokes\(\[0.0, 0.0, 1.0, 0.0\]/);
  assert.match(result.code, /Rect::new\(0.0, 0.0, 30.0, 20.0\)/);
  assert.match(result.code, /fonts\[0\]: Inter \/ Regular/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'figleaf-plugin-test-'));
  try {
    const root = path.resolve(__dirname, '..');
    execFileSync('rustc', ['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.join(root,'src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'generated.rs'), result.code + '\nfn main() { let mut c = Canvas::new(); draw_selection(&mut c, [0]); assert_eq!(c.items().len(), 6); for item in c.items() { if let figleaf::paint::Item::Shape(s) = item { assert_eq!(s.problem(), None); } } }');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'generated.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'generated')]);
    execFileSync(path.join(tmp,'generated'));
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
});
test('all-or-nothing errors include every layer', () => {
  const result = exportHierarchy([node({type:'FRAME',children:[node({name:'Icon',type:'VECTOR'}),text({name:'Title',fontSize:Symbol('mixed')}),node({name:'Blur',effects:[{type:'LAYER_BLUR'}]})]})]);
  assert.equal(result.code,null);
  for (const name of ['Icon','Title','Blur']) assert.ok(result.errors.some(e => e.path.endsWith(name)));
});
test('unsupported features never produce partial Rust', () => {
  const cases = [
    node({opacity:-0.5}), node({isMask:true}), node({cornerSmoothing:0.6}), node({blendMode:'UNKNOWN'}),
    node({fills:[{type:'IMAGE'}]}), node({fills:[{...solid,blendMode:'UNKNOWN'}]}),
    node({relativeTransform:[[0,0,0],[1,0,0]]}),
    node({strokes:Array(33).fill(solid)}), node({strokes:[solid],dashPattern:[-1,2]}),
    node({strokes:[solid],strokeJoin:'BEVEL'}),
    node({fills:[{type:'GRADIENT_UNKNOWN'}]}),
    node({fills:[{type:'GRADIENT_LINEAR',gradientTransform:[[1,0,0],[0,1,0]],gradientStops:Array(65).fill({position:0,color:{r:0,g:0,b:0,a:1}})}]}),
    node({type:'ELLIPSE',arcData:{startingAngle:0,endingAngle:1,innerRadius:2}}),
    text({lineHeight:{unit:'UNKNOWN'}}),text({textDecoration:'UNKNOWN'}),text({characters:'\ud800'}),
    text({getStyledTextSegments:() => [{},{ }]}),text({paragraphSpacing:-4}),text({textTruncation:'UNKNOWN'}),
    text({getStyledTextSegments:() => [{openTypeFeatures:{liga:0}}]}),
    text({fills:Array(33).fill(solid)}),text({characters:'a'.repeat(513)}), text({fontSize:129}),
  ];
  for (const n of cases) { const r = exportHierarchy([n]); assert.equal(r.code,null,JSON.stringify(n)); assert.ok(r.errors.length); }
});
test('ancestor clips are retained for shapes and text', () => {
  const r = exportHierarchy([node({type:'FRAME',clipsContent:true,width:50,height:50,children:[node({type:'FRAME',width:50,height:50,relativeTransform:[[1,0,20],[0,1,20]],clipsContent:true,children:[node()]})]})]);
  assert.deepEqual(r.errors,[]); assert.equal((r.code.match(/intersect_clip\(/g)||[]).length,3);
  const round = node({type:'FRAME',clipsContent:true,topLeftRadius:8,topRightRadius:8,bottomLeftRadius:8,bottomRightRadius:8,children:[text()]});
  assert.deepEqual(exportHierarchy([round]).errors,[]);
  round.children=[node({...round,children:[node()],relativeTransform:[[1,0,20],[0,1,20]]})];
  assert.deepEqual(exportHierarchy([round]).errors,[]);
});
test('selection validation, hidden subtrees, and hostile names', () => {
  assert.equal(exportHierarchy([]).code,null); assert.equal(exportHierarchy([node(),node()]).code,null);
  const r = exportHierarchy([node({name:'x\n}\npanic!(); //', children:[node({visible:false,type:'VECTOR',children:[node({type:'IMAGE'})]})]})]);
  assert.deepEqual(r.errors,[]); assert.match(r.code,/\/\/ x } panic!\(\); \/\//);
});
test('plugin lifecycle is read-only, page-local, and invalidates results', async () => {
  const events = {}, messages = [], pageEvents = {};
  const page = {selection:[fixture()],on:(key,fn)=>pageEvents[key]=fn,off:()=>{}};
  const figma = {root:{documentColorProfile:'SRGB'},currentPage:page,showUI:()=>{},on:(key,fn)=>events[key]=fn,ui:{postMessage:m=>messages.push(m)}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'dist/code.js'),'utf8'),{figma});
  assert.equal(messages.at(-1).type,'invalidated');
  await figma.ui.onmessage({type:'generate'}); assert.equal(messages.at(-1).errors.length,0);
  pageEvents.nodechange(); assert.equal(messages.at(-1).type,'invalidated');
  page.selection=[]; events.selectionchange(); await figma.ui.onmessage({type:'generate'}); assert.equal(messages.at(-1).code,null);
  assert.equal(events.documentchange,undefined);
});
test('unchecked variable bindings cannot bypass resolution', () => {
  for (const n of [node({boundVariables:{opacity:{id:'v'}}}),node({fills:[{...solid,boundVariables:{color:{id:'v'}}}]}),node({effects:[{type:'DROP_SHADOW',boundVariables:{radius:{id:'v'}},color:{r:0,g:0,b:0,a:1},offset:{x:0,y:0},radius:2}]})]) {
    assert.equal(exportHierarchy([n]).code,null);
  }
});
test('UI clears stale code, renders literal errors, and only enables valid output', async () => {
  const elements = new Map();
  const element = () => ({value:'',textContent:'',hidden:false,disabled:true,children:[],append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},focus(){},select(){}});
  const document = {getElementById:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
  const messages = [], window = {};
  const html = fs.readFileSync(path.join(__dirname,'ui.html'),'utf8');
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {document,window,parent:{postMessage:m=>messages.push(m)},navigator:{clipboard:{writeText:async()=>{}}}});
  assert.equal(messages[0].pluginMessage.type,'ready');
  const send = m => window.onmessage({data:{pluginMessage:m}});
  send({type:'invalidated',revision:1,selection:['Frame']});
  assert.equal(elements.get('generate').disabled,false);
  send({type:'result',revision:1,errors:[],code:'fn draw() {}',nodeCount:1});
  assert.equal(elements.get('copy').disabled,false);
  send({type:'invalidated',revision:2,selection:['Other']});
  assert.equal(elements.get('code').value,''); assert.equal(elements.get('copy').disabled,true);
  send({type:'result',revision:1,errors:[],code:'stale',nodeCount:1}); assert.equal(elements.get('code').value,'');
  send({type:'result',revision:2,errors:[{path:'<img onerror=bad()>',message:'Unsupported'}],code:null});
  assert.equal(elements.get('errors').hidden,false); assert.equal(elements.get('code').value,'');
  assert.equal(elements.get('error-list').children[0].children[0].textContent,'<img onerror=bad()>');
  elements.get('generate').onclick();
  assert.equal(elements.get('errors').hidden,true);
  assert.equal(elements.get('error-list').children.length,0);
  assert.equal(elements.get('code').hidden,false);
  assert.equal(elements.get('copy').disabled,true);
  assert.equal(elements.get('status').className,'');
  assert.equal(elements.get('status').textContent,'Validating hierarchy…');
  send({type:'result',revision:2,errors:[],code:'fn draw() {}',nodeCount:1});
  await elements.get('copy').onclick(); assert.equal(elements.get('status').textContent,'Copied Rust code.');
});

test('wide-gamut documents fail closed and container shadows export', () => {
  assert.equal(exportHierarchy([node()], 'DISPLAY_P3').code, null);
  assert.deepEqual(exportHierarchy([node({type:'FRAME',children:[node()],effects:[{type:'DROP_SHADOW',color:{r:0,g:0,b:0,a:1},offset:{x:0,y:0},radius:2}]})]).errors,[]);
});
test('resolved network regions, holes and unfilled branches survive export', () => {
  const geometry=[{windingRule:'NONZERO',data:'M0 0L20 0L20 20L0 20Z M5 5 L5 15 L15 15 L15 5 Z'}, {windingRule:'EVENODD',data:'M30 0 Q40 -10 50 0 C60 10 60 20 50 20 Z'}];
  const n=node({type:'VECTOR',fillGeometry:geometry,vectorPaths:[{windingRule:'NONE',data:'M20 10 L30 10 M30 10 L40 20 M30 10 L40 0'}],vectorNetwork:{regions:[{fills:[solid]}]}});
  const r=exportHierarchy([n]); assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Shape::vector/); assert.match(r.code,/WindingRule::NonZero/);assert.match(r.code,/WindingRule::EvenOdd/);assert.match(r.code,/WindingRule::None/);
  assert.equal((r.code.match(/\.move_to\(/g)||[]).length,6);
  assert.match(r.code,/\.quadratic_to/);assert.match(r.code,/\.cubic_to/);
});
test('vector errors block output instead of dropping features or malformed commands', () => {
  const n=node({type:'VECTOR',fillGeometry:[{windingRule:'NONZERO',data:'M0 0 L10 0 L0 10 Z'}]});
  for(const overrides of [
    {strokes:[solid]}, {effects:[{type:'LAYER_BLUR',radius:-2}]},
    {vectorNetwork:{regions:[{fills:[]}]}},
    ...['M0 0 A10 10 0 0 0 20 20','L0 0','M0 C1 2 3 4 5 6','M0 0 Q1 2','M0 0 LNaN 10','M0 0 L1e99 10'].map(data=>({fillGeometry:[{windingRule:'NONZERO',data}]})),
    {fillGeometry:[{windingRule:'UNKNOWN',data:'M0 0'}]},
    {fillGeometry:[{windingRule:'NONZERO',data:'M0 0 '.repeat(4097)}]},
  ]) { const r=exportHierarchy([{...n,...overrides}]);assert.equal(r.code,null,JSON.stringify(overrides));assert.ok(r.errors.length); }
});
test('Figma person icon fixture exports cubic contours and retains both holes', () => {
  const ref=require('./vector-reference.json');const c=ref.color;
  const n=node({type:'VECTOR',id:ref.id,width:ref.width,height:ref.height,fillGeometry:ref.fillGeometry,fills:[{type:'SOLID',color:{r:c.r,g:c.g,b:c.b},opacity:c.a}]});
  const r=exportHierarchy([n]);assert.deepEqual(r.errors,[]);
  assert.equal((r.code.match(/\.move_to\(/g)||[]).length,3);
  assert.equal((r.code.match(/\.cubic_to\(/g)||[]).length,10);
});

test('affine hierarchy composes local geometry and preserves root linear transform', () => {
  const r = exportHierarchy([node({type:'FRAME',fills:[],relativeTransform:[[0,-1,500],[1,0,200]], children:[
    node({relativeTransform:[[-2,0.5,10],[0,3,20]],width:20,height:10}),
    text({relativeTransform:[[1,0,4],[0,1,8]]})
  ]})]);
  assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Transform::new\(\[\[0.0, -3.0, -20.0\], \[-2.0, 0.5, 10.0\]\]\)/);
  assert.match(r.code,/Transform::new\(\[\[0.0, -1.0, -8.0\], \[1.0, 0.0, 4.0\]\]\)/);
  const bad=exportHierarchy([node({relativeTransform:[[1,1,0],[1,1+1e-10,0]]})]);
  assert.equal(bad.code,null);
  assert.match(bad.errors[0].message,/singular/);
});

test('crossing transformed clips retain both transforms', () => {
  const r=exportHierarchy([node({type:'FRAME',clipsContent:true,children:[
    node({type:'FRAME',clipsContent:true,relativeTransform:[[1,0.5,0],[0,1,0]],children:[node()]})
  ]})]);
  assert.deepEqual(r.errors,[]);
  assert.equal((r.code.match(/intersect_clip\(/g)||[]).length,3);
  assert.match(r.code,/0.5/);
});

// Load the resolver with the same lexical exporter dependency as the bundle.
const resolverContext = { exportHierarchy, module: {exports:{}} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'variables.js'),'utf8'), resolverContext);
const {exportWithVariables} = resolverContext.module.exports;
const alias = {type:'VARIABLE_ALIAS',id:'color'};
test('bindings resolve per consumer; literals and provenance are exported', async () => {
  const a=node({name:'Dark',fills:[{...solid,boundVariables:{color:alias}}]});
  const b=node({name:'Light',fills:[{...solid,color:{r:0,g:0,b:1},boundVariables:{color:alias}}]});
  const seen=[];
  const variables={getVariableByIdAsync:async id=>({name:'Theme / Accent',resolveForConsumer:n=>{
    seen.push(n.name); return {resolvedType:'COLOR',value:n.fills[0].color};
  }})};
  const root=node({type:'FRAME',fills:[],children:[a,b]});
  const result=await exportWithVariables([root],'SRGB',variables);
  assert.equal(result.errors.length,0);
  assert.match(result.code,/Theme \/ Accent \[color\]/);
  assert.match(result.code,/fill\(\[0.0, 0.0, 1.0, 1.0\]\)/);
  assert.deepEqual(seen,['Dark','Light']);
  assert.equal(a.fills[0].boundVariables.color,alias);
});
test('missing, malformed, unresolved and unsupported bound values fail closed', async () => {
  const n=node({boundVariables:{opacity:alias},opacity:0.5});
  for (const variable of [null,{resolveForConsumer:()=>({resolvedType:'COLOR',value:alias})},{resolveForConsumer:()=>{throw Error('cycle');}}]) {
    const r=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async()=>variable});
    assert.equal(r.code,null); assert.ok(r.errors.length);
  }
  const r=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async()=>({name:'Opacity',resolveForConsumer:()=>({resolvedType:'FLOAT',value:0.5})})});
  assert.deepEqual(r.errors,[]); assert.match(r.code,/Composite::new/);
});

test('numeric, text, effect and gradient-stop bindings keep evaluated Figma properties', async () => {
  const bound = (id) => ({type:'VARIABLE_ALIAS',id});
  const n=fixture();
  n.boundVariables={width:bound('width')};
  n.children[0].effects[0].boundVariables={radius:bound('blur')};
  n.children[0].fills[1].gradientStops[0].boundVariables={color:bound('blue')};
  n.children[1].boundVariables={characters:[bound('label')]};
  const values={width:['FLOAT',100],blur:['FLOAT',4],blue:['COLOR',{r:0,g:0,b:1,a:1}],label:['STRING',n.children[1].characters]};
  const result=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async id=>({name:id,resolveForConsumer:()=>({resolvedType:values[id][0],value:values[id][1]})})});
  assert.equal(result.errors.length,0);
  for (const id of Object.keys(values)) assert.ok(result.code.includes(`[${id}]`));
  const explicit=exportHierarchy([fixture()]);
  assert.equal(result.code.replace(/^    \/\/ Resolved binding:.*\n/gm,''),explicit.code);
});

test('async variable lookup cannot publish after selection changes or a newer request', async () => {
  const events={}, messages=[], pending=[];
  const n=node({boundVariables:{width:alias}});
  const page={selection:[n],on:()=>{},off:()=>{}};
  const figma={root:{documentColorProfile:'SRGB'},currentPage:page,showUI:()=>{},on:(key,fn)=>events[key]=fn,
    variables:{getVariableByIdAsync:()=>new Promise(resolve=>pending.push(resolve))},ui:{postMessage:m=>messages.push(m)}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'dist/code.js'),'utf8'),{figma});
  const variable={name:'Width',resolveForConsumer:()=>({resolvedType:'FLOAT',value:100})};
  const first=figma.ui.onmessage({type:'generate'});
  await new Promise(setImmediate);
  events.selectionchange(); pending.shift()(variable); await first;
  assert.equal(messages.at(-1).type,'invalidated');
  const older=figma.ui.onmessage({type:'generate'}), newer=figma.ui.onmessage({type:'generate'});
  await new Promise(setImmediate);
  pending.pop()(variable); await newer;
  const length=messages.length;
  pending.shift()(variable); await older;
  assert.equal(messages.length,length);
  assert.equal(messages.at(-1).type,'result');
});

test('hidden paints do not resolve mirrored node bindings', async () => {
  const n=node({boundVariables:{fills:[alias]},fills:[solid,{...solid,visible:false,boundVariables:{color:alias}}]});
  const result=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:()=>{throw Error('must not look up hidden paint');}});
  assert.equal(result.errors.length,0);
});

test('real Figma stroke fixture exports centerlines, caps, joins and alignment and compiles', () => {
  const result=exportHierarchy([require('./stroke-reference.json')]);
  assert.deepEqual(result.errors,[]);
  for(const token of ['StrokeCap::Butt','StrokeCap::Square','StrokeCap::Round','StrokeJoin::Miter','StrokeJoin::Bevel','StrokeJoin::Round','StrokeAlign::Inside','StrokeAlign::Center','StrokeAlign::Outside','.cubic_to(','.stroke_paths(']) assert.ok(result.code.includes(token),token);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-strokes-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);
    execFileSync(path.join(tmp,'main'));
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});

test('unsupported stroke topology and styling fail closed', () => {
  const n=require('./stroke-reference.json').children[0];
  for(const patch of [
    {variableWidthStrokeProperties:{widthProfile:'WEDGE'}}, {complexStrokeProperties:{type:'BRUSH'}}, {strokeCap:'UNKNOWN_ARROW'}, {strokeJoin:'unknown'}, {strokeMiterLimit:0}, {strokeWeight:-1}, {dashPattern:[-2,2]},
{dashPattern:[2,2],vectorNetwork:{vertices:[{x:0,y:0},{x:10,y:0},{x:0,y:10},{x:10,y:10}],segments:[{start:0,end:1},{start:0,end:2},{start:0,end:3}]}},
    {vectorNetwork:{vertices:[{x:0,y:0}],segments:[]}},
    {vectorNetwork:{vertices:[{x:0,y:0}],segments:[{start:0,end:2}]}},
  ]) {const r=exportHierarchy([{...n,...patch}]);assert.equal(r.code,null);assert.ok(r.errors.length);}
});

// The networks and outlines are Figma's own, read from temporary vectors and
// Abner's loop icon; tests/render.rs draws the two exports and compares them.
test('branching stroke networks trace every segment once and join where Figma does',()=>{
  const root=require('./branching-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/branching.rs'),'utf8'));
  const outlined=structuredClone(root);for(const n of outlined.children)n.variableWidthStrokeProperties={widthProfile:'WEDGE'};
  const e=exportHierarchy([outlined]);assert.deepEqual(e.errors,[]);
  assert.equal(e.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/branching_expected.rs'),'utf8'));
  for(const n of root.children) {
    const alone=exportHierarchy([n]);assert.deepEqual(alone.errors,[]);
    const strokes=alone.code.slice(alone.code.indexOf('.stroke_paths('));
    assert.equal((strokes.match(/\.(line|cubic)_to\(/g)||[]).length,n.vectorNetwork.segments.length,n.name);
  }
  const n=root.children[0];
  for(const patch of [{strokeAlign:'INSIDE'},{dashPattern:[2,2]}]) {
    const bad=exportHierarchy([{...n,...patch}]);assert.equal(bad.code,null);assert.match(bad.errors[0].message,/ranching/);
  }
});

test('Figma dash and endpoint fixture exports independent caps and compiles', () => {
  const result=exportHierarchy([require('./dash-reference.json')]);assert.deepEqual(result.errors,[]);
  for(const token of ['.dash_pattern(','.start_cap(StrokeCap::CircleFilled)','.end_cap(StrokeCap::ArrowEquilateral)','StrokeCap::ArrowLines','StrokeCap::TriangleFilled','StrokeCap::DiamondFilled']) assert.ok(result.code.includes(token),token);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-dashes-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('malformed dashes, unsupported decoration types and unequal borders fail closed',()=>{
  const n=require('./dash-reference.json').children[0];
  for(const patch of [{dashPattern:[-1,4]},{dashPattern:[NaN,4]},{dashPattern:Array(33).fill(1)},{strokeCap:'ERD_MANY'},{complexStrokeProperties:{type:'BRUSH'}}]) {
    const r=exportHierarchy([{...n,...patch}]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  const rect=require('./dash-reference.json').children.at(-3);
  assert.equal(exportHierarchy([{...rect,strokeTopWeight:3}]).code,null);
});

test('Figma primitive fixture preserves inspector parameters and compiles',()=>{
  const result=exportHierarchy([require('./primitive-reference.json')]);assert.deepEqual(result.errors,[]);
  for(const token of ['Shape::ellipse_arc(', 'ArcData::new(', 'Shape::polygon(', 'Shape::star(', '.radius(100.0)']) assert.ok(result.code.includes(token),token);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-primitives-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported primitive geometry fails without partial code',()=>{
  const f=require('./primitive-reference.json');
  for(const [n,patch] of [[f.children[0],{cornerRadius:3}],[f.children[0],{arcData:{startingAngle:0,endingAngle:8,innerRadius:0}}],[f.children[3],{strokeWeight:100}],[f.children[6],{pointCount:2}],[f.children[6],{pointCount:3.5}],[f.children[9],{innerRadius:2}],[f.children[9],{cornerRadius:NaN}],[f.children[9],{effects:[{type:'DROP_SHADOW'}]}]]){
    const r=exportHierarchy([{...f,children:[{...n,...patch}]}]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
});

test('boolean fixture exports resolved contours once, preserves stroke outlines and compiles',()=>{
  const fixture=require('./boolean-reference.json');const result=exportHierarchy([fixture]);assert.deepEqual(result.errors,[]);
  assert.equal((result.code.match(/canvas.shape\(/g)||[]).length,7);
  assert.equal((result.code.match(/\.stroke_geometry\(/g)||[]).length,3);
  assert.ok(result.code.includes('StrokeAlign::Inside'));assert.ok(result.code.includes('StrokeAlign::Outside'));
  assert.ok(!result.code.includes('.stroke_paths('));assert.ok(!result.code.includes('.dash_pattern('));
  assert.ok(!result.code.includes('// Temporary figleaf boolean reference / Nested subtraction /'));
  assert.ok(result.nodeCount>7);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-booleans-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('boolean failures never fall back to operands or a rectangle',()=>{
  const n=require('./boolean-reference.json').children[1];
  for(const patch of [{booleanOperation:'UNKNOWN'},{strokeWeight:-1},{fillGeometry:undefined},{strokeGeometry:undefined},{strokeGeometry:[{windingRule:'NONE',data:'M0 0 L1 1'}]},{strokeGeometry:[{windingRule:'NONZERO',data:'M0 0 A1 1 0 0 0 1 1'}]},{effects:[{type:'LAYER_BLUR'}]},{strokes:[{...solid,type:'GRADIENT_LINEAR',gradientStops:[]}]}]) {
    const r=exportHierarchy([{...n,...patch}]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  const empty=exportHierarchy([{...n,fillGeometry:[],strokeGeometry:[]}]);assert.deepEqual(empty.errors,[]);assert.ok(empty.code.includes('vec![]'));
});
test('boolean operand bindings are verified and retain provenance without painting operands',async()=>{
  const n=structuredClone(require('./boolean-reference.json').children[0]);n.children[0].boundVariables={width:alias};
  assert.equal(exportHierarchy([n]).code,null);
  const r=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async()=>({name:'Operand width',resolveForConsumer:()=>({resolvedType:'FLOAT',value:70})})});
  assert.deepEqual(r.errors,[]);assert.match(r.code,/Resolved operand binding/);assert.match(r.code,/Operand width/);
  assert.equal((r.code.match(/canvas.shape\(/g)||[]).length,1);
});

test('resolved boolean operands still obey hierarchy limits',()=>{
  const n=structuredClone(require('./boolean-reference.json').children[0]);
  let child=node();for(let i=0;i<130;i++)child=node({children:[child]});n.children=[child];
  const result=exportHierarchy([n]);assert.equal(result.code,null);assert.ok(result.errors.some(e=>/limit/.test(e.message)));
});

test('clipping fixture keeps every ancestor on shapes and text and compiles',()=>{
  const r=exportHierarchy([require('./clipping-reference.json')]);assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Clip::rounded_rect\(Rect::new\(0.0, 0.0, 110.0, 100.0\), \[30.0, 0.0, 18.0, 8.0\]/);
  const rotated=r.code.split('\n').filter(l=>l.includes('canvas.text('))[1];assert.equal((rotated.match(/intersect_clip/g)||[]).length,2);
  assert.ok(!r.code.includes('.clip_transformed('));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-clips-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
  const bad=structuredClone(require('./clipping-reference.json'));bad.children[0].topLeftRadius=-1;assert.equal(exportHierarchy([bad]).code,null);
});

test('smoothing exports resolved fills, borders, clips and shadows and compiles',()=>{
  const fixture=require('./smoothing-reference.json');
  const r=exportHierarchy([fixture]);assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Corner smoothing: 0.6/);assert.match(r.code,/Clip::paths/);
  assert.match(r.code,/\.strokes\(\[0.0, 5.0, 3.0, 1.0\]/);
  assert.match(r.code,/Shadow::inner/);assert.match(r.code,/Shadow::drop/);
  assert.equal(r.code,fs.readFileSync(path.join(__dirname,'../examples/generated/smoothing.rs'),'utf8'));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-smoothing-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for item in c.items(){if let figleaf::paint::Item::Shape(s)=item{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('invalid smoothing and unavailable contours block all output',()=>{
  const n=require('./smoothing-reference.json').children[1];
  for(const patch of [{cornerSmoothing:NaN},{cornerSmoothing:-1},{cornerSmoothing:1.1},{fillGeometry:undefined},{strokeGeometry:undefined},{strokeTopWeight:-1},{effects:[{type:'LAYER_BLUR',radius:-2}]}]) {
    const r=exportHierarchy([node(),{...n,...patch}]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  const zero={...n,strokeWeight:0,strokeTopWeight:0,strokeRightWeight:0,strokeBottomWeight:0,strokeLeftWeight:0,strokeGeometry:undefined};
  assert.deepEqual(exportHierarchy([zero]).errors,[]);
});

test('mask fixture exports scoped canvases and compiles without dependencies',()=>{
  const result=exportHierarchy([require('./masks-reference.json')]);assert.deepEqual(result.errors,[]);
  for(const kind of ['Vector','Alpha','Luminance'])assert.match(result.code,new RegExp(`MaskType::${kind}`));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-masks-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);assert!(c.items().iter().any(|i|matches!(i,figleaf::paint::Item::Masked(_))));}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('mask scope ends at a new mask, clipping frame or parent; hidden masks do not alter scope',()=>{
  const mask=node({id:'m',isMask:true,maskType:'ALPHA',opacity:.5});
  const r=exportHierarchy([node({type:'FRAME',fills:[],children:[mask,node({id:'a'}),node({id:'hidden',isMask:true,visible:false}),node({id:'b'}),{...mask,id:'m2'},node({id:'c'}),node({id:'clip',type:'FRAME',clipsContent:true}),node({id:'d'})]})]);
  assert.deepEqual(r.errors,[]);assert.equal((r.code.match(/\.masked\(/g)||[]).length,2);
  assert.equal((r.code.match(/masked_0.shape\(/g)||[]).length,2);assert.equal((r.code.match(/masked_1.shape\(/g)||[]).length,1);
  assert.match(r.code,/MaskType::Alpha, mask_0\).opacity\(0.5\)/);
  for(const patch of [{maskType:'OTHER'},{opacity:NaN},{opacity:2},{effects:[{type:'LAYER_BLUR'}]},{type:'TEXT',maskType:'VECTOR'}]) {
    const r=exportHierarchy([node({type:'FRAME',children:[{...mask,...patch},node()]})]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
});

test('mask bounds and unsupported vector sources fail before code is published',()=>{
  const mask=()=>node({isMask:true,maskType:'ALPHA'});
  const root=node({type:'FRAME',children:Array.from({length:33},mask)});
  assert.equal(exportHierarchy([root]).code,null);
  let nested=node();for(let i=0;i<9;i++)nested=node({type:'FRAME',children:[mask(),nested]});
  assert.equal(exportHierarchy([nested]).code,null);
  const vector=node({type:'GROUP',isMask:true,maskType:'VECTOR',children:[node({type:'TEXT'})]});
  assert.equal(exportHierarchy([node({type:'FRAME',children:[vector,node()]})]).code,null);
});

test('variable profiles and supported brushes export resolved outlines and compile',()=>{
  const r=exportHierarchy([require('./complex-strokes-reference.json')]);assert.deepEqual(r.errors,[]);
  for(const value of ['WEDGE','TAPER','CUSTOM','QUARTER_TAPER','EYE','MIRRORED_TAPER','HEIST','BLOCKBUSTER','Dynamic stroke'])assert.ok(r.code.includes(value));
  assert.equal((r.code.match(/\.stroke_geometry\(/g)||[]).length,9);
  assert.ok(!r.code.includes('.stroke_paths('));assert.ok(!r.code.includes('.stroke_cap('));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-complex-strokes-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for i in c.items(){if let figleaf::paint::Item::Shape(s)=i{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('styled strokes never fall back when outlines or style parameters are unsupported',()=>{
  const n=require('./complex-strokes-reference.json').children[0];
  for(const patch of [
    {strokeGeometry:undefined},{strokeGeometry:[]},{strokeGeometry:[{windingRule:'NONZERO',data:''}]},{fillGeometry:undefined},
    {strokeGeometry:[{windingRule:'NONE',data:'M0 0 L1 1'}]},
    {strokeGeometry:[{windingRule:'NONZERO',data:'M0 0 A1 1 0 0 0 1 1'}]},
    {strokeWeight:NaN},{strokeWeight:-1},{strokeAlign:'INSIDE'},
    {variableWidthStrokeProperties:{widthProfile:'UNKNOWN'}},
    ...[[],[{position:0,width:1}],[{position:0,width:1},{position:0,width:2}],[{position:0,width:-1},{position:1,width:1}],[{position:0,width:1},{position:2,width:1}]].map(variableWidthPoints=>({variableWidthStrokeProperties:{widthProfile:'CUSTOM',variableWidthPoints}})),
    {complexStrokeProperties:{type:'BRUSH',brushType:'SCATTER',brushName:'BUBBLEGUM'}},
    {complexStrokeProperties:{type:'BRUSH',brushType:'STRETCH',brushName:'CUSTOM',direction:'FORWARD'}},
    {complexStrokeProperties:{type:'BRUSH',brushType:'STRETCH',brushName:'HEIST',direction:'UNKNOWN'}},
    {complexStrokeProperties:{type:'DYNAMIC',frequency:1,wiggle:3,smoothen:.5}},
  ]) {const r=exportHierarchy([node({type:'FRAME',children:[node(),{...n,...patch}]})]);assert.equal(r.code,null,JSON.stringify(patch));assert.ok(r.errors.length);}
  const dynamic=require('./complex-strokes-reference.json').children[5];
  assert.deepEqual(exportHierarchy([{...dynamic,complexStrokeProperties:{...dynamic.complexStrokeProperties,frequency:Math.fround(.01)}}]).errors,[]);
  for(const complexStrokeProperties of [{type:'DYNAMIC',frequency:0,wiggle:0,smoothen:0},{type:'DYNAMIC',frequency:1,wiggle:NaN,smoothen:0},{type:'DYNAMIC',frequency:1,wiggle:0,smoothen:2}])assert.equal(exportHierarchy([{...dynamic,complexStrokeProperties}]).code,null);
  const line=exportHierarchy([{...n,type:'LINE'}]);assert.deepEqual(line.errors,[]);assert.match(line.code,/stroke_geometry/);
});

test('multiple and linear-gradient strokes export and compile across geometries',()=>{
  const result=exportHierarchy([require('./stroke-paints-reference.json')]);assert.deepEqual(result.errors,[]);
  assert.equal((result.code.match(/\.stroke_paints\(/g)||[]).length,9);
  assert.match(result.code,/Paint::Solid/);assert.match(result.code,/Paint::Linear/);assert.match(result.code,/stroke_geometry/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-stroke-paints-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for i in c.items(){if let figleaf::paint::Item::Shape(s)=i{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported stroke paints, oversized stacks and degenerate gradients fail closed',()=>{
  const n=require('./stroke-paints-reference.json').children[1],gradient=n.strokes[0];
  for(const strokes of [Array(33).fill(solid),[{type:'IMAGE'}],[{...gradient,type:'GRADIENT_UNKNOWN'}],[{...gradient,blendMode:'UNKNOWN'}],[{...gradient,gradientStops:[]}],[{...gradient,gradientStops:Array(65).fill(gradient.gradientStops[0])}],[{...gradient,gradientTransform:[[0,0,0],[0,0,0]]}]]){const r=exportHierarchy([{...n,strokes}]);assert.equal(r.code,null);assert.ok(r.errors.length);}
  assert.equal(exportHierarchy([{...n,height:0,strokes:[{...gradient,gradientTransform:[[0,1,0],[1,0,0]]}]}]).code,null);
  assert.deepEqual(exportHierarchy([{...n,strokes:[{type:'IMAGE',visible:false},solid]}]).errors,[]);
  const line=require('./stroke-paints-reference.json').children[4];
  assert.equal(exportHierarchy([{...line,strokeGeometry:undefined}]).code,null);
});

test('all gradient types with 64 stops export deterministic compilable Rust',()=>{
  const result=exportHierarchy([require('./gradients-reference.json')]);
  assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/gradients.rs'),'utf8'));
  for(const type of ['radial','angular','diamond'])assert.match(result.code,new RegExp('Gradient::'+type));
  assert.match(result.code,/Paint::Gradient/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-gradients-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for i in c.items(){if let figleaf::paint::Item::Shape(s)=i{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('nonlinear gradients reject malformed transforms and oversized stop lists',()=>{
  for(const type of ['RADIAL','ANGULAR','DIAMOND']) {
    const paint={...require('./gradients-reference.json').children[0].fills[0],type:'GRADIENT_'+type};
    for(const patch of [{gradientStops:Array(65).fill(paint.gradientStops[0])},{gradientStops:[]},{gradientTransform:[[1,0,0],[0,0,0]]},{gradientTransform:[[1,0,0],[0,NaN,0]]}])assert.equal(exportHierarchy([node({fills:[{...paint,...patch}]})]).code,null);
    assert.equal(exportHierarchy([node({height:0,fills:[paint]})]).code,null);
    assert.deepEqual(exportHierarchy([node({fills:[{...paint,gradientStops:[paint.gradientStops[0]]}]})]).errors,[]);
  }
});

function imageResources() {
  const f=require('./images-reference.json');
  return {images:new Map([[f.root.children[0].fills[0].imageHash,require('./image-pixels.json')]]),patterns:new Map([[f.source.id,f.source]])};
}
test('image and native pattern output compiles and embeds each image once',()=>{
  const f=require('./images-reference.json'), result=exportHierarchy([f.root],'SRGB',new Map(),imageResources());
  assert.deepEqual(result.errors,[]);assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/images.rs'),'utf8'));
  assert.equal((result.code.match(/let image_0 =/g)||[]).length,1);
  assert.match(result.code,/ImageScaleMode::Crop/);assert.match(result.code,/TileType::VerticalHexagonal/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-images-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);for i in c.items(){if let figleaf::paint::Item::Shape(s)=i{assert_eq!(s.problem(),None);}}}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('missing images, adjustments, invalid placement and pattern sources fail closed',()=>{
  const f=require('./images-reference.json'), image=f.root.children[0],pattern=f.root.children[8];
  assert.equal(exportHierarchy([image]).code,null);
  for(const patch of [{filters:{contrast:.2}},{rotation:45},{opacity:-1},{scaleMode:'CROP',imageTransform:[[0,0,0],[0,0,0]]},{scaleMode:'TILE',scalingFactor:0},{scaleMode:'UNKNOWN'}])assert.equal(exportHierarchy([{...image,fills:[{...image.fills[0],...patch}]}],'SRGB',new Map(),imageResources()).code,null);
  for(const patch of [{tileType:'UNKNOWN'},{spacing:{x:-.1,y:0}},{horizontalAlignment:'UNKNOWN'},{verticalAlignment:'UNKNOWN'},{sourceNodeId:'missing'}])assert.equal(exportHierarchy([{...pattern,fills:[{...pattern.fills[0],...patch}]}],'SRGB',new Map(),imageResources()).code,null);
  for(const source of [{...f.source,visible:false},{...f.source,width:0},{...f.source,relativeTransform:[[0,-1,0],[1,0,0]]},{...f.source,children:[node({type:'UNKNOWN'})]},{...f.source,fills:pattern.fills}]) {
    const resources=imageResources();resources.patterns.set(f.source.id,source);assert.equal(exportHierarchy([pattern],'SRGB',new Map(),resources).code,null);
  }
});
const assetContext={exportWithVariables,module:{exports:{}}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'assets.js'),'utf8'),assetContext);
const {exportWithAssets}=assetContext.module.exports;
test('asset resolution reads and decodes once, rejects missing assets and cycles',async()=>{
  const f=require('./images-reference.json');let reads=0,decodes=0;
  const api={getImageByHash:()=>({getSizeAsync:async()=>({width:40,height:20}),getBytesAsync:async()=>{reads++;return new Uint8Array([137,80,78,71,13,10,26,10]);}}),getNodeByIdAsync:async id=>id===f.source.id?f.source:null};
  const decode=async()=>{decodes++;return require('./image-pixels.json');};
  const result=await exportWithAssets([f.root],'SRGB',api,decode);assert.equal(result.errors.length,0);assert.equal(reads,1);assert.equal(decodes,1);
  for(const badApi of [{...api,getImageByHash:()=>null},{...api,getNodeByIdAsync:async()=>null},{...api,getNodeByIdAsync:async()=>({...f.source,fills:f.root.children[8].fills})}])assert.equal((await exportWithAssets([f.root],'SRGB',badApi,decode)).code,null);
  assert.equal((await exportWithAssets([f.root],'SRGB',api,async()=>{throw Error('bad image');})).code,null);
  assert.equal((await exportWithAssets([f.root],'SRGB',api,async()=>({width:1,height:1,rgba:[0,0,0,0]}))).code,null);
});
test('image decoding replies cannot publish stale output',async()=>{
  const f=require('./images-reference.json'),events={},messages=[];
  const page={selection:[f.root.children[0]],on:()=>{},off:()=>{}};
  const figma={root:{documentColorProfile:'SRGB'},currentPage:page,showUI:()=>{},on:(key,fn)=>events[key]=fn,ui:{postMessage:m=>messages.push(m)},getImageByHash:()=>({getSizeAsync:async()=>({width:40,height:20}),getBytesAsync:async()=>new Uint8Array([137,80,78,71,13,10,26,10])})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'dist/code.js'),'utf8'),{figma});
  const request=figma.ui.onmessage({type:'generate'});await new Promise(setImmediate);
  const decode=messages.find(m=>m.type==='decode-image');assert.ok(decode);
  events.selectionchange();await figma.ui.onmessage({type:'decoded-image',id:decode.id,image:require('./image-pixels.json')});await request;
  assert.equal(messages.at(-1).type,'invalidated');
});

test('compositing output preserves isolation, opacity, paint blends and container effects and compiles',()=>{
  const result=exportHierarchy([require('./compositing-reference.json')]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/compositing.rs'),'utf8'));
  for(const mode of ['PassThrough','Normal','SoftLight','LinearBurn','LinearDodge','Hue','Luminosity'])assert.match(result.code,new RegExp('BlendMode::'+mode));
  const line={...require('./stroke-paints-reference.json').children[4],strokes:[{...solid,blendMode:'MULTIPLY'}]};const lineResult=exportHierarchy([line]);assert.deepEqual(lineResult.errors,[]);assert.match(lineResult.code,/stroke_geometry/);assert.match(lineResult.code,/stroke_blend_modes/);
  assert.match(result.code,/fill_blend\(BlendMode::Multiply/);assert.match(result.code,/shadow_blend_modes/);assert.match(result.code,/\.opacity\(0.6\)/);assert.match(result.code,/selection_content/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-compositing-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn walk(c:&Canvas){for i in c.items(){match i {figleaf::paint::Item::Shape(s)=>assert_eq!(s.problem(),None),figleaf::paint::Item::Composite(g)=>walk(&g.content),_=>{}}}} fn main(){let mut c=Canvas::new();draw_selection(&mut c);walk(&c);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported effects and invalid composite scopes still suppress all code',()=>{
  for(const patch of [{opacity:NaN},{opacity:2},{blendMode:'UNKNOWN'},{effects:[{type:'LAYER_BLUR',radius:-2}]},{effects:[{type:'BACKGROUND_BLUR',radius:-2}]},{effects:[{type:'DROP_SHADOW',boundVariables:{radius:alias},color:{r:0,g:0,b:0,a:1},offset:{x:0,y:0},radius:2}]}]){
    const result=exportHierarchy([node({type:'FRAME',children:[node()],...patch})]);assert.equal(result.code,null);assert.ok(result.errors.length);
  }
  let root=node({opacity:.5});for(let i=0;i<9;i++)root=node({type:'FRAME',blendMode:'NORMAL',children:[root]});
  assert.equal(exportHierarchy([root]).code,null);
  const mask=node({type:'FRAME',isMask:true,maskType:'VECTOR',children:[node({opacity:.5})]});
  assert.equal(exportHierarchy([node({type:'FRAME',children:[mask,node()]})]).code,null);
});

test('normal blur output preserves radius, boundary, effect transform and compiles',()=>{
  const result=exportHierarchy([require('./blur-reference.json')]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/blur.rs'),'utf8'));
  assert.match(result.code,/layer_blur\(12.0\)/);assert.match(result.code,/background_blur\(12.0, Clip::rounded_rect/);
  assert.equal((result.code.match(/\.background_blur\(/g)||[]).length,2,'zero-opacity fill has no backdrop effect');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-blur-'));
  try{
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('blur validation rejects progressive, duplicate, excessive and unresolved effects',()=>{
  for(const effects of [
    [{type:'LAYER_BLUR',radius:2,blurType:'PROGRESSIVE',startRadius:0}],
    [{type:'BACKGROUND_BLUR',radius:2,blurType:'UNKNOWN'}],
    [{type:'LAYER_BLUR',radius:2},{type:'LAYER_BLUR',radius:3}],
    [{type:'BACKGROUND_BLUR',radius:Infinity}],
    [{type:'LAYER_BLUR',radius:100}],
    [{type:'LAYER_BLUR',radius:2,boundVariables:{radius:alias}}],
  ]){const r=exportHierarchy([node({effects})]);assert.equal(r.code,null);assert.ok(r.errors.length);}
  const n=node({effects:[{type:'LAYER_BLUR',radius:4,boundVariables:{radius:alias}}]});
  assert.deepEqual(exportHierarchy([n],'SRGB',new Map([[n,['blur radius']]])).errors,[]);
  assert.equal(exportHierarchy([node({effects:[{type:'LAYER_BLUR',radius:50}],relativeTransform:[[3,0,0],[0,1,0]]})]).code,null);
  const vector=node({type:'VECTOR',fillGeometry:[{windingRule:'EVENODD',data:'M0 0 L20 0 L20 20 L0 20 Z M5 5 L10 5 L10 10 L5 10 Z'}],effects:[{type:'BACKGROUND_BLUR',radius:4}]});
  const result=exportHierarchy([vector]);assert.deepEqual(result.errors,[]);assert.match(result.code,/background_blur\(4.0, Clip::paths/);
});

function mixedTextFixture() {
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'text-runs-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);return root;
}
test('mixed text exports explicit fonts, sizes, colors and complete runs and compiles',()=>{
  const root=mixedTextFixture();const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/text_runs.rs'),'utf8'));
  assert.match(result.code,/Text::rich/);assert.match(result.code,/TextRun::new\("bold"\).font\(fonts\[1\]\)/);assert.match(result.code,/size\(24.0, 28.0\)/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-text-runs-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0,1]);let mut count=0;for item in c.items(){if let figleaf::paint::Item::Text(t)=item {figleaf::text::validate_runs(&t.runs,t.rect.w,1.,true).unwrap();count+=1;}}assert_eq!(count,3);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
test('invalid or unsupported run styles suppress the whole hierarchy',()=>{
  for(const patch of [
    {fontName:undefined},{start:1},{end:1000},{characters:'wrong'},
    {lineHeight:{unit:'UNKNOWN'}},{textDecoration:'UNKNOWN'},{listOptions:{type:'ORDERED'}},
    {paragraphSpacing:4},{fontSize:200},{fills:[{...solid,blendMode:'UNKNOWN'}]},
    {fills:[{type:'GRADIENT_LINEAR'}]},{fills:[{...solid,opacity:2}]},{boundVariables:{fontSize:alias}},
  ]) {
    const root=mixedTextFixture();Object.assign(root.children[0].styledSegments[1],patch);
    const result=exportHierarchy([root]);assert.equal(result.code,null,JSON.stringify(patch));assert.ok(result.errors.length);
  }
  const root=mixedTextFixture();root.children[0].hasMissingFont=true;assert.equal(exportHierarchy([root]).code,null);
});
test('bindings within mixed text runs are verified against the consuming text node',async()=>{
  const root=mixedTextFixture(),n=root.children[0];n.styledSegments[1].boundVariables={fontSize:alias};
  const consumers=[];const r=await exportWithVariables([root],'SRGB',{getVariableByIdAsync:async()=>({name:'Text size',resolveForConsumer:node=>{consumers.push(node);return {resolvedType:'FLOAT',value:16};}})});
  assert.equal(r.errors.length,0);assert.ok(consumers.includes(n));assert.match(r.code,/text.runs\[1\]/);
  const failed=await exportWithVariables([root],'SRGB',{getVariableByIdAsync:async()=>null});assert.equal(failed.code,null);
});

test('automatic line height stays automatic in plain and mixed Rust output',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'auto-height-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/auto_height.rs'),'utf8'));
  assert.match(result.code,/Text::new.*auto_line_height/);assert.match(result.code,/Text::rich.*auto_line_height/);
  assert.deepEqual(exportHierarchy([text({lineHeight:{unit:'AUTO'}})]).errors,[]);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-auto-height-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0,1]);assert_eq!(c.items().len(),5);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('paragraph spacing and first-line indentation export layer and per-paragraph settings',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'paragraphs-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/paragraphs.rs'),'utf8'));
  assert.match(result.code,/paragraph_spacing\(18.0\)/);assert.match(result.code,/paragraph_indent\(30.0\)/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-paragraphs-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);assert_eq!(c.items().len(),4);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('paragraph validation rejects invalid values, conflicts and list indentation',()=>{
  for(const patch of [{paragraphSpacing:-1},{paragraphSpacing:NaN},{paragraphIndent:-1},{paragraphIndent:100},{paragraphIndent:Infinity},{indentation:6}]) {
    const r=exportHierarchy([text(patch)]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  assert.deepEqual(exportHierarchy([text({paragraphSpacing:12,paragraphIndent:16})]).errors,[]);
  const root=mixedTextFixture();root.children[0].styledSegments[1].paragraphIndent=12;
  const r=exportHierarchy([root]);assert.equal(r.code,null);assert.ok(r.errors.some(e=>/Conflicting styles/.test(e.message)));
});

test('decorations and case export exact styled Rust and compile',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'decorations-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/decorations.rs'),'utf8'));
  for(const name of ['Upper','Lower','Title'])assert.ok(result.code.includes(`TextCase::${name}`));
  for(const name of ['Underline','Strikethrough'])assert.ok(result.code.includes(`TextDecoration::${name}`));
  assert.ok(result.code.includes('Straße déjà vu'),'source characters remain intact');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-decorations-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);assert_eq!(c.items().len(),7);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported decoration options, small caps and transformed scope fail without partial code',()=>{
  for(const patch of [{textCase:'UNKNOWN'},
    {textCase:'UPPER',characters:'µ'},{textCase:'UPPER',characters:'ȿ'},
    {textDecorationStyle:'DOUBLE'},
    {textDecorationOffset:{unit:'PIXELS',value:Infinity}},{textDecorationThickness:{unit:'PERCENT',value:-10}},
    {textDecorationColor:{value:{type:'GRADIENT_LINEAR'}}},{textDecorationSkipInk:'false'}]) {
    const r=exportHierarchy([text({textDecoration:'UNDERLINE',...patch})]);
    assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  for(const textCase of ['ORIGINAL','UPPER','LOWER','TITLE'])
    assert.deepEqual(exportHierarchy([text({textCase,textDecoration:'UNDERLINE'})]).errors,[]);
  const root=mixedTextFixture();root.children[0].styledSegments[1].textCase='UNKNOWN';
  assert.equal(exportHierarchy([root]).code,null);
});

test('line separators export intact, including the whole Processor info panel',async()=>{
  for(const textCase of ['ORIGINAL','UPPER']) {
    const r=exportHierarchy([text({characters:'one\u2028\u2028two',textCase})]);
    assert.deepEqual(r.errors,[]);
    assert.ok(r.code.includes('one\\u{2028}\\u{2028}two'));
  }
  const snapshot=JSON.parse(fs.readFileSync(path.join(__dirname,'live-info-snapshot.json'),'utf8'));
  const r=await require('./cli').exportSnapshot(snapshot);
  assert.deepEqual(r.errors,[]);
  assert.ok(r.code.includes('\\u{2028}\\u{2028}'));
  assert.ok(r.code.includes('Processor info / Title / Name + description / Description'));
});

test('invalid source text identifies code points without duplicate case errors',()=>{
  for(const textCase of ['ORIGINAL','UPPER']) {
    const r=exportHierarchy([text({characters:'Description\u2029\u2029More',textCase})]);
    assert.equal(r.code,null);
    assert.equal(r.errors.filter(e=>e.message.includes('U+2029')).length,1);
    assert.equal(r.errors.some(e=>e.message.startsWith('Case-transformed')),false);
    if(textCase==='ORIGINAL')assert.equal(r.errors.length,1);
  }
  const oversized=exportHierarchy([text({characters:'a'.repeat(513)})]);
  assert.equal(oversized.code,null);
  assert.deepEqual(oversized.errors.map(e=>e.message),['Text exceeds the 512-byte limit.']);
});

test('truncation and maximum lines export exact Rust and compile',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'truncation-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/truncation.rs'),'utf8'));
  assert.match(result.code,/text_truncation\(figleaf::text::TextTruncation::Ending\)/);
  assert.match(result.code,/max_lines\(2\)/);
  assert.ok(result.code.includes('Alpha beta gamma delta epsilon zeta eta theta'));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-truncation-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);assert_eq!(c.items().len(),13);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('truncation validates limits and preserves disabled and legacy settings',()=>{
  for(const maxLines of [0,-1,1.5,NaN,Infinity,10000001,'2']) {
    const r=exportHierarchy([text({textTruncation:'ENDING',maxLines})]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  const disabled=exportHierarchy([text({textTruncation:'DISABLED',maxLines:2})]);
  assert.deepEqual(disabled.errors,[]);assert.match(disabled.code,/max_lines\(2\)/);assert.doesNotMatch(disabled.code,/TextTruncation::Ending/);
  const legacy=exportHierarchy([text({textAutoResize:'TRUNCATE'})]);
  assert.deepEqual(legacy.errors,[]);assert.match(legacy.code,/TextTruncation::Ending/);
  const bad=exportHierarchy([text({textTruncation:'MIDDLE'})]);assert.equal(bad.code,null);
  const root=mixedTextFixture();root.children[0].textTruncation='ENDING';root.children[0].maxLines=0;
  assert.equal(exportHierarchy([root]).code,null);
});

test('script-aware text exports intact Unicode and explicit font manifests',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'scripts-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/scripts.rs'),'utf8'));
  for(const value of ['Ελληνικά','हिन्दी','العربية','CoreText::with_fallback_fonts'])assert.ok(result.code.includes(value));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-scripts-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0,1,2]);assert_eq!(c.items().len(),7);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported script controls and casing stay hard errors',()=>{
  for(const patch of [{characters:'\ud800'},{characters:'a\u202eb'},{characters:'\uffff'},{characters:'1️⃣'},
    {characters:'ΕΛΛΗΝΙΚΑ',textCase:'LOWER'}]) {
    const r=exportHierarchy([text(patch)]);assert.equal(r.code,null);assert.ok(r.errors.length);
  }
  for(const characters of ['🙂 👩‍💻 👍🏽 🇯🇵 ❤️','𝐀𝔸𝄞','हिन्दी','العربية','日本語、中文。','ภาษาไทย','e\u0301'])
    assert.deepEqual(exportHierarchy([text({characters})]).errors,[]);
});

test('richer text fill and stroke stacks preserve native text and reject unsupported combinations',()=>{
  const gradient={type:'GRADIENT_LINEAR',gradientTransform:[[1,0,0],[0,1,0]],gradientStops:[{position:0,color:{r:0,g:0,b:1,a:1}},{position:1,color:{r:1,g:0,b:0,a:1}}]};
  for(const fills of [[],[gradient],[solid,gradient]])for(const strokeAlign of ['INSIDE','CENTER','OUTSIDE']) {
    const r=exportHierarchy([text({fills,strokes:[solid,gradient],strokeWeight:2,strokeAlign})]);
    assert.deepEqual(r.errors,[]);assert.match(r.code,/Text::new/);assert.match(r.code,/\.paints\(vec!\[/);assert.match(r.code,/\.stroke_paints\(vec!\[/);
  }
  for(const patch of [{strokeWeight:-1},{strokeWeight:NaN},{strokeAlign:'UNKNOWN'},{strokeMiterLimit:0},{dashPattern:[-2,2]},
    {strokeCap:'UNKNOWN'},{fills:[{...solid,blendMode:'UNKNOWN'}]}]) {
    const r=exportHierarchy([text({strokes:[solid],strokeWeight:2,strokeAlign:'CENTER',...patch})]);
    assert.equal(r.code,null);assert.ok(r.errors.length);
  }
});
test('mixed text image assets are loaded even when layer fills are mixed',async()=>{
  const image={type:'IMAGE',imageHash:'mixed-image',scaleMode:'FILL'};
  const n=text({characters:'AB',fills:Symbol('mixed')});
  const segments=[{...n,characters:'A',start:0,end:1,fills:[solid]},{...n,characters:'B',start:1,end:2,fills:[image]}];
  n.getStyledTextSegments=()=>segments;
  let reads=0;
  const api={getImageByHash:()=>({getSizeAsync:async()=>({width:40,height:20}),getBytesAsync:async()=>{reads++;return new Uint8Array([137,80,78,71,13,10,26,10]);}})};
  const result=await exportWithAssets([n],'SRGB',api,async()=>require('./image-pixels.json'));
  assert.equal(result.errors.length,0);assert.equal(reads,1);assert.match(result.code,/Text::rich/);assert.match(result.code,/Paint::Image/);
  assert.equal((await exportWithAssets([n],'SRGB',{getImageByHash:()=>null},async()=>null)).code,null);
});

test('live text paint fixture generates exact Rust and compiles',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'text-paints-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const resources={images:new Map([['c0c88b8b7db347060b7753ee43cd994605713e57',require('./image-pixels.json')]]),patterns:new Map()};
  const result=exportHierarchy([root],'SRGB',new Map(),resources);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/text_paints.rs'),'utf8'));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-text-paints-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);assert_eq!(c.items().len(),15);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('list settings and OpenType overrides export deterministically and compile',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'lists-opentype-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/lists_opentype.rs'),'utf8'));
  assert.match(result.code,/ListOptions::Ordered/);assert.match(result.code,/ListOptions::Unordered/);
  assert.match(result.code,/\.indentation\(5\)/);assert.match(result.code,/\.list_spacing\(10.0\)/);
  assert.match(result.code,/\.hanging_list\(true\)/);assert.match(result.code,/TextCase::SmallCapsForced/);
  const feature=exportHierarchy([text({characters:'office 0123',fontName:{family:'Source Serif 4',style:'Regular'},openTypeFeatures:{TNUM:true,LIGA:false,KERN:true}})]);
  assert.deepEqual(feature.errors,[]);assert.match(feature.code,/OpenTypeFeature::new\(\*b"kern", true\).*OpenTypeFeature::new\(\*b"liga", false\).*OpenTypeFeature::new\(\*b"tnum", true\)/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-lists-opentype-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    for(const [code,slots] of [[result.code,'[0,1]'],[feature.code,'[0]']]) {
      fs.writeFileSync(path.join(tmp,'main.rs'),code+`\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,${slots});}`);
      execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
    }
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported lists and OpenType combinations fail without partial output',()=>{
  for(const patch of [{listOptions:{type:'UNKNOWN'}},{listOptions:{type:'ORDERED'},indentation:0},
    {indentation:6},{indentation:1.5},{listSpacing:-1},{listSpacing:Infinity},
    {openTypeFeatures:{liga:true}},{openTypeFeatures:{LIGA:1}},{openTypeFeatures:{VERT:true}},
    {openTypeFeatures:{RAND:true}},{openTypeFeatures:{KERN:true},letterSpacing:{unit:'PIXELS',value:1}},
    {textCase:'SMALL_CAPS',openTypeFeatures:{SMCP:false}}]) {
    const r=exportHierarchy([text(patch)]);assert.equal(r.code,null,JSON.stringify(patch));assert.ok(r.errors.length);
  }
  const root=mixedTextFixture();root.children[0].styledSegments[1].listSpacing=12;
  assert.equal(exportHierarchy([root]).code,null);
  for(const textCase of ['SMALL_CAPS','SMALL_CAPS_FORCED'])assert.deepEqual(exportHierarchy([text({textCase})]).errors,[]);
});

test('custom underline inspector settings export and invalid settings fail closed',()=>{
  const result=exportHierarchy([text({textDecoration:'UNDERLINE',textDecorationStyle:'WAVY',textDecorationOffset:{unit:'PIXELS',value:-6},textDecorationThickness:{unit:'PERCENT',value:10},textDecorationColor:{value:solid},textDecorationSkipInk:false})]);
  assert.deepEqual(result.errors,[]);
  for(const part of ['TextDecorationStyle::Wavy','DecorationValue::Pixels(-6.0)','DecorationValue::Percent(10.0)','text_decoration_color(','text_decoration_skip_ink(false)'])assert.ok(result.code.includes(part),part);
  assert.deepEqual(exportHierarchy([text({textDecoration:'UNDERLINE',textDecorationStyle:'DOTTED'})]).errors,[]);
  for(const patch of [{textDecoration:'STRIKETHROUGH',textDecorationStyle:'WAVY'}, {textDecoration:'UNDERLINE',textDecorationThickness:{unit:'PIXELS',value:129}}, {textDecoration:'UNDERLINE',textDecorationColor:{value:{...solid,boundVariables:{color:{type:'VARIABLE_ALIAS',id:'missing'}}}}}])assert.equal(exportHierarchy([text(patch)]).code,null);
});

test('live custom underline fixture generates exact compiling Rust',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'custom-decorations-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const result=exportHierarchy([root]);assert.deepEqual(result.errors,[]);
  assert.equal(result.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/custom_decorations.rs'),'utf8'));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-custom-decorations-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),result.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0]);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('custom decoration color bindings are verified before export',async()=>{
  const alias={type:'VARIABLE_ALIAS',id:'underline-color'};
  const n=text({textDecoration:'UNDERLINE',textDecorationColor:{value:{...solid,boundVariables:{color:alias}}}});
  const missing=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async()=>null});
  assert.equal(missing.code,null);
  let visited=false;
  const valid=await exportWithVariables([n],'SRGB',{getVariableByIdAsync:async()=>({name:'Underline',resolveForConsumer:()=>{visited=true;return {resolvedType:'COLOR',value:solid.color};}})});
  assert.ok(visited);assert.deepEqual(Array.from(valid.errors),[]);assert.ok(valid.code.includes('text_decoration_color('));
});

test('RTL lists, decoration and tracking export intact and compile',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'rtl-text-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/rtl_text.rs'),'utf8'));
  for(const part of ['مرحبا','שלום','TextDecoration::Underline','TextDecoration::Strikethrough','TextDecorationStyle::Wavy','ListOptions::Ordered','ListOptions::Unordered','.letter_spacing(-1.0)'])assert.ok(r.code.includes(part),part);
  for(const characters of ['עברית','العربية'])for(const textDecoration of ['NONE','UNDERLINE','STRIKETHROUGH'])
    assert.deepEqual(exportHierarchy([text({characters,textDecoration,letterSpacing:{unit:'PIXELS',value:2},listOptions:{type:'ORDERED'},indentation:2})]).errors,[]);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-rtl-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0,1]);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('automatic decoration colors across mixed fills retain styled runs',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'rtl-text-reference.json'),'utf8'));
  const n=root.children.find(n=>n.id==='509:563');
  for(const s of n.styledSegments)s.textDecorationColor={value:'AUTO'};
  n.getStyledTextSegments=()=>n.styledSegments;
  const r=exportHierarchy([n]);assert.deepEqual(r.errors,[]);assert.match(r.code,/Text::rich/);
});

test('live Unicode, inherited paint, blends and advanced text strokes compile',()=>{
  const root=JSON.parse(fs.readFileSync(path.join(__dirname,'text-completeness-reference.json'),'utf8'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/text_completeness.rs'),'utf8'));
  for(const part of ['👩‍💻','𝐀','𝄞','.fill_blend_modes(','.stroke_blend_modes(','.dash_pattern(','.stroke_join(','.stroke_miter_limit(','.stroke_geometry('])assert.ok(r.code.includes(part),part);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-unicode-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();draw_selection(&mut c,[0,1,2,3]);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
  for(const brushName of ['HEIST','BLOCKBUSTER']) {
    const brush={...root.children[15],variableWidthStrokeProperties:{widthProfile:'UNIFORM'},complexStrokeProperties:{type:'BRUSH',brushType:'STRETCH',brushName,direction:'FORWARD'}};
    const output=exportHierarchy([brush]);assert.deepEqual(output.errors,[]);assert.match(output.code,/\.stroke_geometry\(/);
    assert.equal(exportHierarchy([{...brush,complexStrokeProperties:{...brush.complexStrokeProperties,brushName:'CUSTOM'}}]).code,null);
  }
  for(const patch of [{strokeGeometry:undefined},{strokeGeometry:[{windingRule:'NONE',data:'M0 0 L1 1'}]}]) {
    assert.equal(exportHierarchy([{...root.children[15],...patch}]).code,null);
  }
});

test('responsive auto layout compiles and matches Figma at three root sizes',()=>{
  const root=require('./responsive-layout-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_layout.rs'),'utf8'));
  assert.match(r.code,/selection_layout\(size\)/);assert.ok(!r.code.includes('Hidden excluded'));
  const cases=require('./responsive-layout-sizes.json');
  const checks=cases.map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>x+'.0')}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>x+'.0')}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-layout-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'let mut canvas=Canvas::new();draw_selection(&mut canvas,Some([480.,360.])).unwrap();assert_eq!(canvas.items().len(),17);let before=canvas.clone();assert!(draw_selection(&mut canvas,Some([-1.,360.])).is_err());assert_eq!(canvas,before);assert_eq!(selection_layout(None).unwrap(),selection_layout(Some([480.,360.])).unwrap());}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('unsupported responsive behavior gives layer-specific errors and no Rust',()=>{
  for(const patch of [
    {layoutMode:'GRID'},{layoutMode:'NONE',layoutWrap:'WRAP'},{layoutWrap:'UNKNOWN'},{counterAxisAlignItems:'BASELINE'},
    {paddingLeft:-1},{itemSpacing:-2},{minWidth:-1},{maxWidth:100},{width:NaN},
    {relativeTransform:[[2,0,0],[0,1,0]]},
    {strokesIncludedInLayout:true,strokes:[solid],strokeTopWeight:-2},
  ]) {
    const root=structuredClone(require('./responsive-layout-reference.json'));Object.assign(root,patch);
    const r=exportHierarchy([root]);assert.equal(r.code,null,JSON.stringify(patch));assert.ok(r.errors.some(e=>e.nodeId===root.id));
  }
  for(const patch of [
    {layoutSizingHorizontal:'HUG'}, {layoutSizingHorizontal:'FILL',layoutPositioning:'ABSOLUTE'},
    {layoutPositioning:'ABSOLUTE',constraints:{horizontal:'UNKNOWN',vertical:'MIN'}},
    {layoutSizingHorizontal:'BOGUS'},
    {type:'TEXT',textAutoResize:'HEIGHT'},
    {type:'VECTOR',layoutSizingHorizontal:'FILL'},
  ]) {
    const root=structuredClone(require('./responsive-layout-reference.json'));const child=root.children[0].children[0];Object.assign(child,patch);
    const r=exportHierarchy([root]);assert.equal(r.code,null,JSON.stringify(patch));assert.ok(r.errors.some(e=>e.nodeId===child.id));
  }
});

test('responsive roots can be selected fill children and reject dependent pattern sources',()=>{
  const root=structuredClone(require('./responsive-layout-reference.json'));
  root.layoutSizingHorizontal='FILL';assert.deepEqual(exportHierarchy([root]).errors,[]);
  const source=root.children[0];
  root.fills=[{type:'PATTERN',sourceNodeId:source.id,tileType:'RECTANGULAR',scalingFactor:1,spacing:{x:0,y:0},horizontalAlignment:'START'}];
  const result=exportHierarchy([root],'SRGB',new Map(),{patterns:new Map([[source.id,source]])});
  assert.equal(result.code,null);assert.ok(result.errors.some(e=>e.message.includes('pattern sources inside')));
  root.fills=[];root.children=[];
  const empty=exportHierarchy([root]);assert.deepEqual(empty.errors,[]);assert.match(empty.code,/let tree = Tree::new/);
});

test('responsive text emits native measurement and compiles without dependencies',()=>{
  const root=structuredClone(require('./responsive-text-reference.json'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_text.rs'),'utf8'));
  assert.match(r.code,/tree.solve_measured/);assert.match(r.code,/\.measure\(backend, width\)/);assert.match(r.code,/size: \[Option<f32>; 2\]/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-text-layout-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut c=Canvas::new();assert!(draw_selection(&mut c,[Some(320.),None],[0],&mut figleaf::text::NoText).is_err());assert!(c.items().is_empty());}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
  const invalid=structuredClone(require('./responsive-text-reference.json'));invalid.children[0].textAutoResize='UNKNOWN';attach(invalid);assert.equal(exportHierarchy([invalid]).code,null);
});

test('stroke-inclusive generated layout matches live Figma at two widths',()=>{
  const root=require('./responsive-strokes-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_strokes.rs'),'utf8'));
  const checks=require('./responsive-strokes-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>x+'.0')}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>x+'.0')}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-strokes-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('layout stroke paint visibility counts zero opacity and multiple paints once',()=>{
  for(const [strokes,expected] of [[[solid],1],[[{...solid,opacity:0}],1],[[solid,solid],1],[[{...solid,visible:false}],0],[[],0]]) {
    const root=structuredClone(require('./responsive-strokes-reference.json'));
    root.children=[];root.strokes=strokes;
    const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
    assert.equal((r.code.match(/strokes_included_in_layout\(true\)/g)||[]).length,expected);
  }
});
test('wrapped generated layout matches live Figma at three widths',()=>{
  const root=require('./responsive-wrap-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_wrap.rs'),'utf8'));
  const checks=require('./responsive-wrap-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>Number.isInteger(x)?x+'.0':String(x))}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>Number.isInteger(x)?x+'.0':String(x))}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-wrap-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('wrapped export validates row gaps and distribution without partial Rust',()=>{
  for(const patch of [{counterAxisSpacing:-1},{counterAxisSpacing:NaN},{counterAxisAlignContent:'BOGUS'},{layoutMode:'NONE'},{counterAxisAlignItems:'UNKNOWN'}]) {
    const root=structuredClone(require('./responsive-wrap-reference.json'));
    Object.assign(root.children[0],patch);
    const r=exportHierarchy([root]);assert.equal(r.code,null);
    assert.ok(r.errors.some(e=>e.nodeId===root.children[0].id));
  }
  const root=structuredClone(require('./responsive-wrap-reference.json'));
  root.children[0].counterAxisSpacing=null;
  assert.deepEqual(exportHierarchy([root]).errors,[]);
});
test('constrained generated layout matches live Figma at three widths',()=>{
  const root=require('./responsive-constraints-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_constraints.rs'),'utf8'));
  const checks=require('./responsive-constraints-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>Number.isInteger(x)?x+'.0':String(x))}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>Number.isInteger(x)?x+'.0':String(x))}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-constraints-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('constraints activate plain-frame responsive export and reject unsupported resizing',()=>{
  const root=structuredClone(require('./responsive-constraints-reference.json'));
  root.children.pop(); // No auto-layout descendant: constraints alone enable responsive output.
  let r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);assert.match(r.code,/fn selection_layout/);
  for(const patch of [{constraints:{horizontal:'BOGUS',vertical:'MIN'}},{type:'VECTOR',constraints:{horizontal:'SCALE',vertical:'MIN'}},{cornerSmoothing:0.5,constraints:{horizontal:'STRETCH',vertical:'MIN'}}]) {
    const copy=structuredClone(root);Object.assign(copy.children[0],patch);
    r=exportHierarchy([copy]);assert.equal(r.code,null);assert.ok(r.errors.some(e=>e.nodeId===copy.children[0].id));
  }
  root.width=0;r=exportHierarchy([root]);assert.equal(r.code,null);assert.ok(r.errors.some(e=>e.message.includes('nonzero authored parent')));
});

test('baseline export emits font measurement and rejects cyclic fill height',()=>{
  const root=structuredClone(require('./responsive-baseline-reference.json'));
  function attach(n){if(n.styledSegments)n.getStyledTextSegments=()=>n.styledSegments;(n.children||[]).forEach(attach);}attach(root);
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_baseline.rs'),'utf8'));
  assert.match(r.code,/solve_measured_with_baselines/);assert.match(r.code,/LayoutAlign::Baseline/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-baseline-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let mut canvas=Canvas::new();let before=canvas.clone();assert!(draw_selection(&mut canvas,[Some(240.),None],[0],&mut figleaf::text::NoText).is_err());assert_eq!(canvas,before);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
  root.children[0].children[0].layoutSizingVertical='FILL';
  const invalid=exportHierarchy([root]);assert.equal(invalid.code,null);assert.ok(invalid.errors.some(e=>e.message.includes('Fill-height baseline')));
});
test('vertical wrapped layout matches live Figma at three heights',()=>{
  const root=require('./responsive-vertical-wrap-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_vertical_wrap.rs'),'utf8'));
  const checks=require('./responsive-vertical-wrap-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>Number.isInteger(x)?x+'.0':String(x))}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>Number.isInteger(x)?x+'.0':String(x))}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-vertical-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('implicit border minima match live Figma at three requested sizes',()=>{
  const root=require('./responsive-border-min-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_border_min.rs'),'utf8'));
  const checks=require('./responsive-border-min-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(x=>Number.isInteger(x)?x+'.0':String(x))}])).unwrap();${boxes.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(x=>Number.isInteger(x)?x+'.0':String(x))}),${JSON.stringify(b.name)});`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-border-min-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('grid tracks, spans and rotated descendants match Figma at three sizes',()=>{
  const root=require('./responsive-grid-reference.json');
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.equal(r.code,fs.readFileSync(path.resolve(__dirname,'../examples/generated/responsive_grid.rs'),'utf8'));
  const num=x=>Number.isInteger(x)?x+'.0':String(x);
  // Figma absolute transforms lose subpixel precision far from the page origin.
  const checks=require('./responsive-grid-sizes.json').map(({size,boxes})=>`let actual=selection_layout(Some([${size.map(num)}])).unwrap();${boxes.map((b,i)=>`for (a,b) in [actual[${i}].x,actual[${i}].y,actual[${i}].w,actual[${i}].h].iter().zip([${b.rect.map(num)}]) {assert!((a-b).abs()<0.005, "{} != {} in ${b.name}",a,b);}`).join('')}`).join('\n');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-grid-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){'+checks+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('invalid grid tracks, cells and dynamic rotation produce no partial code',()=>{
  for(const mutate of [
    n=>n.gridColumnSizes[1].value=0,
    n=>n.gridColumnSizes[0].type='UNKNOWN',
    n=>n.gridRowGap=-1,
    n=>n.children[1].gridColumnSpan=99,
    n=>n.children[1].gridColumnSpan=0,
    n=>n.children[1].gridChildHorizontalAlign='UNKNOWN',
    n=>n.gridColumnSizes[1].type='HUG',
    n=>n.children[0].layoutSizingHorizontal='FILL',
    n=>n.children[0].relativeTransform=[[2,0,0],[0,1,0]],
  ]) {
    const root=structuredClone(require('./responsive-grid-reference.json'));mutate(root);
    const result=exportHierarchy([root]);assert.equal(result.code,null);assert.ok(result.errors.length);
  }
});

test('flipped ellipses in live window controls export and land where Figma draws them',async()=>{
  // Snapshot of Abner v2's HeaderBar window controls (2026-12-13): each
  // ellipse is flipped vertically, relativeTransform [[1,0,x],[0,-1,21]].
  const snapshot=JSON.parse(fs.readFileSync(path.join(__dirname,'live-window-controls-snapshot.json'),'utf8'));
  const r=await require('./cli').exportSnapshot(snapshot);
  assert.deepEqual(r.errors,[]);
  assert.equal((r.code.match(/\.flip_vertical\(\)/g)||[]).length,3);
  assert.doesNotMatch(r.code,/\.rotation\(/);
  // Figma's absolute render bounds of the three ellipses, root-relative.
  const checks=[8,26,44].map((x,i)=>`let b=boxes[${i+1}];assert_eq!(Transform::new([[1.0,0.0,b.x],[0.0,-1.0,b.y]]).bounds(Rect::new(0.0,0.0,b.w,b.h)),Rect::new(${x}.0,11.0,10.0,10.0));`).join('');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-flip-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let boxes=selection_layout(None).unwrap();'+checks+'let mut c=Canvas::new();draw_selection(&mut c,None).unwrap();assert_eq!(c.items().len(),4);}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('responsive flips keep rotation and still reject scale and skew',()=>{
  const row=child=>node({type:'FRAME',name:'Row',fills:[],layoutMode:'HORIZONTAL',layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED',itemSpacing:0,paddingTop:0,paddingRight:0,paddingBottom:0,paddingLeft:0,primaryAxisAlignItems:'MIN',counterAxisAlignItems:'MIN',children:[child]});
  const dot=t=>node({type:'ELLIPSE',name:'Dot',width:10,height:10,relativeTransform:t,layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED'});
  // Flip horizontal is a vertical flip after a 180 degree rotation.
  const h=exportHierarchy([row(dot([[-1,0,10],[0,1,0]]))]);
  assert.deepEqual(h.errors,[]);
  assert.match(h.code,/\.rotation\(180\.0\)\.flip_vertical\(\)/);
  const r=exportHierarchy([row(dot([[0,-1,0],[-1,0,10]]))]);
  assert.deepEqual(r.errors,[]);
  assert.match(r.code,/\.rotation\(90\.0\)\.flip_vertical\(\)/);
  for(const t of [[[2,0,0],[0,1,0]],[[1,0.5,0],[0,1,0]],[[1,0,0],[0,-2,0]]]) {
    const bad=exportHierarchy([row(dot(t))]);
    assert.equal(bad.code,null);
    assert.ok(bad.errors.some(e=>e.message==='Responsive scaled or skewed nodes are unsupported.'));
  }
});

test('component slots export like frames, in auto layout',()=>{
  const slot=node({type:'SLOT',name:'Slot 4',fills:[],width:20,height:20,clipsContent:false,layoutMode:'HORIZONTAL',layoutSizingHorizontal:'HUG',layoutSizingVertical:'FIXED',itemSpacing:0,paddingTop:2,paddingRight:2,paddingBottom:2,paddingLeft:2,primaryAxisAlignItems:'MIN',counterAxisAlignItems:'CENTER',relativeTransform:[[1,0,4],[0,1,4]],children:[node({name:'Glyph',width:16,height:16,relativeTransform:[[1,0,2],[0,1,2]],layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED'})]});
  const root=node({type:'INSTANCE',name:'HeaderBar Button',fills:[],width:28,height:28,layoutMode:'HORIZONTAL',layoutSizingHorizontal:'HUG',layoutSizingVertical:'FIXED',itemSpacing:0,paddingTop:4,paddingRight:4,paddingBottom:4,paddingLeft:4,primaryAxisAlignItems:'MIN',counterAxisAlignItems:'CENTER',children:[slot]});
  const r=exportHierarchy([root]);
  assert.deepEqual(r.errors,[]);
  assert.ok(r.code.includes('HeaderBar Button / Slot 4 / Glyph'));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-slot-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+'\nfn main(){let b=selection_layout(None).unwrap();assert_eq!(b[0],Rect::new(0.0,0.0,28.0,28.0));assert_eq!(b[1],Rect::new(4.0,4.0,20.0,20.0));assert_eq!(b[2],Rect::new(6.0,6.0,16.0,16.0));}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

// Synthetic: built from Figma's documented group rules (children's transforms
// and constraints name the container frame; a group's bounds are its
// children's union), not compared beside a Figma export.
function compileAndRun(code, body, label) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),`figleaf-${label}-`));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    fs.writeFileSync(path.join(tmp,'main.rs'),code+'\nfn main(){'+body+'}');
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
const f32=x=>Number.isInteger(x)?x+'.0':String(x);
function group(id, name, children) {
  const xs=children.map(c=>c.relativeTransform[0][2]), ys=children.map(c=>c.relativeTransform[1][2]);
  const x=Math.min(...xs), y=Math.min(...ys);
  const w=Math.max(...children.map(c=>c.relativeTransform[0][2]+c.width))-x, h=Math.max(...children.map(c=>c.relativeTransform[1][2]+c.height))-y;
  return {id,name,type:'GROUP',visible:true,opacity:1,blendMode:'PASS_THROUGH',relativeTransform:[[1,0,x],[0,1,y]],width:w,height:h,effects:[],layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED',children};
}
test('group children keep their container-relative transforms in static export',()=>{
  const child=node({id:'3:3',relativeTransform:[[1,0,50],[0,1,40]],width:10,height:10});
  const root=node({id:'4:4',type:'FRAME',fills:[],children:[group('2:2','G',[child])]});
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Rect::new\(0.0, 0.0, 10.0, 10.0\)\)\.fill\(\[[^\]]*\]\)\.transform\(Transform::new\(\[\[1.0, 0.0, 50.0\], \[0.0, 1.0, 40.0\]\]\)\)/);
});
test('responsive groups follow their children’s constraints against the frame',()=>{
  const root=structuredClone(require('./responsive-constraints-reference.json'));
  const sizes=require('./responsive-constraints-sizes.json');
  const [topRight,center]=root.children.splice(1,2);
  root.children.splice(1,0,group('9:1','Group',[topRight,center]));
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.match(r.code,/let group_2 = figleaf::layout::group_bounds\(group_2_frame, &\[\(solved\.transform\(node_3\), solved\[node_3\]\), \(solved\.transform\(node_4\), solved\[node_4\]\)\]\)\?;/);
  const checks=sizes.map(({size,boxes})=>{
    const [tr,c]=[boxes[2].rect,boxes[3].rect];
    const union=[Math.min(tr[0],c[0]),Math.min(tr[1],c[1])];union.push(Math.max(tr[0]+tr[2],c[0]+c[2])-union[0],Math.max(tr[1]+tr[3],c[1]+c[3])-union[1]);
    const expected=[boxes[0],boxes[1],{name:'Group',rect:union},...boxes.slice(2)];
    return `let actual=selection_layout(Some([${size.map(f32)}])).unwrap();${expected.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(f32)}),${JSON.stringify(b.name)});`).join('')}`;
  }).join('\n');
  compileAndRun(r.code,checks,'group-constraints');
});
test('responsive groups in auto layout move as one fixed item',()=>{
  const root=structuredClone(require('./responsive-layout-reference.json'));
  const sizes=require('./responsive-layout-sizes.json');
  const header=root.children[0], icon=header.children[0];
  header.children[0]=group('9:2','Icon group',[icon]);
  icon.layoutPositioning='AUTO';
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  const checks=sizes.map(({size,boxes})=>{
    const expected=[boxes[0],boxes[1],{name:'Icon group',rect:boxes[2].rect},...boxes.slice(2)];
    return `let actual=selection_layout(Some([${size.map(f32)}])).unwrap();${expected.map((b,i)=>`assert_eq!(actual[${i}],Rect::new(${b.rect.map(f32)}),${JSON.stringify(b.name)});`).join('')}`;
  }).join('\n');
  compileAndRun(r.code,checks,'group-flow');
  icon.layoutSizingHorizontal='FILL';icon.layoutPositioning='AUTO';
  let bad=exportHierarchy([root]);assert.equal(bad.code,null);
  icon.layoutSizingHorizontal='FIXED';icon.minWidth=40;
  bad=exportHierarchy([root]);assert.equal(bad.code,null);assert.ok(bad.errors.some(e=>e.message.includes('keep their size')));
  const lone=group('9:3','Root group',[structuredClone(require('./responsive-constraints-reference.json'))]);
  bad=exportHierarchy([lone]);assert.equal(bad.code,null);assert.ok(bad.errors.some(e=>e.message.includes('Select the frame containing')));
});

// Synthetic, from Figma's documented rules: a rotated group's box is the
// smallest box in its own orientation around its children.
const rot=(deg,x,y)=>{const r=deg*Math.PI/180,c=Math.round(Math.cos(r)*1e9)/1e9,s=Math.round(Math.sin(r)*1e9)/1e9;return [[c,s,x],[-s,c,y]];};
const apply=(m,p)=>[m[0][0]*p[0]+m[0][1]*p[1]+m[0][2],m[1][0]*p[0]+m[1][1]*p[1]+m[1][2]];
// The group's box in orientation `m` (translation ignored) around children
// given as [transform, w, h]: returns [origin x, origin y, w, h].
function orientedBox(m, children) {
  const lin=[[m[0][0],m[0][1],0],[m[1][0],m[1][1],0]], inv=[[lin[0][0],lin[1][0],0],[lin[0][1],lin[1][1],0]]; // orthonormal
  const pts=children.flatMap(([t,w,h])=>[[0,0],[w,0],[0,h],[w,h]].map(p=>apply(inv,apply(t,p))));
  const lo=[0,1].map(a=>Math.min(...pts.map(p=>p[a]))), hi=[0,1].map(a=>Math.max(...pts.map(p=>p[a])));
  return [...apply(lin,lo),hi[0]-lo[0],hi[1]-lo[1]];
}
function rotatedGroup(id, deg, children) {
  const m=rot(deg,0,0), [x,y,w,h]=orientedBox(m,children.map(c=>[c.relativeTransform,c.width,c.height]));
  m[0][2]=x;m[1][2]=y;
  return {...group(id,'Rotated group',children),relativeTransform:m,width:w,height:h};
}
const near=(code,label)=>`for (a,b) in [actual.x,actual.y,actual.w,actual.h].into_iter().zip(${code}) { assert!((a-b).abs()<1e-3, "{}: {:?}", ${JSON.stringify(label)}, actual); }`;
test('rotated responsive groups measure their children in their own orientation',()=>{
  const root=structuredClone(require('./responsive-constraints-reference.json'));
  const [topLeft]=root.children.splice(0,1);
  const tilted=node({id:'9:4',name:'Tilted',relativeTransform:rot(30,40,60),width:30,height:10});
  const g=rotatedGroup('9:5',30,[tilted,topLeft]);
  root.children.unshift(g);
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  // Fixed MIN children don't move, so the group keeps its authored box at every size.
  const body=[[300,300],[240,240],[420,360]].map(size=>`let boxes=selection_layout(Some([${size.map(f32)}])).unwrap();let actual=boxes[1];${near(`[${[g.relativeTransform[0][2],g.relativeTransform[1][2],g.width,g.height].map(f32)}]`,'group')}`).join('\n');
  compileAndRun(r.code,body,'rotated-group');
  const flipped=structuredClone(root);flipped.children[0].relativeTransform=[[1,0,g.relativeTransform[0][2]],[0,-1,g.relativeTransform[1][2]]];
  assert.deepEqual(exportHierarchy([flipped]).errors,[]);
});
test('rotated groups in auto layout rotate their layers with them',()=>{
  const root=structuredClone(require('./responsive-layout-reference.json'));
  const sizes=require('./responsive-layout-sizes.json');
  const header=root.children[0], icon=header.children[0];
  // Rotating the 24×24 icon and its group 90° about the icon's centre keeps the
  // same envelope, so flow is unchanged; the origin moves to a corner.
  const [x,y]=[icon.relativeTransform[0][2],icon.relativeTransform[1][2]];
  icon.relativeTransform=rot(90,x,y+24);
  header.children[0]={...group('9:6','Icon group',[icon]),relativeTransform:rot(90,x,y+24),width:24,height:24};
  const r=exportHierarchy([root]);assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Icon group[^\n]*\n[^\n]*\.rotation\(90\.0\)/);
  const body=sizes.map(({size,boxes})=>{const b=boxes[2].rect;const e=`[${[b[0],b[1]+24,24,24].map(f32)}]`;return `let boxes=selection_layout(Some([${size.map(f32)}])).unwrap();let actual=boxes[2];${near(e,'group')}let actual=boxes[3];${near(e,'icon')}`;}).join('\n');
  compileAndRun(r.code,body,'rotated-flow-group');
});

// Synthetic: a button with an icon slot, two labels of one name and a mixed run.
function control() {
  const auto={layoutMode:'HORIZONTAL',itemSpacing:4,layoutSizingHorizontal:'HUG',layoutSizingVertical:'FIXED',counterAxisAlignItems:'CENTER'};
  const label=(id,characters,x)=>text({id,name:'#label',characters,relativeTransform:[[1,0,x],[0,1,4]],width:40,height:16,textAutoResize:'WIDTH_AND_HEIGHT',layoutSizingHorizontal:'HUG',layoutSizingVertical:'HUG'});
  const glyph=node({id:'2:3',name:'Vector',type:'VECTOR',width:8,height:8,fillGeometry:[{windingRule:'NONZERO',data:'M0 0 L8 0 L8 8 Z'}],vectorPaths:[]});
  const icon=node({id:'2:2',name:'#icon',type:'INSTANCE',width:16,height:16,relativeTransform:[[1,0,4],[0,1,4]],fills:[],layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED',clipsContent:true,children:[glyph]});
  return node({id:'2:1',name:'Button',type:'FRAME',width:108,height:24,...auto,children:[icon,label('2:4','Save',24),label('2:5','As',68)]});
}
test('named boxes and app inputs: texts, icons and their defaults',()=>{
  const plain=exportHierarchy([control()]);assert.deepEqual(plain.errors,[]);
  assert.match(plain.code,/pub const ROOT: usize = 0;\n    pub const ICON: usize = 1;\n    pub const VECTOR: usize = 2;\n    pub const LABEL: usize = 3;\n    pub const LABEL_2: usize = 4;/);
  assert.doesNotMatch(plain.code,/Inputs/);
  const r=exportHierarchy([control()],'SRGB',new Map(),{inputs:true});assert.deepEqual(r.errors,[]);
  assert.match(r.code,/Self \{ icon: None, label: "Save", label_2: "As" \}/);
  assert.equal((r.code.match(/TextRun::new\(inputs\.label\)/g)||[]).length,1,'measured with the app’s words');
  assert.equal((r.code.match(/Text::new\(inputs\.label,/g)||[]).length,1,'and drawn with them');
  const still=exportHierarchy([text({name:'2nd type'})],'SRGB',new Map(),{inputs:true});assert.deepEqual(still.errors,[]);
  assert.match(still.code,/draw_selection\(canvas: &mut Canvas, inputs: &Inputs, fonts/);assert.match(still.code,/pub _2nd_type: &'a str/);
  assert.match(exportHierarchy([text({name:'Type'})],'SRGB',new Map(),{inputs:true}).code,/pub type_: &'a str/);
  const none=exportHierarchy([node()],'SRGB',new Map(),{inputs:true});assert.equal(none.code,exportHierarchy([node()]).code);
  const lean=exportHierarchy([control()],'SRGB',new Map(),{hostIcons:true,compact:true,mapping:true});
  assert.deepEqual(lean.errors,[]);
  assert.deepEqual(lean.items,[{node:0},{node:1},{node:1,icon:'icon'},{node:3},{node:4}]);
  assert.deepEqual(lean.nodeIds,['2:1','2:2','2:3','2:4','2:5']);
  assert.doesNotMatch(lean.code,/impl Default|if let Some\(icon\)|VectorPath::new|Sizing::Fixed|\.min\(\[0.0, 0.0/);
  const label=control();label.children.shift();
  const words=exportHierarchy([label],'SRGB',new Map(),{hostIcons:true});
  assert.match(words.code,/impl Default/);
  assert.equal(words.code,exportHierarchy([label],'SRGB',new Map(),{inputs:true}).code);
  const frame=control();frame.strokes=[solid];frame.strokeTopWeight=1;
  const split=exportHierarchy([frame],'SRGB',new Map(),{hostIcons:true,compact:true,mapping:true});
  assert.match(split.code,/frame_background/);
  assert.equal(split.items.at(-1).node,0);
  const plainIcon=control();plainIcon.children[0].clipsContent=false;
  const unclipped=exportHierarchy([plainIcon],'SRGB',new Map(),{hostIcons:true});
  assert.match(unclipped.code,/canvas.append_at\(icon.clone/);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'figleaf-inputs-'));
  try {
    execFileSync('rustc',['--edition=2024','--crate-name=figleaf','--crate-type=rlib',path.resolve(__dirname,'../src/lib.rs'),'-o',path.join(tmp,'libfigleaf.rlib')]);
    // Words as wide as they are long, so the layout shows whose were measured.
    fs.writeFileSync(path.join(tmp,'main.rs'),r.code+`
mod compact {
${lean.code}
}
struct Wide;
impl figleaf::text::Backend for Wide {
    fn raster(&mut self,_:&str,_:figleaf::text::Style,_:f32,_:f32)->Result<figleaf::text::Mask,figleaf::Error>{Err(figleaf::Error("measure only"))}
    fn measure(&mut self,t:&str,_:figleaf::text::Style)->Result<figleaf::text::Metrics,figleaf::Error>{Ok(figleaf::text::Metrics{advance:t.chars().count() as f64*10.,ascent:10.,descent:2.,baseline:10.,glyphs:1,lines:1})}
    fn measure_runs(&mut self,r:&[figleaf::text::TextRun])->Result<figleaf::text::Metrics,figleaf::Error>{Ok(figleaf::text::Metrics{advance:r.iter().map(|r|r.text.chars().count()).sum::<usize>() as f64*10.,ascent:10.,descent:2.,baseline:10.,glyphs:1,lines:1})}
}
fn main(){
    let mut icon=Canvas::new();icon.shape(Shape::rect(Rect::new(0.,0.,16.,16.)));
    let inputs=Inputs{label:"Save everything",icon:Some(&icon),..Default::default()};
    let a=selection_layout([None,None],&Inputs::default(),[0],&mut Wide).unwrap();
    let b=selection_layout([None,None],&inputs,[0],&mut Wide).unwrap();
    assert!(b[node::LABEL].w>a[node::LABEL].w&&b[node::LABEL_2].w==a[node::LABEL_2].w);
    let mut c=Canvas::new();draw_selection(&mut c,[None,None],&inputs,[0],&mut Wide).unwrap();
    let placed=c.items().iter().filter_map(|i|match i{figleaf::paint::Item::Shape(s)=>Some(s),_=>None}).find(|s|s.rect.w==16.&&s.transform.point([0.,0.])==[b[node::ICON].x,b[node::ICON].y]&&!s.clips.is_empty());
    // Move this fixture's authored glyph back to slot coordinates. The
    // host path must restore the same translation and the same frame clip.
    let mut fallback=Canvas::new();
    draw_selection(&mut fallback,[None,None],&Inputs::default(),[0],&mut Wide).unwrap();
    let figleaf::paint::Item::Shape(mut glyph)=fallback.items()[2].clone() else {panic!()};
    let origin=glyph.transform.point([0.,0.]);
    let local=Transform::translation(-origin[0],-origin[1]);
    glyph.transform=local.compose(glyph.transform);
    glyph.clip_transform=local.compose(glyph.clip_transform);
    glyph.clips.clear();
    let mut artwork=Canvas::new();
    artwork.shape(glyph);
    let mut restored=Canvas::new();
    let supplied=compact::Inputs{icon:&artwork,label:"Save",label_2:"As"};
    compact::draw_selection(&mut restored,[None,None],&supplied,[0],&mut Wide).unwrap();
    assert_eq!(restored,fallback);
    for count in [0,1,3] {
        let mut supplied=Canvas::new();
        for _ in 0..count {supplied.shape(Shape::rect(Rect::new(0.,0.,16.,16.)));}
        let mut expected=Canvas::new();
        draw_selection(&mut expected,[None,None],&Inputs{icon:Some(&supplied),..inputs},[0],&mut Wide).unwrap();
        let fields=compact::Inputs{icon:&supplied,label:inputs.label,label_2:inputs.label_2};
        let mut actual=Canvas::new();
        let boxes=compact::draw_with_layout(&mut actual,[None,None],&fields,[0],&mut Wide).unwrap();
        assert_eq!(boxes,b);
        assert_eq!(actual,expected);
        assert_eq!(actual.items().len(),4+count);
        assert!(matches!(actual.items()[2+count],figleaf::paint::Item::Text(_)));
    }
    assert!(placed.is_some());
}`);
    execFileSync('rustc',['--edition=2024',path.join(tmp,'main.rs'),'--extern',`figleaf=${path.join(tmp,'libfigleaf.rlib')}`,'-o',path.join(tmp,'main')]);execFileSync(path.join(tmp,'main'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

// Synthetic. Found on Abner's timeline: a clip's ground, its waveform left out.
test('an empty frame solves at the size it is given',()=>{
  const round={topLeftRadius:6,topRightRadius:6,bottomLeftRadius:6,bottomRightRadius:6};
  const frame=props=>node({type:'COMPONENT',name:'Ground',layoutMode:'NONE',strokes:[solid],strokeWeight:2,strokeAlign:'INSIDE',relativeTransform:[[1,0,20],[0,1,20]],...round,...props});
  for(const children of [undefined,[],[node({visible:false})]]) {
    const r=exportHierarchy([frame({children})]);
    assert.deepEqual(r.errors,[]);
    assert.match(r.code,/draw_selection\(canvas: &mut Canvas, size: Option<\[f32; 2\]>\) -> Result/);
    assert.match(r.code,/pub const ROOT: usize = 0;/);
  }
  compileAndRun('#![deny(warnings)]\n'+exportHierarchy([frame({minWidth:12})]).code,`
    assert_eq!(selection_layout(None).unwrap(),[Rect::new(0.,0.,100.,40.)]);
    assert_eq!(selection_layout(Some([250.,30.])).unwrap(),[Rect::new(0.,0.,250.,30.)]);
    assert_eq!(selection_layout(Some([5.,30.])).unwrap(),[Rect::new(0.,0.,12.,30.)]);
    let mut c=Canvas::new();draw_selection(&mut c,Some([250.,30.])).unwrap();
    let figleaf::paint::Item::Shape(s)=&c.items()[0] else {panic!()};
    assert_eq!((c.items().len(),s.rect,s.radii),(1,Rect::new(0.,0.,250.,30.),[6.;4]));`,'surface');
  // What was resolved at the authored size, or placed by its own rotation, keeps it.
  for(const fixed of [node(),frame({relativeTransform:[[0,-1,0],[1,0,0]]}),frame({children:[node()]})]) {
    const r=exportHierarchy([fixed]);
    assert.deepEqual(r.errors,[]);
    assert.match(r.code,/draw_selection\(canvas: &mut Canvas\) \{/);
  }
});

const wide=`
    struct Wide;
    impl figleaf::text::Backend for Wide {
        fn raster(&mut self,_:&str,_:figleaf::text::Style,_:f32,_:f32)->Result<figleaf::text::Mask,figleaf::Error>{Err(figleaf::Error("measure only"))}
        fn measure(&mut self,t:&str,_:figleaf::text::Style)->Result<figleaf::text::Metrics,figleaf::Error>{Ok(figleaf::text::Metrics{advance:t.chars().count() as f64*10.,ascent:10.,descent:3.,baseline:10.,glyphs:1,lines:1})}
        fn measure_runs(&mut self,r:&[figleaf::text::TextRun])->Result<figleaf::text::Metrics,figleaf::Error>{Ok(figleaf::text::Metrics{advance:r.iter().map(|r|r.text.chars().count()).sum::<usize>() as f64*10.,ascent:10.,descent:3.,baseline:10.,glyphs:1,lines:1})}
        fn natural_line_height(&mut self,_:figleaf::text::Style)->Result<f32,figleaf::Error>{Ok(13.)}
    }`;
// Live layers of Abner's pipeline: a hint in a plain frame, which Figma calls
// FIXED, and a name in a row, which it calls FILL. Both hug their words there.
test('auto-width text sizes to its words whatever its layout sizing reads',async()=>{
  const {exportSnapshot}=require('./cli.js');
  const live=async name=>{const r=await exportSnapshot(structuredClone(require(name)),{hostFonts:true,inputs:true});assert.equal(r.errors.length,0,JSON.stringify(r.errors));return r.code;};
  const wire=await live('./live-wire-snapshot.json'), output=await live('./live-node-snapshot.json');
  compileAndRun(wire,wide+`
    let a=selection_layout([None,None],&Inputs::default(),[0],&mut Wide).unwrap();
    let b=selection_layout([None,None],&Inputs{hint:"Add a processor here",..Default::default()},[0],&mut Wide).unwrap();
    assert_eq!((a[node::HINT].x,a[node::HINT].y,a[node::HINT].w),(44.,0.5,80.));
    assert_eq!((b[node::HINT].x,b[node::HINT].w,b[node::ROOT].w),(44.,200.,244.));`,'live-wire');
  compileAndRun(output,wide+`
    let a=selection_layout([None,None],&Inputs::default(),[0,1],&mut Wide).unwrap();
    let b=selection_layout([None,None],&Inputs{name:"Out",..Default::default()},[0,1],&mut Wide).unwrap();
    assert_eq!((a[node::NAME].w,b[node::NAME].w),(70.,30.));
    assert_eq!((b[node::SUMMARY].x,b[node::SUMMARY].h),(a[node::SUMMARY].x-40.,a[node::NAME].h));`,'live-node');
});
test('text sizing outside auto layout: auto height, and the side it grows from',()=>{
  const row=node({id:'4:2',name:'Row',type:'FRAME',width:10,height:10,layoutMode:'HORIZONTAL',layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED',children:[]});
  const plain=props=>node({id:'4:1',name:'Card',type:'FRAME',width:200,height:80,layoutMode:'NONE',children:[row,text({id:'4:3',name:'Body',width:90,height:16,relativeTransform:[[1,0,8],[0,1,8]],layoutSizingHorizontal:'FIXED',layoutSizingVertical:'FIXED',...props})]});
  const tall=exportHierarchy([plain({textAutoResize:'HEIGHT'})]);assert.deepEqual(tall.errors,[]);
  assert.match(tall.code,/Node::fixed\(\[90\.0, 16\.0\]\)\.width\(Sizing::Fixed\)\.height\(Sizing::Hug\)/);
  assert.deepEqual(exportHierarchy([plain({textAutoResize:'WIDTH_AND_HEIGHT'})]).errors,[]);
  for(const textAlignHorizontal of ['CENTER','RIGHT']) {
    const r=exportHierarchy([plain({textAutoResize:'WIDTH_AND_HEIGHT',textAlignHorizontal})]);
    assert.equal(r.code,null);assert.match(r.errors[0].message,/auto-layout parent/);
    assert.deepEqual(exportHierarchy([plain({textAutoResize:'NONE',textAlignHorizontal})]).errors,[]);
  }
});

test('item mapping counts only top-level mask and composite groups',()=>{
  const root=control();
  const options={hostIcons:true,compact:true,mapping:true};
  root.children=[node({id:'m',isMask:true,maskType:'ALPHA'}),node({id:'content'})];
  const mask=exportHierarchy([root],'SRGB',new Map(),options);
  assert.deepEqual(mask.errors,[]);
  assert.match(mask.code,/canvas.masked/);
  assert.deepEqual(mask.items,[{node:0},{node:1}]);
  const child=control();
  child.id='inner';
  child.opacity=0.4;
  root.children=[child,node({id:'sibling'})];
  const group=exportHierarchy([root],'SRGB',new Map(),options);
  assert.deepEqual(group.errors,[]);
  assert.match(group.code,/canvas.composite/);
  assert.deepEqual(group.items,[{node:0}]);
  assert.equal(group.opacity[1],0.4);
});
