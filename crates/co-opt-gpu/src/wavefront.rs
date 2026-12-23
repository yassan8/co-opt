//! Batched FP64 wavefront rays. Spherical and plane centered trains only.
//! Each lane returns the target hit and the incoming segment, not a new OPD
//! definition. The host computes the signed path to the chosen reference.
//! -1 delegates ill-conditioned/intersection/rim cases to the full CPU tracer.
use cubecl::prelude::*;

// CPU and WASM round products before addition. With contracted products,
// subtracting O(R²) terms in a near-planar cap can amplify an earlier
// one-ULP direction difference into an OPL mismatch. A runtime -0.0 addend
// makes each fma(x,y,zero) a single rounded multiplication, including the
// sign of zero, and prevents the GPU compiler folding it into the next sum.
#[cube]
fn length_squared(x: f64, y: f64, z: f64, zero: f64) -> f64 {
    fma(x, x, zero) + fma(y, y, zero) + fma(z, z, zero)
}

#[cube(launch)]
fn wavefront(train: &[f64], launch: &[f64], out: &mut [f64], faces: u32, zero: f64) {
    let i = ABSOLUTE_POS as usize;
    if i < out.len() / 12 {
        let mut x = launch[6 * i];
        let mut y = launch[6 * i + 1];
        let mut z = launch[6 * i + 2];
        let mut dx = launch[6 * i + 3];
        let mut dy = launch[6 * i + 4];
        let mut dz = launch[6 * i + 5];
        let norm = f64::sqrt(length_squared(dx, dy, dz, zero));
        dx /= norm;
        dy /= norm;
        dz /= norm;
        let mut opl = 0.0;
        let mut before = 0.0;
        let mut bx = 0.0;
        let mut by = 0.0;
        let mut bz = 0.0;
        let mut status = 1.0;
        let count = faces as usize;
        for j in 0..count {
            let p = 5 * j;
            let vertex = train[p];
            let radius = train[p + 1];
            let rim = train[p + 2];
            let index = train[p + 3];
            let next = train[p + 4];
            let oz = z - vertex;
            if !(dz > 0.0001) {
                status = -1.0;
                break;
            }
            let mut t = -oz / dz;
            let mut c = 0.0;
            if radius != 0.0 {
                // Use exactly the CPU tracer's first positive seed and sag
                // convergence test, including the plane seed on positive caps.
                c = 1.0 / radius;
                let offset = oz - radius;
                let a = length_squared(dx, dy, dz, zero);
                let b = 2.0 * (fma(x, dx, zero) + fma(y, dy, zero) + fma(offset, dz, zero));
                let q = length_squared(x, y, offset, zero) - fma(radius, radius, zero);
                let disc = fma(b, b, zero) - fma(4.0 * a, q, zero);
                if !(disc > 0.00000001) {
                    status = -1.0;
                    break;
                }
                let first = (-b - f64::sqrt(disc)) / (2.0 * a);
                let last = (-b + f64::sqrt(disc)) / (2.0 * a);
                let mut seed_count = 0u32;
                if t > 1.0e-10 {
                    seed_count += 1u32;
                } else {
                    t = 1.0e20;
                }
                if first > 1.0e-10 {
                    seed_count += 1u32;
                    t = f64::min(t, first);
                }
                if last > 1.0e-10 {
                    seed_count += 1u32;
                    t = f64::min(t, last);
                }
                if seed_count == 0u32 {
                    status = -1.0;
                    break;
                }
                if seed_count == 1u32 {
                    t = f64::min(t, 1.0);
                }
                let mut solved = false;
                for _k in 0..12usize {
                    let px = x + fma(dx, t, zero);
                    let py = y + fma(dy, t, zero);
                    let pz = oz + fma(dz, t, zero);
                    let r = f64::sqrt(fma(px, px, zero) + fma(py, py, zero));
                    let sq = 1.0 - fma(r * c, r * c, zero);
                    if !(sq > 0.00000001) {
                        break;
                    }
                    let root = f64::sqrt(sq);
                    let f = pz - c * (r * r) / (1.0 + root);
                    if f64::abs(f) < 1.0e-7 {
                        // Preserve discrete solver decisions at tolerance edges.
                        solved = f64::abs(f) < 9.999e-8;
                        break;
                    }
                    if f64::abs(f) < 1.0001e-7 {
                        break;
                    }
                    let dot = fma(px, dx, zero) + fma(py, dy, zero);
                    let slope = dz - c * r / root * dot / f64::max(r, 1.0e-10);
                    if !(f64::abs(slope) > 1.0e-10) {
                        break;
                    }
                    let step = f / slope;
                    let bound = f64::abs(t) * 0.5 + 1.0;
                    t -= f64::min(bound, f64::max(-bound, step));
                    if f64::abs(t) > 10000.0 {
                        break;
                    }
                }
                if !solved {
                    status = -1.0;
                    break;
                }
            }
            if t < -1.0e-8 && j > 0 {
                status = -1.0;
                break;
            }
            before = opl;
            bx = x;
            by = y;
            bz = z;
            x += fma(dx, t, zero);
            y += fma(dy, t, zero);
            z = (oz + fma(dz, t, zero)) + vertex;
            opl += fma(f64::abs(t) * 1000.0, index, zero);
            let r = f64::sqrt(fma(x, x, zero) + fma(y, y, zero));
            if rim > 0.0 {
                if f64::abs(r - rim) < 1.0e-7 * f64::max(1.0, rim) {
                    status = -1.0;
                    break;
                }
                if r > rim {
                    status = 0.0;
                    break;
                }
            }
            if j + 1 < count {
                if f64::abs(index - next) > 1.0e-10 {
                    let root = 1.0 - fma(r * c, r * c, zero);
                    if !(root > 0.00000001) {
                        status = -1.0;
                        break;
                    }
                    let mut nx = 0.0;
                    let mut ny = 0.0;
                    if r >= 1.0e-10 {
                        let slope = c * r / f64::sqrt(root);
                        nx = slope * (x / r);
                        ny = slope * (y / r);
                    }
                    let size = f64::sqrt(fma(nx, nx, zero) + fma(ny, ny, zero) + 1.0);
                    nx /= size;
                    ny /= size;
                    let nz = -(1.0f64 / size);
                    let dot_n = fma(nx, dx, zero) + fma(ny, dy, zero) + fma(nz, dz, zero);
                    let cos_i = f64::min(1.0, -dot_n);
                    let eta = index / next;
                    let sin_sq = 1.0 - fma(cos_i, cos_i, zero);
                    let det = 1.0 - fma(eta * eta, sin_sq, zero);
                    if !(cos_i > 0.0001 && det > 0.00000001) {
                        status = -1.0;
                        break;
                    }
                    let factor = fma(eta, cos_i, zero) - f64::sqrt(det);
                    dx = fma(eta, dx, zero) + fma(factor, nx, zero);
                    dy = fma(eta, dy, zero) + fma(factor, ny, zero);
                    dz = fma(eta, dz, zero) + fma(factor, nz, zero);
                    let len = f64::sqrt(length_squared(dx, dy, dz, zero));
                    dx /= len;
                    dy /= len;
                    dz /= len;
                }
                let len = f64::sqrt(length_squared(dx, dy, dz, zero));
                dx /= len;
                dy /= len;
                dz /= len;
            }
        }
        let o = 12 * i;
        out[o] = status;
        out[o + 1] = opl;
        out[o + 2] = x;
        out[o + 3] = y;
        out[o + 4] = z;
        out[o + 5] = before;
        out[o + 6] = bx;
        out[o + 7] = by;
        out[o + 8] = bz;
        out[o + 9] = dx;
        out[o + 10] = dy;
        out[o + 11] = dz;
    }
}

