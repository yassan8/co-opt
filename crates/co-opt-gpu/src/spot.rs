//! FP64 rays for the ordinary centered, spherical stop problem. Each launch
//! must reach its own stop coordinate. Near a fold, critical angle, reversed
//! segment or ambiguous rim, leave that sample to the full Rust tracer.
//!
//! A field contains the nominal prescription followed by its tangent columns.
//! Header: launch z, incident direction (3), detector z and pupil radius.
//! Each face: vertex z, curvature, relative index and outer clear radius.
//! Offset zero is shared by all fields. Tangents include chief-ray aiming.
use cubecl::prelude::*;

// Both launch tangents use one path. For F = c |p|² / 2 - p.z in the vertex frame,
// F_p = g is a unit incident-facing normal. The root differential follows
// from F_p · (p' + d t') + F_c c' = 0, even as c passes through zero.
// Returns stop coordinates and tangents, detector coordinates and tangents,
// then status (-1 retry, 0 physically blocked, 1 valid).
#[cube]
fn trace(
    a: &[f64],
    base: usize,
    aux: &mut [f64],
    pos: usize,
    total: usize,
    stop: usize,
    count: usize,
    hx: f64,
    hy: f64,
    save: bool,
    full: bool,
) -> (
    (f64, f64, f64, f64, f64, f64),
    (f64, f64, f64, f64, f64, f64),
    f64,
) {
    let mut x = hx;
    let mut y = hy;
    let mut z = a[base];
    let mut l = a[base + 1];
    let mut m = a[base + 2];
    let mut n = a[base + 3];
    let mut vx = 1.0;
    let mut vy = 0.0;
    let mut wx = 0.0;
    let mut wy = 1.0;
    let mut wz = 0.0;
    let mut el = 0.0;
    let mut em = 0.0;
    let mut en = 0.0;
    let mut vz = 0.0;
    let mut dl = 0.0;
    let mut dm = 0.0;
    let mut dn = 0.0;
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut svx = 0.0;
    let mut svy = 0.0;
    let mut swx = 0.0;
    let mut swy = 0.0;
    let mut status = 1.0;
    for j in 0..count {
        let p = base + 6 + j * 4;
        let v = a[p];
        let c = a[p + 1];
        let eta = a[p + 2];
        let rim = a[p + 3];
        // Translate to the vertex plane to avoid subtracting large radii.
        let t0 = (v - z) / n;
        let u = x + t0 * l;
        let w = y + t0 * m;
        let b = n - c * (l * u + m * w);
        let r2 = u * u + w * w;
        let square = b * b - c * c * r2 * (l * l + m * m + n * n);
        if !(n > 0.0001 && b > 0.0001 && square > 0.00000001) {
            status = -1.0;
            break;
        }
        let tau = c * r2 / (b + f64::sqrt(square));
        let t = t0 + tau;
        x = u + tau * l;
        y = w + tau * m;
        let sag = tau * n;
        z = v + sag;
        let gx = c * x;
        let gy = c * y;
        let gz = c * sag - 1.0;
        let mu = -(gx * l + gy * m + gz * n);
        if !(t > 0.00000001 && t < 99999.999 && gz < -0.0001 && mu > 0.0001) {
            status = -1.0;
            break;
        }
        if full && rim > 0.0 && j != stop {
            let clearance = rim - f64::sqrt(x * x + y * y);
            if f64::abs(clearance) <= 0.0000001 {
                status = -1.0;
                break;
            }
            if clearance < 0.0 {
                status = 0.0;
                break;
            }
        }
        let ax = vx + t * dl;
        let ay = vy + t * dm;
        let az = vz + t * dn;
        let im = 1.0 / mu;
        let dt = (gx * ax + gy * ay + gz * az) * im;
        vx = ax + dt * l;
        vy = ay + dt * m;
        vz = az + dt * n;
        let bx = wx + t * el;
        let by = wy + t * em;
        let bz = wz + t * en;
        let ds = (gx * bx + gy * by + gz * bz) * im;
        wx = bx + ds * l;
        wy = by + ds * m;
        wz = bz + ds * n;
        if j == stop {
            sx = x;
            sy = y;
            svx = vx;
            svy = vy;
            swx = wx;
            swy = wy;
            if !full {
                break;
            }
        }
        let mut factor = 0.0;
        let mut df_mu = 0.0;
        let mut df_eta = im;
        let mut inv = 1.0;
        if eta != 1.0 {
            let rad = 1.0 - eta * eta * (1.0 - mu * mu);
            if !(rad > 0.00000001) {
                status = -1.0;
                break;
            }
            let cost = f64::sqrt(rad);
            factor = eta * mu - cost;
            df_mu = -eta * factor / cost;
            df_eta = mu + eta * (1.0 - mu * mu) / cost;
            let dmu = -(c * (vx * l + vy * m + vz * n) + gx * dl + gy * dm + gz * dn);
            let df = df_mu * dmu;
            dl = eta * dl + df * gx + factor * c * vx;
            dm = eta * dm + df * gy + factor * c * vy;
            dn = eta * dn + df * gz + factor * c * vz;
            let dmu2 = -(c * (wx * l + wy * m + wz * n) + gx * el + gy * em + gz * en);
            let df2 = df_mu * dmu2;
            el = eta * el + df2 * gx + factor * c * wx;
            em = eta * em + df2 * gy + factor * c * wy;
            en = eta * en + df2 * gz + factor * c * wz;
            l = eta * l + factor * gx;
            m = eta * m + factor * gy;
            n = eta * n + factor * gz;
            inv = 1.0 / f64::sqrt(l * l + m * m + n * n);
            l *= inv;
            m *= inv;
            n *= inv;
            let along = l * dl + m * dm + n * dn;
            dl = (dl - l * along) * inv;
            dm = (dm - m * along) * inv;
            dn = (dn - n * along) * inv;
            let along2 = l * el + m * em + n * en;
            el = (el - l * along2) * inv;
            em = (em - m * along2) * inv;
            en = (en - n * along2) * inv;
        }
        // Keep only the converged path. All columns reuse the implicit
        // intersection and Snell factors, including the equal-index limit.
        if save {
            let bpos = pos + (6 + 9 * j) * total;
            aux[bpos] = x;
            aux[bpos + total] = y;
            aux[bpos + 2 * total] = sag;
            aux[bpos + 3 * total] = t;
            aux[bpos + 4 * total] = im;
            aux[bpos + 5 * total] = factor;
            aux[bpos + 6 * total] = df_mu;
            aux[bpos + 7 * total] = df_eta;
            aux[bpos + 8 * total] = inv;
        }
    }
    if full && status > 0.0 {
        let gap = (a[base + 4] - z) / n;
        if !(gap >= 0.0 && n > 0.0001) {
            status = -1.0;
        }
        if save {
            aux[pos] = gap;
            aux[pos + total] = 1.0 / n;
        }
        let dgap = (-vz - dn * gap) / n;
        x += gap * l;
        y += gap * m;
        vx += dgap * l + gap * dl;
        vy += dgap * m + gap * dm;
        let egap = (-wz - en * gap) / n;
        wx += egap * l + gap * el;
        wy += egap * m + gap * em;
    }
    ((sx, sy, svx, svy, swx, swy), (x, y, vx, vy, wx, wy), status)
}

