/* Read-only Figma selection -> Rust. No Figma mutations, network, or storage.
 * Kept independent of the UI so the same validator is exercised by tests. */
function exportHierarchy(selection, colorProfile = 'SRGB', verifiedBindings = new Map(), resources = {}) {
  const { hostIcons = false, compact = false, moduleBody = false } = resources;
  const exposeInputs = resources.inputs || hostIcons;
  // Only items appended to the caller's canvas have top-level indices.
  // A composite or mask is one item, regardless of the size of its contents.
  const items = [];
  function item(target, n, icon) {
    if (resources.mapping && target === 'canvas' && responsive && !patternStack.size) {
      items.push({node: layoutNodes.get(n), ...(icon ? {icon} : {})});
    }
  }
  const errors = [], lines = [], fonts = [];
  const layoutNodes = new Map(), layoutLines = [], groupBounds = new Map(), layoutRects = new WeakMap(), layoutTransforms = new WeakMap();
  let responsive = false;
  const measuredText = new Map(), baselineText = new Set(), fixedHeight = new Set();
  let maskIndex = 0, compositeIndex=0, unicodeText=false;
  const rustWords=new Set('as async await box break const continue crate dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut priv pub ref return self static struct super trait true try type typeof unsafe unsized use virtual where while yield abstract become do override'.split(' '));
  const latinChar=c=>{const p=c.codePointAt(0);return p>=0x20&&p<=0x7e||p>=0xa0&&p<=0xac||p>=0xae&&p<=0x24f||p>=0x2010&&p<=0x2027||p>=0x2030&&p<=0x205e||p>=0x20a0&&p<=0x20bf||p>=0x2100&&p<=0x22ff;};
  const supportedChar=c=>{const p=c.codePointAt(0);return p>=0x20&&!(p>=0x7f&&p<=0x9f)&&!(p>=0xd800&&p<=0xdfff)&&![0xad,0x61c,0x180e,0x20e3,0xfeff].includes(p)&&!(p>=0x200e&&p<=0x200f)&&!(p>=0x2029&&p<=0x202e)&&!(p>=0x2066&&p<=0x2069)&&!(p>=0xfff9&&p<=0xfffb)&&!(p>=0xfdd0&&p<=0xfdef)&&(p&0xffff)<0xfffe;};
  const imageNames=new Map(), patternNames=new Map(), patternStack=new Set();
  if (!['SRGB', 'LEGACY'].includes(colorProfile)) return { code: null, errors: [{ path: 'Document', message: `Unsupported color profile: ${colorProfile}. figleaf uses sRGB.` }] };
  const fail = (node, path, message) => errors.push({ nodeId: node.id, path, message });
  if (selection.length !== 1) return { code: null, errors: [{ path: 'Selection', message: 'Select exactly one hierarchy root.' }] };
  const number = value => {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e7) throw Error('Invalid or out-of-range numeric value.');
    // Emit the shortest decimal that preserves figleaf's f32 value. Figma
    // returns doubles even for f32 colors; printing all digits fails Clippy.
    const f = Math.fround(value);
    let rounded = f;
    for (let digits = 1; digits <= 9; digits++) {
      const candidate = Number(f.toPrecision(digits));
      if (Math.fround(candidate) === f) { rounded = candidate; break; }
    }
    const s = String(Object.is(rounded, -0) ? 0 : rounded);
    return /[.eE]/.test(s) ? s : s + '.0';
  };
  const array = values => '[' + values.map(number).join(', ') + ']';
  const string = value => '"' + [...value].map(c => {
    if (c === '"' || c === '\\') return '\\' + c;
    const cp = c.codePointAt(0);
    return cp < 32 || cp === 127 || cp === 0x2028 || cp === 0x2029 ? '\\u{' + cp.toString(16) + '}' : c;
  }).join('') + '"';
  // A Rust name for a layer, from the last part of its Figma name.
  const layerName = (value, fallback, taken) => {
    let base = String(value).split('/').pop().replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || fallback;
    if (/^\d/.test(base)) base = '_' + base;
    if (rustWords.has(base)) base += '_';
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
    taken.add(name);
    return name;
  };
  // What the host fills in (`resources.inputs`): each text's words and each
  // icon, by layer name.
  const inputs = [], inputNames = new Set();
  const addInput = (n, path, kind, authored) => {
    const name = layerName(n.name, kind, inputNames);
    inputs.push({ name, kind, authored, path, width: n.width, height: n.height });
    return name;
  };
  const paintless = n => ['fills', 'strokes', 'effects'].every(k => !Array.isArray(n[k]) || n[k].every(p => p.visible === false));
  // An icon: an instance with no paint, layout or words of its own, only shapes.
  const isIcon = n => {
    const artwork = c => c.visible === false || (c.type !== 'TEXT' && c.type !== 'INSTANCE' && !c.isMask
      && [c.fills, c.strokes].every(l => !Array.isArray(l) || l.every(p => !['IMAGE', 'PATTERN'].includes(p.type)))
      && (c.children || []).every(artwork));
    return n.type === 'INSTANCE' && !n.isMask && (n.layoutMode ?? 'NONE') === 'NONE' && paintless(n)
      && (n.children || []).some(c => c.visible !== false) && n.children.every(artwork);
  };
  const comment = value => String(value).replace(/[\r\n\u2028\u2029]/g, ' ');
  const rect = r => layoutRects.get(r) || `Rect::new(${r.map(number).join(', ')})`;
  const color = (c, opacity = 1) => array([c.r, c.g, c.b, (c.a ?? 1) * opacity]);
  const blendModes={NORMAL:'Normal',PASS_THROUGH:'PassThrough',MULTIPLY:'Multiply',SCREEN:'Screen',OVERLAY:'Overlay',DARKEN:'Darken',LIGHTEN:'Lighten',COLOR_DODGE:'ColorDodge',COLOR_BURN:'ColorBurn',HARD_LIGHT:'HardLight',SOFT_LIGHT:'SoftLight',DIFFERENCE:'Difference',EXCLUSION:'Exclusion',HUE:'Hue',SATURATION:'Saturation',COLOR:'Color',LUMINOSITY:'Luminosity',LINEAR_BURN:'LinearBurn',LINEAR_DODGE:'LinearDodge'};
  const blended = p=>p.visible!==false && p.blendMode && p.blendMode!=='NORMAL';
  const needsComposite=n=>n.visible!==false && ((!n.isMask&&n.opacity!==undefined&&n.opacity!==1)||(!['NORMAL','PASS_THROUGH',undefined].includes(n.blendMode))||[...(Array.isArray(n.fills)?n.fills:[]),...(Array.isArray(n.strokes)?n.strokes:[])].some(blended)||(Array.isArray(n.effects)&&n.effects.some(e=>e.visible!==false&&(blended(e)||n.children?.length||['LAYER_BLUR','BACKGROUND_BLUR'].includes(e.type))))||(n.type==='TEXT'&&n.getStyledTextSegments&&n.getStyledTextSegments(['fills']).some(s=>visible(s.fills||[]).some(blended)))||(n.children||[]).some(needsComposite));
  const shadowCode=e=>`Shadow::${e.type==='INNER_SHADOW'?'inner':'drop'}(${color(e.color)}, ${array([e.offset.x,e.offset.y])}, ${number(e.radius)}).spread(${number(e.spread ?? 0)})${e.showShadowBehindNode?'.show_behind()':''}`;
  const gradientCode = p => (p.type==='GRADIENT_LINEAR' ? `LinearGradient::transform(${array(p.gradientTransform[0])})` : `Gradient::${p.type.slice(9).toLowerCase()}([${p.gradientTransform.map(array).join(', ')}])`) + p.gradientStops.map(s=>`.stop(${number(s.position)}, ${color(s.color)})`).join('') + `.opacity(${number(p.opacity ?? 1)})`;
  function imageCode(p) {
    const pixels=resources.images?.get(p.imageHash);
    if (!pixels || !Number.isInteger(pixels.width) || !Number.isInteger(pixels.height) || pixels.width<=0 || pixels.height<=0 || pixels.width*pixels.height>1000000 || pixels.rgba.length!==pixels.width*pixels.height*4 || Array.from(pixels.rgba).some(v=>!Number.isInteger(v)||v<0||v>255)) throw Error('Image pixels are missing, invalid or exceed the 1-million-pixel export limit.');
    if (!imageNames.has(p.imageHash)) {const name=`image_${imageNames.size}`;imageNames.set(p.imageHash,name);lines.push(`    let ${name} = Image::new([${pixels.width}, ${pixels.height}], vec![${Array.from(pixels.rgba).join(',')}]);`);}
    const mode=p.scaleMode==='CROP' ? `ImageScaleMode::Crop(${matrix(p.imageTransform)})` : p.scaleMode==='TILE' ? `ImageScaleMode::Tile(${number(p.scalingFactor ?? 1)})` : `ImageScaleMode::${p.scaleMode==='FIT'?'Fit':'Fill'}`;
    return `Paint::Image(ImagePaint::new(${imageNames.get(p.imageHash)}.clone()).scale_mode(${mode}).rotation(${number(p.rotation ?? 0)}).opacity(${number(p.opacity ?? 1)}))`;
  }
  function patternCode(p) {
    const source=resources.patterns?.get(p.sourceNodeId);
    if (!source) throw Error('Pattern source is unavailable.');
    if(responsive && [...layoutNodes.keys()].some(n=>n.id===source.id))throw Error('Responsive pattern sources inside the selection are unsupported.');
    if(source.visible===false || !(source.width>0 && source.height>0))throw Error('Pattern source must be visible and have nonzero dimensions.');
    if (patternStack.has(p.sourceNodeId) || patternStack.size>=8) throw Error('Cyclic or deeply nested pattern source.');
    if (!patternNames.has(p.sourceNodeId)) {
      if(patternNames.size>=32) throw Error('More than 32 pattern sources.');
      const name=`pattern_${patternNames.size}`;patternNames.set(p.sourceNodeId,name);patternStack.add(p.sourceNodeId);
      const m=source.relativeTransform;
      if (!m || m[0][0]!==1 || m[0][1]!==0 || m[1][0]!==0 || m[1][1]!==1) throw Error('Transformed pattern source roots are unsupported; use an untransformed containing frame.');
      lines.push(`    let mut ${name} = Canvas::new();`);
      visit(source,`Pattern source / ${source.name}`,identity,null,true,0,name);
      if(needsComposite(source))lines.push(`    let ${name}_content = std::mem::take(&mut ${name});`, `    ${name}.composite(Composite::new(${name}_content));`);
      patternStack.delete(p.sourceNodeId);
    }
    const tile={RECTANGULAR:'Rectangular',HORIZONTAL_HEXAGONAL:'HorizontalHexagonal',VERTICAL_HEXAGONAL:'VerticalHexagonal'}[p.tileType];
    const alignment={START:'Start',CENTER:'Center',END:'End'}[p.horizontalAlignment];
    const vertical={START:'Start',CENTER:'Center',END:'End'}[p.verticalAlignment ?? 'START'];
    if (!vertical || !tile || !alignment || !p.spacing || p.spacing.x<0 || p.spacing.y<0 || !(p.scalingFactor>0)) throw Error('Unsupported pattern tiling, alignment, spacing or scale.');
    return `Paint::Pattern(Pattern::new(${patternNames.get(p.sourceNodeId)}.clone(), ${array([source.width,source.height])}).scaling_factor(${number(p.scalingFactor)}).spacing(${array([p.spacing.x,p.spacing.y])}).tile_type(TileType::${tile}).horizontal_alignment(PatternAlignment::${alignment}).vertical_alignment(PatternAlignment::${vertical}).opacity(${number(p.opacity ?? 1)}))`;
  }
  const paintCode = p => p.type==='IMAGE' ? imageCode(p) : p.type==='PATTERN' ? patternCode(p) : p.type==='SOLID' ? `Paint::Solid(${color(p.color,p.opacity)})` : p.type.startsWith('GRADIENT_') ? `Paint::${p.type==='GRADIENT_LINEAR'?'Linear':'Gradient'}(${gradientCode(p)})` : (()=>{throw Error('Unsupported stroke paint.');})();
  const strokeColor = p => p.type==='SOLID' ? color(p.color,p.opacity) : '[1.0, 1.0, 1.0, 1.0]';
  const visible = list => {
    if (!Array.isArray(list)) throw Error('Mixed paints or effects are unsupported.');
    return list.filter(p => p.visible !== false);
  };
  const identity = [[1,0,0],[0,1,0]];
  const matrix = m => layoutTransforms.get(m) || `Transform::new([${m.map(array).join(', ')}])`;
  function inverse(m) {
    if (!Array.isArray(m) || m.length !== 2 || m.some(r => !Array.isArray(r) || r.length !== 3)) throw Error('Invalid affine transform.');
    const [[a,c,x],[b,d,y]] = m.map(r => r.map(v => { number(v); return Math.fround(v); }));
    const det = a*d-b*c;
    if (!Number.isFinite(det) || det === 0) throw Error('Non-finite or singular transform.');
    const result = [[d/det,-c/det,(c*y-d*x)/det],[-b/det,a/det,(b*x-a*y)/det]];
    result.flat().forEach(number);
    return result;
  }
  const maxScale = m => {
    const [[a,c],[b,d]]=m;const trace=a*a+b*b+c*c+d*d;
    return Math.sqrt((trace+Math.sqrt((a*a+b*b-c*c-d*d)**2+4*(a*c+b*d)**2))/2);
  };
  const compose = (parent,child) => parent.map(r => [r[0]*child[0][0]+r[1]*child[1][0],r[0]*child[0][1]+r[1]*child[1][1],r[0]*child[0][2]+r[1]*child[1][2]+r[2]]);
  // Figma's documented absolute path command subset. Use resolved fillGeometry
  // so branched networks retain every filled region and hole. Never reconstruct
  // network topology from bounding boxes or silently turn strokes into fills.
  function vectorCode(n, resolvedStroke = false) {
    if (resolvedStroke && (!Array.isArray(n.strokeGeometry) || n.strokeGeometry.some(p=>p.windingRule==='NONE'))) throw Error('Resolved stroke geometry is unavailable or unfilled.');
    if (!resolvedStroke && !Array.isArray(n.fillGeometry)) throw Error('Vector fill geometry is unavailable.');
    const geometry = resolvedStroke ? n.strokeGeometry : [...n.fillGeometry.filter(p => p.windingRule !== 'NONE'), ...(n.vectorPaths || n.fillGeometry).filter(p => p.windingRule === 'NONE')];
    if (geometry.length > 256) throw Error('Vector exceeds 256 regions.');
    const paints = JSON.stringify(n.fills);
    for (const region of n.vectorNetwork?.regions || []) {
      if (region.fills && JSON.stringify(region.fills) !== paints) throw Error('Per-region vector paint overrides are unsupported.');
    }
    let commands = 0;
    const paths = [];
    for (const path of geometry) {
      const rule = { NONZERO: 'NonZero', EVENODD: 'EvenOdd', NONE: 'None' }[path.windingRule];
      if (!rule) throw Error('Unsupported vector winding rule.');
      if (typeof path.data !== 'string' || path.data.length > 1000000) throw Error('Invalid or oversized vector path.');
      const token = /[MLQCZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
      if (path.data.replace(token, '').replace(/[\s,]/g, '')) throw Error('Unsupported or malformed vector path command.');
      const tokens = path.data.match(token) || [];
      let code = `VectorPath::new(WindingRule::${rule})`, started = false;
      for (let i = 0; i < tokens.length;) {
        const op = tokens[i++];
        const arity = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }[op];
        if (arity === undefined || i + arity > tokens.length) throw Error('Malformed vector path arguments.');
        if (!started && op !== 'M') throw Error('Vector subpath must start with M.');
        started = true;
        const values = tokens.slice(i, i + arity).map(Number);
        values.forEach(number);
        i += arity;
        if (++commands > 4096) throw Error('Vector exceeds 4096 commands.');
        const args = [];
        for (let j = 0; j < arity; j += 2) args.push(array(values.slice(j, j + 2)));
        code += `\n            .${{M:'move_to', L:'line_to', Q:'quadratic_to', C:'cubic_to', Z:'close'}[op]}(${args.join(', ')})`;
      }
      paths.push(code);
    }
    return `vec![${paths.join(',\n        ')}]`;
  }
  const caps={NONE:'Butt',SQUARE:'Square',ROUND:'Round',ARROW_LINES:'ArrowLines',ARROW_EQUILATERAL:'ArrowEquilateral',TRIANGLE_FILLED:'TriangleFilled',DIAMOND_FILLED:'DiamondFilled',CIRCLE_FILLED:'CircleFilled'};
  // Trace each network edge once. vectorPaths is incomplete for networks, so
  // it is never used as a substitute for stroke centerlines.
  //
  // Where three or more segments meet, Figma ends each one flat at the vertex,
  // whatever the caps, and draws the stroke's join only across a gap wider
  // than a half turn: the two segments beside that gap are one corner (at
  // exactly a half turn, one straight line). So they
  // continue as one path, and the others end there with butt caps.
  function strokeCode(n) {
    const network=n.vectorNetwork;
    if (!network || !Array.isArray(network.vertices) || !Array.isArray(network.segments)) throw Error('Stroke vector network is unavailable.');
    const {vertices,segments}=network;
    if (segments.length>4096 || vertices.length>4096) throw Error('Stroke network exceeds 4096 segments/vertices.');
    // Each segment has two ends: 2i at its start and 2i+1 at its end.
    const ends=vertices.map(()=>[]);
    vertices.forEach(v=>{
      number(v.x);number(v.y);
      if (v.cornerRadius || n.cornerRadius) throw Error('Rounded vector vertices are unsupported.');
      if (v.strokeCap && !caps[v.strokeCap]) throw Error('Unsupported endpoint decoration.');
      if (v.strokeJoin && v.strokeJoin!==n.strokeJoin) throw Error('Per-vertex stroke joins are unsupported.');
    });
    segments.forEach((e,i)=>{
      [e.start,e.end].forEach((v,side)=>{
        if (!Number.isInteger(v) || !ends[v]) throw Error('Invalid stroke network vertex.');
        ends[v].push(2*i+side);
      });
      for(const t of [e.tangentStart,e.tangentEnd]) if(t){number(t.x);number(t.y);}
    });
    if(ends.some(a=>a.length===0)) throw Error('Isolated stroke vertices are unsupported.');
    if(ends.some(a=>a.length>2)) {
      if(n.strokeAlign!=='CENTER') throw Error('Branching stroke networks require center-aligned strokes.');
      if(n.dashPattern?.length) throw Error('Dashed branching stroke networks are unsupported.');
    }
    // An end seen from its own vertex: that vertex, the far one, and tangents.
    const from=h=>{
      const e=segments[h>>1],back=h&1,zero={x:0,y:0};
      return back ? {at:e.end,to:e.start,ta:e.tangentEnd||zero,tb:e.tangentStart||zero}
        : {at:e.start,to:e.end,ta:e.tangentStart||zero,tb:e.tangentEnd||zero};
    };
    const angle=h=>{
      const {at,to,ta,tb}=from(h),a=vertices[at],b=vertices[to];
      const d=[ta,{x:b.x+tb.x-a.x,y:b.y+tb.y-a.y},{x:b.x-a.x,y:b.y-a.y}].find(d=>Math.hypot(d.x,d.y)>1e-6);
      if(!d) throw Error('Zero-length segments at a stroke branch are unsupported.');
      return Math.atan2(d.y,d.x);
    };
    const partner=new Map();
    for(const at of ends) {
      if(at.length===2){partner.set(at[0],at[1]);partner.set(at[1],at[0]);}
      if(at.length<3) continue;
      const round=at.map(h=>[angle(h),h]).sort((a,b)=>a[0]-b[0]);
      round.forEach(([a,h],i)=>{
        const [b,k]=round[(i+1)%round.length],gap=b-a+(i+1===round.length?2*Math.PI:0);
        if(gap>Math.PI-1e-6&&!partner.has(h)&&!partner.has(k)){partner.set(h,k);partner.set(k,h);}
      });
    }
    const used=new Set(),paths=[]; let commandCount=0;
    const trace=first=>{
      const start=from(first).at;
      commandCount++;
      let h=first,at=start,closed=false,code=`VectorPath::new(WindingRule::NonZero).move_to(${array([vertices[start].x,vertices[start].y])})`;
      while(h!==undefined) {
        commandCount++;
        used.add(h>>1);
        const {to,ta,tb}=from(h),a=vertices[at],b=vertices[to];
        code+=ta.x || ta.y || tb.x || tb.y
          ? `.cubic_to(${array([a.x+ta.x,a.y+ta.y])}, ${array([b.x+tb.x,b.y+tb.y])}, ${array([b.x,b.y])})`
          : `.line_to(${array([b.x,b.y])})`;
        at=to;h=partner.get(h^1);
        if(h===first){commandCount++;code+='.close()';closed=true;break;}
      }
      if(!closed) {
        const cap=v=>ends[v].length>1?'Butt':caps[vertices[v].strokeCap ?? n.strokeCap];
        const a=cap(start),b=cap(at);
        if(!a || !b) throw Error('Missing or unsupported endpoint caps.');
        code+=`.start_cap(StrokeCap::${a}).end_cap(StrokeCap::${b})`;
      }
      paths.push(code);
    };
    // Paths with an end first, then the closed ones.
    const starts=[...vertices.keys()].sort((a,b)=>ends[a].length-ends[b].length);
    for(const v of starts) for(const h of ends[v]) if(!partner.has(h)&&!used.has(h>>1)) trace(h);
    for(const v of starts) for(const h of ends[v]) if(!used.has(h>>1)) trace(h);
    if(commandCount>4096) throw Error('Stroke network exceeds 4096 commands.');
    if(paths.length>256) throw Error('Stroke network exceeds 256 contours.');
    return `vec![${paths.join(', ')}]`;
  }
  const clipCode = c => `${c.paths ? `Clip::paths(${c.paths})` : `Clip::rounded_rect(${rect(c.rect)}, ${array(c.radii)})`}.transform(${matrix(c.transform)})`;
  let count = 0;
  // Operand paint is not drawn, but bound values still need verification and
  // provenance. Keep hierarchy limits even when resolved geometry is one item.
  function operands(n, path, depth) {
    if (++count > 5000 || depth > 128) throw Error('Hierarchy exceeds the 5,000-node or 128-level limit.');
    if (n.visible === false) return;
    const bound = v => v && typeof v==='object' && (Object.keys(v.boundVariables || {}).length || (v.gradientStops || []).some(bound));
    if (!verifiedBindings.has(n) && (bound(n) || [...(Array.isArray(n.fills)?n.fills:[]),...(Array.isArray(n.strokes)?n.strokes:[]),...(Array.isArray(n.effects)?n.effects:[])].some(bound))) fail(n,path,'Boolean operand bindings must be resolved before export.');
    for (const note of verifiedBindings.get(n) || []) lines.push(`    // Resolved operand binding (${comment(path)}): ${comment(note)}`);
    for (const child of n.children || []) operands(child,path+' / '+child.name,depth+1);
  }
  function visit(n, path, parentTransform, clip, root = false, depth = 0, target = 'canvas', asMask = false, maskDepth = 0, compositeDepth = 0) {
    if (++count > 5000 || depth > 128) throw Error('Hierarchy exceeds the 5,000-node or 128-level limit.');
    // Invisible layers have no output, including their descendants.
    if (n.visible === false) return;
    const before = errors.length;
    const reject = message => fail(n, path, message);
    let childClip = clip;
    let world = parentTransform;
    let scope=null, deferredBorder=null, childWorld=null;
    const outerTarget=target;
    try {
      const types = ['FRAME', 'SLOT', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'GROUP', 'RECTANGLE', 'ELLIPSE', 'LINE', 'TEXT', 'VECTOR', 'POLYGON', 'STAR', 'BOOLEAN_OPERATION'];
      const boolean = n.type === 'BOOLEAN_OPERATION';
      if (boolean && !['UNION','SUBTRACT','INTERSECT','EXCLUDE'].includes(n.booleanOperation)) reject('Unsupported boolean operation.');
      if (!types.includes(n.type)) reject(`Unsupported node type: ${n.type}.`);
      if (n.isMask && !asMask) reject('Select the mask’s containing hierarchy, not the mask alone.');
      if (asMask && !['VECTOR','ALPHA','LUMINANCE'].includes(n.maskType)) reject('Unsupported mask type.');
      if (maskDepth > 8) reject('Mask nesting exceeds eight levels.');
      if (asMask && n.maskType==='VECTOR') {
        const unsupported = (node, root=true) => node.visible !== false && (node.type==='TEXT' || (!root && node.isMask) || (!root && needsComposite(node)) || (node.children || []).some(c=>unsupported(c,false)));
        if (unsupported(n)) reject('Vector masks containing text or nested masks require resolved outlines.');
      }
      if (Object.keys(n.boundVariables || {}).length && !verifiedBindings.has(n)) reject('Variable bindings must be resolved before export.');
      if(n.opacity!==undefined && (!Number.isFinite(n.opacity)||n.opacity<0||n.opacity>1))reject('Invalid layer opacity.');
      if (n.blendMode && !blendModes[n.blendMode]) reject(`Unsupported layer blend mode: ${n.blendMode}.`);
      const smoothing=n.cornerSmoothing ?? 0;
      if (typeof smoothing!=='number' || !Number.isFinite(smoothing) || smoothing<0 || smoothing>1) reject('Invalid corner smoothing.');
      const smoothed=smoothing>0;
      let resolved=boolean || smoothed;
      let styledStroke=false, strokeNote=null;
      const transform = n.relativeTransform;
      if (!transform) throw Error('Missing relative transform.');
      inverse(transform);
      const local = root ? transform.map(r=>[r[0],r[1],0]) : transform;
      world = compose(parentTransform,local);
      inverse(world);
      // Figma: a group is not a container parent, so its children's relative
      // transforms name the group's container, not the group.
      if (n.type === 'GROUP') childWorld = compose(world, inverse(local));
      const box = [0, 0, n.width, n.height];
      box.forEach(number);
      if (layoutNodes.has(n)) {
        const i = layoutNodes.get(n);
        layoutRects.set(box, `Rect::new(0.0, 0.0, boxes[${i}].w, boxes[${i}].h)`);
        layoutTransforms.set(world, world[0][0]===1&&world[0][1]===0&&world[1][0]===0&&world[1][1]===1 ? `Transform::translation(boxes[${i}].x, boxes[${i}].y)` : `Transform::new([[${number(world[0][0])}, ${number(world[0][1])}, boxes[${i}].x], [${number(world[1][0])}, ${number(world[1][1])}, boxes[${i}].y]])`);
      }
      if (n.width < 0 || n.height < 0) reject('Negative dimensions are unsupported.');
      const segments=n.type==='TEXT'&&n.getStyledTextSegments?n.getStyledTextSegments(['fontName','fontSize','fills','textCase','textDecoration','textDecorationStyle','textDecorationOffset','textDecorationThickness','textDecorationColor','textDecorationSkipInk','letterSpacing','lineHeight','listOptions','listSpacing','indentation','paragraphSpacing','paragraphIndent','openTypeFeatures','boundVariables']):null;
      const mixedRuns=segments&&segments.length>1?segments:null;
      const fills = mixedRuns?mixedRuns.flatMap(s=>visible(s.fills||[])):visible(n.fills || []), strokes = visible(n.strokes || []);
      const allEffects=visible(n.effects || []);
      const containerEffects=!!n.children?.length || n.type==='GROUP' || allEffects.some(blended);
      const scopeEffects=containerEffects || allEffects.some(e=>['LAYER_BLUR','BACKGROUND_BLUR'].includes(e.type));
      const effects=containerEffects?[]:allEffects.filter(e=>!['LAYER_BLUR','BACKGROUND_BLUR'].includes(e.type));
      for(const e of allEffects){if(Object.keys(e.boundVariables||{}).length&&!verifiedBindings.has(n))reject('Effect variable bindings must be resolved before export.');if(!['DROP_SHADOW','INNER_SHADOW','LAYER_BLUR','BACKGROUND_BLUR'].includes(e.type))reject(`Unsupported effect: ${e.type}.`);if(!blendModes[e.blendMode ?? 'NORMAL']||e.blendMode==='PASS_THROUGH')reject('Unsupported effect blend mode.');}
      for(const type of ['LAYER_BLUR','BACKGROUND_BLUR']) {
        const blurs=allEffects.filter(e=>e.type===type);
        if(blurs.length>1)reject(`Multiple ${type} effects are unsupported.`);
        for(const e of blurs) {
          if(e.blurType!==undefined&&e.blurType!=='NORMAL')reject('Progressive or unknown blur types are unsupported.');
          if(!Number.isFinite(e.radius)||e.radius<0||e.radius*maxScale(world)*1.5>128)reject('Blur radius exceeds filter limits.');
        }
      }
      const isolated=n.children?.length && n.blendMode==='NORMAL' && (n.children||[]).some(needsComposite);
      if((!asMask && n.opacity!==undefined && n.opacity!==1)||(!['NORMAL','PASS_THROUGH',undefined].includes(n.blendMode))||(scopeEffects&&allEffects.length)||isolated){
        if(asMask&&n.maskType==='VECTOR')reject('Vector masks cannot contain composited effects or blend scopes.');
        if(compositeDepth+maskDepth+patternStack.size>=8)reject('Combined compositing nesting exceeds eight levels.');
        compositeDepth++;
        const name=`composite_${compositeIndex++}`;
        scope={name,clips:clip||[],effects:scopeEffects?allEffects.filter(e=>!effects.includes(e)):[],mode:blendModes[n.blendMode ?? (n.children?.length?'PASS_THROUGH':'NORMAL')]};
        if(!n.children?.length&&['NORMAL',undefined].includes(n.blendMode)&&[...fills,...strokes].some(blended))scope.mode='PassThrough';
        lines.push(`    let mut ${name} = Canvas::new();`);target=name;
        if(allEffects.some(e=>e.type==='LAYER_BLUR')) {clip=null;childClip=null;}
      }
      if (n.type==='LINE' && (strokes.length>1 || strokes.some(p=>p.type!=='SOLID'||blended(p)))) {
        resolved=true;
        if (n.strokeWeight>0 && (!Array.isArray(n.strokeGeometry)||!n.strokeGeometry.some(p=>typeof p.data==='string'&&/[LQC]/.test(p.data)))) reject('Painted line stroke outlines are unavailable.');
      }
      for (const p of [...fills, ...strokes]) {
        if ([p, ...(p.gradientStops || [])].some(v => Object.keys(v.boundVariables || {}).length) && !verifiedBindings.has(n)) reject('Paint variable bindings must be resolved before export.');
        if (p.blendMode && (!blendModes[p.blendMode]||p.blendMode==='PASS_THROUGH')) reject(`Unsupported paint blend mode: ${p.blendMode}.`);
        if (!['SOLID', 'GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'GRADIENT_ANGULAR', 'GRADIENT_DIAMOND', 'IMAGE', 'PATTERN'].includes(p.type)) reject(`Unsupported paint: ${p.type}.`);
        if (['IMAGE','PATTERN'].includes(p.type) && (p.opacity!==undefined && (!Number.isFinite(p.opacity)||p.opacity<0||p.opacity>1))) reject('Invalid image/pattern opacity.');
        if (p.type==='IMAGE') {
          if (!['FILL','FIT','CROP','TILE'].includes(p.scaleMode)) reject('Unsupported image scale mode.');
          if (Object.values(p.filters || {}).some(v=>v!==0)) reject('Image adjustments are unsupported.');
          if (p.rotation!==undefined && (!Number.isFinite(p.rotation)||p.rotation%90!==0)) reject('Image rotation must be a multiple of 90 degrees.');
          if (p.scaleMode==='CROP') {try {inverse(p.imageTransform);}catch{reject('Invalid image crop transform.');} if(p.rotation)reject('Crop rotation must be in the image transform.');}
          if (p.scaleMode==='TILE' && !(p.scalingFactor>0)) reject('Invalid image tile scale.');
          if (!(n.width>0 && n.height>0)) reject('Images require nonzero paint bounds.');
        }
        if (p.type.startsWith('GRADIENT_')) {
          if (p.gradientStops.length < 1 || p.gradientStops.length > 64) reject('Gradients require 1–64 stops.');
          const t = p.gradientTransform;
          if (!t || !t.flat().every(Number.isFinite) || Math.abs(t[0][0]*t[1][1]-t[0][1]*t[1][0]) < 1e-12) reject('Degenerate gradient transforms are unsupported.');
          if (p.type!=='GRADIENT_LINEAR' && (n.width===0 || n.height===0)) reject('Gradient spans a zero-sized dimension.');
          if (t && ((n.width===0 && t[0][0]!==0) || (n.height===0 && t[0][1]!==0))) reject('Gradient axis spans a zero-sized dimension.');
        }
      }
      if (strokes.length) {
        const profile=n.variableWidthStrokeProperties, complex=n.complexStrokeProperties;
        const nonuniform=profile && profile.widthProfile!=='UNIFORM';
        if (profile && !['UNIFORM','WEDGE','TAPER','QUARTER_TAPER','EYE','MIRRORED_TAPER','CUSTOM'].includes(profile.widthProfile)) reject('Unsupported width profile.');
        if (profile?.widthProfile==='CUSTOM') {
          const points=profile.variableWidthPoints;
          if (!Array.isArray(points) || points.length<2 || points.length>256 || points.some((p,i)=>!Number.isFinite(p.position)||p.position<0||p.position>1||!Number.isFinite(p.width)||p.width<0||p.width>1e7||(i>0&&p.position<=points[i-1].position))) reject('Invalid custom width profile.');
        }
        if (nonuniform) strokeNote=`Width profile: ${profile.widthProfile}${profile.widthProfile==='CUSTOM' ? ' '+JSON.stringify(profile.variableWidthPoints) : ''}`;
        if (complex && complex.type!=='BASIC') {
          if (complex.type==='BRUSH' && complex.brushType==='STRETCH' && ['HEIST','BLOCKBUSTER'].includes(complex.brushName)) {
            if (!['FORWARD','BACKWARD'].includes(complex.direction)) reject('Unsupported brush direction.');
            strokeNote=(strokeNote ? strokeNote+'; ' : '')+`Stretch brush: ${complex.brushName}, ${complex.direction}`;
          } else if (complex.type==='DYNAMIC') {
            if (nonuniform) reject('Dynamic strokes cannot combine with variable width profiles.');
            if (!Number.isFinite(complex.frequency)||complex.frequency<Math.fround(.01)||complex.frequency>20||!Number.isFinite(complex.wiggle)||complex.wiggle<0||complex.wiggle>1e7||!Number.isFinite(complex.smoothen)||complex.smoothen<0||complex.smoothen>1) reject('Invalid dynamic stroke parameters.');
            strokeNote=`Dynamic stroke: frequency ${number(complex.frequency)}, wiggle ${number(complex.wiggle)}, smoothen ${number(complex.smoothen)}`;
          } else reject('Unsupported brush type/name. Only HEIST and BLOCKBUSTER stretch brushes and resolved dynamic strokes are supported.');
        }
        styledStroke=!!nonuniform || !!(complex && complex.type!=='BASIC');
        if (styledStroke) {
          resolved=true;
          if (!['VECTOR','LINE','RECTANGLE','ELLIPSE','POLYGON','STAR','BOOLEAN_OPERATION','TEXT'].includes(n.type)) reject('Styled strokes require shape geometry.');
          if (!Number.isFinite(n.strokeWeight)||n.strokeWeight<0) reject('Invalid styled stroke width.');
          if (n.strokeWeight>0 && n.strokeAlign!=='CENTER' && (n.type==='LINE' || n.type!=='TEXT'&&!n.fillGeometry?.length || n.vectorPaths?.some(p=>p.windingRule==='NONE'))) reject('Aligned styled strokes require a closed fill domain; open/mixed networks are unsupported.');
          if (n.strokeWeight>0 && (!Array.isArray(n.strokeGeometry)||!n.strokeGeometry.some(p=>typeof p.data==='string' && /[LQC]/.test(p.data)))) reject('Styled stroke outlines are unavailable; no constant-width fallback.');
        }
      }
      if (strokes.length > 32) reject('Stroke paint stack exceeds 32 paints.');
      if (boolean && strokes.length && (typeof n.strokeWeight !== 'number' || !Number.isFinite(n.strokeWeight) || n.strokeWeight < 0)) reject('Invalid boolean stroke width.');
      if(strokes.length && n.dashPattern?.length) {
        if(!Array.isArray(n.dashPattern) || n.dashPattern.length>32 || n.dashPattern.some(v=>typeof v!=='number' || !Number.isFinite(v) || v<0 || v>1e7)) reject('Invalid dash pattern.');
        if(effects.length && !resolved && n.type!=='TEXT') reject('Dashed stroke effects are unsupported.');
        if(!resolved && 'strokeTopWeight' in n && [n.strokeRightWeight,n.strokeBottomWeight,n.strokeLeftWeight].some(v=>v!==n.strokeTopWeight)) reject('Dashed individual borders require uniform widths.');
      }
      const arc = n.type === 'ELLIPSE' && n.arcData && (n.arcData.startingAngle !== 0 || Math.abs(n.arcData.endingAngle - Math.PI*2) > 1e-6 || n.arcData.innerRadius !== 0);
      const primitive = !resolved && (arc || ['POLYGON','STAR'].includes(n.type));
      if (strokes.length && !resolved && !primitive && n.type !== 'VECTOR' && n.type !== 'LINE' && n.type !== 'TEXT' && !n.dashPattern?.length && n.strokeJoin && n.strokeJoin !== 'MITER') reject(`Unsupported stroke join: ${String(n.strokeJoin)}.`);
      for (const e of effects) {
        if (Object.keys(e.boundVariables || {}).length && !verifiedBindings.has(n)) reject('Effect variable bindings must be resolved before export.');
        if (!['DROP_SHADOW', 'INNER_SHADOW'].includes(e.type)) reject(`Unsupported effect: ${e.type}.`);
        if (e.blendMode && e.blendMode !== 'NORMAL') reject(`Unsupported effect blend mode: ${e.blendMode}.`);
      }
      const radii = 'topLeftRadius' in n ? [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius] : [0,0,0,0];
      radii.forEach(number);
      if(scope && allEffects.some(e=>e.type==='BACKGROUND_BLUR')) {
        if(['GROUP','TEXT','LINE'].includes(n.type))reject('Background blur requires an explicit filled shape or frame boundary.');
        scope.hasBackground=fills.some(p=>(p.opacity??1)>0);
        scope.boundary=(!smoothed && ['RECTANGLE','FRAME','SLOT','COMPONENT','INSTANCE','COMPONENT_SET'].includes(n.type))
          ? `Clip::rounded_rect(${rect(box)}, ${array(radii)})`
          : `Clip::paths(${vectorCode(n)})`;
      }
      if (primitive) {
        if (effects.length) reject('Parameterized primitive effects are unsupported.');
        const radius = n.cornerRadius ?? 0;
        if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0 || radius > 1e7) reject('Invalid primitive corner radius.');
        if (arc) {
          const a = n.arcData;
          if (![a.startingAngle,a.endingAngle,a.innerRadius].every(Number.isFinite) || Math.abs(a.startingAngle)>1e7 || Math.abs(a.endingAngle)>1e7 || Math.abs(a.endingAngle-a.startingAngle)>Math.PI*2+1e-5 || a.innerRadius<0 || a.innerRadius>1) reject('Invalid ellipse arc parameters.');
          if (radius) reject('Rounded ellipse arc corners are unsupported.');
          if (a.innerRadius===1 && strokes.length && n.strokeAlign==='INSIDE' && n.width>0 && n.height>0 && n.strokeWeight/2 >= (Math.min(n.width,n.height)/2)**2/(Math.max(n.width,n.height)/2)) reject('Inside arc stroke exceeds ellipse curvature radius.');
        } else {
          if (!Number.isInteger(n.pointCount) || n.pointCount<3 || n.pointCount>256) reject('Primitive point count must be 3 to 256.');
          if (n.type==='STAR' && (!Number.isFinite(n.innerRadius) || n.innerRadius<0 || n.innerRadius>1)) reject('Star inner radius must be 0 to 1.');
        }
      }
      let expression = null;
      if (n.type === 'TEXT') {
        if(strokes.length && (!Number.isFinite(n.strokeWeight)||n.strokeWeight<0||!['INSIDE','CENTER','OUTSIDE'].includes(n.strokeAlign))) reject('Invalid text stroke width or alignment.');
        if (n.hangingPunctuation) reject('Hanging punctuation is unsupported.');
        const truncation=n.textTruncation??(n.textAutoResize==='TRUNCATE'?'ENDING':'DISABLED');
        if(!['DISABLED','ENDING'].includes(truncation))reject('Unsupported text truncation.');
        if(n.maxLines!=null && (!Number.isSafeInteger(n.maxLines)||n.maxLines<1||n.maxLines>1e7))reject('Invalid maximum line count.');
        if (n.hasMissingFont) reject('The text uses a missing font.');
        if (!['LEFT','CENTER','RIGHT'].includes(n.textAlignHorizontal) || !['TOP','CENTER','BOTTOM'].includes(n.textAlignVertical)) reject('Unsupported text alignment.');
        const text = n.characters;
        let sourceTextSupported = false;
        if (typeof text !== 'string') reject('Missing text content.');
        else {
          const oversized = unescape(encodeURIComponent(text)).length > 512;
          const unsupported = [...new Set([...text].filter(c=>c!=='\n'&&!supportedChar(c)))];
          sourceTextSupported = !oversized && unsupported.length === 0;
          if (oversized) reject('Text exceeds the 512-byte limit.');
          if (unsupported.length) reject(`Text contains unsupported layout controls, keycap emoji or Unicode noncharacters (${unsupported.map(c=>'U+'+c.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')).join(', ')}).`);
          if ([...text].some(c=>c!=='\n'&&!latinChar(c)))unicodeText=true;
        }
        if(segments) {
          if(segments.length>128)reject('Text exceeds 128 styled runs.');
          let end=0;
          for(const s of segments) {
            if(s.start!==end || !Number.isInteger(s.end) || s.end<=s.start || s.characters!==text?.slice(s.start,s.end))reject('Invalid or incomplete styled text ranges.');
            end=s.end;
          }
          if(end!==text?.length)reject('Styled text ranges do not cover the text.');
        }
        const styles=segments?.length?segments:[n];
        const generated=[], measureRuns=[];let words=null;
        let paragraphSettings=null, inWord=false, transformedText='';
        for(const s of styles) {
          const paints=visible(s.fills||[]);
          if(paints.length>32)reject('Text fill stack exceeds 32 paints.');
          for(const p of paints) if(p.type==='SOLID' && (!p.color || [p.color.r,p.color.g,p.color.b,p.color.a??1,p.opacity??1].some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1)))reject('Invalid text run color or opacity.');
          if(!s.fontName||typeof s.fontName!=='object'||typeof s.fontName.family!=='string'||typeof s.fontName.style!=='string'||typeof s.fontSize!=='number'||typeof s.letterSpacing!=='object'||typeof s.lineHeight!=='object')reject('Missing or invalid run text style.');
          const cases={ORIGINAL:'Original',UPPER:'Upper',LOWER:'Lower',TITLE:'Title',SMALL_CAPS:'SmallCaps',SMALL_CAPS_FORCED:'SmallCapsForced'}, decorations={NONE:'None',UNDERLINE:'Underline',STRIKETHROUGH:'Strikethrough'};
          if(!cases[s.textCase])reject('Unsupported text case.');
          if(!decorations[s.textDecoration])reject('Unsupported text decoration.');
          let decorationCode='';
          const decorationStyles={SOLID:'Solid',WAVY:'Wavy',DOTTED:'Dotted'};
          if(s.textDecorationStyle!=null&&!decorationStyles[s.textDecorationStyle])reject('Unsupported decoration style.');
          if(s.textDecorationStyle&&s.textDecorationStyle!=='SOLID')decorationCode+=`.text_decoration_style(figleaf::text::TextDecorationStyle::${decorationStyles[s.textDecorationStyle]})`;
          for(const [field,method] of [['textDecorationOffset','offset'],['textDecorationThickness','thickness']]) {
            const v=s[field];if(v==null||v.unit==='AUTO')continue;
            const units={PIXELS:'Pixels',PERCENT:'Percent'}, resolved=v.unit==='PERCENT'?v.value*s.fontSize/100:v.value;
            if(!units[v.unit]||typeof v.value!=='number'||!Number.isFinite(resolved)||Math.abs(resolved)>2048||method==='thickness'&&(resolved<0||resolved>128))reject('Invalid decoration dimension.');
            decorationCode+=`.text_decoration_${method}(figleaf::text::DecorationValue::${units[v.unit]}(${number(v.value)}))`;
          }
          if(s.textDecorationColor!=null&&s.textDecorationColor.value!=='AUTO') {
            const p=s.textDecorationColor.value;
            if(!p||p.type!=='SOLID'||blended(p)||!p.color||[p.color.r,p.color.g,p.color.b,p.color.a??1,p.opacity??1].some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1))reject('Unsupported decoration color.');
            if(Object.keys(p.boundVariables||{}).length&&!verifiedBindings.has(n))reject('Decoration color variables must be resolved before export.');
            decorationCode+=`.text_decoration_color(${color(p.color,p.visible===false?0:p.opacity)})`;
          }
          if(s.textDecorationSkipInk!=null&&typeof s.textDecorationSkipInk!=='boolean')reject('Invalid decoration skip ink.');
          if(s.textDecorationSkipInk===false)decorationCode+='.text_decoration_skip_ink(false)';
          if(decorationCode&&s.textDecoration!=='UNDERLINE')reject('Custom decoration settings require an underline.');
          const listType=s.listOptions?.type??'NONE', listTypes={NONE:'None',UNORDERED:'Unordered',ORDERED:'Ordered'};
          const indentation=s.indentation??(listType==='NONE'?0:1),listSpacing=s.listSpacing??n.listSpacing??0;
          if(!listTypes[listType]||!Number.isInteger(indentation)||indentation<0||indentation>5||listType!=='NONE'&&indentation===0)reject('Unsupported list type or indentation.');
          if(!Number.isFinite(listSpacing)||listSpacing<0||listSpacing>1e7)reject('Invalid list spacing.');
          const features=Object.entries(s.openTypeFeatures||{}).sort(([a],[b])=>a.localeCompare(b));
          if(features.length>64||features.some(([tag,value])=>!(/^[A-Z0-9]{4}$/).test(tag)||typeof value!=='boolean'||['VERT','VRT2','VKRN','VPAL','VHAL','VALT','VKNA','VCHW','VRTR','RAND'].includes(tag)))reject('Unsupported OpenType feature or value.');
          if(['SMALL_CAPS','SMALL_CAPS_FORCED'].includes(s.textCase)&&features.some(([tag,value])=>!value&&(tag==='SMCP'||tag==='C2SC'&&s.textCase==='SMALL_CAPS_FORCED')))reject('Small caps conflicts with OpenType override.');
          if(Object.keys(s.boundVariables||{}).length&&!verifiedBindings.has(n))reject('Text run variable bindings must be resolved before export.');
          if(!['PIXELS','PERCENT','AUTO'].includes(s.lineHeight?.unit))reject('Unknown text line height unit.');
          if(!['PIXELS','PERCENT'].includes(s.letterSpacing?.unit))reject('Unsupported letter spacing unit.');
          const height=s.lineHeight?.unit==='AUTO'?s.fontSize:s.lineHeight?.unit==='PERCENT'?s.fontSize*s.lineHeight.value/100:s.lineHeight?.value;
          const tracking=s.letterSpacing?.unit==='PERCENT'?s.fontSize*s.letterSpacing.value/100:s.letterSpacing?.value;
          if(tracking!==0&&features.some(([tag,value])=>tag==='KERN'&&value))reject('Enabled kerning with nonzero tracking is unsupported.');
          if(s.textCase!=='ORIGINAL'&&[...(mixedRuns?s.characters:text)||''].some(c=>c!=='\n'&&c!=='\u2028'&&!latinChar(c)))reject('Script-specific case transformations are unsupported.');
          if(!(s.fontSize>0&&s.fontSize<=128&&height>=s.fontSize&&height<=256&&Math.abs(tracking)<=s.fontSize&&n.width>0&&n.width<=2048))reject('Text exceeds figleaf’s size, line-height, tracking, or width limits.');
          const spacing=s.paragraphSpacing??n.paragraphSpacing??0, indent=s.paragraphIndent??n.paragraphIndent??0;
          if(typeof spacing!=='number'||!Number.isFinite(spacing)||spacing<0||spacing>1e7||typeof indent!=='number'||!Number.isFinite(indent)||indent<0||indent>1e7||indent>=n.width)reject('Invalid paragraph spacing or first-line indent.');
          for(const ch of (mixedRuns?s.characters:text)||'') {
            if(paragraphSettings&&JSON.stringify(paragraphSettings)!==JSON.stringify([spacing,indent,listType,indentation,listSpacing]))reject('Conflicting styles within one paragraph.');
            paragraphSettings=ch==='\n'?null:[spacing,indent,listType,indentation,listSpacing];
          }
          for(const ch of (mixedRuns?s.characters:text)||'') {
            let mapped=ch;
            if(s.textCase==='UPPER'||s.textCase==='TITLE'&&!inWord) {
              const upper=ch.toUpperCase();if([...upper].length===1)mapped=upper;
            } else if(s.textCase==='LOWER') {
              const lower=ch==='İ'?'i':ch.toLowerCase();if([...lower].length===1)mapped=lower;
            }
            if(s.textCase!=='ORIGINAL'&&mapped!=='\n'&&mapped!=='\u2028'&&!latinChar(mapped))reject('Script-specific case transformations are unsupported.');
            transformedText+=mapped;
            if(/[\p{L}\p{N}]/u.test(ch))inWord=true;
            else if(ch!=="'"&&ch!=='’')inWord=false;
          }
          const listCode=`${listType!=='NONE'?`.list_options(figleaf::text::ListOptions::${listTypes[listType]})`:''}${indentation?`.indentation(${indentation})`:''}${listSpacing?`.list_spacing(${number(listSpacing)})`:''}${n.hangingList?'.hanging_list(true)':''}`;
          const featureCode=features.length?`.open_type_features(vec![${features.map(([tag,value])=>`figleaf::text::OpenTypeFeature::new(*b"${tag.toLowerCase()}", ${value})`).join(', ')}])`:'';
          if(errors.length===before) {
            const key=JSON.stringify(s.fontName);let font=fonts.findIndex(f=>JSON.stringify(f)===key);
            if(font<0){font=fonts.length;fonts.push(s.fontName);}if(fonts.length>64)reject('More than 64 fonts are unsupported.');
            if(!mixedRuns&&!words)words=exposeInputs&&text&&!patternStack.size?`inputs.${addInput(n,path,'text',text)}`:string(text);
            generated.push(`${mixedRuns?'figleaf::text::TextRun':'Text'}::new(${mixedRuns?string(s.characters):words}${mixedRuns?'':`, ${rect(box)}`}).font(fonts[${font}]).size(${number(s.fontSize)}, ${number(height)})${s.lineHeight?.unit==='AUTO'?'.auto_line_height()':''}.letter_spacing(${number(tracking)})${paints.length===1&&paints[0].type==='SOLID'?`.color(${color(paints[0].color,paints[0].opacity)})`:`.paints(vec![${paints.map(paintCode).join(', ')}])`}${paints.some(blended)?`.fill_blend_modes(vec![${paints.map(p=>`BlendMode::${blendModes[p.blendMode ?? 'NORMAL']}`).join(', ')}])`:''}${listCode}${featureCode}${s.textCase!=='ORIGINAL'?`.text_case(figleaf::text::TextCase::${cases[s.textCase]})`:''}${s.textDecoration!=='NONE'?`.text_decoration(figleaf::text::TextDecoration::${decorations[s.textDecoration]})`:''}${decorationCode}${spacing?`.paragraph_spacing(${number(spacing)})`:""}${indent?`.paragraph_indent(${number(indent)})`:""}`);
            if(measuredText.has(n))measureRuns.push(`figleaf::text::TextRun::new(${mixedRuns?string(s.characters):words}).font(fonts[${font}]).size(${number(s.fontSize)}, ${number(height)})${s.lineHeight?.unit==='AUTO'?'.auto_line_height()':''}.letter_spacing(${number(tracking)})${listCode}${featureCode}${s.textCase!=='ORIGINAL'?`.text_case(figleaf::text::TextCase::${cases[s.textCase]})`:''}${spacing?`.paragraph_spacing(${number(spacing)})`:''}${indent?`.paragraph_indent(${number(indent)})`:''}`);

          }
        }
        if(measuredText.has(n)&&errors.length===before) {
          measuredText.set(n, `Text::rich(vec![${measureRuns.join(', ')}], Rect::new(0.0, 0.0, ${number(n.width)}, ${number(n.height)})).wrap()${truncation==='ENDING'?'.text_truncation(figleaf::text::TextTruncation::Ending)':''}${n.maxLines!=null?`.max_lines(${n.maxLines})`:''}${baselineText.has(n)?`.align(figleaf::paint::Align::Start, figleaf::paint::Align::${{TOP:'Start',CENTER:'Center',BOTTOM:'End'}[n.textAlignVertical??'TOP']})`:''}`);
        }
        if(sourceTextSupported && (unescape(encodeURIComponent(transformedText)).length>512 || [...transformedText].some(c=>c!=='\n'&&!supportedChar(c))))reject('Case-transformed text exceeds the supported Unicode scope or byte limit.');
        for (const type of ['DROP_SHADOW','INNER_SHADOW']) {
          if (effects.filter(e => e.type === type).length > 1) reject(`Text allows only one ${type}.`);
        }
        if (effects.some(e => e.spread || e.showShadowBehindNode)) reject('Text shadow spread and show-behind are unsupported.');
        if (errors.length === before && text) {
          const align = { LEFT:'Start', TOP:'Start', CENTER:'Center', RIGHT:'End', BOTTOM:'End' };
          expression=mixedRuns?`Text::rich(vec![${generated.join(', ')}], ${rect(box)})`:generated[0];
          expression += `.align(figleaf::paint::Align::${align[n.textAlignHorizontal]}, figleaf::paint::Align::${align[n.textAlignVertical]}).wrap()`;
          if(strokes.length) expression+=`.stroke(${number(n.strokeWeight)}, ${strokeColor(strokes[0])}, StrokeAlign::${{INSIDE:'Inside',CENTER:'Center',OUTSIDE:'Outside'}[n.strokeAlign]})`;
          if(styledStroke && n.strokeWeight>0) expression+=`.stroke_geometry(${vectorCode(n,true)})`;
          if(truncation==='ENDING')expression+='.text_truncation(figleaf::text::TextTruncation::Ending)';
          if(n.maxLines!=null)expression+=`.max_lines(${n.maxLines})`;
          for (const e of effects) expression += `.${e.type === 'DROP_SHADOW' ? 'drop_shadow' : 'inner_shadow'}(${color(e.color)}, ${array([e.offset.x,e.offset.y])}, ${number(e.radius)})`;
        }
      } else if (n.type === 'LINE' && !resolved) {
        if (fills.length || !strokes.length || effects.length) reject('Lines require stroke paints, no fills, and no effects.');
        if (errors.length === before) expression = `Shape::vector(${rect(box)}, vec![VectorPath::new(WindingRule::None).move_to([0.0, 0.0]).line_to(${array([n.width,0])})]).stroke(${number(n.strokeWeight)}, ${strokeColor(strokes[0])}, StrokeAlign::Center)`;
      } else if (n.type !== 'GROUP' && types.includes(n.type)) {
        if (n.type === 'VECTOR' || resolved) {
          expression = `Shape::vector(${rect(box)}, ${vectorCode(n)})`;
        } else if (primitive) {
          expression = arc ? `Shape::ellipse_arc(${rect(box)}, ArcData::new(${number(n.arcData.startingAngle)}, ${number(n.arcData.endingAngle)}, ${number(n.arcData.innerRadius)}))`
            : n.type==='POLYGON' ? `Shape::polygon(${rect(box)}, ${n.pointCount})`
            : `Shape::star(${rect(box)}, ${n.pointCount}, ${number(n.innerRadius)})`;
          if (n.cornerRadius) expression += `.radius(${number(n.cornerRadius)})`;
        } else {
          expression = `Shape::${n.type === 'ELLIPSE' ? 'ellipse' : 'rect'}(${rect(box)})`;
        }
        if (!primitive && !resolved && radii.some(r => r)) expression += `.radii(${array(radii)})`;
        // Figma's paint arrays are in drawing order, bottom to top.
        for (const p of fills) {
          if (p.type==='IMAGE' || p.type==='PATTERN') expression += `.paint(${paintCode(p)})`;
          if (p.type === 'SOLID') expression += `.fill(${color(p.color,p.opacity)})`;
          if (p.type.startsWith('GRADIENT_') && p.gradientTransform) expression += `.gradient(${gradientCode(p)})`;
          if(blended(p))expression+=`.fill_blend(BlendMode::${blendModes[p.blendMode]})`;
        }
        if (strokes.length) {
          const p = strokes[0];
          const align = { INSIDE:'Inside', CENTER:'Center', OUTSIDE:'Outside' }[n.strokeAlign];
          if (!align) reject('Unsupported stroke alignment.');
          const weight='strokeTopWeight' in n ? Math.max(n.strokeTopWeight,n.strokeRightWeight,n.strokeBottomWeight,n.strokeLeftWeight) : n.strokeWeight;
          if (resolved && (!Number.isFinite(weight) || weight < 0 || ('strokeTopWeight' in n && [n.strokeTopWeight,n.strokeRightWeight,n.strokeBottomWeight,n.strokeLeftWeight].some(w=>!Number.isFinite(w)||w<0)))) reject('Invalid resolved border width.');
          if ('strokeTopWeight' in n && n.type !== 'VECTOR' && !primitive && !boolean && (!resolved || weight > 0)) expression += `.strokes(${array([n.strokeTopWeight,n.strokeRightWeight,n.strokeBottomWeight,n.strokeLeftWeight])}, ${strokeColor(p)}, StrokeAlign::${align})`;
          else expression += `.stroke(${number(n.strokeWeight)}, ${strokeColor(p)}, StrokeAlign::${align})`;
          if (resolved && weight > 0) expression += `.stroke_geometry(${vectorCode(n, true)})`;
        }
        for (const e of effects) if (['DROP_SHADOW','INNER_SHADOW'].includes(e.type)) {
          expression += `.shadow(Shadow::${e.type === 'INNER_SHADOW' ? 'inner' : 'drop'}(${color(e.color)}, ${array([e.offset.x,e.offset.y])}, ${number(e.radius)}).spread(${number(e.spread ?? 0)})${e.showShadowBehindNode ? '.show_behind()' : ''})`;
        }
      }
      if (expression && strokes.length && (strokes.length>1 || strokes[0].type!=='SOLID')) expression += `.stroke_paints(vec![${strokes.map(paintCode).join(', ')}])`;
      if(expression && strokes.some(blended))expression+=`.stroke_blend_modes(vec![${strokes.map(p=>`BlendMode::${blendModes[p.blendMode ?? 'NORMAL']}`).join(', ')}])`;
      if (strokes.length && !resolved && (primitive || ['VECTOR','LINE','TEXT'].includes(n.type) || n.dashPattern?.length)) {
        const strokeWidth='strokeTopWeight' in n && n.type!=='VECTOR' && !primitive ? n.strokeTopWeight : n.strokeWeight;
        if(typeof strokeWidth!=='number' || strokeWidth<0 || !Number.isFinite(strokeWidth)) reject('Invalid stroke width.');
        const cap=caps[n.strokeCap] || (n.type==='VECTOR' && (typeof n.strokeCap==='symbol' || n.strokeCap===undefined) ? 'Butt' : undefined) || (!['VECTOR','LINE'].includes(n.type) && n.strokeCap===undefined ? 'Butt' : undefined);
        const join={MITER:'Miter',BEVEL:'Bevel',ROUND:'Round'}[n.strokeJoin];
        if(!cap || !join) reject('Unsupported or mixed stroke caps/joins.');
        const miter=n.strokeMiterLimit ?? (!['VECTOR','LINE'].includes(n.type) ? 4 : undefined);
        if(typeof miter!=='number' || !Number.isFinite(miter) || miter<1) reject('Invalid stroke miter limit.');
        if(expression && cap && join && miter>=1 && (n.type!=='TEXT'||cap!=='Butt'||join!=='Miter'||miter!==4||n.dashPattern?.length)) expression+=`.stroke_cap(StrokeCap::${cap}).stroke_join(StrokeJoin::${join}).stroke_miter_limit(${number(miter)})`;
        if(n.type==='VECTOR') expression+=`.stroke_paths(${strokeCode(n)})`;
        if(n.dashPattern?.length) expression+=`.dash_pattern(vec!${array(n.dashPattern)})`;
      }
      if (expression) expression += `.transform(${matrix(world)})`;
      if (expression) for (const c of clip || []) expression += `.intersect_clip(${clipCode(c)})`;
      if (expression && errors.length === before) {
        for (const note of verifiedBindings.get(n) || []) lines.push(`    // Resolved binding: ${comment(note)}`);
        if (strokeNote) lines.push(`    // ${comment(strokeNote)} (resolved Figma outlines).`);
        if (smoothed) lines.push(`    // Corner smoothing: ${number(smoothing)} (resolved Figma contours).`);

        item(target,n);
        if(responsive && n.children?.length && strokes.length && n.strokeAlign==='INSIDE' && ['FRAME','SLOT','COMPONENT','COMPONENT_SET','INSTANCE'].includes(n.type)) {
          const name=`frame_${layoutNodes.get(n)}`, border=`border_${layoutNodes.get(n)}`;
          if (compact) lines.push(`    // ${comment(path)} [${comment(n.id)}]`,
            `    let ${border} = ${target}.frame_background(${expression});`);
          else lines.push(`    // ${comment(path)} [${comment(n.id)}]`, `    let mut ${name} = ${expression};`,
            `    let mut ${border} = ${name}.clone();`,
            `    ${border}.fills.clear();`, `    ${border}.fill_blend_modes.clear();`, `    ${border}.shadows.clear();`,
            `    ${name}.stroke = None;`, `    ${name}.stroke_weights = None;`, `    ${name}.stroke_paints.clear();`, `    ${name}.stroke_blend_modes.clear();`,
            `    ${target}.shape(${name});`);
          deferredBorder=`    ${target}.shape(${border});`;
        } else lines.push(`    // ${comment(path)} [${comment(n.id)}]`, `    ${target}.${n.type === 'TEXT' ? 'text' : 'shape'}(${expression});`);
      }
      if (n.clipsContent) {
        if (radii.some(r=>r<0)) reject('Invalid clip corner radius.');
        childClip = [...(clip || []), { rect: box, radii, transform: world, paths: smoothed ? vectorCode(n) : null }];
        if (childClip.length>128) reject('Clip stack exceeds 128 clips.');
      }
    } catch (e) { reject(e.message); }
    // Boolean operands are consumed by Figma’s resolved paths, not painted again.
    if (n.type === 'BOOLEAN_OPERATION') for (const child of n.children || []) operands(child,path+' / '+child.name,depth+1);
    let children = n.type === 'BOOLEAN_OPERATION' ? [] : n.children || [];
    if (n.itemReverseZIndex) children = [...children].reverse();
    // The host's icon goes where the design's is, at the icon's own size.
    const moved = world[0][0]===1 && world[0][1]===0 && world[1][0]===0 && world[1][1]===1;
    const artworkFrom = exposeInputs && !root && !patternStack.size && moved && isIcon(n) && errors.length===before ? lines.length : null;
    const firstChildItem = items.length;
    let active = null;
    const finishMask = () => {
      if (!active) return;
      const {id,kind,opacity} = active;
      item(target,active.node);
      lines.push(`    ${target}.masked(Mask::new(MaskType::${kind}, mask_${id}).opacity(${number(opacity)}), masked_${id});`);
      active = null;
    };
    for (const child of children) {
      if (child.visible === false) continue;
      if (child.isMask || child.clipsContent) finishMask();
      if (child.isMask) {
        const id=maskIndex++, kind={VECTOR:'Vector',ALPHA:'Alpha',LUMINANCE:'Luminance'}[child.maskType];
        const opacity=child.opacity ?? 1;
        if (!Number.isFinite(opacity) || opacity<0 || opacity>1) fail(child,path+' / '+child.name,'Invalid mask opacity.');
        lines.push(`    let mut mask_${id} = Canvas::new();`);
        visit(child,path+' / '+child.name,childWorld||world,childClip,false,depth+1,`mask_${id}`,true,maskDepth+1,compositeDepth);
        lines.push(`    let mut masked_${id} = Canvas::new();`);
        active={id,kind,opacity,node:child};
      } else visit(child,path+' / '+child.name,childWorld||world,childClip,false,depth+1,active ? `masked_${active.id}` : target,false,maskDepth+(active?1:0),compositeDepth);
    }
    finishMask();
    if(deferredBorder){lines.push(deferredBorder);item(target,n);}
    if (artworkFrom !== null && errors.length === before) {
      const artwork = lines.splice(artworkFrom), i = layoutNodes.get(n);
      const at = i === undefined ? array([world[0][2], world[1][2]]) : `[boxes[${i}].x, boxes[${i}].y]`;
      const slot = addInput(n, path, 'icon');
      items.length = firstChildItem;
      item(target,n,slot);
      const placement = childClip?.length ? [
        '        let mut placed = Canvas::new();', `        placed.append_at(icon.clone(), ${at});`,
        ...childClip.map(c => `        placed.intersect_clip(${clipCode(c)});`), `        ${target}.append_at(placed, [0.0, 0.0]);`,
      ] : [`        ${target}.append_at(icon.clone(), ${at});`];
      if (hostIcons) lines.push('    {', `        let icon = inputs.${slot};`, ...placement, '    }');
      else lines.push(`    if let Some(icon) = inputs.${slot} {`, ...placement, '    } else {', ...artwork.map(l => '    ' + l), '    }');
    }
    if(scope){try {
      let expression=`Composite::new(${scope.name}).opacity(${number(asMask?1:(n.opacity??1))}).blend_mode(BlendMode::${scope.mode}).effect_transform(${matrix(world)})`;
      for(const c of scope.clips)expression+=`.intersect_clip(${clipCode(c)})`;
      const shadows=scope.effects.filter(e=>['DROP_SHADOW','INNER_SHADOW'].includes(e.type));
      for(const e of shadows)expression+=`.shadow(${shadowCode(e)})`;
      if(shadows.some(blended))expression+=`.shadow_blend_modes(vec![${shadows.map(e=>`BlendMode::${blendModes[e.blendMode??'NORMAL']}`).join(', ')}])`;
      for(const e of scope.effects) {
        if(e.type==='LAYER_BLUR')expression+=`.layer_blur(${number(e.radius)})`;
        if(e.type==='BACKGROUND_BLUR'&&scope.hasBackground)expression+=`.background_blur(${number(e.radius)}, ${scope.boundary}.transform(${matrix(world)}))`;
      }
      item(outerTarget,n);
      lines.push(`    ${outerTarget}.composite(${expression});`);
    }catch(e){reject(e.message);}}
  }
  // Emit a small layout calculation, not an imported scene or widget runtime.
  // Numeric authored geometry still goes through the ordinary paint validator;
  // only emitted bounds and translations use the solved rectangles.
  function hasLayout(n, depth=0) {
    if(n.visible===false)return false;
    if(depth>128)throw Error('Hierarchy exceeds 128 levels.');
    return (n.layoutMode && n.layoutMode!=='NONE') || (depth>0 && n.constraints && [n.constraints.horizontal,n.constraints.vertical].some(c=>c!=='MIN')) || (n.children||[]).some(c=>hasLayout(c,depth+1));
  }
  // A selected frame with nothing visible in it is a surface the app sizes: it
  // solves too. Not where its look was resolved at the authored size (smoothed
  // corners, brush strokes) or its own rotation counts; those stay fixed.
  function isSurface(n) {
    const t=n.relativeTransform, profile=n.variableWidthStrokeProperties?.widthProfile, stroke=n.complexStrokeProperties?.type;
    return n.visible!==false && ['FRAME','SLOT','COMPONENT','INSTANCE'].includes(n.type) && !(n.children||[]).some(c=>c.visible!==false)
      && t?.[0]?.[0]===1 && t[0][1]===0 && t[1]?.[0]===0 && t[1][1]===1
      && !(n.cornerSmoothing>0) && (!profile||profile==='UNIFORM') && (!stroke||stroke==='BASIC');
  }
  // A text that sizes itself to its words does so whatever its layout sizing
  // reads: Figma gives FIXED to one in a plain frame and can give FILL to one in
  // a row, and draws both at the size of their words.
  function sizingOf(n, inFlow) {
    const sizing=[n.layoutSizingHorizontal??'FIXED',n.layoutSizingVertical??'FIXED'];
    if(n.type==='TEXT'&&sizing.every(v=>['FIXED','HUG','FILL'].includes(v))) {
      if(n.textAutoResize==='WIDTH_AND_HEIGHT')return ['HUG','HUG'];
      if(n.textAutoResize==='HEIGHT'&&!inFlow&&sizing[1]==='FIXED')return [sizing[0],'HUG'];
    }
    return sizing;
  }
  // `parentResizes`: whether the parent's solved size can differ from its
  // authored one. A stretch/scale constraint only resizes a child when it can.
  // `attach`: the tree node a child is added to and `inverse`, which takes a
  // relative transform into that node's local space. Groups are not
  // containers in Figma: their children attach to the group's container
  // frame, or to the group itself when the group sits in auto-layout flow and
  // moves as one fixed item.
  function layoutNode(n, parent, path, depth=0, baselineScope=false, parentResizes=true, attach=parent&&{node:parent,inverse:identity}) {
    if(n.visible===false)return;
    try {
      if(depth>128 || layoutNodes.size>=5000)throw Error('Responsive layout exceeds hierarchy limits.');
      const i=layoutNodes.size;layoutNodes.set(n,i);
      const mode=n.layoutMode??'NONE', grid=mode==='GRID', stack=['HORIZONTAL','VERTICAL','GRID'].includes(mode);
      if(!['NONE','HORIZONTAL','VERTICAL','GRID'].includes(mode))throw Error('Unknown responsive layout mode.');
      if(n.layoutWrap && !['NO_WRAP','WRAP'].includes(n.layoutWrap))throw Error('Unknown responsive wrapping mode.');
      if(n.layoutWrap==='WRAP' && (!stack||grid))throw Error('Responsive wrapping requires auto layout.');
      if(n.layoutPositioning && !['AUTO','ABSOLUTE'].includes(n.layoutPositioning))throw Error('Unknown layout positioning.');
      inverse(n.relativeTransform);const t=attach?compose(attach.inverse,n.relativeTransform):n.relativeTransform;
      const rotated=Math.abs(t[0][0]-1)>1e-6||Math.abs(t[0][1])>1e-6||Math.abs(t[1][0])>1e-6||Math.abs(t[1][1]-1)>1e-6;
      // Orthonormal only: a rotation, optionally after Figma's flip. A flipped
      // matrix is rotation · diag(1,-1), so its second column is negated.
      const flipped=t[0][0]*t[1][1]-t[0][1]*t[1][0]<0, sign=flipped?-1:1;
      if(Math.abs(t[0][0]-sign*t[1][1])>1e-6||Math.abs(t[0][1]+sign*t[1][0])>1e-6||Math.abs(t[0][0]**2+t[1][0]**2-1)>1e-6)throw Error('Responsive scaled or skewed nodes are unsupported.');
      const rotation=Math.atan2(sign*t[0][1]+0,t[0][0])*180/Math.PI; // +0: no -180 from -0
      const inFlow=parent!==null&&['HORIZONTAL','VERTICAL','GRID'].includes(parent.layoutMode)&&n.layoutPositioning!=='ABSOLUTE';
      baselineScope ||= inFlow && parent.counterAxisAlignItems==='BASELINE';
      const sizing=sizingOf(n,inFlow);
      if(baselineScope && n.layoutSizingVertical==='FILL')throw Error('Fill-height baseline dependencies are unsupported.');
      if(n.counterAxisAlignItems==='BASELINE' && mode!=='HORIZONTAL')throw Error('Baseline alignment requires horizontal auto layout.');
      if(sizing.some(v=>!['FIXED','HUG','FILL'].includes(v)))throw Error('Unknown responsive sizing mode.');
      if(sizing.includes('HUG')&&!stack&&n.type!=='TEXT')throw Error('Responsive hug sizing requires an auto-layout frame or measured text.');
      if(parent!==null&&sizing.includes('FILL')&&!inFlow)throw Error('Responsive fill sizing requires an in-flow auto-layout child.');
      if(n.type==='GROUP') {
        if(parent===null)throw Error('Select the frame containing this group; a resized group scales its children.');
        if(sizing.some(v=>v!=='FIXED')||baselineScope)throw Error('Responsive groups require fixed sizing and no baseline alignment.');
        if(!inFlow) {
          // Children keep their constraints against the container frame; the
          // group's bounds are the union of where they land.
          layoutLines.push(`    // ${comment(path)} [${comment(n.id)}] group bounds follow its children`);
          for(const child of n.children||[])layoutNode(child,n,path+' / '+child.name,depth+1,baselineScope,parentResizes,attach);
          const children=(n.children||[]).filter(c=>layoutNodes.has(c)).map(c=>layoutNodes.get(c));
          if(!children.length)throw Error('Responsive groups need a visible child.');
          groupBounds.set(i,{children,attach:layoutNodes.get(attach.node),frame:[[t[0][0],t[0][1],0],[t[1][0],t[1][1],0]]});
          return;
        }
      }
      const constraints=[n.constraints?.horizontal??'MIN',n.constraints?.vertical??'MIN'];
      const constrained=parent!==null&&!inFlow;
      if(rotated&&(sizing.some(v=>v!=='FIXED')||baselineScope||constrained&&constraints.some(c=>c!=='MIN')))throw Error('Rotated or flipped responsive nodes require fixed sizing, min constraints and no baseline alignment.');
      if(constrained && constraints.some(c=>!['MIN','CENTER','MAX','STRETCH','SCALE'].includes(c)))throw Error('Unknown responsive constraint.');
      if(constrained)constraints.forEach((c,a)=>{
        if(['STRETCH','SCALE'].includes(c)&&sizing[a]!=='FIXED')throw Error('Stretch/scale constraints require fixed sizing on that axis.');
        if(c==='SCALE'&&[attach.node.width,attach.node.height][a]===0)throw Error('Scale constraints require a nonzero authored parent size.');
      });
      if(baselineScope && n.type==='TEXT' && constrained && ['STRETCH','SCALE'].includes(constraints[1]))throw Error('Baseline text with vertically resizing constraints is unsupported.');
      if(n.type==='TEXT') {
        if(n.textAutoResize&&!['NONE','HEIGHT','WIDTH_AND_HEIGHT','TRUNCATE'].includes(n.textAutoResize))throw Error('Unknown text auto-resize mode.');
        if(n.textAutoResize==='HEIGHT'&&sizing[1]!=='HUG')throw Error('Text auto-resize conflicts with responsive sizing.');
        // New words would grow it from its own alignment, not from its left edge.
        if(parent!==null&&!inFlow&&n.textAutoResize==='WIDTH_AND_HEIGHT'&&['CENTER','RIGHT'].includes(n.textAlignHorizontal))throw Error('Centred or right-aligned auto-width text needs an auto-layout parent: outside one, new words would grow it from the wrong side.');
        if(baselineScope){baselineText.add(n);if(sizing[1]==='FIXED')fixedHeight.add(n);}
        if(sizing.includes('HUG')||baselineScope)measuredText.set(n,null);
      }
      const min=[n.minWidth??0,n.minHeight??0], max=[n.maxWidth??Infinity,n.maxHeight??Infinity];
      [n.width,n.height,...min].forEach(v=>{number(v);if(v<0)throw Error('Negative layout size or minimum.');});
      max.forEach((v,a)=>{if(v!==Infinity)number(v);if(v<min[a])throw Error('Layout maximum is smaller than minimum.');});
      const resizes=!parent||constrained&&parentResizes&&constraints.some(c=>['STRETCH','SCALE'].includes(c))||sizing.some(v=>v!=='FIXED')||min.some((v,a)=>v>[n.width,n.height][a])||max.some((v,a)=>v<[n.width,n.height][a]);
      if(resizes&&(['VECTOR','BOOLEAN_OPERATION','LINE'].includes(n.type)||(n.cornerSmoothing??0)>0||n.variableWidthStrokeProperties?.widthProfile&&n.variableWidthStrokeProperties.widthProfile!=='UNIFORM'||n.complexStrokeProperties?.type&&n.complexStrokeProperties.type!=='BASIC'))throw Error('Responsive resizing of resolved path/stroke geometry is unsupported.');
      let expr=stack?`Node::${mode==='HORIZONTAL'?'row':'column'}().size(${array([n.width,n.height])})`:`Node::fixed(${array([n.width,n.height])})`;
      if(grid) {
        const trackCode=(tracks,count,axis)=>{
          if(!Number.isInteger(count)||count<1||count>1024||!Array.isArray(tracks)||tracks.length!==count)throw Error('Invalid grid track count.');
          return `vec![${tracks.map(t=>{
            if(t.type==='HUG')return 'figleaf::layout::GridTrack::Hug';
            if(!['FIXED','FLEX'].includes(t.type))throw Error('Unknown grid track type.');
            const value=t.value??(t.type==='FLEX'?1:NaN);number(value);
            if(value<0||t.type==='FLEX'&&(value===0||sizing[axis]==='HUG'))throw Error('Invalid fractional or fixed grid track.');
            return `figleaf::layout::GridTrack::${t.type==='FIXED'?'Fixed':'Flex'}(${number(value)})`;
          }).join(', ')}]`;
        };
        const gaps=[n.gridColumnGap,n.gridRowGap];gaps.forEach(v=>{number(v);if(v<0)throw Error('Negative grid gaps are unsupported.');});
        expr=`Node::grid(${trackCode(n.gridColumnSizes,n.gridColumnCount,0)}, ${trackCode(n.gridRowSizes,n.gridRowCount,1)}).size(${array([n.width,n.height])}).grid_gaps(${gaps.map(number).join(', ')})`;
      }
      if(rotated&&Math.abs(rotation)>1e-9)expr+=`.rotation(${number(rotation)})`;
      if(flipped)expr+='.flip_vertical()';
      if(inFlow&&parent.layoutMode==='GRID') {
        const anchors=[n.gridColumnAnchorIndex,n.gridRowAnchorIndex],spans=[n.gridColumnSpan,n.gridRowSpan];
        const tracks=[parent.gridColumnSizes,parent.gridRowSizes];
        for(let a=0;a<2;a++) {
          if(!Number.isInteger(anchors[a])||anchors[a]<0||!Number.isInteger(spans[a])||spans[a]<1||!Array.isArray(tracks[a])||anchors[a]+spans[a]>tracks[a].length)throw Error('Invalid grid cell.');
          if(spans[a]>1&&tracks[a].slice(anchors[a],anchors[a]+spans[a]).some(t=>t.type==='HUG')&&tracks[a].slice(anchors[a],anchors[a]+spans[a]).some(t=>t.type==='FLEX'))throw Error('Spans mixing hug and fractional grid tracks are unsupported.');
        }
        const align=[n.gridChildHorizontalAlign,n.gridChildVerticalAlign].map(a=>({AUTO:'Min',MIN:'Min',CENTER:'Center',MAX:'Max'}[a]));
        if(align.some(a=>!a))throw Error('Unknown grid cell alignment.');
        expr+=`.grid_cell(${[...anchors,...spans].join(', ')}).grid_align(${align.map(a=>'LayoutAlign::'+a).join(', ')})`;
      }
      // fixed(), and size() on stacks and grids, start both axes at Fixed.
      for (const [axis, method] of ['width','height'].entries()) {
        if (!compact || sizing[axis] !== 'FIXED') expr+=`.${method}(Sizing::${{FIXED:'Fixed',HUG:'Hug',FILL:'Fill'}[sizing[axis]]})`;
      }
      if (!compact || min.some(v=>v!==0)) expr+=`.min(${array(min)})`;
      if (!compact || max.some(v=>v!==Infinity)) expr+=`.max([${max.map(v=>v===Infinity?'f32::INFINITY':number(v)).join(', ')}])`;
      if(baselineText.has(n))expr+='.measure_baseline()';
      if(parent&&!inFlow)expr+=`.absolute(${array([t[0][2],t[1][2]])})`;
      if(constrained&&constraints.some(c=>c!=='MIN'))expr+=`.constraints(${constraints.map(c=>'figleaf::layout::Constraint::'+({MIN:'Min',CENTER:'Center',MAX:'Max',STRETCH:'Stretch',SCALE:'Scale'}[c])).join(', ')})`;
      if(stack){
        if(n.strokesIncludedInLayout && (n.strokes||[]).some(p=>p.visible!==false)) {
          const weights=['Top','Right','Bottom','Left'].map(side=>n[`stroke${side}Weight`]??n.strokeWeight??0);
          weights.forEach(v=>{number(v);if(v<0)throw Error('Negative layout stroke width.');});
          const align={INSIDE:'Inside',CENTER:'Center',OUTSIDE:'Outside'}[n.strokeAlign??'INSIDE'];
          if(!align)throw Error('Unknown layout stroke alignment.');
          if(weights.some(v=>v>0))expr+=`.stroke_weights(${array(weights)}).stroke_align(StrokeAlign::${align}).strokes_included_in_layout(true)`;
        }
        if(n.layoutWrap==='WRAP') {
          const gap=n.counterAxisSpacing??0;
          number(gap);if(gap<0)throw Error('Responsive negative row gaps are unsupported.');
          const content={AUTO:'Auto',SPACE_BETWEEN:'SpaceBetween'}[n.counterAxisAlignContent??'AUTO'];
          if(!content)throw Error('Unknown wrapped track alignment.');
          expr+=`.wrap(${number(gap)}).counter_axis_align_content(figleaf::layout::AlignContent::${content})`;
        }
        const padding=[n.paddingLeft??0,n.paddingTop??0,n.paddingRight??0,n.paddingBottom??0],gap=n.itemSpacing??0;
        [...padding,gap].forEach(v=>{number(v);if(v<0)throw Error('Responsive negative padding/gaps are unsupported.');});
        const primary={MIN:'Min',CENTER:'Center',MAX:'Max',SPACE_BETWEEN:'SpaceBetween'}[n.primaryAxisAlignItems??'MIN'];
        const counter={MIN:'Min',CENTER:'Center',MAX:'Max',BASELINE:'Baseline'}[n.counterAxisAlignItems??'MIN'];
        if(!primary||!counter||grid&&(primary!=='Min'||counter!=='Min'))throw Error('Responsive baseline/unknown alignment is unsupported.');
        if (!compact || padding.some(v=>v!==0)) expr+=`.paddings(${array(padding)})`;
        if (!compact || gap!==0) expr+=`.gap(${number(gap)})`;
        if (!compact || primary!=='Min' || counter!=='Min') expr+=`.align(LayoutAlign::${primary}, LayoutAlign::${counter})`;
      }
      if(attach?.fixed&&resizes)throw Error('Layers in a group inside auto layout must keep their size, or the group would need to reflow.');
      layoutLines.push(`    // ${comment(path)} [${comment(n.id)}]`);
      if(parent===null)layoutLines.push(`    let mut tree = Tree::new(${expr});`, '    let node_0 = tree.root();');
      else layoutLines.push(`    let node_${i} = tree.add(node_${layoutNodes.get(attach.node)}, ${expr});`);
      if(n.type!=='BOOLEAN_OPERATION')for(const child of n.children||[])layoutNode(child,n,path+' / '+child.name,depth+1,baselineScope,n.type==='GROUP'?false:resizes,n.type==='GROUP'?{node:n,inverse:inverse(t),fixed:true}:{node:n,inverse:identity});
    } catch(e){fail(n,path,e.message);}
  }
  try {responsive=!!hasLayout(selection[0])||isSurface(selection[0]);if(responsive)layoutNode(selection[0],null,selection[0].name);}catch(e){fail(selection[0],selection[0].name,e.message);}
  if(responsive)lines.push(`    let boxes = selection_layout(size${measuredText.size?', fonts, backend':''})?;`);
  const compositeRoot=needsComposite(selection[0]);
  if(compositeRoot)lines.push('    let mut selection_content = Canvas::new();');
  try { visit(selection[0], selection[0].name, identity, null, true,0,compositeRoot?'selection_content':'canvas');
    if(compositeRoot)item('canvas',selection[0]);
    if(compositeRoot)lines.push('    canvas.composite(Composite::new(selection_content));');
  }
  catch (e) { fail(selection[0], selection[0].name, e.message); }
  if(compositeIndex>128)fail(selection[0],selection[0].name,'Hierarchy exceeds 128 composite scopes.');
  if (maskIndex > 32) fail(selection[0],selection[0].name,'Hierarchy exceeds 32 mask scopes.');
  if (errors.length) return { code: null, errors };
  const wordsMeasured = inputs.length > 0 && [...measuredText.values()].some(code => code.includes('::new(inputs.'));
  if (wordsMeasured) {
    const call = lines.indexOf('    let boxes = selection_layout(size, fonts, backend)?;');
    lines[call] = '    let boxes = selection_layout(size, inputs, fonts, backend)?;';
  }
  const required = hostIcons && inputs.some(i=>i.kind==='icon');
  const nodeNames = new Set();
  const imports = [
    '#[allow(unused_imports)]',
    'use figleaf::{Canvas, Rect, Shape, Text, Shadow, StrokeAlign, Gradient, LinearGradient, VectorPath, WindingRule, Transform, StrokeCap, StrokeJoin, ArcData, Clip, Mask, MaskType, Paint, Image, ImagePaint, ImageScaleMode, Pattern, TileType, PatternAlignment, Composite, BlendMode};',
  ];
  if (compact || moduleBody) imports.push('#[allow(unused_imports)]', 'use figleaf::layout::{Node, Sizing, Tree, Align as LayoutAlign};');
  const preamble = [
    responsive ? '// Generated by figleaf. Responsive auto layout; host owns state and resizing.' : '// Generated by figleaf. Current dimensions and resolved values; no responsive layout or interactions.',
    responsive ? '// Root placement is omitted; solved bounds and clips are root-relative.' : '// Root placement is omitted; its rotation/scale and all descendant transforms are preserved.',
    ...(compositeRoot?['// The selection is isolated: backdrop-dependent blends use only its included content.']:[]),
    '// Supply matching fonts/styles through your text backend. Render at scale 0.5–4.',
    ...(unicodeText?['// Unicode text requires a script-aware backend (CoreText).', '// Supply exact font bytes; optional fallback is host-owned via CoreText::with_fallback_fonts.', '// Figma does not expose its implicit glyph fallback chain; no system fonts are guessed.']:[]),
    ...fonts.map((f,i) => `// fonts[${i}]: ${comment(f.family)} / ${comment(f.style)}`),
    ...(moduleBody ? ['use super::*;'] : imports),
    ...(inputs.length ? [
      required ? '/// Supply one unpainted shape for a blank single-item slot, or an empty canvas for zero items.' : '/// What the app fills in. `Default` is the design\u2019s own words and icons.',
      '#[derive(Clone, Copy, Debug)]', "pub struct Inputs<'a> {",
      ...inputs.flatMap(i => i.kind === 'icon'
        ? hostIcons ? [`    /// ${comment(i.path)}: draw from its origin, ${number(i.width)} by ${number(i.height)}.`, `    pub ${i.name}: &'a Canvas,`]
          : [`    /// ${comment(i.path)}: drawn from its own origin, ${number(i.width)} by ${number(i.height)}. None draws the design\u2019s.`, `    pub ${i.name}: Option<&'a Canvas>,`]
        : [`    /// ${comment(i.path)}`, `    pub ${i.name}: &'a str,`]),
      '}', ...(required ? [] : ["impl Default for Inputs<'_> {", '    fn default() -> Self {',
      `        Self { ${inputs.map(i => `${i.name}: ${i.kind === 'icon' ? 'None' : string(i.authored)}`).join(', ')} }`, '    }', '}']),
    ] : []),
    ...(responsive ? [
      ...(compact || moduleBody ? [] : [`use figleaf::layout::{Node, Sizing, Tree${layoutLines.some(l=>l.includes('LayoutAlign::'))?', Align as LayoutAlign':''}};`]),
      '/// Which box of `selection_layout` is which layer.',
      'pub mod node {', '    #![allow(dead_code)]',
      ...[...layoutNodes].map(([n, i]) => `    pub const ${layerName(i ? n.name : 'root', 'layer', nodeNames).toUpperCase()}: usize = ${i};`), '}',
      measuredText.size ? '// Each root axis: None uses authored/hug sizing; Some(value) supplies its size, clamped to min/max.' : '// None uses authored/hug root sizing. Some(size) supplies a root size, clamped to min/max.',
      `pub fn selection_layout(size: ${measuredText.size?'[Option<f32>; 2]':'Option<[f32; 2]>'}${wordsMeasured?', inputs: &Inputs':''}${measuredText.size?`, fonts: [usize; ${fonts.length}], backend: &mut dyn figleaf::text::Backend`:''}) -> Result<[Rect; ${layoutNodes.size}], figleaf::Error> {`,
      ...layoutLines.map(line=>layoutNodes.size===1?line.replace('let mut tree =', 'let tree ='):line),
      ...(measuredText.size ? [
        ...[...measuredText].map(([n,expr])=>`    let text_${layoutNodes.get(n)} = ${expr};`),
        `    let solved = tree.${baselineText.size?'solve_measured_with_baselines':'solve_measured'}(size, |node, width| {`,
        ...[...measuredText.keys()].map(n=>`        if node == node_${layoutNodes.get(n)} { return text_${layoutNodes.get(n)}.${baselineText.size?`measure_with_baseline(backend, width, ${fixedHeight.has(n)?`Some(${number(Math.max(n.minHeight??0,Math.min(n.maxHeight??Infinity,n.height)))})`:'None'})`:'measure(backend, width)'}.map(Some); }`),
        '        Ok(None)', '    })?;',
      ] : ['    let solved = match size { Some(size) => tree.solve(size)?, None => tree.solve_natural()? };']),
      // Inner groups have higher indices, so define them first.
      ...[...groupBounds].reverse().flatMap(([i,g])=>[
        `    let group_${i}_frame = solved.transform(node_${g.attach})${g.frame[0][0]===1&&g.frame[0][1]===0&&g.frame[1][0]===0&&g.frame[1][1]===1?'':`.compose(Transform::new([${g.frame.map(array).join(', ')}]))`};`,
        `    let group_${i} = figleaf::layout::group_bounds(group_${i}_frame, &[${g.children.map(j=>groupBounds.has(j)?`(group_${j}_frame, group_${j})`:`(solved.transform(node_${j}), solved[node_${j}])`).join(', ')}])?;`,
      ]),
      `    Ok([${[...layoutNodes.values()].map(i=>groupBounds.has(i)?`group_${i}`:`solved[node_${i}]`).join(', ')}])`, '}',
    ] : []),
    '',
  ];
  const params = `canvas: &mut Canvas${responsive?`, size: ${measuredText.size?'[Option<f32>; 2]':'Option<[f32; 2]>'}`:''}${inputs.length?', inputs: &Inputs':''}${fonts.length ? `, fonts: [usize; ${fonts.length}]` : ''}${measuredText.size?', backend: &mut dyn figleaf::text::Backend':''}`;
  const result = {errors: [], fonts, nodeCount: count};
  if (moduleBody) result.imports = imports.join('\n');
  if (resources.mapping) {
    result.items = responsive && items.every(i=>i.node !== undefined) ? items : null;
    result.nodeIds = [...layoutNodes.keys()].map(n=>n.id);
    result.opacity = [...layoutNodes.keys()].map(n=>n.opacity ?? 1);
  }
  if (compact && responsive) {
    if (!moduleBody) {
      const args = ['canvas','size', ...(inputs.length ? ['inputs'] : []), ...(fonts.length ? ['fonts'] : []), ...(measuredText.size ? ['backend'] : [])];
      preamble.push(`pub fn draw_selection(${params}) -> Result<(), figleaf::Error> {`,
        `    draw_with_layout(${args.join(', ')}).map(|_| ())`, '}', '',
        '/// Draw and return the same boxes for hit testing.');
    }
    preamble.push(`pub fn draw_with_layout(${params}) -> Result<[Rect; ${layoutNodes.size}], figleaf::Error> {`);
  } else {
    preamble.push(`pub fn draw_selection(${params})${responsive?' -> Result<(), figleaf::Error>':''} {`);
  }
  const end = responsive ? [compact ? '    Ok(boxes)' : '    Ok(())'] : [];
  return { ...result, code: [...preamble, ...lines, ...end, '}',''].join('\n') };
}
if (typeof module !== 'undefined') module.exports = { exportHierarchy };
