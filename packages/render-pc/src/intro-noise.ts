// Shared spatially continuous, deterministic value noise for the intro scan edge.
// No time or camera uniforms: the irregular field stays in its opening world coordinates.
export const INTRO_NOISE_GLSL = `
float kylinHash2(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + vec3(33.33));
    return fract((q.x + q.y) * q.z);
}
float kylinNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f*f*(3.0-2.0*f);
    return mix(mix(kylinHash2(i), kylinHash2(i+vec2(1.0,0.0)), f.x),
               mix(kylinHash2(i+vec2(0.0,1.0)), kylinHash2(i+vec2(1.0,1.0)), f.x), f.y);
}
// Anisotropic, nonperiodic lobes across the front; low-frequency shape dominates.
float kylinOrganicFront(vec2 p) {
    float a = kylinNoise2(vec2(p.x*1.85,p.y*0.65)+vec2(7.2,4.8));
    float b = kylinNoise2(vec2(p.x*4.3+p.y*0.9,p.y*1.8-p.x*0.6)+vec2(11.7,7.3));
    float c = kylinNoise2(vec2(p.x*9.0-p.y*1.2,p.y*3.7+p.x*0.8)+vec2(5.9,17.1));
    return 0.70*a + 0.22*b + 0.08*c;
}
`;
export const INTRO_NOISE_WGSL = `
fn kylinHash2(p: vec2f) -> f32 {
    var q = fract(vec3f(p.xyx) * 0.1031);
    q = q + vec3f(dot(q, q.yzx + vec3f(33.33)));
    return fract((q.x + q.y) * q.z);
}
fn kylinNoise2(p: vec2f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f*f*(vec2f(3.0)-2.0*f);
    return mix(mix(kylinHash2(i), kylinHash2(i+vec2f(1.0,0.0)), f.x),
               mix(kylinHash2(i+vec2f(0.0,1.0)), kylinHash2(i+vec2f(1.0,1.0)), f.x), f.y);
}
// Anisotropic, nonperiodic lobes across the front; low-frequency shape dominates.
fn kylinOrganicFront(p: vec2f) -> f32 {
    let a = kylinNoise2(vec2f(p.x*1.85,p.y*0.65)+vec2f(7.2,4.8));
    let b = kylinNoise2(vec2f(p.x*4.3+p.y*0.9,p.y*1.8-p.x*0.6)+vec2f(11.7,7.3));
    let c = kylinNoise2(vec2f(p.x*9.0-p.y*1.2,p.y*3.7+p.x*0.8)+vec2f(5.9,17.1));
    return 0.70*a + 0.22*b + 0.08*c;
}
`;