pub(super) fn check(train: &[f64], launch: &[f64]) -> Result<(), String> {
    if !train.len().is_multiple_of(5)
        || !(2..=128).contains(&(train.len() / 5))
        || !launch.len().is_multiple_of(6)
        || !(1..=262144).contains(&(launch.len() / 6))
        || !train.iter().chain(launch).all(|v| v.is_finite())
        || train
            .chunks_exact(5)
            .any(|v| v[2] < 0. || v[3] <= 0. || v[4] <= 0.)
    {
        return Err("Invalid FP64 OPD bundle".into());
    }
    Ok(())
}

pub(super) fn run(train: &[f64], launch: &[f64]) -> Result<Vec<f64>, String> {
    check(train, launch)?;
    let client = super::client()?;
    let count = launch.len() / 6;
    let rows = client.create_from_slice(f64::as_bytes(train));
    let rays = client.create_from_slice(f64::as_bytes(launch));
    let len = 12 * count;
    let output = client.empty(8 * len);
    // SAFETY: exact record sizes checked above. The launch guard excludes
    // the partial final block and every lane writes one 12-number record.
    unsafe {
        wavefront::launch(
            &client,
            CubeCount::Static(count.div_ceil(128) as u32, 1, 1),
            CubeDim::new_1d(128),
            BufferArg::from_raw_parts(rows, train.len()),
            BufferArg::from_raw_parts(rays, launch.len()),
            BufferArg::from_raw_parts(output.clone(), len),
            (train.len() / 5) as u32,
            -0.0_f64,
        );
    }
    let bytes = client
        .read_one(output)
        .map_err(|e| format!("OPD GPU readback: {e:?}"))?;
    if bytes.len() != 8 * len {
        return Err("Incomplete OPD GPU reply".into());
    }
    Ok(f64::from_bytes(&bytes).to_vec())
}
