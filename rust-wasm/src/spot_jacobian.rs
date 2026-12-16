//! Forward-mode differentiation of a centered spherical train in air.
//! The trace derivative follows the current set of transmitted rays. We
//! differentiate the implicit stop and fixed-image-height equations, not
//! Newton's iterations. Trial points are always evaluated by the full tracer.
use super::{Surface, V};
use crate::surface_v1::forward::Dual;

// Four independent launch coordinates, plus 16 simultaneous lens tangents.
// Larger prescriptions are evaluated in blocks without changing the ray set.
const BLOCK: usize = 16;
const N: usize = BLOCK + 4;

type Jet = Dual<N>;

struct Plane {
    z: Jet,
    curvature: Jet,
    ratio: f64,
}

fn planes(rows: &[Surface], keys: &[i32]) -> Option<Vec<Plane>> {
    let mut medium = 1.;
    let mut z = Jet::constant(rows[1].z);
    let mut out = Vec::with_capacity(rows.len() - 1);
    for (i, row) in rows.iter().enumerate().skip(1) {
        z.x = row.z;
        let mut c = Jet::constant(if row.plane { 0. } else { 1. / row.params[1] });
        let mut gap = Jet::constant(row.gap);
        for (k, key) in keys.iter().enumerate() {
            if *key / 3 == i as i32 {
                match *key % 3 {
                    0 if !row.plane => c.d[k + 4] = -c.x * c.x,
                    1 => gap.d[k + 4] = 1.,
                    2 => (),
                    _ => return None,
                }
            }
        }
        let next = if row.stop_only { medium } else { row.index };
        if !(c.x.is_finite() && z.x.is_finite() && next.is_finite() && next > 0.) {
            return None;
        }
        out.push(Plane {
            z,
            curvature: c,
            ratio: medium / next,
        });
        z = z + gap;
        medium = next;
    }
    Some(out)
}

type XY = [Jet; 2];

fn trace(planes: &[Plane], stop: usize, p: V, d: V) -> Option<(XY, XY)> {
    let one = Jet::constant(1.);
    let zero = Jet::constant(0.);
    if d[2] <= 1e-8 {
        return None;
    }
    let mut x = Jet::seed(p[0] - p[2] * d[0] / d[2], 0);
    let mut y = Jet::seed(p[1] - p[2] * d[1] / d[2], 1);
    let mut z = zero;
    let sx = Jet::seed(d[0] / d[2], 2);
    let sy = Jet::seed(d[1] / d[2], 3);
    let mut n = one / (one + sx * sx + sy * sy).sqrt();
    let mut l = sx * n;
    let mut m = sy * n;
    let mut aperture = [zero, zero];
    for (i, s) in planes.iter().enumerate() {
        // Stable, rationalised solution for the root on the vertex side of
        // the sphere. The expression also covers a plane at zero curvature.
        let c = s.curvature;
        let dz = z - s.z;
        let b = n - c * (l * x + m * y + n * dz);
        let a = c * (x * x + y * y + dz * dz) - (dz + dz);
        let disc = b * b - a * c;
        if disc.x <= 1e-12 || b.x <= 0. {
            return None;
        }
        let t = a / (b + disc.sqrt());
        x = x + t * l;
        y = y + t * m;
        z = z + t * n;
        if i + 1 == stop {
            aperture = [x, y];
        }
        if i + 1 == planes.len() || s.ratio == 1. {
            continue;
        }
        let nx = -(x * c);
        let ny = -(y * c);
        let nz = one - c * (z - s.z);
        let cos = nx * l + ny * m + nz * n;
        let eta = Jet::constant(s.ratio);
        let transmitted = one - eta * eta * (one - cos * cos);
        if transmitted.x <= 1e-12 || cos.x <= 0. {
            return None;
        }
        let delta = transmitted.sqrt() - eta * cos;
        l = eta * l + delta * nx;
        m = eta * m + delta * ny;
        n = eta * n + delta * nz;
    }
    Some((aperture, [x, y]))
}

fn inverse(a: f64, b: f64, c: f64, d: f64) -> Option<[f64; 4]> {
    let det = a * d - b * c;
    if !det.is_finite()
        || det.abs() <= 1e-11 * (a.abs() + b.abs() + c.abs() + d.abs()).max(1.).powi(2)
    {
        return None;
    }
    Some([d / det, -b / det, -c / det, a / det])
}

