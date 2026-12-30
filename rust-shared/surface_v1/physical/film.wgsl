// Lossless isotropic stacks only. A ray at one wavelength and incidence
// owns one invocation. Rust prepares the dispersive n and 2πd/λ, checks
// every column for eligibility and verifies selected cells in binary64.
@group(0) @binding(0) var<storage,read> band: array<f32>;
@group(0) @binding(1) var<storage,read_write> powers: array<vec4<f32>>;

struct Layers {
    // [A, iB; iC, D] and scale used to keep very reflective stacks finite.
    data: vec4<f32>,
    scale: f32,
}
fn append_layer(p: Layers, c: f32, s: f32, admittance: f32) -> Layers {
    let a = p.data;
    let u = s * admittance;
    let v = s / admittance;
    let r = c * a + vec4<f32>(-a.y * u, a.x * v, a.w * u, -a.z * v);
    let scale = select(1.0, 1.0e-10, any(abs(r) > vec4<f32>(1.0e10)));
    return Layers(r * scale, p.scale * scale);
}
fn flux(p: Layers, inc: f32, sub: f32) -> vec2<f32> {
    // The lossless characteristic matrix has unit determinant. Form both
    // powers from positive terms, retaining very small R or T directly.
    let a = p.data;
    let diff = vec2<f32>(inc * a.x - sub * a.w, inc * sub * a.y - a.z);
    let r = dot(diff,diff);
    let t = 4.0 * inc * sub * p.scale * p.scale;
    return vec2<f32>(r,t) / (r + t);
}
@compute @workgroup_size(64)
fn multilayer(@builtin(global_invocation_id) pos: vec3<u32>) {
    let width = u32(band[0]);
    let height = u32(band[1]);
    let media = u32(band[2]);
    let id = pos.x;
    if (id >= width * height) {return;}
    let base = 4u + height + 2u * (id % width) * media;
    let c0 = band[4u + id / width];
    let n0 = band[base];
    let beta2 = n0*n0*(1.0-c0*c0);
    let ns = band[base+2u*(media-1u)];
    let qs = sqrt(ns*ns-beta2);
    var s = Layers(vec4<f32>(1.,0.,0.,1.),1.);
    var p = s;
    for (var layer=1u;layer+1u<media;layer+=1u) {
        let i=base+layer*2u;
        let n=band[i];
        let q=sqrt(n*n-beta2);
        let phase=q*band[i+1u];
        let cs=cos(phase);
        let sn=sin(phase);
        s=append_layer(s,cs,sn,q);
        p=append_layer(p,cs,sn,n*n/q);
    }
    let fs=flux(s,n0*c0,qs);
    let fp=flux(p,n0/c0,ns*ns/qs);
    powers[id]=vec4<f32>(fs.x,fp.x,fs.y,fp.y);
}
