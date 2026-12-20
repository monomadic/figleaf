// One local alpha mask per instance, transformed and tinted. Bilinear sampling
// preserves identity placement and smooths transformed glyph edges.
struct View { size: vec4f }
@group(0) @binding(0) var mask: texture_2d<f32>;
@group(0) @binding(1) var<uniform> view: View;

@group(1) @binding(0) var<storage, read> clip_data: array<vec4f>;

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) rect: vec4f,
    @location(1) @interpolate(flat) clip: vec4f,
    @location(2) @interpolate(flat) color: vec4f,
    @location(3) local: vec2f,
    @location(4) @interpolate(flat) clip_x: vec4f,
    @location(5) @interpolate(flat) clip_y: vec4f,
    @location(6) @interpolate(flat) clip_range: vec2f,
}

@vertex fn vs(@builtin(vertex_index) i: u32,
              @location(0) rect: vec4f,
              @location(1) clip: vec4f,
              @location(2) color: vec4f,
              @location(3) shape_x: vec4f, @location(4) shape_y: vec4f,
              @location(5) clip_x: vec4f, @location(6) clip_y: vec4f) -> Vertex {
    let corners = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(1,1),vec2f(0,0),vec2f(1,1),vec2f(0,1));
    let local = mix(rect.xy, rect.zw, corners[i]);
    let p = vec2f(dot(shape_x.xy,local)+shape_x.z,dot(shape_y.xy,local)+shape_y.z);
    var v: Vertex;
    v.position = vec4f(p.x / view.size.x * 2 - 1, 1 - p.y / view.size.y * 2, 0, 1);
    v.clip_range = vec2f(shape_x.w,shape_y.w);
    v.rect = rect;
    v.clip = clip;
    v.color = color;
    v.local = local; v.clip_x = clip_x; v.clip_y = clip_y;
    return v;
}

// Figma blends encoded sRGB values: a colour c at alpha a over a ground g
// shows a*c + (1-a)*g. A target that stores linear light (an sRGB format;
// `view.size.z` is 1) blends after decoding, so translucent colours come out
// lighter or darker than Figma shows. The blend unit cannot read the ground,
// so this picks the colour and alpha that give Figma's result exactly over
// black and over white (per channel, then one alpha: their mean). Translucent
// black stays exact over every ground; white and other colours are within a
// few levels over dark and light grounds and nearest Figma between them,
// instead of the much lighter linear-light mix.
fn to_linear(c: vec3f) -> vec3f {
    return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn from_linear(c: vec3f) -> vec3f {
    let l = clamp(c, vec3f(0.0), vec3f(1.0));
    return select(1.055 * pow(l, vec3f(1.0 / 2.4)) - 0.055, l * 12.92, l <= vec3f(0.0031308));
}
fn figma_blend(color: vec3f, a: f32) -> vec4f {
    if (view.size.z < 0.5 || a <= 0.0 || a >= 1.0) {
        return vec4f(color, a);
    }
    let encoded = from_linear(color) * a;
    let over_black = to_linear(encoded);
    let alphas = vec3f(1.0) - to_linear(encoded + vec3f(1.0 - a)) + over_black;
    let alpha = (alphas.x + alphas.y + alphas.z) / 3.0;
    return vec4f(min(over_black / max(alpha, 0.000001), vec3f(1.0)), alpha);
}

@fragment fn fs(v: Vertex) -> @location(0) vec4f {
    let p = v.position.xy;
    let cp=vec2f(dot(v.clip_x.xy,p)+v.clip_x.z,dot(v.clip_y.xy,p)+v.clip_y.z);
    if (any(cp < v.clip.xy) || any(cp >= v.clip.zw)) { discard; }
    let at = v.local - v.rect.xy - 0.5;
    let base = vec2i(floor(at)); let t = fract(at);
    let a = mix(textureLoad(mask,base,0).r,textureLoad(mask,base+vec2i(1,0),0).r,t.x);
    let b = mix(textureLoad(mask,base+vec2i(0,1),0).r,textureLoad(mask,base+vec2i(1,1),0).r,t.x);
    let alpha = mix(a,b,t.y);
    return figma_blend(v.color.rgb, v.color.a * alpha * clips_coverage(p,v.clip_range));
}