// Eliminate launch x and y using both coordinates of the stop hit.
fn through_stop(
    planes: &[Plane],
    stop: usize,
    p: V,
    d: V,
    target: [f64; 2],
    semi_column: Option<usize>,
    semi: f64,
) -> Option<(XY, f64)> {
    let ([u, v], mut image) = trace(planes, stop, p, d)?;
    let inv = inverse(u.d[0], u.d[1], v.d[0], v.d[1])?;
    for k in 2..N {
        let scale = if Some(k) == semi_column {
            1. / semi
        } else {
            0.
        };
        let ex = target[0] * scale - u.d[k];
        let ey = target[1] * scale - v.d[k];
        let dx = inv[0] * ex + inv[1] * ey;
        let dy = inv[2] * ex + inv[3] * ey;
        for q in &mut image {
            q.d[k] += q.d[0] * dx + q.d[1] * dy;
        }
    }
    Some((image, (u.x - target[0]).hypot(v.x - target[1])))
}

// First-order axial marginal ray at infinity in air. Carry the derivative
// of the entrance pupil through the stop, including a variable aperture.
pub(super) fn first_order(rows: &[Surface], keys: &[i32], stop: usize) -> Option<Vec<f64>> {
    let stride = keys.len() + 1;
    let mut out = vec![0.; 3 * stride];
    for (group, block) in keys.chunks(BLOCK).enumerate() {
        let mut h = Jet::constant(1.);
        let mut power = Jet::constant(0.);
        let mut medium = 1.;
        let mut pupil = Jet::constant(0.);
        for (i, s) in planes(rows, block)?.iter().enumerate().take(rows.len() - 2) {
            let j = i + 1;
            let mut t = Jet::constant(rows[j].gap);
            let mut semi = Jet::constant(rows[j].limit);
            for (k, key) in block.iter().enumerate() {
                if *key == j as i32 * 3 + 1 {
                    t.d[4 + k] = 1.;
                }
                if *key == j as i32 * 3 + 2 {
                    semi.d[4 + k] = 1.;
                }
            }
            if j == stop {
                let sign = if h.x < 0. { -2. } else { 2. };
                pupil = Jet::constant(sign) * semi / h;
            }
            let next = if rows[j].stop_only {
                medium
            } else {
                rows[j].index
            };
            power = power + Jet::constant(next - medium) * s.curvature * h;
            if t.x < 0. {
                return None;
            }
            h = h - t * power / Jet::constant(next);
            medium = next;
        }
        if !(power.x > 1e-10 && pupil.x > 1e-12) {
            return None;
        }
        let efl = Jet::constant(1.) / power;
        for (i, v) in [efl, pupil, efl / pupil].into_iter().enumerate() {
            out[i * stride] = v.x;
            let offset = i * stride + group * BLOCK + 1;
            out[offset..offset + block.len()].copy_from_slice(&v.d[4..4 + block.len()]);
        }
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}

pub(super) struct Sample {
    pub origin: V,
    pub target: [f64; 2],
    pub relative_um: [f64; 2],
}

pub(super) fn rms_gradient(
    rows: &[Surface],
    keys: &[i32],
    stop: usize,
    d: V,
    semi: f64,
    samples: &[Sample],
    rms: f64,
) -> Option<(Vec<f64>, usize)> {
    if !(rms > 1e-9 && semi > 0.) || samples.len() < 2 {
        return None;
    }
    // The existing renderer retains its best available launch even when a
    // stop target is inaccessible. Such a ray does not satisfy the equation
    // differentiated by through_stop. Return a count so the caller can use
    // bounded finite differences for this field only, without changing RMS.
    let mut off_target = 0;
    let mut gradient = Vec::with_capacity(keys.len());
    for (group, block) in keys.chunks(BLOCK).enumerate() {
        let surfaces = planes(rows, block)?;
        let pupil = block
            .iter()
            .position(|k| *k == 3 * stop as i32 + 2)
            .map(|i| i + 4);
        let ([x, y], chief_error) =
            through_stop(&surfaces, stop, samples[0].origin, d, [0., 0.], pupil, semi)?;
        if group == 0 && chief_error > super::AIM_TOLERANCE_MM {
            off_target += 1;
        }
        // Hold the chief image height constant as the design changes.
        let inv = inverse(x.d[2], x.d[3], y.d[2], y.d[3])?;
        let mut angle = [[0.; 2]; BLOCK];
        for (i, a) in angle.iter_mut().enumerate().take(block.len()) {
            let k = i + 4;
            *a = [
                -inv[0] * x.d[k] - inv[1] * y.d[k],
                -inv[2] * x.d[k] - inv[3] * y.d[k],
            ];
        }
        let mut g = [0.; BLOCK];
        for ray in samples.iter().skip(1) {
            let (image, error) =
                through_stop(&surfaces, stop, ray.origin, d, ray.target, pupil, semi)?;
            if group == 0 && error > super::AIM_TOLERANCE_MM {
                off_target += 1;
            }
            for (coord, q) in image.iter().enumerate() {
                for i in 0..block.len() {
                    let deriv = q.d[4 + i] + q.d[2] * angle[i][0] + q.d[3] * angle[i][1];
                    g[i] += ray.relative_um[coord] * deriv;
                }
            }
        }
        let scale = 1000. / (rms * samples.len() as f64);
        gradient.extend(g[..block.len()].iter().map(|v| v * scale));
    }
    gradient
        .iter()
        .all(|v| v.is_finite())
        .then_some((gradient, off_target))
}

#[cfg(test)]
mod tests {
    use super::*;
    const KEYS: [i32; 14] = [4, 3, 7, 6, 10, 9, 13, 12, 16, 17, 19, 18, 22, 21];

    fn cooke(n: [f64; 2]) -> Vec<Surface> {
        // Cooke Triplet Start, the interior point selected within the box
        // constraints. Use these exact d, F, C indices in both calculations.
        let mut z = 0.;
        [0., 26., -74., -33.5, 29., 0., 72.5, -25., 0.]
            .into_iter()
            .enumerate()
            .map(|(i, r)| {
                let mut params = [0.; 13];
                params[1] = r;
                let s = Surface {
                    z,
                    params,
                    plane: r == 0.,
                    limit: if i == 5 { 4.534241601217275 } else { 12. },
                    gap: [0., 4.9, 3.5, 2.5, 1.8, 1.8, 4.7, 43.5, 0.][i],
                    index: match i {
                        1 | 6 => n[0],
                        3 => n[1],
                        _ => 1.,
                    },
                    stop_only: i == 5,
                };
                z += s.gap;
                s
            })
            .collect()
    }

    // Independent central differences re-solve both the chief and every stop
    // target. Never consult a Jet derivative in this reference calculation.
    fn solve(mut x: f64, f: impl Fn(f64) -> f64) -> f64 {
        for _ in 0..12 {
            let residual = f(x);
            if residual.abs() < 1e-12 {
                return x;
            }
            let step = 1e-6;
            x -= 2. * step * residual / (f(x + step) - f(x - step));
        }
        assert!(f(x).abs() < 1e-9);
        x
    }

    fn reference(rows: &[Surface], height: f64) -> (V, Vec<Sample>, f64) {
        let p = planes(rows, &[]).unwrap();
        let hit = |slope, y| trace(&p, 5, [0., y, 0.], [0., slope, 1.]).unwrap();
        let aim = |slope: f64, offset: f64| {
            solve(offset - 13. * slope, |v| hit(slope, v).0[1].x - offset)
        };
        let slope = solve(height / 55., |s| hit(s, aim(s, 0.)).1[1].x - height);
        let mut samples = Vec::new();
        let mut sum = 0.;
        for f in [0., 0.2, -0.2, 0.4, -0.4, 0.6, -0.6] {
            let target = rows[5].limit * f;
            let y = aim(slope, target);
            let relative = (hit(slope, y).1[1].x - height) * 1000.;
            sum += relative * relative;
            samples.push(Sample {
                origin: [0., y, 0.],
                target: [0., target],
                relative_um: [0., relative],
            });
        }
        ([0., slope, 1.], samples, (sum / 7.).sqrt())
    }

    fn vary(rows: &mut [Surface], k: i32, step: f64) {
        let i = (k / 3) as usize;
        match k % 3 {
            0 => rows[i].params[1] += step,
            1 => {
                rows[i].gap += step;
                for row in rows.iter_mut().skip(i + 1) {
                    row.z += step;
                }
            }
            _ => rows[i].limit += step,
        }
    }

    #[test]
    fn image_height_spot_vs_reaimed_central_differences() {
        let mut largest = 0_f64;
        let mut comparisons = 0;
        for n in [
            [1.5223762897312285, 1.6320778636348956],
            [1.5168000345005885, 1.6200531373031555],
            [1.5143223472613747, 1.6150579013103492],
        ] {
            let mut rows = cooke(n);
            for height in [
                0.,
                3.090428571,
                6.180857143,
                9.271285714,
                12.361714286,
                15.452142857,
                18.542571429,
                21.633,
            ] {
                let (dir, samples, rms) = reference(&rows, height);
                let (gradient, off_target) =
                    rms_gradient(&rows, &KEYS, 5, dir, rows[5].limit, &samples, rms).unwrap();
                assert_eq!(off_target, 0);
                let para = first_order(&rows, &KEYS, 5).unwrap();
                for (i, key) in KEYS.iter().enumerate() {
                    let mut sample = |s| {
                        vary(&mut rows, *key, s);
                        let value = reference(&rows, height).2;
                        let f = first_order(&rows, &KEYS, 5).unwrap();
                        vary(&mut rows, *key, -s);
                        [value, f[0], f[15], f[30]]
                    };
                    let h = 1e-5;
                    let a = sample(h);
                    let b = sample(-h);
                    for (j, ad) in [gradient[i], para[i + 1], para[i + 16], para[i + 31]]
                        .into_iter()
                        .enumerate()
                    {
                        let fd = (a[j] - b[j]) / (2. * h);
                        let error = (ad - fd).abs();
                        assert!(
                            error < 2e-5 + 1e-6 * fd.abs(),
                            "field {height} key {key} metric {j}, AD {ad}, FD {fd}"
                        );
                        if j == 0 {
                            largest = largest.max(error);
                        }
                        comparisons += 1;
                    }
                }
            }
        }
        println!("{comparisons} comparisons; maximum spot derivative error {largest:e} um/mm");
    }

    #[test]
    fn weighted_cooke_uses_independent_chief_and_forward_lens_columns() {
        use crate::surface_v1::{
            pupil::Rule,
            weighted::{reduce, Hit, Reference},
        };
        let rule = Rule::parse(
            &serde_json::json!({"version":1,"kind":"gaussDisk","rings":3,"innerRatio":0.15}),
        )
        .unwrap();
        let mut rows = cooke([1.5168, 1.6200]);
        let run = |rows: &[Surface], keys: &[i32], mode| {
            let lens = planes(rows, keys).unwrap();
            let ray = |x, y| trace(&lens, 5, [x, y, 0.], [0., 0.03, 1.]).unwrap().1;
            let chief = ray(0., 0.);
            let points = rule
                .samples(Jet::constant(0.15), Jet::constant(0.0))
                .unwrap()
                .map(|p| Hit {
                    id: p.id,
                    xy: Some(ray(3. * p.uv[0].x, 3. * p.uv[1].x)),
                    input: Jet::constant(p.weight),
                    transmission: Jet::constant(1.),
                })
                .collect::<Vec<_>>();
            assert_eq!(points.len(), 48);
            let c = reduce(&points, Reference::Centroid, None).unwrap().rms;
            let m = reduce(&points, mode, Some(chief)).unwrap();
            if mode == Reference::Centroid {
                assert_eq!(c.x, m.rms.x);
            }
            m.rms
        };
        let keys = [3, 4, 6, 7, 9, 10, 12, 13, 16, 18, 19, 21, 22];
        for mode in [Reference::Centroid, Reference::Chief] {
            let rms = run(&rows, &keys, mode);
            for (i, &key) in keys.iter().enumerate() {
                let mut good = 0;
                for h in [1e-3, 1e-4, 1e-5, 1e-6] {
                    vary(&mut rows, key, h);
                    let p = run(&rows, &[], mode).x;
                    vary(&mut rows, key, -2. * h);
                    let m = run(&rows, &[], mode).x;
                    vary(&mut rows, key, h);
                    let fd = (p - m) / (2. * h);
                    let ad = rms.d[4 + i];
                    if (ad - fd).abs() <= 1e-8 + 1e-5 * ad.abs().max(fd.abs()) {
                        good += 1
                    }
                }
                assert!(good >= 2, "{key} {mode:?} {good}");
            }
            println!(
                "Weighted Cooke {mode:?} 48 samples, RMS {} um, {} columns",
                rms.x,
                keys.len()
            );
        }
    }

    #[test]
    fn inaccessible_target_invalidates_the_field_derivative() {
        let rows = cooke([1.5168, 1.6200]);
        let (dir, mut samples, rms) = reference(&rows, 21.633);
        samples[3].target[0] += 0.003;
        let (_, missed) = rms_gradient(&rows, &KEYS, 5, dir, rows[5].limit, &samples, rms).unwrap();
        assert_eq!(missed, 1);
    }

    #[test]
    fn unsupported_gradient_is_not_a_zero_gradient() {
        let rows = cooke([1.5168, 1.6200]);
        assert!(planes(&rows, &[15]).is_none());
        assert!(rms_gradient(&rows, &KEYS, 5, [0., 0., 1.], rows[5].limit, &[], 0.).is_none());
        assert!(inverse(1., 1., 1., 1.).is_none());
    }
}