// One thread per ray. Solve the stop equation using its exact two launch
// derivatives. Only a sequence of descending full Newton steps is accepted.
// All adaptive steps, shadows and reseeds use the CPU's original equation.
#[cube(launch)]
fn intercept(
    train: &[f64],
    uv: &[f64],
    aux: &mut [f64],
    out: &mut [f64],
    faces: u32,
    stop_face: u32,
    cols: u32,
) {
    let pos = ABSOLUTE_POS as usize;
    let width = cols as usize;
    let total = out.len() / (6 + 2 * width);
    if pos < total {
        let count = faces as usize;
        let stop = stop_face as usize;
        let block = 6 + 4 * count;
        let samples = uv.len() / 2;
        let field = pos / samples;
        let base = field * (1 + width) * block;
        let i = pos % samples;
        let tx = uv[2 * i];
        let ty = uv[2 * i + 1];
        let distance = train[base + 6 + 4 * stop] - train[base];
        let mut hx = tx - train[base + 1] * distance / train[base + 3];
        let mut hy = ty - train[base + 2] * distance / train[base + 3];
        let tol = 2.0e-12 + 1.0e-13 * f64::max(f64::abs(tx), f64::abs(ty));
        let mut last = 1.0e30;
        out[pos] = -1.0;
        out[pos + total] = 0.0;
        out[pos + 2 * total] = 0.0;
        out[pos + 3 * total] = 0.0;
        out[pos + 4 * total] = 0.0;
        out[pos + 5 * total] = 0.0;
        // Skip unused corners of a square sampling grid.
        let r = train[base + 5];
        if tx * tx + ty * ty <= r * r * 1.00000000001 {
            for step in 0..12u32 {
                let ((x, y, a, c, b, d), _, ok) = trace(
                    train, base, aux, pos, total, stop, count, hx, hy, false, false,
                );
                let ex = x - tx;
                let ey = y - ty;
                let square = ex * ex + ey * ey;
                let det = a * d - b * c;
                // Condition of the column-equilibrated stop Jacobian.
                let u = f64::max(f64::abs(a), f64::abs(c));
                let v = f64::max(f64::abs(b), f64::abs(d));
                let norm = f64::max(
                    f64::abs(a) / u + f64::abs(b) / v,
                    f64::abs(c) / u + f64::abs(d) / v,
                );
                let inv = f64::max(
                    (f64::abs(d) + f64::abs(b)) * u,
                    (f64::abs(c) + f64::abs(a)) * v,
                );
                let rc = f64::abs(det) / (norm * inv);
                if !(ok > 0.0
                    && square < last
                    && rc > 1.0e-5
                    && u > 0.0001
                    && v > 0.0001
                    && f64::abs(det) > 1.0e-8)
                {
                    break;
                }
                if square <= tol * tol {
                    let (_, (rx, ry, px, py, qx, qy), state) = trace(
                        train,
                        base,
                        aux,
                        pos,
                        total,
                        stop,
                        count,
                        hx,
                        hy,
                        width > 0,
                        true,
                    );
                    if state < 0.0 {
                        break;
                    }
                    if width > 0 && state > 0.0 {
                        // M = D_h(image) * inverse(D_h(stop)). This is sufficient
                        // for any number of columns; Newton histories stay local.
                        aux[pos + 2 * total] = (px * d - qx * c) / det;
                        aux[pos + 3 * total] = (qx * a - px * b) / det;
                        aux[pos + 4 * total] = (py * d - qy * c) / det;
                        aux[pos + 5 * total] = (qy * a - py * b) / det;
                    }
                    out[pos] = state;
                    out[pos + total] = rx;
                    out[pos + 2 * total] = ry;
                    out[pos + 3 * total] = f64::sqrt(square);
                    out[pos + 4 * total] = rc;
                    out[pos + 5 * total] = step as f64;
                    break;
                }
                last = square;
                hx -= (d * ex - b * ey) / det;
                hy -= (a * ey - c * ex) / det;
            }
        }
    }
}

