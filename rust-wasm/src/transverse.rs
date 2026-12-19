//! Scalar transverse ray fan statistics for meridional image-height fields.
//! Use the same packed dispersion and aperture data as the plotted fans.
//! A field that cannot be evaluated in full is retried by the general path.

use super::{
    astigmatism::solve_image_height_fans_with_meta, fan_aperture::bound, parallel,
    trace_single_ray_hit_point_with_meta_core_impl, OpdTraceCheckpoints,
};
use wasm_bindgen::prelude::*;

// Both axes include the chief. With different upper and lower extents the
// uniform grid can miss it, so its zero contributes to the count separately.
fn moments(
    lo: f64,
    hi: f64,
    count: usize,
    stop_radius: f64,
    hit: impl Fn(f64) -> Option<(f64, f64)>,
) -> Option<(f64, usize)> {
    if !(lo < 0. && hi > 0.) {
        return None;
    }
    let mut total = 0.;
    let mut n = 0;
    let mut chief = false;
    for i in 0..count {
        let t = i as f64 / (count - 1) as f64;
        let offset = lo + t * (hi - lo);
        if offset.abs() <= 1e-12 {
            continue;
        }
        let (stop, difference) = hit(offset)?;
        if !stop.is_finite() || !difference.is_finite() {
            return None;
        }
        chief |= stop.abs() < 1e-9 * stop_radius;
        total += difference * difference;
        n += 1;
    }
    Some((total, n + usize::from(!chief)))
}

// For every field return (meridional sum of squares in mm², count,
// sagittal sum of squares in mm², count). Combine the sums, not the RMS.
#[wasm_bindgen]
pub fn transverse_rms_fans_with_meta(
    heights: &[f64],
    stop: usize,
    launch_z: f64,
    radius: f64,
    ray_count: usize,
    edge_steps: usize,
    row_meta: &[i32],
    row_params: &[f64],
    row_origins: &[f64],
    row_inv_rots: &[f64],
    row_rots: &[f64],
    row_count: usize,
) -> Vec<f64> {
    if !(3..=64).contains(&row_count)
        || !(1..row_count - 1).contains(&stop)
        || !(3..=1025).contains(&ray_count)
        || !matches!(edge_steps, 12 | 32)
        || !(1..=201).contains(&heights.len())
        || !radius.is_finite()
        || radius <= 0.
        || row_meta.len() != 4 * row_count
        || row_params.len() != 24 * row_count
        || row_meta
            .chunks_exact(4)
            .enumerate()
            .any(|(i, m)| m[0] != i32::from(i == 0) || m[1] & !(2 | 8 | 32) != 0)
        || row_meta[(row_count - 1) * 4 + 1] & 10 != 10
    {
        return vec![];
    }
    let stop_radius = row_params[stop * 24 + 12];
    if !stop_radius.is_finite() || stop_radius <= 0. {
        return vec![];
    }
    let chiefs = solve_image_height_fans_with_meta(
        heights,
        stop,
        launch_z,
        row_meta,
        row_params,
        row_origins,
        row_inv_rots,
        row_rots,
        row_count,
    );
    if chiefs.len() != 3 * heights.len() {
        return vec![];
    }
    let count = ray_count | 1;
    let mut result = vec![f64::NAN; 4 * heights.len()];
    parallel::records(&mut result, 4, 4, |i, dst| {
        let start = chiefs[3 * i];
        let slope = chiefs[3 * i + 1];
        if !start.is_finite() || !slope.is_finite() {
            return;
        }
        let dz = 1. / (1. + slope * slope).sqrt();
        let dy = slope * dz;
        let trace = |x: f64, y: f64, points: Option<&mut OpdTraceCheckpoints>| {
            trace_single_ray_hit_point_with_meta_core_impl(
                &[x, start + dz * y, launch_z - dy * y, 0., dy, dz],
                row_count - 1,
                1.,
                row_meta,
                row_params,
                row_origins,
                row_inv_rots,
                row_rots,
                row_count,
                points,
            )
        };
        let mut center = OpdTraceCheckpoints::new(None, Some(stop), None);
        let chief = trace(0., 0., Some(&mut center));
        let Some(reference) = center.stop_state else {
            return;
        };
        if chief[0] != 1.
            || (chief[3] - heights[i]).abs() > 1e-9
            || reference[2].hypot(reference[3]) > 1e-9
        {
            return;
        }
        // The entrance plane is perpendicular to the chief. Follow physical
        // clipping in each direction, including vignetting at other elements.
        // Match the plotted fan for readings. Resolve the pupil edge
        // below a typical finite-difference step for derivatives only.
        let limit = |u, v| bound(radius, edge_steps, false, |s| trace(s * u, s * v, None)[0] == 1.);
        let axis = |u: f64, v: f64, coord: usize| {
            let hi = limit(u, v);
            let lo = -limit(-u, -v);
            moments(lo, hi, count, stop_radius, |t| {
                let mut leg = OpdTraceCheckpoints::new(None, Some(stop), None);
                let h = trace(u * t, v * t, Some(&mut leg));
                if h[0] != 1. {
                    return None;
                }
                let aperture = leg.stop_state?;
                Some((aperture[coord] - reference[coord], h[coord] - chief[coord]))
            })
        };
        if let (Some((m, nm)), Some((s, ns))) = (axis(0., 1., 3), axis(1., 0., 2)) {
            dst.copy_from_slice(&[m, nm as f64, s, ns as f64]);
        }
    });
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn include_zero_once_even_for_an_asymmetric_fan() {
        let ideal = |x| Some((x, x));
        assert_eq!(moments(-1., 1., 5, 1., ideal), Some((2.5, 5)));
        assert_eq!(moments(-2., 1., 3, 2., ideal), Some((5.25, 4)));
        assert_eq!(moments(-2., 1., 3, 2., |_| None), None);
        assert_eq!(moments(0., 1., 3, 2., ideal), None);
    }

    #[test]
    fn meridional_and_sagittal_moments_on_a_screen() {
        let meta = [1, 2, 0, 0, 0, 2, 0, 0, 0, 10, 0, 0];
        let mut params = [0.; 72];
        for row in params.chunks_exact_mut(24) {
            row[0] = f64::INFINITY;
            row[12] = 2.;
            row[17] = 2.;
            row[20] = 1.;
        }
        params[48 + 17] = f64::INFINITY;
        let mut o = [0., 0., 0., 0., 0., 0., 0., 0., 20.];
        let r = [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(3);
        let run = |n, origins: &[f64]| {
            transverse_rms_fans_with_meta(
                &[0., 3., -3., f64::NAN],
                1,
                -5.,
                1.,
                n,
                12,
                &meta,
                &params,
                origins,
                &r,
                &r,
                3,
            )
        };
        // An even request rounds up to five. The inclined meridional
        // fan footprint grows by 1/cos(theta), tan(theta) = 3/20.
        let v = run(4, &o);
        assert_eq!(v.len(), 16);
        assert_eq!(&v[..4], &[2.5, 5., 2.5, 5.]);
        for axis in v[4..12].chunks_exact(4) {
            assert!((axis[0] - 2.5 * (1. + 0.15_f64.powi(2))).abs() < 1e-9);
            assert_eq!(&axis[1..], &[5., 2.5, 5.]);
        }
        assert!(v[12..].iter().all(|x| x.is_nan()));
        assert!(run(usize::MAX, &o).is_empty());
        o[3] = 1.;
        assert!(run(5, &o).is_empty());
    }
}
