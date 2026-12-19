//! Small dense subproblems between optical evaluations. Each call crosses
//! the WebAssembly/desktop boundary once, even if several faces are active.
use super::optimizer_loop::OptimizerLoop;
use wasm_bindgen::prelude::*;

fn valid(x: &[f64], bounds: &[f64], j: &[f64], c: &[f64], exact: &[u32]) -> bool {
    let n = x.len();
    n > 0
        && bounds.len() == 2 * n
        && j.len() == n.saturating_mul(c.len())
        && x.iter().chain(j).chain(c).all(|v| v.is_finite())
        && bounds
            .chunks_exact(2)
            .all(|v| v[0] <= v[1] && v[0] != f64::INFINITY && v[1] != f64::NEG_INFINITY)
        && exact
            .iter()
            .all(|&k| (k as usize) < c.len().saturating_sub(1))
}
fn equalities(length: usize, exact: &[u32]) -> Vec<bool> {
    let mut e = vec![false; length];
    for &k in exact {
        e[k as usize] = true;
    }
    e
}
struct Limit<'a> {
    row: &'a [f64],
    offset: f64,
    exact: bool,
    mu: f64,
    multiplier: f64,
    active: bool,
}
#[wasm_bindgen]
impl OptimizerLoop {
    /// Project onto linearized half-spaces in the scaled coordinates.
    /// A signed pair for an equality contributes one hyperplane.
    pub fn project_limits(
        x: &[f64],
        bounds: &[f64],
        scales: &[f64],
        j: &[f64],
        c: &[f64],
        inward: &[f64],
        pairs: &[u32],
    ) -> Vec<f64> {
        let n = x.len();
        if !valid(x, bounds, j, c, pairs)
            || scales.len() != n
            || inward.len() != c.len()
            || !scales
                .iter()
                .chain(inward)
                .all(|v| v.is_finite() && *v >= 0.)
        {
            return vec![];
        }
        let equal = equalities(c.len(), pairs);
        let square = scales.iter().map(|s| s * s).collect::<Vec<_>>();
        let mut delta = vec![0.; n];
        let mut normal = vec![0.; n];
        for _ in 0..96 {
            let mut changed = false;
            for (k, row) in j.chunks_exact(n).enumerate() {
                if k > 0 && equal[k - 1] {
                    continue;
                }
                let base = if equal[k] {
                    0.5 * (c[k] - c[k + 1])
                } else if c[k] > 0. {
                    c[k] + inward[k]
                } else {
                    c[k]
                };
                let error = row.iter().zip(&delta).fold(base, |v, (g, d)| v + g * d);
                if error == 0. || (!equal[k] && error <= 0.) {
                    continue;
                }
                let mut norm = 0.;
                for i in 0..n {
                    let y = x[i] + delta[i];
                    let blocked = (y <= bounds[2 * i] && error * row[i] > 0.)
                        || (y >= bounds[2 * i + 1] && error * row[i] < 0.);
                    normal[i] = if blocked { 0. } else { row[i] * square[i] };
                    norm += normal[i] * row[i];
                }
                if !norm.is_finite() || norm <= 0. {
                    continue;
                }
                for i in 0..n {
                    let next = (x[i] + delta[i] - error * normal[i] / norm)
                        .clamp(bounds[2 * i], bounds[2 * i + 1])
                        - x[i];
                    changed |= next != delta[i];
                    delta[i] = next;
                }
            }
            if !changed {
                break;
            }
        }
        for i in 0..n {
            delta[i] += x[i];
        }
        if delta.iter().all(|v| v.is_finite()) {
            delta
        } else {
            vec![]
        }
    }

