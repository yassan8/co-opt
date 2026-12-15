//! Field curvature of an aimed, monochromatic set of parallel fans.
//! All image coordinates and focus shifts are in mm. Keep the same selected
//! pupil samples as the full-path calculation, but only retain the last leg.
use super::{
    fan_aperture::bound, normalize3, parallel, trace_single_ray_hit_point_with_meta_core_impl,
    OpdTraceCheckpoints,
};
use wasm_bindgen::prelude::*;

// In image space each ray's separation from the chief is a + b*z. Minimising
// the mean squared separation is a one-variable linear least squares fit.
// The chief is a fixed reference, not another observation or a centroid.
#[derive(Default)]
struct Focus {
    ab: f64,
    bb: f64,
    count: usize,
}

impl Focus {
    fn add(&mut self, a: f64, b: f64) {
        self.ab += a * b;
        self.bb += b * b;
        self.count += 1;
    }
    fn position(&self, reference: f64) -> f64 {
        let dz = -self.ab / self.bb;
        // Let the general focus search handle undersampled, nearly afocal
        // or out-of-window cases. Its largest search window is ±10 mm.
        if self.count >= 5 && self.bb > 1e-20 && dz.abs() < 10. {
            reference + dz
        } else {
            f64::NAN
        }
    }
}

// In a centred meridional section both constraints are scalar. Solve for
// launch height and slope together. One trace observes the stop and the
// image, instead of nesting a new stop search inside each field trial.
fn aim_height(target: f64, trace: impl Fn(f64, f64) -> Option<[f64; 2]>) -> Option<[f64; 3]> {
    let (mut start, mut slope) = (0., 0.);
    let mut hit = trace(start, slope)?;
    for _ in 0..12 {
        let err = hit[0].hypot(hit[1] - target);
        if err <= 1e-9 {
            return Some([start, slope, hit[1]]);
        }
        // Difference towards the axis at a clipped rim.
        let dy = if start > 0. { -1e-5 } else { 1e-5 };
        let dt = if slope > 0. { -1e-7 } else { 1e-7 };
        let a = trace(start + dy, slope)?;
        let b = trace(start, slope + dt)?;
        let (ay, by) = ((a[0] - hit[0]) / dy, (a[1] - hit[1]) / dy);
        let (at, bt) = ((b[0] - hit[0]) / dt, (b[1] - hit[1]) / dt);
        let det = ay * bt - at * by;
        if !det.is_finite() || det.abs() < 1e-12 {
            return None;
        }
        let residual = hit[1] - target;
        let step_y = (at * residual - bt * hit[0]) / det;
        let step_t = (by * hit[0] - ay * residual) / det;
        let mut scale = 1.;
        (start, slope, hit) = (0..7).find_map(|_| {
            let y = start + scale * step_y;
            let t = slope + scale * step_t;
            scale *= 0.5;
            let next = trace(y, t)?;
            (next[0].hypot(next[1] - target) < err).then_some((y, t, next))
        })?;
    }
    None
}

/// A row per requested detector height in mm. Return [launch_y, dy/dz,
/// actual_height]. A missing, singular or clipped solution is NaN so the
/// general two-axis solver can retry this one field without a warm start.
#[wasm_bindgen]
pub fn solve_image_height_fans_with_meta(
    heights: &[f64],
    stop: usize,
    launch_z: f64,
    row_meta: &[i32],
    row_params: &[f64],
    row_origins: &[f64],
    row_inv_rots: &[f64],
    row_rots: &[f64],
    row_count: usize,
) -> Vec<f64> {
    if !(3..=64).contains(&row_count)
        || !(1..row_count - 1).contains(&stop)
        || !(1..=201).contains(&heights.len())
        || !launch_z.is_finite()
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
            .any(|r| r != [1., 0., 0., 0., 1., 0., 0., 0., 1.])
    {
        return vec![];
    }
    let mut out = vec![f64::NAN; 3 * heights.len()];
    let trace = |y: f64, t: f64| {
        let mut checkpoint = OpdTraceCheckpoints::new(None, Some(stop), None);
        let h = trace_single_ray_hit_point_with_meta_core_impl(
            &[0., y, launch_z, 0., t, 1.],
            row_count - 1,
            1.,
            row_meta,
            row_params,
            row_origins,
            row_inv_rots,
            row_rots,
            row_count,
            Some(&mut checkpoint),
        );
        let aperture = checkpoint.stop_state?;
        if h[0] != 1. || aperture[2].abs() > 1e-9 || h[2].abs() > 1e-9 {
            return None;
        }
        Some([aperture[3], h[3]])
    };
    parallel::records(&mut out, 3, 4, |i, dst| {
        if heights[i].is_finite() {
            if let Some(result) = aim_height(heights[i], trace) {
                dst.copy_from_slice(&result);
            }
        }
    });
    out
}

