//! Image-side ray fan reductions in mm, with packed [x,y,z,dx,dy,dz] hits.
use wasm_bindgen::prelude::*;

// In image space each ray's separation from the chief is a + b*z. Minimising
// the mean squared separation is a one-variable linear least squares fit.
// The chief is a fixed reference, not another observation or a centroid.
#[derive(Default)]
pub(crate) struct Focus {
    ab: f64,
    bb: f64,
    count: usize,
}

impl Focus {
    pub(crate) fn add(&mut self, a: f64, b: f64) {
        self.ab += a * b;
        self.bb += b * b;
        self.count += 1;
    }
    pub(crate) fn position(&self, reference: f64, minimum: usize) -> f64 {
        let dz = -self.ab / self.bb;
        let position = reference + dz;
        if self.count >= minimum && self.bb > 1e-20 && position.is_finite() {
            position
        } else {
            f64::NAN
        }
    }
}

/// The first hit is the chief ray. The minimum of the squared RMS is
/// also the minimum of the RMS. A flat fan has no unique finite focus.
#[wasm_bindgen]
pub fn fan_best_focus(hits: &[f64], reference: f64, meridional: bool) -> f64 {
    if hits.len() < 24 || hits.len() % 6 != 0 || !reference.is_finite() {
        return f64::NAN;
    }
    let axis = usize::from(meridional);
    let line = |hit: &[f64]| {
        if !hit[5].is_finite() || hit[5].abs() < 1e-12 {
            return None;
        }
        let slope = hit[axis + 3] / hit[5];
        let intercept = hit[axis] + (reference - hit[2]) * slope;
        (intercept.is_finite() && slope.is_finite()).then_some((intercept, slope))
    };
    let Some((center, tilt)) = line(hits) else {
        return f64::NAN;
    };
    let mut focus = Focus::default();
    for (y, slope) in hits[6..].chunks_exact(6).filter_map(line) {
        focus.add(y - center, slope - tilt);
    }
    focus.position(reference, 3)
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
    fn distant_focus_is_not_clipped_and_parallel_fan_has_no_minimum() {
        let mut hits = vec![];
        for (s, z) in [(0., 3.), (0.1, 4.), (-0.2, 6.), (0.3, 7.)] {
            let x = 2. + (z - 56.) * (s + 0.4);
            hits.extend_from_slice(&[x, 0., z, 2. * (s + 0.4), 0.2, 2.]);
        }
        assert!((fan_best_focus(&hits, 3., false) - 56.).abs() < 1e-10);
        assert!(fan_best_focus(&hits, 3., true).is_nan());
    }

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
