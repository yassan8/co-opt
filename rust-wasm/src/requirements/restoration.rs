//! Iterate a bounded feasibility correction without crossing IPC for
//! every projected step and column. Uses the same linear subproblem and
//! signed merit rows as the interactive path, and never mutates a design.
use super::{projection::requirement_trials, wasm_bindgen};
use crate::optimizer_loop::OptimizerLoop;

/// The caller verifies the mapping and the nominal constraints first.
/// Returns [feasible, projected steps, evaluated points, ...solution].
/// Empty means retry in the general evaluator, including on any lost ray.
/// A stalled step or exhausted pass budget has a distinct negative result.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
pub fn requirement_restore(
    rows: &[f64],
    media: &[f64],
    fields: &[f64],
    items: &[f64],
    mapping: &[u32],
    trial: &[f64],
    wavelength_um: f64,
    bounds: &[f64],
    scales: &[f64],
    initial: &[f64],
    pairs: &[u32],
    passes: usize,
) -> Vec<f64> {
    let n = trial.len();
    // Keep calls short enough to return control to a foreground window.
    if !(1..=32).contains(&n)
        || media.len() > 32
        || mapping.len() != n + 2
        || bounds.len() != 2 * n
        || scales.len() != n
        || items.len() > 640
        || !(1..=12).contains(&passes)
        || scales.iter().any(|s| !s.is_finite() || *s < 0.)
        || bounds
            .chunks_exact(2)
            .zip(trial)
            .any(|(b, &x)| !(x.is_finite() && b[0] <= x && x <= b[1]))
    {
        return Vec::new();
    }

    let mut point = trial.to_vec();
    let mut slopes = initial.to_vec();
    let mut padding = Vec::new();
    let mut calls = 0usize;
    let count = items.len() / 10;
    let measure = |v: &[f64]| {
        if v.chunks_exact(n).any(|x| {
            mapping[2..]
                .iter()
                .zip(x)
                .any(|(&k, &a)| k % 3 == 1 && a.abs() <= 1e-12)
        }) {
            return Vec::new();
        }
        requirement_trials(rows, media, fields, items, mapping, v, wavelength_um)
    };
    for pass in 0..=passes {
        let values = measure(&point);
        calls += 1;
        if values.len() <= count || !values.iter().all(|x| x.is_finite()) {
            return Vec::new();
        }
        let constraints = &values[count..];
        let m = constraints.len();
        if pass == 0 {
            if (!initial.is_empty() && initial.len() != m * n)
                || !initial.iter().all(|v| v.is_finite())
                || !pairs.iter().all(|&i| (i as usize) < m - 1)
            {
                return Vec::new();
            }
            padding = constraints
                .iter()
                .map(|v| (1e-6 * v.abs()).min(1e-8))
                .collect();
        }
        if constraints.iter().all(|v| *v <= 0.) {
            let mut out = vec![1., pass as f64, calls as f64];
            out.extend_from_slice(&point);
            return out;
        }
        if pass == passes {
            break;
        }
        // Reuse the supplied Jacobian for the first pass. Rebuild on
        // the first unsupplied pass and every fourth pass thereafter.
        if pass == usize::from(!initial.is_empty()) || (pass > 0 && pass % 4 == 0) {
            let mut points = Vec::with_capacity(n * n);
            let mut columns = Vec::with_capacity(n);
            for i in 0..n {
                let h = 1e-5 * point[i].abs().max(scales[i]).max(1e-8);
                let step =
                    OptimizerLoop::bounded_step(point[i], h, bounds[2 * i], bounds[2 * i + 1]);
                if step == 0. {
                    continue;
                }
                columns.push(i);
                let base = points.len();
                points.extend_from_slice(&point);
                points[base + i] += step;
            }
            if columns.is_empty() {
                return vec![0., pass as f64, calls as f64];
            }
            let samples = measure(&points);
            calls += columns.len();
            if samples.len() != columns.len() * values.len()
                || !samples.iter().all(|v| v.is_finite())
            {
                return Vec::new();
            }
            slopes.clear();
            slopes.resize(n * m, 0.);
            for ((&i, probe), sample) in columns
                .iter()
                .zip(points.chunks_exact(n))
                .zip(samples.chunks_exact(values.len()))
            {
                let h = probe[i] - point[i];
                for r in 0..m {
                    slopes[r * n + i] = (sample[count + r] - constraints[r]) / h;
                }
            }
        }
        let next = OptimizerLoop::project_limits(
            &point,
            bounds,
            scales,
            &slopes,
            constraints,
            &padding,
            pairs,
        );
        if next.len() != n
            || next
                .iter()
                .enumerate()
                .any(|(i, &x)| x < bounds[2 * i] || x > bounds[2 * i + 1])
        {
            return Vec::new();
        }
        if pass > 0 && next == point {
            return vec![0., (pass + 1) as f64, calls as f64];
        }
        point = next;
    }
    vec![0., passes as f64, calls as f64]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restore_signed_limits_and_exact_pairs_or_request_a_retry() {
        let mut rows = [0.; 80];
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
            rows[i * 16..i * 16 + 5].copy_from_slice(&[
                if i == 1 { 29. } else { 11. },
                r,
                t,
                t,
                5.,
            ]);
        }
        let media = [1., 1.5, 1., 1., 1.];
        let limits = [
            0., 0., 0., 5., 0., 1., 1., 1., 0., 0., 0., 0., 2., 3., 0., 1., 1., 2., 0., 0.,
        ];
        let run = |max: f64, j: &[f64], keys: &[u32], p: &[u32]| {
            requirement_restore(
                &rows,
                &media,
                &[],
                &limits,
                keys,
                &[4., 2.],
                0.55,
                &[1., max, 1., 6.],
                &[1., 1.],
                j,
                p,
                12,
            )
        };
        for j in [&[][..], &[1., 0., -1., 0., 0., -1.][..], &[0.; 6][..]] {
            let out = run(7., j, &[3, 0, 4, 7], &[0]);
            assert_eq!(out.len(), 5, "{out:?}");
            assert_eq!(out[0], 1.);
            assert!((out[3] - 5.).abs() < 1e-9 && (3.0..3.0000001).contains(&out[4]));
        }
        let blocked = run(4., &[], &[3, 0, 4, 7], &[0]);
        assert_eq!(blocked.len(), 3);
        assert_eq!(blocked[0], 0.);
        assert!(run(9., &[1.], &[3, 0, 4, 7], &[0]).is_empty());
        assert!(run(9., &[], &[3, 0, 4, 4], &[0]).is_empty());
        assert!(run(9., &[], &[3, 0, 4, 7], &[2]).is_empty());
    }
}
