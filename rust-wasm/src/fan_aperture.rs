//! Transmitted aperture limits for the two longitudinal fans and the
//! four directions of a transverse cross. All positions and lengths in mm.
use super::{solve_stop_origin, trace_hit_xy_with_packed, ChiefAim, PackedMeta};
use wasm_bindgen::prelude::*;

fn shifted(p: [f64; 3], axis: &[f64], t: f64) -> [f64; 3] {
    [p[0] + axis[0] * t, p[1] + axis[1] * t, p[2] + axis[2] * t]
}

pub(super) fn bound(radius: f64, steps: usize, aimed: bool, reaches: impl Fn(f64) -> bool) -> f64 {
    if reaches(radius) {
        return radius;
    }
    let (mut lo, mut hi) = (0.0, radius);
    for _ in 0..steps {
        let mid = (lo + hi) * 0.5;
        if reaches(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    // Preserve the longitudinal analysis' margin on a clipped rim.
    if aimed {
        lo * (1.0 - 1e-6)
    } else {
        lo
    }
}

/// Launch contains origin, direction, radius, stop centre and up to four
/// 3D axes. Use stop == row_count to sample directly in the entrance plane.
/// Otherwise re-aim at the stop for each longitudinal sample. The image is
/// always the last row. Optical metadata is the same as for hit batches.
#[wasm_bindgen]
pub fn trace_fan_bounds_with_meta(
    launch: &[f64],
    stop: usize,
    iterations: usize,
    row_meta: &[i32],
    row_params: &[f64],
    row_origins: &[f64],
    row_inv_rots: &[f64],
    row_rots: &[f64],
    row_count: usize,
) -> Vec<f64> {
    if !(2..=64).contains(&row_count)
        || stop > row_count
        || !(1..=32).contains(&iterations)
        || !matches!(launch.len(), 13 | 16 | 19 | 22)
        || launch.iter().any(|x| !x.is_finite())
        || launch[6] <= 0.0
        || row_meta.len() != 4 * row_count
        || row_params.len() != 24 * row_count
        || row_origins.len() != 3 * row_count
        || row_inv_rots.len() != 9 * row_count
        || row_rots.len() != 9 * row_count
    {
        return vec![];
    }
    let origin = [launch[0], launch[1], launch[2]];
    let dir = [launch[3], launch[4], launch[5]];
    let center = [launch[7], launch[8], launch[9]];
    let radius = launch[6];
    if dir[0].hypot(dir[1]).hypot(dir[2]) < 1e-12 {
        return vec![];
    }
    let system = PackedMeta {
        row_meta: row_meta.to_vec(),
        row_params: row_params.to_vec(),
        row_origins: row_origins.to_vec(),
        row_inv_rots: row_inv_rots.to_vec(),
        row_rots: row_rots.to_vec(),
        row_count,
    };
    let solve = (stop < row_count).then(|| {
        let mut aiming = system.clone();
        // The stop is the target during aiming. Test its physical aperture
        // on the subsequent trace through the complete optical system.
        aiming.row_params[stop * 24 + 17] = f64::INFINITY;
        aiming
    });
    let reaches = |p: [f64; 3]| {
        trace_hit_xy_with_packed(
            [p[0], p[1], p[2], dir[0], dir[1], dir[2]],
            row_count - 1,
            1.0,
            &system,
        )
        .is_some()
    };
    if !reaches(origin) {
        return vec![];
    }
    launch[10..]
        .chunks_exact(3)
        .map(|axis| {
            bound(radius, iterations, solve.is_some(), |t| {
                let mut start = shifted(origin, axis, t);
                if let Some(aiming) = &solve {
                    start[2] = origin[2];
                    start = solve_stop_origin(
                        start,
                        dir,
                        shifted(center, axis, t),
                        stop,
                        aiming,
                        1.0,
                        ChiefAim::Fan,
                    )
                    .unwrap_or(start);
                }
                reaches(start)
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direct_and_stop_aimed_limits_clip_at_physical_radius() {
        let meta = [1, 0, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0];
        let mut params = [0.; 72];
        for p in params.chunks_exact_mut(24) {
            p[0] = f64::INFINITY;
            p[12] = 1.;
            p[17] = 1.;
            p[20] = 1.;
        }
        params[2 * 24 + 17] = f64::INFINITY;
        let origins = [0., 0., 0., 0., 0., 5., 0., 0., 10.];
        let rot = [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(3);
        let compute = |data: &[f64], stop| {
            trace_fan_bounds_with_meta(data, stop, 12, &meta, &params, &origins, &rot, &rot, 3)
        };
        let mut rays = [
            0., 0., -1., 0., 0., 1., 2., 0., 0., 5., 1., 0., 0., 0., -1., 0.,
        ];
        assert_eq!(compute(&rays, 3), [1., 1.]);
        assert_eq!(compute(&rays, 1), [0.999999, 0.999999]);
        rays[6] = 0.5;
        assert_eq!(compute(&rays, 1), [0.5, 0.5]);
        assert!(compute(&rays, 4).is_empty());
        assert!(compute(&rays[..9], 1).is_empty());
        rays[1] = f64::NAN;
        assert!(compute(&rays, 1).is_empty());
    }
}
