//! Clear-aperture search for a centred train and parallel incident pencils.
//! The caller provides exactly the same azimuths as for the full path tracer.
//! Keep the bisections and per-surface maxima inside the CPU kernel.

use super::{parallel, trace_single_ray_hit_point_with_meta_core_impl, TraceRecorder};
use wasm_bindgen::prelude::*;

struct Footprint([f64; 64]);

impl TraceRecorder for Footprint {
    #[inline]
    fn capture(&mut self, i: usize, state: [f64; 8]) {
        // Match the scaled hypot used for a radius in the vertex frame.
        let x = state[2].abs();
        let y = state[3].abs();
        let a = x.max(y);
        self.0[i] = if a == 0. {
            0.
        } else {
            let t = x.min(y) / a;
            a * (1. + t * t).sqrt()
        };
    }
}

// The first pair contains rays traced and transmitted. Pairs for each
// intermediate surface contain maximum height and first winning sample.
// A later failed surface invalidates all preceding hits on the same ray.
#[wasm_bindgen]
pub fn scan_aperture_spokes_with_meta(
    spokes: &[f64],
    stop: usize,
    radius: f64,
    row_meta: &[i32],
    row_params: &[f64],
    row_origins: &[f64],
    row_inv_rots: &[f64],
    row_rots: &[f64],
    row_count: usize,
) -> Vec<f64> {
    if !(3..=64).contains(&row_count)
        || !(1..row_count - 1).contains(&stop)
        || !(8..=4096 * 8).contains(&spokes.len())
        || spokes.len() % 8 != 0
        || !radius.is_finite()
        || radius <= 0.
        || spokes.iter().any(|x| !x.is_finite())
        || spokes
            .chunks_exact(8)
            .any(|r| r[5] <= 0. || (r[6].hypot(r[7]) - 1.).abs() > 1e-12)
        || row_meta.len() != 4 * row_count
        || row_params.len() != 24 * row_count
        || row_origins.len() != 3 * row_count
        || row_inv_rots.len() != 9 * row_count
        || row_rots.len() != 9 * row_count
        || row_origins
            .chunks_exact(3)
            .any(|o| o[0] != 0. || o[1] != 0.)
        || row_rots
            .chunks_exact(9)
            .any(|m| m != [1., 0., 0., 0., 1., 0., 0., 0., 1.])
        || row_inv_rots != row_rots
        || row_meta
            .chunks_exact(4)
            .enumerate()
            .any(|(i, m)| m[0] != i32::from(i == 0) || m[1] & !(2 | 8 | 32) != 0)
    {
        return vec![];
    }
    let image = row_count - 1;
    let stride = 2 * image;
    let mut output = vec![0.; stride * (spokes.len() / 8)];
    parallel::records(&mut output, stride, 16, |i, dst| {
        let p = &spokes[i * 8..][..8];
        let mut path = Footprint([f64::NAN; 64]);
        let mut sample = |offset: f64, order: usize| {
            let ray = [
                p[0] + offset * p[6],
                p[1] + offset * p[7],
                p[2],
                p[3],
                p[4],
                p[5],
            ];
            dst[0] += 1.;
            let result = trace_single_ray_hit_point_with_meta_core_impl(
                &ray,
                image,
                1.,
                row_meta,
                row_params,
                row_origins,
                row_inv_rots,
                row_rots,
                row_count,
                Some(&mut path),
            );
            if result[0] != 1. {
                return false;
            }
            dst[1] += 1.;
            for j in 1..image {
                let h = path.0[j];
                if !h.is_finite() || (j == stop && h > radius + 1e-7) {
                    dst[0] = f64::NAN;
                } else if h > dst[2 * j] {
                    dst[2 * j] = h;
                    dst[2 * j + 1] = order as f64;
                }
            }
            true
        };
        let mut lo = 0.;
        let mut hi = 2. * radius;
        let mut bounded = false;
        for grow in 0..16 {
            if !sample(hi, grow) {
                bounded = true;
                break;
            }
            lo = hi;
            hi *= 2.;
        }
        if !bounded {
            dst[0] = f64::NAN;
            return;
        }
        for k in 0..24 {
            let mid = 0.5 * (lo + hi);
            if sample(mid, 16 + k) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        for (k, f) in [0.25, 0.5, 0.75].into_iter().enumerate() {
            sample(f * lo, 40 + k);
        }
    });
    if output.iter().all(|v| v.is_finite()) {
        output
    } else {
        vec![]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clip_before_keeping_a_peak_and_preserve_the_inner_checks() {
        let mut params = [0.; 96];
        for (i, row) in params.chunks_exact_mut(24).enumerate() {
            row[0] = f64::INFINITY;
            row[12] = if i == 2 { 2. } else { f64::INFINITY };
            row[17] = row[12];
            row[20] = 1.;
        }
        let meta = [1, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 10, 0, 0];
        let mut origins = [0., 0., 0., 0., 0., 1., 0., 0., 2., 0., 0., 3.];
        let r = [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(4);
        let launch = [0., 0., -1., 0., 0., 1., 1., 0.];
        let run = |p: &[f64], o: &[f64]| {
            scan_aperture_spokes_with_meta(p, 2, 2., &meta, &params, o, &r, &r, 4)
        };
        let result = run(&launch.repeat(25), &origins);
        assert_eq!(result.len(), 25 * 6);
        for rec in result.chunks_exact(6) {
            assert_eq!(rec, &[28., 4., 2., 16., 2., 16.]);
        }
        assert!(run(&launch[..7], &origins).is_empty());
        origins[3] = 0.2;
        assert!(run(&launch, &origins).is_empty());
    }
}
