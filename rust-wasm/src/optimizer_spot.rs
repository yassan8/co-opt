//! Centered, spherical, infinite-conjugate spot evaluation.
//! Keep the optical layout's lockstep sampling, signed intersections, clipping
//! and reduction order. Unsupported designs use the general evaluator.
use super::{
    generate_annular_offsets_flat, generate_centered_grid_offsets_flat,
    intersect_aspheric_internal, refract_ray_batch,
    solve_ray_origins_to_stop_points_with_meta_batch, surface_normal_aspheric_rt10, wasm_bindgen,
};

#[path = "spot_jacobian.rs"]
mod spot_jacobian;

type V = [f64; 3];
const AIM_TOLERANCE_MM: f64 = 1e-3;
fn normalized(v: V) -> V {
    // JS norm() multiplies by the reciprocal rather than dividing.
    let s = 1.0 / (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    v.map(|x| x * s)
}
#[derive(Clone)]
struct Surface {
    z: f64,
    params: [f64; 13],
    plane: bool,
    limit: f64,
    gap: f64,
    index: f64,
    stop_only: bool,
}

fn hit(rows: &[Surface], start: V, dir: V) -> Option<V> {
    let mut p = start;
    let mut d = normalized(dir);
    let mut medium = 1.0;
    for (i, s) in rows.iter().enumerate().skip(1) {
        p[2] -= s.z;
        let t = if s.plane {
            if d[2].abs() < 1e-9 {
                return None;
            }
            let t = -p[2] / d[2];
            if t.abs() < 1e-9 {
                1e-9_f64.copysign(d[2])
            } else {
                t
            }
        } else {
            intersect_aspheric_internal(
                &[],
                &[p[0], p[1], p[2], d[0], d[1], d[2]],
                &s.params,
                false,
                20,
                1e-7,
            )
        };
        // Positions already include the gap to the next vertex. Trace
        // from the preceding hit, just as the stop solver does. Advancing
        // twice can select a different intersection near the pupil rim.
        if !t.is_finite() || (i > 1 && rows[i - 1].gap >= 0. && t < -1e-7) {
            return None;
        }
        for j in 0..3 {
            p[j] += d[j] * t;
        }
        p[2] += s.z;
        if i + 1 == rows.len() {
            return Some(p);
        }
        if super::axis_aperture::outside_circle((p[0] * p[0] + p[1] * p[1]).sqrt(), s.limit) {
            return None;
        }
        if !s.stop_only {
            let n = if s.plane {
                [0., 0., 1.]
            } else {
                let normal = surface_normal_aspheric_rt10(&p, &s.params, 0);
                normalized([normal[0], normal[1], normal[2]])
            };
            let r = refract_ray_batch(&d, &n, &[medium], &[s.index], 1);
            if !r[2].is_finite() {
                return None;
            }
            d = [r[0], r[1], r[2]];
            medium = s.index;
        }
    }
    None
}

// Polish only unresolved stop targets, including the same retry and
// no-progress limits as solveRayOriginsToStopPointsFastBatch.
fn polish(
    rows: &[Surface],
    dir: V,
    origins: &mut [V],
    targets: &[f64],
    solved: &[f64],
    tolerance_mm: f64,
) {
    let mut pending: Vec<_> = (0..origins.len())
        .filter(|&i| solved[4 * i + 3] != 1.)
        .collect();
    if pending.is_empty() {
        return;
    }
    let mut best = origins.to_vec();
    let mut errors = vec![f64::INFINITY; origins.len()];
    let mut stalled = 0;
    for iter in 0..20 {
        let mut progress = false;
        pending.retain(|&i| {
            let p = origins[i];
            let Some(h) = hit(rows, p, dir) else {
                for j in 0..2 {
                    origins[i][j] = 0.5 * (p[j] + best[i][j]);
                }
                return true;
            };
            let ex = h[0] - targets[3 * i];
            let ey = h[1] - targets[3 * i + 1];
            let err = ex.hypot(ey);
            if err < errors[i] {
                progress |= errors[i] - err > 1e-9;
                errors[i] = err;
                best[i] = p;
            }
            if err < tolerance_mm {
                progress = true;
                return false;
            }
            let hx = hit(rows, [p[0] + 1e-3, p[1], p[2]], dir);
            let hy = hit(rows, [p[0], p[1] + 1e-3, p[2]], dir);
            let (mut dx, mut dy) = if let (Some(hx), Some(hy)) = (hx, hy) {
                let a = (hx[0] - h[0]) / 1e-3;
                let b = (hy[0] - h[0]) / 1e-3;
                let c = (hx[1] - h[1]) / 1e-3;
                let d = (hy[1] - h[1]) / 1e-3;
                let det = a * d - b * c;
                if !det.is_finite() || det.abs() < 1e-14 {
                    origins[i] = [p[0] - 0.2 * ex, p[1] - 0.2 * ey, p[2]];
                    return true;
                }
                ((-d * ex + b * ey) / det, (c * ex - a * ey) / det)
            } else {
                (-0.3 * ex, -0.3 * ey)
            };
            let step = dx.hypot(dy);
            if step > 10. {
                dx *= 10. / step;
                dy *= 10. / step;
            }
            origins[i] = [p[0] + dx, p[1] + dy, p[2]];
            true
        });
        stalled = if progress { 0 } else { stalled + 1 };
        if pending.is_empty() || (iter >= 4 && stalled >= 3) {
            break;
        }
    }
    for i in 0..origins.len() {
        if errors[i].is_finite() {
            origins[i] = best[i];
        }
    }
}

// Each field has eight 3-vectors (emission origin, chief direction, normalized
// aiming direction, stop center, launch U/V and stop U/V) and pupil radius.
// Output per field: number of transmitted rays, RMS and diameter in microns.
#[wasm_bindgen]
pub fn optimizer_spots(
    grid: bool,
    fields: &[f64],
    count: usize,
    rings: usize,
    stop: usize,
    stop_only: bool,
    wavelength: f64,
    meta: &[i32],
    params: &[f64],
    positions: &[f64],
    inv: &[f64],
    rotations: &[f64],
) -> Vec<f64> {
    optimizer_spots_with_jacobian(
        grid,
        fields,
        count,
        rings,
        stop,
        stop_only,
        wavelength,
        meta,
        params,
        positions,
        inv,
        rotations,
        &[],
    )
}

/// Packed derivative keys are 3 * row + 0 (radius), + 1 (thickness),
/// + 2 (stop semi-diameter). Per-field output is [count, RMS µm, diameter
/// µm, d(RMS)/d(key 0), ..., EFL, d(EFL)/..., ENPD, d(ENPD)/..., FNO_IMG,
/// d(FNO_IMG)/..., off-target count]. A nonzero count requires finite
/// differences for the spot row. Empty output requires a full numeric retry.
#[wasm_bindgen]
pub fn optimizer_spots_with_jacobian(
    grid: bool,
    fields: &[f64],
    count: usize,
    rings: usize,
    stop: usize,
    stop_only: bool,
    wavelength: f64,
    meta: &[i32],
    params: &[f64],
    positions: &[f64],
    inv: &[f64],
    rotations: &[f64],
    keys: &[i32],
) -> Vec<f64> {
    trace_fields(grid, fields, count, rings, stop, stop_only, wavelength,
        meta, params, positions, inv, rotations, keys, false)
}

/// Detector points [x0, y0, x1, y1, ...] in µm. The frame, sampling, stop
/// solve, clipping and trace are shared with the spot diagram evaluator.
#[wasm_bindgen]
pub fn psf_detector_hits(
    field: &[f64], count: usize, stop: usize, stop_only: bool, wavelength: f64,
    meta: &[i32], params: &[f64], positions: &[f64], inv: &[f64], rotations: &[f64],
) -> Vec<f64> {
    if field.len() != 25 || count > 1_048_576 { return vec![]; }
    trace_fields(true, field, count, 1, stop, stop_only, wavelength,
        meta, params, positions, inv, rotations, &[], true)
}

fn trace_fields(
    grid: bool,
    fields: &[f64],
    count: usize,
    rings: usize,
    stop: usize,
    stop_only: bool,
    wavelength: f64,
    meta: &[i32],
    params: &[f64],
    positions: &[f64],
    inv: &[f64],
    rotations: &[f64],
    keys: &[i32],
    detector: bool,
) -> Vec<f64> {
    let n = meta.len() / 4;
    if count == 0
        || meta.len() % 4 != 0
        || !(1..=10).contains(&rings)
        || n < 3
        || stop == 0
        || stop >= n - 1
        || fields.len() % 25 != 0
        || fields.iter().any(|v| !v.is_finite())
        || params.len() != n * 24
        || positions.len() != n * 3
        || inv.len() != n * 9
        || rotations.len() != n * 9
    {
        return vec![];
    }
    if !keys.is_empty()
        && (count > 131072
            || keys.len() > 128
            || keys.iter().any(|key| {
                let row = (*key / 3) as usize;
                *key < 3 || row >= n - 1 || (*key % 3 == 2 && row != stop)
            })
            || (1..n).any(|i| {
                meta[i * 4] != 0
                    || params[i * 24 + 1..i * 24 + 12].iter().any(|q| *q != 0.)
                    || positions[i * 3] != 0.
                    || positions[i * 3 + 1] != 0.
                    || rotations[i * 9..i * 9 + 9]
                        .iter()
                        .enumerate()
                        .any(|(j, r)| *r != if j % 4 == 0 { 1. } else { 0. })
            })
            || meta[stop * 4 + 1] & 2 == 0)
    {
        return vec![];
    }
    let rows: Vec<_> = (0..n)
        .map(|i| {
            let p = &params[24 * i..];
            let mut a = [0.; 13];
            a[0] = p[12];
            a[1..].copy_from_slice(&p[..12]);
            Surface {
                z: positions[i * 3 + 2],
                params: a,
                plane: meta[4 * i + 1] & 2 != 0,
                limit: p[17],
                gap: p[16],
                index: p[20],
                stop_only: stop_only && i == stop,
            }
        })
        .collect();
    let para = if keys.is_empty() {
        Vec::new()
    } else {
        let Some(values) = spot_jacobian::first_order(&rows, keys, stop) else {
            return vec![];
        };
        values
    };
    let mut stop_params = params[..24 * (stop + 1)].to_vec();
    // Initial guesses and Newton probes can encounter an upstream aperture
    // before they reach their target. Only the final hit uses physical limits.
    let mut trials = rows[..=stop].to_vec();
    for (trial, p) in trials.iter_mut().zip(stop_params.chunks_exact_mut(24)) {
        trial.limit = f64::INFINITY;
        p[17] = f64::INFINITY;
    }
    let mut out = Vec::new();
    for field in fields.chunks_exact(25) {
        let mut offsets = if grid {
            generate_centered_grid_offsets_flat(count, field[24])
        } else {
            generate_annular_offsets_flat(count, field[24], rings)
        };
        if offsets.len() != count * 2 || offsets[0] != 0. || offsets[1] != 0. {
            return vec![];
        }
        // Match the closed stop in generateRayStartPointsForObject. Move
        // mathematical rim targets to the transmitted side by 1e-10 R and
        // aim more tightly than that. Grid points outside it stay outside.
        let radius = field[24];
        let sampled_stop = radius > 0. && radius == rows[stop].limit;
        let inset = radius * 1e-10;
        let tolerance_mm = if sampled_stop {
            1e-10_f64.min(inset / 4.)
        } else {
            AIM_TOLERANCE_MM
        };
        if sampled_stop {
            for uv in offsets.chunks_exact_mut(2) {
                let r = uv[0].hypot(uv[1]);
                if (r - radius).abs() <= 4. * f64::EPSILON * radius {
                    let scale = (radius - inset) / r;
                    uv[0] *= scale;
                    uv[1] *= scale;
                }
            }
        }
        let v = |i: usize| [field[3 * i], field[3 * i + 1], field[3 * i + 2]];
        let mut initial = Vec::with_capacity(count * 3);
        let mut targets = Vec::with_capacity(count * 3);
        for uv in offsets.chunks_exact(2) {
            for j in 0..3 {
                initial.push(v(0)[j] + uv[0] * v(4)[j] + uv[1] * v(5)[j]);
                targets.push(v(3)[j] + uv[0] * v(6)[j] + uv[1] * v(7)[j]);
            }
        }
        let dirs = v(2).repeat(count);
        let solved = solve_ray_origins_to_stop_points_with_meta_batch(
            &initial,
            &dirs,
            &targets,
            count,
            stop,
            wavelength,
            1.,
            meta,
            &stop_params,
            positions,
            inv,
            rotations,
            stop + 1,
            20,
            tolerance_mm,
            1e-3,
            10.,
        );
        let mut origins: Vec<V> = solved.chunks_exact(4).map(|p| [p[0], p[1], p[2]]).collect();
        if solved.len() != count * 4 {
            return vec![];
        }
        polish(&trials, v(2), &mut origins, &targets, &solved, tolerance_mm);
        if !sampled_stop {
            origins[0] = v(0);
        }
        if detector {
            for p in origins {
                if let Some(h) = hit(&rows, p, v(1)) {
                    out.extend([h[0] * 1000., h[1] * 1000.]);
                }
            }
            continue;
        }
        let Some(chief) = hit(&rows, origins[0], v(1)) else {
            return vec![];
        };
        let mut sum = 0.;
        let mut max = 0_f64;
        let mut ok = 0;
        let mut active = Vec::new();
        for (ri, p) in origins.into_iter().enumerate() {
            if let Some(h) = hit(&rows, p, v(1)) {
                let x = h[0] * 1000. - chief[0] * 1000.;
                let y = h[1] * 1000. - chief[1] * 1000.;
                let d = x * x + y * y;
                if !keys.is_empty() {
                    active.push(spot_jacobian::Sample {
                        origin: p,
                        target: [targets[3 * ri], targets[3 * ri + 1]],
                        relative_um: [x, y],
                    });
                }
                sum += d;
                max = max.max(d);
                ok += 1;
            }
        }
        let rms = (sum / ok as f64).sqrt();
        out.extend([ok as f64, rms, 2. * max.sqrt()]);
        if !keys.is_empty() {
            let semi = rows[stop].limit;
            if !(semi > 0. && (field[24] - semi).abs() < 1e-9 * semi) {
                return vec![];
            }
            let Some((gradient, off_target)) =
                spot_jacobian::rms_gradient(&rows, keys, stop, v(1), semi, &active, rms)
            else {
                return vec![];
            };
            out.extend(gradient);
            out.extend_from_slice(&para);
            out.push(off_target as f64);
        }
    }
    out
}
