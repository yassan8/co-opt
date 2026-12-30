// One independent sensor point per thread. The host has already subtracted
// the optical path to the image centre in f64. Form the path *difference*
// by rationalization, never by subtracting two f32 distances.
struct PupilSample {
    delta_radius: vec4<f32>,
    real: vec4<f32>,
    imag: vec4<f32>,
}
struct Pupil {
    shape: vec4<f32>,
    pitch: vec4<f32>,
    points: array<PupilSample>,
}
struct Field {
    real: vec4<f32>,
    imag: vec4<f32>,
}
@group(0) @binding(0) var<storage,read> data: Pupil;
@group(0) @binding(1) var<storage,read_write> image: array<Field>;

@compute @workgroup_size(64)
fn propagate(@builtin(global_invocation_id) id: vec3<u32>) {
    let n = u32(data.shape.x);
    if (id.x >= n*n) { return; }
    let center = 0.5*(data.shape.x - 1.);
    let pos = vec2<f32>(f32(id.x % n) - center, center - f32(id.x / n)) * data.pitch.xy;
    let k = data.shape.z;
    var real = vec4<f32>(0.);
    var imag = vec4<f32>(0.);
    // Bound FP32 roundoff for high-throughput pupils. Reduce in groups
    // of 32, then 1024. This does not depend on preserving x-(x-y)
    // identities under a GPU compiler’s relaxed arithmetic rules.
    var block_r = vec4<f32>(0.);
    var block_i = vec4<f32>(0.);
    var group_r = vec4<f32>(0.);
    var group_i = vec4<f32>(0.);
    for (var j=0u; j<u32(data.shape.y); j++) {
        let p = data.points[j];
        let a = p.delta_radius;
        let dv = vec3<f32>(a.xy + pos, a.z);
        let r = length(dv);
        let phi = k * dot(pos, 2.*a.xy + pos) / (r + a.w);
        let phase = phi - 6.283185307179586*round(phi * 0.159154943091895);
        let f = a.w / r;
        let x = f*cos(phase);
        let y = f*sin(phase);
        block_r += x*p.real - y*p.imag;
        block_i += y*p.real + x*p.imag;
        if ((j & 31u)==31u || j+1u==u32(data.shape.y)) {
            group_r += block_r;
            group_i += block_i;
            block_r = vec4<f32>(0.);
            block_i = vec4<f32>(0.);
            if ((j & 1023u)==1023u || j+1u==u32(data.shape.y)) {
                real += group_r;
                imag += group_i;
                group_r = vec4<f32>(0.);
                group_i = vec4<f32>(0.);
            }
        }
    }
    image[id.x].real = real;
    image[id.x].imag = imag;
}