    /// When the KKT direction fails the optical filter, use an augmented
    /// Lagrangian solve on the same local model. Change the relative
    /// regularization by one decade before requesting more optical probes.
    #[allow(clippy::too_many_arguments)]
    pub fn sqp_recovery(
        x: &[f64],
        bounds: &[f64],
        h: &[f64],
        g: &[f64],
        damping: f64,
        j: &[f64],
        c: &[f64],
        pairs: &[u32],
        scales: &[f64],
        radius: f64,
    ) -> Vec<f64> {
        let n = x.len();
        if n == 0
            || h.len() != n.saturating_mul(n)
            || scales.len() != n
            || !scales.iter().all(|s| s.is_finite() && *s > 0.)
            || !radius.is_finite()
            || radius <= 0.
            || !damping.is_finite()
            || damping < 0.
        {
            return vec![];
        }
        let peak = (0..n).map(|i| h[i * n + i].abs()).fold(1e-12, f64::max);
        let mut model = h.to_vec();
        for i in 0..n {
            let d = &mut model[i * n + i];
            *d += (damping * 10.) * (*d / peak).max(1e-10);
        }
        let mut step = Self::bounded_al(x, bounds, &model, g, 1e-12, j, c, pairs);
        let norm = step
            .iter()
            .zip(scales)
            .map(|(v, s)| (v / s).abs())
            .fold(0., f64::max);
        if !norm.is_finite() || norm == 0. {
            return vec![];
        }
        if norm > radius {
            let f = radius / norm;
            for v in &mut step {
                *v *= f;
            }
        }
        step
    }

    /// Solve a damped Gauss-Newton model with multiplier updates and box
    /// constraints. The optical host verifies the nonlinear point separately.
    #[allow(clippy::too_many_arguments)]
    pub fn bounded_al(
        x: &[f64],
        bounds: &[f64],
        h: &[f64],
        g: &[f64],
        damping: f64,
        j: &[f64],
        c: &[f64],
        pairs: &[u32],
    ) -> Vec<f64> {
        let n = x.len();
        if !valid(x, bounds, j, c, pairs)
            || g.len() != n
            || h.len() != n.saturating_mul(n)
            || !h.iter().chain(g).all(|v| v.is_finite())
            || !damping.is_finite()
            || damping < 0.
        {
            return vec![];
        }
        let equal = equalities(c.len(), pairs);
        let diag = (0..n)
            .map(|i| (h[i * n + i] + damping).max(1e-15))
            .collect::<Vec<_>>();
        let mut limits = Vec::with_capacity(c.len());
        for (k, row) in j.chunks_exact(n).enumerate() {
            if k > 0 && equal[k - 1] {
                continue;
            }
            let norm = row.iter().zip(&diag).map(|(v, d)| v * v / d).sum::<f64>();
            if norm <= 0. || !norm.is_finite() {
                continue;
            }
            let offset = if equal[k] {
                (c[k] - c[k + 1]) * 0.5
            } else {
                c[k]
            };
            limits.push(Limit {
                row,
                offset,
                exact: equal[k],
                mu: 10. / norm,
                multiplier: 0.,
                active: equal[k] || offset > 0.,
            });
        }
        let mut fixed = vec![false; n];
        let mut step = vec![];
        let mut matrix = Vec::with_capacity(h.len());
        let mut rhs = Vec::with_capacity(n);
        for _ in 0..12 {
            matrix.clear();
            matrix.extend_from_slice(h);
            rhs.clear();
            rhs.extend(g.iter().map(|v| -*v));
            for i in 0..n {
                matrix[i * n + i] += damping;
            }
            for s in limits.iter().filter(|s| s.active) {
                for i in 0..n {
                    rhs[i] -= s.row[i] * (s.mu * s.offset + s.multiplier);
                    let product = s.mu * s.row[i];
                    for k in 0..n {
                        matrix[i * n + k] += product * s.row[k];
                    }
                }
            }
            fixed.fill(false);
            loop {
                step = super::solve_spd_linear_system(&matrix, n, &rhs);
                if step.len() != n || !step.iter().all(|v| v.is_finite()) {
                    return vec![];
                }
                let mut first = 1.;
                let mut face = None;
                for i in 0..n {
                    if fixed[i] || step[i] == 0. {
                        continue;
                    }
                    let distance = bounds[2 * i + usize::from(step[i] > 0.)] - x[i];
                    let fraction = distance / step[i];
                    if fraction >= 0. && fraction < first {
                        first = fraction;
                        face = Some((i, distance));
                    }
                }
                let Some((i, value)) = face else {
                    break;
                };
                fixed[i] = true;
                // Eliminate only the newly fixed coordinate. Rebuilding all
                // previous eliminations on every pass is unnecessary.
                for k in 0..n {
                    rhs[k] -= matrix[k * n + i] * value;
                    matrix[k * n + i] = 0.;
                    matrix[i * n + k] = 0.;
                }
                matrix[i * n + i] = 1.;
                rhs[i] = value;
            }
            let mut done = true;
            for s in &mut limits {
                let residual = s.offset + s.row.iter().zip(&step).map(|(a, b)| a * b).sum::<f64>();
                s.multiplier += s.mu * residual;
                if !s.exact {
                    s.multiplier = s.multiplier.max(0.);
                }
                let active = s.exact || s.multiplier > 0.;
                if active != s.active || active && residual.abs() > 1e-8 {
                    done = false;
                }
                s.active = active;
            }
            if done {
                break;
            }
        }
        step
    }
}

