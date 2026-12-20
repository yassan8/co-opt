//! Restore a constrained starting point when the initial entrance pupil is
//! far from the requested f-number. The optimizer still traces every accepted
//! proposal with the full objective and the actual automatic apertures.
use super::{
    projection::requirement_trials, restoration::requirement_restore, wasm_bindgen, WIDTH,
};

/// Same packing as requirement_restore. Returns an empty vector if the
/// independent stop solve is inapplicable or any signed limit fails.
/// guard_mm is a search margin for violated element edges after a retrace.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
pub fn requirement_stop_seed(
    rows: &[f64],
    media: &[f64],
    fields: &[f64],
    items: &[f64],
    mapping: &[u32],
    trial: &[f64],
    wavelength_um: f64,
    bounds: &[f64],
    scales: &[f64],
    guard_mm: f64,
) -> Vec<f64> {
    let n = trial.len();
    if !(1..=32).contains(&n)
        || !(4..=32).contains(&media.len())
        || rows.len() != WIDTH * media.len()
        || mapping.len() != n + 2
        || bounds.len() != n * 2
        || scales.len() != n
        || items.len() % 10 != 0
        || !(10..=640).contains(&items.len())
        || !guard_mm.is_finite()
        || guard_mm < 0.
        || bounds
            .chunks_exact(2)
            .zip(trial)
            .any(|(b, x)| !x.is_finite() || !(b[0] <= *x && *x <= b[1]))
    {
        return Vec::new();
    }
    let stop = mapping[0] as usize;
    if stop >= media.len() {
        return Vec::new();
    }
    let keys = &mapping[2..];
    let Some(col) = keys.iter().position(|&k| k as usize == 3 * stop + 2) else {
        return Vec::new();
    };
    if bounds[2 * col] == bounds[2 * col + 1] {
        return Vec::new();
    }
    let measure =
        |x: &[f64]| requirement_trials(rows, media, fields, items, mapping, x, wavelength_um);
    let count = items.len() / 10;
    // A newly traced clear radius may exceed |R|. At that point even
    // the first edge evaluation is undefined. Move only variable radii
    // into the real sag domain, within the specified bounds, before
    // evaluating residuals or deciding which edges need a search margin.
    let mut point = trial.to_vec();
    let mut span = bounds.to_vec();
    for q in items.chunks_exact(10) {
        if q[0] == 3. && q[2] == 2. && q[9] <= 0. {
            let i = q[7] as usize;
            if i >= media.len() - 1 {
                return Vec::new();
            }
            let h = rows[i * WIDTH + 4];
            if !(h.is_finite() && h > 0.) {
                return Vec::new();
            }
            for surface in [i, i + 1] {
                let Some(j) = keys.iter().position(|&k| k as usize == 3 * surface) else {
                    continue;
                };
                let r = point[j];
                if r != 0. && r.abs() <= h {
                    // The derivative of spherical sag is singular at |R|=h.
                    let interior = h * 1.01;
                    if r > 0. {
                        span[2 * j] = span[2 * j].max(interior.min(span[2 * j + 1]));
                        point[j] = span[2 * j];
                    } else {
                        span[2 * j + 1] = span[2 * j + 1].min((-interior).max(span[2 * j]));
                        point[j] = span[2 * j + 1];
                    }
                    if point[j].abs() <= h {
                        return Vec::new();
                    }
                }
            }
        }
    }
    let initial = measure(&point);
    if initial.len() != 2 * count + 1 || !initial.iter().all(|v| v.is_finite()) {
        return Vec::new();
    }

    // FNO_IMG = FL / ENPD. For a fixed train ENPD is proportional to
    // stop radius. Restore the independent rows first. No other pupil
    // measurement or equality is silently dropped from this system.
    let mut reduced = Vec::with_capacity(items.len() - 10);
    let mut f_number = None;
    let mut residual = count;
    for q in items.chunks_exact(10) {
        if q[6] != 1. {
            return Vec::new();
        }
        if q[0] == -2. && q[1] == 14. && q[2] == 0. && q[3] > 0. && q[4] == 0. {
            if f_number.is_some() {
                return Vec::new();
            }
            f_number = Some((residual, q[3], q[5].sqrt()));
            residual += 2;
            continue;
        }
        if q[2] == 0. || (q[0] == -2. && matches!(q[1], 9. | 14.)) {
            return Vec::new();
        }
        let mut row = q.to_vec();
        if q[0] == 3. && q[2] == 2. && q[9] <= 0. && initial[residual] > 0. {
            row[3] += guard_mm;
        }
        reduced.extend(row);
        residual += 1;
    }
    let Some((offset, target, weight)) = f_number else {
        return Vec::new();
    };
    if !reduced.is_empty() {
        let proposal = requirement_restore(
            rows,
            media,
            fields,
            &reduced,
            mapping,
            &point,
            wavelength_um,
            &span,
            scales,
            &[],
            &[],
            12,
        );
        if proposal.len() != n + 3 || proposal[0] != 1. {
            return Vec::new();
        }
        point.copy_from_slice(&proposal[3..]);
    }
    let values = measure(&point);
    if values.len() != initial.len() {
        return Vec::new();
    }
    let measured = target + (values[offset] - values[offset + 1]) / (2. * weight);
    let radius = point[col] * (measured / target);
    if !(radius.is_finite()
        && radius > 0.
        && bounds[2 * col] <= radius
        && radius <= bounds[2 * col + 1])
    {
        return Vec::new();
    }
    point[col] = radius;
    let check = measure(&point);
    if check.len() == initial.len() && check[count..].iter().all(|v| v.is_finite() && *v <= 0.) {
        point
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recover_only_real_edges_inside_the_saved_radius_bounds() {
        let mut rows = [0.; 5 * WIDTH];
        for (i, (r, t)) in [
            (f64::INFINITY, 0.),
            (50., 8.),
            (-3., 2.),
            (f64::INFINITY, 30.),
            (f64::INFINITY, 0.),
        ]
        .into_iter()
        .enumerate()
        {
            rows[i * WIDTH..i * WIDTH + 5].copy_from_slice(&[11., r, t, t, 4.]);
        }
        let media = [1., 1.5, 1., 1., 1.];
        let items = [
            -2., 14., 0., 2., 0., 9., 1., 0., 0., 0., // F/2
            3., 0., 2., 0.5, 0., 1., 1., 1., 0., 0., // first lens edge
        ];
        let map = [3, 1, 11, 6];
        let start = [4., -3.];
        let evaluate =
            |x: &[f64]| requirement_trials(&rows, &media, &[], &items, &map, x, 0.5875618);
        assert!(evaluate(&start).iter().any(|v| v.is_nan()));
        let solve = |radius_min| {
            requirement_stop_seed(
                &rows,
                &media,
                &[],
                &items,
                &map,
                &start,
                0.5875618,
                &[0.001, 20., radius_min, -2.],
                &[1., 1.],
                0.35,
            )
        };
        let solution = solve(-20.);
        assert_eq!(solution.len(), 2);
        assert!(solution[1] < -4. && solution[1] >= -20.);
        let values = evaluate(&solution);
        assert_eq!(values.len(), 5);
        assert!(values[2..].iter().all(|v| v.is_finite() && *v <= 0.));
        assert!(solve(-4.).is_empty());
        // The invalid rear curvature is fixed, only the front gap can move.
        assert!(requirement_stop_seed(
            &rows,
            &media,
            &[],
            &items,
            &[3, 1, 11, 4],
            &[4., 8.],
            0.5875618,
            &[0.001, 20., 5., 15.],
            &[1., 1.],
            0.35,
        )
        .is_empty());
        assert_eq!(rows[2 * WIDTH + 1], -3.);
    }

    #[test]
    fn solve_radius_from_power_respects_box_and_rechecks_the_whole_train() {
        let mut rows = [0.; 5 * WIDTH];
        for (i, (r, t)) in [
            (f64::INFINITY, 0.),
            (50., 4.),
            (-50., 2.),
            (f64::INFINITY, 30.),
            (f64::INFINITY, 0.),
        ]
        .into_iter()
        .enumerate()
        {
            rows[i * WIDTH..i * WIDTH + 5].copy_from_slice(&[11., r, t, t, 4.]);
        }
        let media = [1., 1.5, 1., 1., 1.];
        let map = [3, 1, 11, 4];
        let limits = [
            -2., 1., 2., 49., 0., 1., 1., 0., 0., 0., -2., 14., 0., 2., 0., 9., 1., 0., 0., 0.,
            -2., 1., 1., 52., 0., 1., 1., 0., 0., 0.,
        ];
        let solve = |items: &[f64], upper: f64, keys: &[u32]| {
            requirement_stop_seed(
                &rows,
                &media,
                &[],
                items,
                keys,
                &[4., 4.],
                0.5875618,
                &[2., upper, 2., 6.],
                &[1., 1.],
                0.,
            )
        };
        let point = solve(&limits, 20., &map);
        assert_eq!(point.len(), 2);
        assert!(point[0] > 10. && point[1] == 4.);
        let full = requirement_trials(&rows, &media, &[], &limits, &map, &point, 0.5875618);
        assert_eq!(full.len(), 7);
        assert!(full[3..].iter().all(|x| *x <= 0.));
        assert!(solve(&limits, 5., &map).is_empty());
        assert!(solve(&limits, 20., &[3, 1, 7, 4]).is_empty());
        let mut impossible = limits;
        impossible[23] = 10.;
        assert!(solve(&impossible, 20., &map).is_empty());
        let mut other_pupil = limits;
        other_pupil[1] = 9.;
        assert!(solve(&other_pupil, 20., &map).is_empty());
        let mut tolerance = limits;
        tolerance[14] = 0.03;
        assert!(solve(&tolerance, 20., &map).is_empty());
        assert!(solve(&limits[..14], 20., &map).is_empty());
    }
}
