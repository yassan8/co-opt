//! One CUDA thread per pupil sample. The same Rust functions implement
//! the serial reference. Unresolved samples are retried by the host.
use cubecl::prelude::*;

macro_rules! centered_kernels {
    ($($items:tt)*) => { $($items)* };
}
include!("../../../rust-shared/spherical_aim.rs");

#[cube(launch)]
fn launch_pupil(train: &[f64], input: &[f64], out: &mut [f64]) {
    let i = ABSOLUTE_POS as usize;
    if i < input.len() / 9 {
        let j = i * 9;
        let (x, y, valid) = aim_one(
            train,
            input[j],
            input[j + 1],
            input[j + 2],
            input[j + 3],
            input[j + 4],
            input[j + 5],
            input[j + 6],
            input[j + 7],
            input[j + 8],
        );
        let k = i * 3;
        let mut flag = 0.0;
        if valid {
            flag = 1.0;
        }
        out[k] = x;
        out[k + 1] = y;
        out[k + 2] = flag;
    }
}

// Fast *seed only* for surface_v1. The host verifies the original equation,
// solves to tracing tolerance and constructs the derivative tape on the CPU.
// Project to each vertex plane, then use the near root of the unit-direction
// sphere equation. Its discriminant also gives the incident direction cosine.
#[cube]
fn stop_estimate(
    train: &[f64],
    ox: f64,
    oy: f64,
    oz: f64,
    dx: f64,
    dy: f64,
    dz: f64,
) -> (f64, f64, bool) {
    let mut x = ox;
    let mut y = oy;
    let mut z = oz;
    let mut l = dx;
    let mut m = dy;
    let mut n = dz;
    let mut valid = true;
    let count = train.len() / 5;
    for i in 0..count {
        let p = 5 * i;
        let vertex = train[p];
        let c = train[p + 2];
        let eta = train[p + 3];
        if n < 1.0e-8 {
            valid = false;
            break;
        }
        let t = (vertex - z) / n;
        let u = x + t * l;
        let v = y + t * m;
        let r2 = u * u + v * v;
        let b = n - c * (u * l + v * m);
        let disc = b * b - c * c * r2;
        if b <= 0.0 || disc <= 1.0e-12 {
            valid = false;
            break;
        }
        let cos_i = f64::sqrt(disc);
        let tau = c * r2 / (b + cos_i);
        if t + tau < 0.0 {
            valid = false;
            break;
        }
        x = u + tau * l;
        y = v + tau * m;
        let sag = tau * n;
        z = vertex + sag;
        if i + 1 == count {
            break;
        }
        if eta != 1.0 {
            let k = 1.0 - eta * eta * (1.0 - disc);
            if k < 1.0e-12 {
                valid = false;
                break;
            }
            let delta = f64::sqrt(k) - eta * cos_i;
            l = eta * l - delta * c * x;
            m = eta * m - delta * c * y;
            n = eta * n + delta * (1.0 - c * sag);
        }
    }
    (x, y, valid)
}