// One thread per sample and sensitivity column. Each warp follows adjacent
// samples at the same field/wavelength. No host round-trip between kernels.
#[cube(launch)]
fn tangents(
    train: &[f64],
    uv: &[f64],
    aux: &[f64],
    out: &mut [f64],
    faces: u32,
    stop_face: u32,
    cols: u32,
) {
    let pos = ABSOLUTE_POS as usize;
    let width = cols as usize;
    let total = out.len() / (6 + 2 * width);
    if pos < total * width {
        let ray = pos % total;
        let j = pos / total;
        let p = (6 + 2 * j) * total + ray;
        let mut dx = 0.0;
        let mut dy = 0.0;
        if out[ray] > 0.0 {
            let count = faces as usize;
            let stop = stop_face as usize;
            let block = 6 + 4 * count;
            let samples = uv.len() / 2;
            let base = (ray / samples) * (width + 1) * block;
            let partial = base + (j + 1) * block;
            let mut vx = 0.0;
            let mut vy = 0.0;
            let mut vz = train[partial];
            let mut dl = train[partial + 1];
            let mut dm = train[partial + 2];
            let mut dn = train[partial + 3];
            let mut l = train[base + 1];
            let mut m = train[base + 2];
            let mut n = train[base + 3];
            let mut sx = 0.0;
            let mut sy = 0.0;
            for k in 0..count {
                let b = ray + (6 + 9 * k) * total;
                let x = aux[b];
                let y = aux[b + total];
                let sag = aux[b + 2 * total];
                let t = aux[b + 3 * total];
                let im = aux[b + 4 * total];
                let factor = aux[b + 5 * total];
                let df_mu = aux[b + 6 * total];
                let df_eta = aux[b + 7 * total];
                let inv = aux[b + 8 * total];
                let offset = 6 + 4 * k;
                let c = train[base + offset + 1];
                let eta = train[base + offset + 2];
                let dv = train[partial + offset];
                let dc = train[partial + offset + 1];
                let de = train[partial + offset + 2];
                let gx = c * x;
                let gy = c * y;
                let gz = c * sag - 1.0;
                let ax = vx + t * dl;
                let ay = vy + t * dm;
                let az = vz + t * dn - dv;
                let dt =
                    (gx * ax + gy * ay + gz * az + 0.5 * dc * (x * x + y * y + sag * sag)) * im;
                vx = ax + dt * l;
                vy = ay + dt * m;
                let local_z = az + dt * n;
                vz = local_z + dv;
                if k == stop {
                    sx = vx;
                    sy = vy;
                }
                if eta != 1.0 || de != 0.0 {
                    let tx = c * vx + dc * x;
                    let ty = c * vy + dc * y;
                    let tz = c * local_z + dc * sag;
                    let dmu = -(tx * l + ty * m + tz * n + gx * dl + gy * dm + gz * dn);
                    let df = df_mu * dmu + df_eta * de;
                    dl = eta * dl + de * l + df * gx + factor * tx;
                    dm = eta * dm + de * m + df * gy + factor * ty;
                    dn = eta * dn + de * n + df * gz + factor * tz;
                    l = (eta * l + factor * gx) * inv;
                    m = (eta * m + factor * gy) * inv;
                    n = (eta * n + factor * gz) * inv;
                    let along = l * dl + m * dm + n * dn;
                    dl = (dl - l * along) * inv;
                    dm = (dm - m * along) * inv;
                    dn = (dn - n * along) * inv;
                }
            }
            let gap = aux[ray];
            let dg = (train[partial + 4] - vz - dn * gap) * aux[ray + total];
            vx += dg * l + gap * dl;
            vy += dg * m + gap * dm;
            // Image derivative at fixed launch plus the implicitly determined
            // change in launch. The physical stop also moves with pupil.radius.
            let fraction = train[base + (j + 1) * block + 5] / train[base + 5];
            let tx = uv[2 * (ray % samples)] * fraction - sx;
            let ty = uv[2 * (ray % samples) + 1] * fraction - sy;
            dx = vx + aux[ray + 2 * total] * tx + aux[ray + 3 * total] * ty;
            dy = vy + aux[ray + 4 * total] * tx + aux[ray + 5 * total] * ty;
        }
        out[p] = dx;
        out[p + total] = dy;
    }
}

