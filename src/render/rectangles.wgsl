// One solid, axis-aligned fill and one rectangular clip per instance.
// Keep the same one-pixel edge coverage as the general shape pipeline.
struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) rect: vec4f,
    @location(1) @interpolate(flat) clip: vec4f,
    @location(2) @interpolate(flat) color: vec4f,
}

fn bounds(edges: vec4f) -> vec4f {
    return vec4f(edges.xy + edges.zw, edges.zw - edges.xy) * 0.5;
}

@vertex fn vs(@builtin(vertex_index) id: u32,
              @location(0) rect: vec4f, @location(1) clip: vec4f,
              @location(2) color: vec4f, @location(3) viewport: vec2f) -> Vertex {
    let corners = array(vec2f(0,0), vec2f(1,0), vec2f(1,1),
                        vec2f(0,0), vec2f(1,1), vec2f(0,1));
    let lo = max(rect.xy - 1.0, clip.xy);
    let hi = max(lo, min(rect.zw + 1.0, clip.zw));
    let p = mix(lo, hi, corners[id]) / viewport;
    return Vertex(vec4f(2.0 * p.x - 1.0, 1.0 - 2.0 * p.y, 0, 1),
                  bounds(rect), bounds(clip), color);
}

fn coverage(p: vec2f, bounds_px: vec4f) -> f32 {
    let d = abs(p - bounds_px.xy) - bounds_px.zw;
    return saturate(0.5 - min(max(d.x, d.y), 0.0) - length(max(d, vec2f(0.0))));
}

@fragment fn fs(v: Vertex) -> @location(0) vec4f {
    let p = v.position.xy;
    return vec4f(v.color.rgb, v.color.a * coverage(p, v.rect) * coverage(p, v.clip));
}