#[cube(launch)]
fn predict(train: &[f64], input: &[f64], out: &mut [f64]) {
    let index = ABSOLUTE_POS as usize;
    if index < input.len() / 9 {
        let j = 9 * index;
        let mut x = input[j];
        let mut y = input[j + 1];
        let h = input[j + 2];
        let tx = input[j + 3];
        let ty = input[j + 4];
        let l = input[j + 5];
        let m = input[j + 6];
        let n = input[j + 7];
        let tolerance = input[j + 8];
        let mut valid = 0.0;
        // Update the inverse map with successive secants. Retry directions
        // and singular systems are handled by the trusted host solver.
        let mut a = 1.0;
        let mut b = 0.0;
        let mut c = 0.0;
        let mut d = 1.0;
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut last_x = 0.0;
        let mut last_y = 0.0;
        for step in 0..10u32 {
            let (u, v, ok) = stop_estimate(train, x, y, h, l, m, n);
            if !ok {
                break;
            }
            let ex = u - tx;
            let ey = v - ty;
            if ex * ex + ey * ey < tolerance * tolerance {
                valid = 1.0;
                break;
            }
            if step == 0 {
                // Use mirrored probes for mirrored launches. Always stepping
                // in the positive direction biases the secant on one side
                // of a symmetric pupil and perturbs odd Jacobian products.
                let mut dx = 0.0001;
                let mut dy = 0.0001;
                if x < 0.0 {
                    dx = -dx;
                }
                if y < 0.0 {
                    dy = -dy;
                }
                let (rx, ry, r) = stop_estimate(train, x + dx, y, h, l, m, n);
                let (wx, wy, w) = stop_estimate(train, x, y + dy, h, l, m, n);
                if !r || !w {
                    break;
                }
                let det = (rx - u) * (wy - v) - (wx - u) * (ry - v);
                if f64::abs(det) < 1.0e-18 {
                    break;
                }
                let sx0 = dx / det;
                let sy0 = dy / det;
                a = (wy - v) * sx0;
                b = -(wx - u) * sx0;
                c = -(ry - v) * sy0;
                d = (rx - u) * sy0;
            } else {
                let hx = u - last_x;
                let hy = v - last_y;
                let px = a * hx + b * hy;
                let py = c * hx + d * hy;
                let norm = hx * hx + hy * hy;
                if norm < 1.0e-22 {
                    break;
                }
                let dx = (sx - px) / norm;
                let dy = (sy - py) / norm;
                a += dx * hx;
                b += dx * hy;
                c += dy * hx;
                d += dy * hy;
            }
            sx = -(a * ex + b * ey);
            sy = -(c * ex + d * ey);
            last_x = u;
            last_y = v;
            x += sx;
            y += sy;
        }
        out[3 * index] = x;
        out[3 * index + 1] = y;
        out[3 * index + 2] = valid;
    }
}

pub(super) fn project(train: &[f64], input: &[f64], estimate: bool) -> Result<Vec<f64>, String> {
    let count = input.len() / 9;
    let started = std::time::Instant::now();
    let client = super::client()?;
    let ready = started.elapsed();
    let rows = client.create_from_slice(f64::as_bytes(train));
    let starts = client.create_from_slice(f64::as_bytes(input));
    let size = count * 3 * std::mem::size_of::<f64>();
    let result = client.empty(size);
    let packed = started.elapsed();
    // SAFETY: host-validated rows and launches occupy independent buffers
    // with the declared lengths. Each in-range thread writes a unique triple.
    unsafe {
        if estimate {
            predict::launch(
                &client,
                CubeCount::Static(count.div_ceil(128) as u32, 1, 1),
                CubeDim::new_1d(128),
                BufferArg::from_raw_parts(rows, train.len()),
                BufferArg::from_raw_parts(starts, input.len()),
                BufferArg::from_raw_parts(result.clone(), count * 3),
            );
        } else {
            launch_pupil::launch(
                &client,
                CubeCount::Static(count.div_ceil(128) as u32, 1, 1),
                CubeDim::new_1d(128),
                BufferArg::from_raw_parts(rows, train.len()),
                BufferArg::from_raw_parts(starts, input.len()),
                BufferArg::from_raw_parts(result.clone(), count * 3),
            );
        }
    }
    let dispatched = started.elapsed();
    let bytes = client
        .read_one(result)
        .map_err(|e| format!("Pupil readback failed: {e:?}"))?;
    if bytes.len() != size {
        return Err("Incomplete pupil readback".into());
    }
    if std::env::var_os("COOPT_GPU_TIMES").is_some() {
        eprintln!(
            "aim {count} | client {ready:?} | pack {:?} | launch {:?} | read {:?}",
            packed - ready,
            dispatched - packed,
            started.elapsed() - dispatched
        );
    }
    Ok(f64::from_bytes(&bytes).to_vec())
}