pub(super) fn check(
    train: &[f64],
    uv: &[f64],
    faces: usize,
    stop: usize,
    cols: usize,
) -> Result<usize, String> {
    if !(1..=64).contains(&faces)
        || stop >= faces
        || cols > 32
        || !uv.len().is_multiple_of(2)
        || !(1..=524288).contains(&(uv.len() / 2))
    {
        return Err("Invalid spot layout".into());
    }
    let block = (6 + 4 * faces) * (1 + cols);
    let fields = train.len() / block;
    let total = fields * (uv.len() / 2);
    if !(1..=24).contains(&fields)
        || !train.len().is_multiple_of(block)
        || total > 524288
        || total * (6 + 2 * cols) > 16_777_216
        || (cols > 0 && total * (6 + 9 * faces) > 16_777_216)
        || !train.iter().chain(uv).all(|v| v.is_finite())
        || train
            .chunks_exact(block)
            .any(|row| row[3] <= 0.0001 || row[5] <= 0.)
    {
        return Err("Invalid spot sample or tangent budget".into());
    }
    Ok(total)
}

pub(super) fn run(
    train: &[f64],
    uv: &[f64],
    faces: usize,
    stop: usize,
    cols: usize,
) -> Result<Vec<f64>, String> {
    let rays = check(train, uv, faces, stop, cols)?;
    let start = std::time::Instant::now();
    let client = super::client()?;
    let ready = start.elapsed();
    let rows = client.create_from_slice(f64::as_bytes(train));
    let offsets = client.create_from_slice(f64::as_bytes(uv));
    let scratch = if cols == 0 { 1 } else { (6 + 9 * faces) * rays };
    let len = (6 + 2 * cols) * rays;
    let aux = client.empty(scratch * 8);
    let result = client.empty(len * 8);
    let packed = start.elapsed();
    // SAFETY: check() bounds all products and validates input lengths.
    // intercept writes one unique sample per lane, tangents reads only its
    // valid per-ray path and writes disjoint (ray,column) planes.
    unsafe {
        intercept::launch(
            &client,
            CubeCount::Static(rays.div_ceil(128) as u32, 1, 1),
            CubeDim::new_1d(128),
            BufferArg::from_raw_parts(rows.clone(), train.len()),
            BufferArg::from_raw_parts(offsets.clone(), uv.len()),
            BufferArg::from_raw_parts(aux.clone(), scratch),
            BufferArg::from_raw_parts(result.clone(), len),
            faces as u32,
            stop as u32,
            cols as u32,
        );
        if cols > 0 {
            tangents::launch(
                &client,
                CubeCount::Static((rays * cols).div_ceil(128) as u32, 1, 1),
                CubeDim::new_1d(128),
                BufferArg::from_raw_parts(rows, train.len()),
                BufferArg::from_raw_parts(offsets, uv.len()),
                BufferArg::from_raw_parts(aux, scratch),
                BufferArg::from_raw_parts(result.clone(), len),
                faces as u32,
                stop as u32,
                cols as u32,
            );
        }
    }
    let launch = start.elapsed();
    let data = client
        .read_one(result)
        .map_err(|e| format!("GPU spot readback: {e:?}"))?;
    if data.len() != len * 8 {
        return Err("Incomplete GPU spot response".into());
    }
    if std::env::var_os("COOPT_GPU_TIMES").is_some() {
        eprintln!(
            "spot {rays}x{cols} | client {ready:?} | pack {:?} | submit {:?} | read {:?} | bytes {} / {}",
            packed - ready,
            launch - packed,
            start.elapsed() - launch,
            (train.len() + uv.len()) * 8,
            data.len()
        );
    }
    Ok(f64::from_bytes(&data).to_vec())
}

