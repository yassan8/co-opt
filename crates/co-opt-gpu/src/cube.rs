//! Double precision radix-2 Stockham transform of a complex optical field.
//! Each pass reads immutable samples and writes disjoint butterfly pairs.
//! Fuse the transpose with the last pass to cover both axes in 2 log2(N) launches.
use cubecl::Device;
use cubecl::prelude::*;

#[cube(launch)]
fn butterflies(source: &[f64], factors: &[f64], dest: &mut [f64], half: u32) {
    let id = ABSOLUTE_POS as usize;
    let n = factors.len();
    let m = half as usize;
    let row = id / (n / 2);
    let k = id % (n / 2);
    if row < n {
        let j = k % m;
        let phase = 2 * (j * (n / (2 * m)));
        let a = 2 * (row * n + k);
        let b = a + n;
        let x = source[a];
        let y = source[a + 1];
        let u = source[b];
        let v = source[b + 1];
        let s = factors[phase + 1];
        let c = factors[phase];
        let re = c * u - s * v;
        let im = c * v + s * u;
        let t = 2 * k - j;
        let mut first = 2 * (row * n + t);
        let mut second = first + 2 * m;
        if m == n / 2 {
            first = 2 * (t * n + row);
            second = first + 2 * m * n;
        }
        dest[first] = x + re;
        dest[first + 1] = y + im;
        dest[second] = x - re;
        dest[second + 1] = y - im;
    }
}

/// Row-major interleaved FP64 real and imaginary samples, no FFT shift
/// or amplitude normalization. Includes host transfer and synchronization.
pub fn forward(field: &[f64], n: usize) -> Result<Vec<f64>, String> {
    if !(2..=4096).contains(&n) || !n.is_power_of_two() || field.len() != 2 * n * n {
        return Err("Invalid square complex field".into());
    }
    let client = Device::cuda(0)
        .map_err(|e| format!("CUDA unavailable: {e:?}"))?
        .client();
    let mut factors = Vec::with_capacity(n);
    for j in 0..n / 2 {
        let (s, c) = (-std::f64::consts::TAU * j as f64 / n as f64).sin_cos();
        factors.extend([c, s]);
    }
    let twiddle = client.create_from_slice(f64::as_bytes(&factors));
    let mut src = client.create_from_slice(f64::as_bytes(field));
    let mut dst = client.empty(std::mem::size_of_val(field));
    let blocks = (n * n / 2).div_ceil(256) as u32;
    for _axis in 0..2 {
        for stage in 0..n.ilog2() {
            // SAFETY: the immutable source and destination handles have
            // distinct, equal-length backing allocations. Factors has n FP64s.
            unsafe {
                butterflies::launch(
                    &client,
                    CubeCount::Static(blocks, 1, 1),
                    CubeDim::new_1d(256),
                    BufferArg::from_raw_parts(src.clone(), field.len()),
                    BufferArg::from_raw_parts(twiddle.clone(), n),
                    BufferArg::from_raw_parts(dst.clone(), field.len()),
                    1u32 << stage,
                );
            }
            std::mem::swap(&mut src, &mut dst);
        }
    }
    let bytes = client
        .read_one(src)
        .map_err(|e| format!("GPU readback: {e:?}"))?;
    if bytes.len() != std::mem::size_of_val(field) {
        return Err("Incomplete readback".into());
    }
    Ok(f64::from_bytes(&bytes).to_vec())
}