/// Each launch is [x,y,z,dx,dy,dz] after stop aiming. Pupil triples are
/// [u,v,axis] with axis 0 for sagittal and 1 for meridional. Output per
/// field is [chief_x,chief_y,chief_z,M,S], relative to the detector vertex.
/// A non-finite result asks the caller to use the full-path calculation.
#[wasm_bindgen]
pub fn trace_astigmatism_fans_with_meta(
    launches: &[f64],
    pupil: &[f64],
    radius: f64,
    row_meta: &[i32],
    row_params: &[f64],
    row_origins: &[f64],
    row_inv_rots: &[f64],
    row_rots: &[f64],
    row_count: usize,
) -> Vec<f64> {
    if !(3..=64).contains(&row_count)
        || !(6..=201 * 6).contains(&launches.len())
        || launches.len() % 6 != 0
        || !(30..=4096 * 3).contains(&pupil.len())
        || pupil.len() % 3 != 0
        || !radius.is_finite()
        || radius <= 0.
        || launches.iter().any(|v| !v.is_finite())
        || pupil.chunks_exact(3).any(|p| {
            !(p[0].abs() <= 1.0000001 && p[1].abs() <= 1.0000001 && (p[2] == 0. || p[2] == 1.))
        })
        || row_meta.len() != 4 * row_count
        || row_params.len() != 24 * row_count
        || row_origins.len() != 3 * row_count
        || row_inv_rots.len() != 9 * row_count
        || row_rots.len() != 9 * row_count
    {
        return vec![];
    }
    let image = row_count - 1;
    if row_rots[9 * image..] != [1., 0., 0., 0., 1., 0., 0., 0., 1.] {
        return vec![];
    }
    let vertex = &row_origins[3 * image..];
    // The sagittal half-rims are mirror images only for a meridional
    // chief in a centred system. The meridional limits remain independent.
    let symmetric_x = row_origins.chunks_exact(3).all(|o| o[0] == 0.)
        && row_rots
            .chunks_exact(9)
            .all(|r| r == [1., 0., 0., 0., 1., 0., 0., 0., 1.])
        && row_meta.chunks_exact(4).all(|m| m[1] & 4 == 0);

    let mut result = vec![f64::NAN; launches.len() / 6 * 5];
    parallel::records(&mut result, 5, 4, |i, dst| {
        let input = &launches[6 * i..6 * i + 6];
        let (dx, dy, dz) = (input[3], input[4], input[5]);
        if dz.abs() < 1e-12 {
            return;
        }
        let u = normalize3(dz, 0., -dx);
        let v = normalize3(dy * u[2], dz * u[0] - dx * u[2], -dy * u[0]);
        let ray = |a: f64, b: f64| {
            [
                input[0] + a * u[0] + b * v[0],
                input[1] + a * u[1] + b * v[1],
                input[2] + a * u[2] + b * v[2],
                dx,
                dy,
                dz,
            ]
        };
        let trace = |r: &[f64], record: Option<&mut OpdTraceCheckpoints>| {
            trace_single_ray_hit_point_with_meta_core_impl(
                r,
                image,
                1.,
                row_meta,
                row_params,
                row_origins,
                row_inv_rots,
                row_rots,
                row_count,
                record,
            )
        };
        let hit = |r: &[f64]| -> Option<[f64; 5]> {
            let mut leg = OpdTraceCheckpoints::new(None, None, Some(image - 1));
            let h = trace(r, Some(&mut leg));
            if h[0] != 1. {
                return None;
            }
            let last = leg.previous_state?;
            if last[7].abs() < 1e-12 {
                return None;
            }
            Some([
                h[2] - vertex[0],
                h[3] - vertex[1],
                h[4] - vertex[2],
                last[5] / last[7],
                last[6] / last[7],
            ])
        };
        let Some(chief) = hit(input) else { return };
        dst[..3].copy_from_slice(&chief[..3]);
        // Resolve the transmitted pupil to radius / 2^28. No fixed
        // pupil-scale switches when the limiting aperture changes.
        let limit = |a, b| {
            bound(radius, 28, false, |t| {
                trace(&ray(a * t, b * t), None)[0] == 1.
            })
        };
        let right = limit(1., 0.);
        let left = if symmetric_x && input[0] == 0. && dx == 0. {
            right
        } else {
            limit(-1., 0.)
        };
        let limits = [right, left, limit(0., 1.), limit(0., -1.)];
        if limits.iter().any(|&r| r <= 0.) {
            return;
        }
        let mut axes = [Focus::default(), Focus::default()];
        for p in pupil.chunks_exact(3) {
            let x = p[0] * limits[usize::from(p[0] < 0.)];
            let y = p[1] * limits[2 + usize::from(p[1] < 0.)];
            let Some(h) = hit(&ray(x, y)) else { continue };
            let axis = p[2] as usize;
            let slope = h[3 + axis];
            let a = (h[axis] - chief[axis]) + (chief[2] - h[2]) * slope;
            axes[axis].add(a, slope - chief[3 + axis]);
        }
        dst[3] = axes[1].position(chief[2]);
        dst[4] = axes[0].position(chief[2]);
    });
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn simultaneous_stop_and_image_solve_checks_both_constraints() {
        // Stop 10 mm from launch, image 50 mm from launch.
        let trace =
            |y: f64, t: f64| ((y + 50. * t).abs() <= 20.).then_some([y + 10. * t, y + 50. * t]);
        for h in [0., -7., 15.] {
            let [y, t, hit] = aim_height(h, trace).unwrap();
            assert!((y + 10. * t).abs() < 1e-9 && (hit - h).abs() < 1e-9);
        }
        assert!(aim_height(21., trace).is_none());
        assert!(aim_height(1., |y, _| Some([y, y])).is_none());
    }
    #[test]
    fn relative_slopes_fit_focus_without_scanning_z() {
        let mut fan = Focus::default();
        for slope in [-0.2, -0.1, 0., 0.1, 0.2] {
            fan.add(0.25 * slope, slope);
        }
        assert!((fan.position(0.1) + 0.15).abs() < 1e-12);
        let mut afocal = Focus::default();
        for _ in 0..5 {
            afocal.add(1., 0.);
        }
        assert!(!afocal.position(0.).is_finite());
    }

    #[test]
    fn invalid_fan_packet_cannot_allocate_an_unbounded_batch() {
        assert!(trace_astigmatism_fans_with_meta(
            &[0.; 6],
            &[0.; 30],
            1.,
            &[],
            &[],
            &[],
            &[],
            &[],
            usize::MAX
        )
        .is_empty());
    }
}