#[cfg(test)]
mod tests {
    #[test]
    fn invalid_shapes_agree_without_a_gpu() {
        assert!(super::check(&[], &[0., 0.], 1, 0, 0).is_err());
        assert!(super::check(&[0.; 10], &[0.], 1, 0, 0).is_err());
        assert!(super::check(&[], &[], usize::MAX, 0, 0).is_err());
        assert!(super::check(&[], &[], 3, 3, 1).is_err());
    }

    #[test]
    fn plane_spot_preserves_each_of_32_tangents() {
        let mut train = vec![-2., 0., 0., 1., 4., 3., 0., 0., 1., 3.];
        for i in 1..=33 {
            train.extend([0., 0., 0., 0., 0., i as f64, 0., 0., 0., 0.]);
        }
        let uv = vec![1.5, 0.75];
        assert!(super::check(&train, &uv, 1, 0, 33).is_err());
        train.truncate(330);
        assert_eq!(super::check(&train, &uv, 1, 0, 32).unwrap(), 1);
        if std::env::var_os("COOPT_TEST_CUDA").is_none() {
            return;
        }
        let result = crate::trace_spot_bundle(train, uv, 1, 0, 32).unwrap();
        for i in 0..32 {
            let n = (i + 1) as f64;
            assert!((result[6 + 2 * i] - 0.5 * n).abs() < 1e-12);
            assert!((result[7 + 2 * i] - 0.25 * n).abs() < 1e-12);
        }
    }

