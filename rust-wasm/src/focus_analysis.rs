//! Image-side ray fan reductions in mm, with packed [x,y,z,dx,dy,dz] hits.
use wasm_bindgen::prelude::*;

fn project(hit: &[f64], z: f64, axis: usize) -> Option<f64> {
    if !hit[5].is_finite() || hit[5].abs() < 1e-12 {
        return None;
    }
    let t = (z - hit[2]) / hit[5];
    let x = hit[0] + t * hit[3];
    let y = hit[1] + t * hit[4];
    (x.is_finite() && y.is_finite()).then_some(if axis == 1 { y } else { x })
}

/// Keep the same search windows, tie breaking and stopping criteria as the
/// original meridional/sagittal analysis. First entry is the chief ray.
#[wasm_bindgen]
pub fn fan_best_focus(hits: &[f64], reference: f64, meridional: bool) -> f64 {
    if hits.len() < 24 || hits.len() % 6 != 0 || !reference.is_finite() {
        return f64::NAN;
    }
    let axis = usize::from(meridional);
    let rms = |z: f64| {
        let Some(chief) = project(&hits[..6], z, axis) else {
            return f64::NAN;
        };
        let (mut sum, mut count) = (0., 0);
        for hit in hits[6..].chunks_exact(6) {
            if let Some(pos) = project(hit, z, axis) {
                let diff = pos - chief;
                if diff.is_finite() {
                    sum += diff * diff;
                    count += 1;
                }
            }
        }
        (sum / count as f64).sqrt()
    };
    let mut bracket = None;
    for span in [1., 2., 5., 10.] {
        let (lo, hi) = (reference - span, reference + span);
        let mut samples = Vec::with_capacity(201);
        let (mut best, mut best_index, mut best_step) = (f64::INFINITY, 0usize, 0usize);
        for step in 0..=200 {
            let z = lo + (hi - lo) * step as f64 / 200.;
            let f = rms(z);
            if !f.is_finite() {
                continue;
            }
            if f < best {
                best = f;
                best_step = step;
                best_index = samples.len();
            }
            samples.push(z);
        }
        if samples.len() < 3 {
            continue;
        }
        bracket = Some((
            samples[best_index.saturating_sub(2)],
            samples[(best_index + 2).min(samples.len() - 1)],
        ));
        if best_step > 2 && best_step < 198 {
            break;
        }
    }
    let Some((mut a, mut b)) = bracket else {
        return f64::NAN;
    };
    let phi = 2. - (1. + 5f64.sqrt()) * 0.5;
    let (mut x1, mut x2) = (a + phi * (b - a), b - phi * (b - a));
    let (mut f1, mut f2) = (rms(x1), rms(x2));
    if !f1.is_finite() || !f2.is_finite() {
        return f64::NAN;
    }
    for _ in 0..30 {
        if b - a <= 1e-3 {
            break;
        }
        if f1 < f2 {
            b = x2;
            x2 = x1;
            f2 = f1;
            x1 = a + phi * (b - a);
            f1 = rms(x1);
        } else {
            a = x1;
            x1 = x2;
            f1 = f2;
            x2 = b - phi * (b - a);
            f2 = rms(x2);
        }
    }
    let mut z = (a + b) * 0.5;
    let mut f = rms(z);
    for _ in 0..3 {
        let h = ((b - a) * 0.25).clamp(1e-4, 1e-2);
        let (zp, zm) = ((z + h).min(b), (z - h).max(a));
        let h = (zp - zm) * 0.5;
        if h.abs() < 1e-10 {
            break;
        }
        let (fp, fm) = (rms(zp), rms(zm));
        let d1 = (fp - fm) / (2. * h);
        let d2 = (fp - 2. * f + fm) / (h * h);
        if !d1.is_finite() || !d2.is_finite() || d2.abs() < 1e-10 {
            break;
        }
        let next = (z - d1 / d2).clamp(a, b);
        let next_f = rms(next);
        let step = (next - z).abs();
        if !next_f.is_finite() || (next_f > f && step > 1e-6) {
            break;
        }
        z = next;
        f = next_f;
        if step < 1e-6 {
            break;
        }
    }
    z
}

/// X and Y centroid, centroid-referenced spot RMS and largest radius.
#[wasm_bindgen]
pub fn spot_statistics(xy: &[f64]) -> Vec<f64> {
    if xy.len() % 2 != 0 || xy.is_empty() || xy.iter().any(|v| !v.is_finite()) {
        return vec![];
    }
    let n = (xy.len() / 2) as f64;
    let x = xy.chunks_exact(2).map(|p| p[0]).sum::<f64>() / n;
    let y = xy.chunks_exact(2).map(|p| p[1]).sum::<f64>() / n;
    let mut sum = 0.;
    let mut max: f64 = 0.;
    for p in xy.chunks_exact(2) {
        let dx = p[0] - x;
        let dy = p[1] - y;
        let r2 = dx * dx + dy * dy;
        sum += r2;
        max = max.max(r2);
    }
    vec![x, y, (sum / n).sqrt(), max.sqrt()]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rays_intersect_in_two_focal_planes() {
        let hits = [
            0., 0., 1., 0., 0., 1., -1., -1., 1., 0.5, 0.25, 1., 1., 1., 1., -0.5, -0.25, 1., 2.,
            2., 1., -1., -0.5, 1.,
        ];
        assert!((fan_best_focus(&hits, 1., false) - 3.).abs() < 0.001);
        assert!((fan_best_focus(&hits, 1., true) - 5.).abs() < 0.001);
        assert!(fan_best_focus(&[0.; 24], 1., true).is_nan());
        assert_eq!(spot_statistics(&[1., -1., 7., 7.]), vec![4., 3., 5., 5.]);
    }
}