#[cfg(test)]
mod tests {
    use super::OptimizerLoop as Run;
    #[test]
    fn equality_and_inward_inequality() {
        // x+y=1 and y>=0.7 with a previous x bound.
        let y = Run::project_limits(
            &[0.5, 0.5],
            &[0., 0.6, 0., 1.],
            &[1., 1.],
            &[1., 1., -1., -1., 0., -1.],
            &[-1e-9, -1e-9, 0.2],
            &[0., 0., 1e-8],
            &[0],
        );
        assert!((y[0] + y[1] - 1.).abs() < 1e-13 && y[1] > 0.7);
        assert!(Run::project_limits(&[1.], &[0., 2.], &[1.], &[1.], &[0.], &[0.], &[0]).is_empty());
    }
    #[test]
    fn recovery_uses_scaled_radius_without_enlarging_a_step() {
        let solve = |scale: &[f64], radius: f64| {
            Run::sqp_recovery(
                &[0., 0.],
                &[-2., 2., -1., 1.],
                &[1., 0., 0., 4.],
                &[3., 0.],
                0.01,
                &[],
                &[],
                &[],
                scale,
                radius,
            )
        };
        assert_eq!(solve(&[2., 1.], 0.125), vec![-0.25, 0.]);
        assert_eq!(solve(&[2., 1.], 1.5), vec![-2., 0.]);
        assert!(solve(&[1., 0.], 1.).is_empty());
        assert!(solve(&[1., 1.], f64::NAN).is_empty());
    }
    #[test]
    fn al_solution_with_multiple_blocking_faces() {
        // Unconstrained minimum (3,4). Both upper bounds are active.
        let step = Run::bounded_al(
            &[0., 0.],
            &[-1., 1., -2., 2.],
            &[2., 1., 1., 2.],
            &[-10., -11.],
            0.,
            &[1., 0.],
            &[-4.],
            &[],
        );
        assert_eq!(step, vec![1., 2.]);
        let step = Run::bounded_al(
            &[0., 0.],
            &[-3., 3., -3., 3.],
            &[1., 0., 0., 1.],
            &[-2., -2.],
            0.,
            &[1., 1., -1., -1.],
            &[-1., 1.],
            &[0],
        );
        assert!(step.iter().all(|v| (v - 0.5).abs() < 1e-8) && step.len() == 2);
        assert!(Run::bounded_al(&[0.], &[1., -1.], &[1.], &[0.], 0., &[], &[], &[]).is_empty());
    }
}