    #[test]
    fn tilted_input_at_plane_interface_matches_snell_and_index_derivative() {
        if std::env::var_os("COOPT_TEST_CUDA").is_none() {
            return;
        }
        // A plane entrance stop, followed by 35 mm of propagation.
        // Include equal media to exercise the nonzero index tangent at eta=1.
        for n in [1.0_f64, 1.5] {
            let train = vec![
                -2.,
                0.6,
                0.,
                0.8,
                35.,
                3.,
                0.,
                0.,
                1. / n,
                3.,
                0.,
                0.,
                0.,
                0.,
                0.,
                0.,
                0.,
                0.,
                -1. / (n * n),
                0.,
                0.,
                0.,
                0.,
                0.,
                1.,
                0.,
                0.,
                0.,
                0.,
                0.,
            ];
            let data = crate::trace_spot_bundle(train, vec![1., -0.1], 1, 0, 2).unwrap();
            let cos = (1. - 0.36 / (n * n)).sqrt();
            let slope = 0.6 / n / cos;
            assert_eq!(data[0], 1.);
            assert!((data[1] - 1. - 35. * slope).abs() < 1e-11);
            assert!((data[2] + 0.1).abs() < 1e-12);
            assert!((data[6] + 35. * 0.6 / (n * n * cos.powi(3))).abs() < 1e-11);
            assert!(data[7].abs() < 1e-12);
            assert!((data[8] - slope).abs() < 1e-12);
            assert!(data[9].abs() < 1e-12);
        }
    }

    #[test]
    fn plane_spots_use_the_moving_pupil_and_partial_last_block() {
        if std::env::var_os("COOPT_TEST_CUDA").is_none() {
            return;
        }
        let uv: Vec<_> = (0..259).flat_map(|i| [0.01 * i as f64, -0.12]).collect();
        let train = vec![
            -2., 0., 0., 1., 4., 3., 0., 0., 1., 3., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0.,
        ];
        let data = crate::trace_spot_bundle(train, uv.clone(), 1, 0, 1).unwrap();
        for i in 0..259 {
            assert_eq!(data[i], 1.);
            assert!((data[i + 259] - uv[2 * i]).abs() < 1e-12);
            assert!((data[i + 6 * 259] - uv[2 * i] / 3.).abs() < 1e-12);
            assert!((data[i + 7 * 259] + 0.04).abs() < 1e-12);
        }
    }
}
