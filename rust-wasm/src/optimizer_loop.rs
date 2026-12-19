//! Reverse communication: Rust owns the search state. The host evaluates each
//! optical prescription asynchronously, so workers, stop requests and UI previews
//! do not have to cross a synchronous WASM callback.
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct OptimizerLoop {
    limit: u32,
    cursor: u32,
    backtracks: u32,
    ahead: bool,
    factor: f64,
}

#[wasm_bindgen]
impl OptimizerLoop {
    #[wasm_bindgen(constructor)]
    pub fn new(limit: u32) -> Self {
        Self {
            limit,
            cursor: 0,
            backtracks: 0,
            ahead: false,
            factor: 0.,
        }
    }

    pub fn next_iteration(&mut self, stopped: bool, elapsed: f64, deadline: f64) -> i32 {
        if stopped || self.cursor >= self.limit || elapsed >= deadline {
            return -1;
        }
        self.cursor += 1;
        (self.cursor - 1) as i32
    }

    // Start with a full step, then optional lookahead and successive halvings.
    pub fn start_search(&mut self, backtracks: u32, ahead: bool) {
        self.backtracks = backtracks.max(1);
        self.ahead = ahead;
        self.factor = 0.;
    }
    pub fn next_alpha(&mut self, accepted: bool, allow_ahead: bool) -> f64 {
        if self.factor == 0. {
            self.factor = 1.;
        } else if self.ahead && allow_ahead && self.factor >= 1. && self.factor < 2. {
            self.factor += 0.5;
        } else if accepted || self.backtracks <= 1 {
            return 0.;
        } else {
            self.factor = self.factor.min(1.) * 0.5;
            self.backtracks -= 1;
        }
        self.factor
    }

    pub fn trial(x: &[f64], dx: &[f64], factor: f64) -> Vec<f64> {
        if x.len() != dx.len() {
            return vec![];
        }
        x.iter().zip(dx).map(|(x, d)| x + factor * d).collect()
    }

    pub fn bounded_step(x: f64, h: f64, low: f64, high: f64) -> f64 {
        let fwd = (high - x).max(0.);
        let back = (x - low).max(0.);
        let h = if fwd >= h || fwd >= back {
            h.min(fwd)
        } else {
            -h.min(back)
        };
        (x + h) - x
    }

    // A group of independent variables can share one optical evaluation.
    // Empty row lists denote dense columns. Partial refresh keeps all other entries.
    pub fn difference_columns(base: &[f64], probe: &[f64], step: f64, support: &[u32]) -> Vec<f64> {
        if step == 0. || !step.is_finite() {
            return vec![];
        }
        let slope = |i: usize| {
            let d = (probe[i] - base[i]) / step;
            if d.is_finite() {
                d.clamp(-1e12, 1e12)
            } else {
                0.
            }
        };
        let n = probe.len().min(base.len());
        if support.is_empty() {
            (0..n).map(slope).collect()
        } else {
            support
                .iter()
                .map(|&i| {
                    if (i as usize) < n {
                        slope(i as usize)
                    } else {
                        0.
                    }
                })
                .collect()
        }
    }

    // 0 full differentiation, 1 partial, 2 reuse, 3 secant update.
    pub fn jacobian_mode(
        &self,
        reusable: bool,
        secant: bool,
        forced: bool,
        periodic: u32,
        full_period: u32,
        reuse_due: bool,
        rejects: u32,
        reject_period: u32,
    ) -> u32 {
        if !reusable {
            return 0;
        }
        let i = self.cursor.saturating_sub(1);
        let due = forced
            || i % periodic.max(1) == 0
            || reuse_due
            || (rejects > 0 && rejects % reject_period.max(1) == 0);
        if due {
            if i > 0 && i % full_period.max(1) == 0 {
                0
            } else {
                1
            }
        } else if secant {
            3
        } else {
            2
        }
    }

    pub fn broyden(j: &[f64], dx: &[f64], dr: &[f64]) -> Vec<f64> {
        let norm = dx.iter().map(|x| x * x).sum::<f64>();
        if !(norm > 1e-18) || j.len() != dx.len() * dr.len() {
            return vec![];
        }
        let mut out = j.to_vec();
        for (row, d) in out.chunks_exact_mut(dx.len()).zip(dr) {
            let err = d - row.iter().zip(dx).map(|(a, x)| a * x).sum::<f64>();
            for (a, x) in row.iter_mut().zip(dx) {
                *a += err * x / norm;
            }
        }
        out
    }

    pub fn merit(r: &[f64], c: &[f64], penalty: f64) -> f64 {
        let objective = r.iter().map(|v| v * v).sum::<f64>();
        let violation = c.iter().map(|v| v.max(0.).powi(2)).sum::<f64>();
        0.5 * (objective + penalty.max(1.) * violation)
    }

    // Both the fast and strict passes use exactly the same feasibility filter.
    pub fn accept(
        cost0: f64,
        score0: f64,
        v0: f64,
        cost: f64,
        score: f64,
        v: f64,
        constrained: bool,
        feasible: bool,
        hard: bool,
        limits_ok: bool,
        allow_nonmonotone: bool,
        ceiling: f64,
    ) -> bool {
        if !limits_ok || !cost.is_finite() || !score.is_finite() || !v.is_finite() {
            return false;
        }
        if hard && v0 > 0. {
            return true;
        }
        if score0.is_finite() && score < score0 - 1e-12 {
            return true;
        }
        if !constrained {
            return false;
        }
        if allow_nonmonotone && cost0.is_finite() && cost < cost0 - 1e-12 && score <= ceiling {
            return true;
        }
        let cost_ok = cost0.is_finite() && cost <= cost0 + 1e-12;
        let score_ok = score0.is_finite() && score <= score0 + 1e-12;
        !feasible
            && ((v <= 1e-6 && (cost_ok || score_ok))
                || (v0.is_finite() && v < v0 - 1e-9 && cost_ok && score_ok))
    }

    pub fn better(score: f64, v: f64, candidate: f64, violation: f64) -> bool {
        candidate.is_finite()
            && violation.is_finite()
            && (!score.is_finite()
                || !v.is_finite()
                || (candidate < score - (score.abs() * 1e-12).max(1e-12)
                    && violation <= v + (v.abs() * 1e-9).max(1e-9)))
    }

    pub fn damping(current: f64, scale: f64, accepted: bool, rho: f64) -> f64 {
        let scale = if scale.is_finite() && scale > 0. {
            scale.max(1e-12)
        } else {
            1.
        };
        let lo = 1e-12 * scale;
        let hi = 0.1 * scale;
        let factor = if !accepted {
            2.
        } else if rho > 0. && rho.is_finite() {
            (1. - (2. * rho - 1.).powi(3)).clamp(1. / 3., 2.)
        } else {
            1.
        };
        (current.clamp(lo, hi) * factor).clamp(lo, hi)
    }

    // Append the first blocking face and re-solve. Keep the last solvable
    // direction if the next active set is linearly dependent.
    pub fn box_qp(
        x: &[f64],
        lo: &[f64],
        hi: &[f64],
        h: &[f64],
        g: &[f64],
        rows: &[f64],
        values: &[f64],
        limits: &[f64],
        offsets: &[f64],
        damping: f64,
    ) -> Vec<f64> {
        let n = x.len();
        if n == 0
            || lo.len() != n
            || hi.len() != n
            || h.len() != n * n
            || g.len() != n
            || rows.len() != values.len() * n
            || limits.len() != offsets.len() * n
        {
            return vec![];
        }
        // The supplied rows are equalities for this subproblem. Additional
        // faces use the outward normal of an inequality (a d + b <= 0).
        // A bound that blocked the first step need not be active at the
        // optimum, especially when many variables start on a box corner.
        let (mut a, mut b) = (rows.to_vec(), values.to_vec());
        let mut multipliers = vec![];
        let mut active = Vec::<usize>::new();
        let mut used = vec![false; n + offsets.len()];
        let mut anchor = vec![0.; n];
        let mut best = vec![];
        let dual_tol = 1e-10 * g.iter().fold(1_f64, |scale, v| scale.max(v.abs()));
        // Bound the work even for dependent or numerically degenerate faces.
        for _ in 0..4 * (used.len() + 1) {
            multipliers.clear();
            let sol =
                super::solve_qp_with_duals(h, n, g, &a, b.len(), &b, damping, &mut multipliers);
            if sol.len() != n + 1 || sol.iter().any(|v| !v.is_finite()) {
                break;
            }
            let mut fraction = 1.;
            let mut face = None;
            for i in 0..n {
                if used[i] {
                    continue;
                }
                let step = sol[i] - anchor[i];
                let (edge, sign) = if step < 0. { (lo[i], -1.) } else { (hi[i], 1.) };
                let slack = sign * (edge - x[i] - anchor[i]);
                if step != 0. && slack < fraction * step.abs() {
                    fraction = (slack / step.abs()).max(0.);
                    face = Some((i, sign, sign * (x[i] - edge)));
                }
            }
            for (k, row) in limits.chunks_exact(n).enumerate() {
                if used[n + k] {
                    continue;
                }
                let mut slack = -offsets[k];
                let mut slope = 0.;
                for i in 0..n {
                    slack -= row[i] * anchor[i];
                    slope += row[i] * (sol[i] - anchor[i]);
                }
                if slope > 0. && slack < fraction * slope {
                    fraction = (slack / slope).max(0.);
                    face = Some((n + k, 1., offsets[k]));
                }
            }
            if let Some((i, sign, offset)) = face {
                if b.len() >= n {
                    // Existing equality constraints can already span the box.
                    return if best.is_empty() { sol } else { best };
                }
                for j in 0..n {
                    anchor[j] += fraction * (sol[j] - anchor[j]);
                }
                used[i] = true;
                active.push(i);
                if i < n {
                    let p = a.len();
                    a.resize(p + n, 0.);
                    a[p + i] = sign;
                } else {
                    let p = (i - n) * n;
                    a.extend_from_slice(&limits[p..p + n]);
                }
                b.push(offset);
                continue;
            }
            // KKT complementarity: a negative multiplier indicates an inward
            // descent direction. Release one such face, keeping the last
            // feasible point as the origin for the next blocking test.
            let release = active
                .iter()
                .enumerate()
                .filter(|&(_, &i)| i >= n || lo[i] != hi[i])
                .map(|(j, _)| (j, multipliers[values.len() + j]))
                .filter(|&(_, lambda)| lambda < -dual_tol)
                .min_by(|p, q| p.1.total_cmp(&q.1));
            let Some((j, _)) = release else { return sol };
            anchor.copy_from_slice(&sol[..n]);
            best = sol;
            used[active.remove(j)] = false;
            let k = values.len() + j;
            a.drain(k * n..(k + 1) * n);
            b.remove(k);
        }
        best
    }
}

#[wasm_bindgen]
impl OptimizerLoop {
    // Marquardt diagonal with a Levenberg floor; a geodesic correction
    // shares this system, but has its own right hand side.
    pub fn lm_step(h: &[f64], rhs: &[f64], lambda: f64, scales: &[f64], radius: f64) -> Vec<f64> {
        let n = rhs.len();
        if h.len() != n * n || n == 0 || scales.len() != n {
            return vec![];
        }
        let mut matrix = h.to_vec();
        for i in 0..n {
            let d = matrix[i * n + i];
            matrix[i * n + i] = d + lambda * if d > 0. && d.is_finite() { d } else { 1. } + lambda;
        }
        let mut step = super::solve_spd_linear_system(&matrix, n, rhs);
        if step.iter().any(|d| !d.is_finite()) {
            return vec![];
        }
        let mut norm = 0_f64;
        for (d, s) in step.iter().zip(scales) {
            norm = norm.max((d / if *s == 0. { 1. } else { *s }).abs());
        }
        if norm.is_finite() && norm > radius && norm > 0. {
            let factor = radius / norm;
            for v in &mut step {
                *v *= factor;
            }
        }
        step
    }

    pub fn predict(h: &[f64], g: &[f64], step: &[f64]) -> f64 {
        let n = g.len();
        if n == 0 || h.len() != n * n || step.len() != n {
            return f64::NAN;
        }
        let mut linear = 0.;
        let mut quadratic = 0.;
        for (i, row) in h.chunks_exact(n).enumerate() {
            linear += step[i] * g[i];
            quadratic += step[i] * row.iter().zip(step).map(|(a, d)| a * d).sum::<f64>();
        }
        -(linear + 0.5 * quadratic)
    }
    pub fn lm_accept(cost: f64, trial: f64) -> bool {
        trial.is_finite() && trial < cost
    }
    pub fn lm_damping(lambda: f64, rho: f64, up: f64, down: f64) -> f64 {
        let gain = if rho > 1e-4 {
            down.max((1. - (2. * rho - 1.).powi(3)).clamp(1. / 3., 1.))
        } else {
            up
        };
        (lambda * gain).max(1e-18)
    }
    pub fn augmented(c: &[f64], lambda: &[f64], mu: f64, violation: f64) -> Vec<f64> {
        let mu = mu.max(1.);
        let beta = if violation < 0.01 {
            10.
        } else if violation < 0.1 {
            30.
        } else {
            100.
        };
        c.iter()
            .enumerate()
            .map(|(i, v)| {
                let shift = v + lambda.get(i).copied().unwrap_or(0.).max(0.) / mu;
                let t = beta * shift;
                let smooth = if t > 20. {
                    shift
                } else {
                    (1. + t.exp()).ln() / beta
                };
                mu.sqrt() * smooth
            })
            .collect()
    }
    pub fn al_due(&self, slow: bool, severe: bool, interval: u32, rejects: u32) -> bool {
        let i = self.cursor.saturating_sub(1);
        rejects < 3 && (slow || (i > 0 && (i % 15 == 0 || (severe && i % interval.max(1) == 0))))
    }
    pub fn al_update(
        c: &[f64],
        lambda: &[f64],
        mu: f64,
        violation: f64,
        stagnation: u32,
    ) -> Vec<f64> {
        let mut next: Vec<_> = c
            .iter()
            .enumerate()
            .map(|(i, v)| (lambda.get(i).copied().unwrap_or(0.) + mu * v).max(0.))
            .collect();
        let gain: f64 = if violation < 0.01 {
            1.
        } else if violation > 100. {
            1.2
        } else if violation > 20. {
            1.12
        } else if violation > 5. {
            1.08
        } else if violation < 1. {
            1.1
        } else {
            1.2
        };
        let gain = if stagnation > 3 {
            (gain * 1.2).max(1.1)
        } else {
            gain
        };
        next.push((mu * gain).clamp(1., 1e5));
        next
    }

    pub fn cd_candidates(x: f64, previous: f64, fraction: f64, minimum: f64) -> Vec<f64> {
        let step = if previous.is_finite() {
            previous
        } else {
            minimum.max(x.abs() * fraction)
        };
        vec![x + step, x - step]
    }
    pub fn prefer(
        feasible: bool,
        violation: f64,
        score: f64,
        old_feasible: bool,
        old_violation: f64,
        old_score: f64,
    ) -> bool {
        if feasible != old_feasible {
            return feasible;
        }
        if !feasible {
            if violation < old_violation - 1e-12 {
                return true;
            }
            if violation > old_violation + 1e-12 {
                return false;
            }
        }
        score < old_score - 1e-12
    }
    pub fn cd_shrink(step: f64, decay: f64, minimum: f64) -> f64 {
        minimum.max(step * decay)
    }
    pub fn cd_done(steps: &[f64], minimum: f64, stall: u32, limit: u32) -> bool {
        stall >= limit || steps.iter().all(|step| *step <= minimum * 1.01)
    }
}

#[cfg(test)]
mod local_methods {
    use super::OptimizerLoop as Run;
    #[test]
    fn lm_step_and_decrease() {
        let d = Run::lm_step(&[1., 0., 0., 1.], &[1., 2.], 0.5, &[1., 1.], 0.5);
        assert!((d[1] - 0.5).abs() < 1e-12 && (d[0] - 0.25).abs() < 1e-12);
        assert!(Run::lm_accept(1., 0.9));
        assert!(!Run::lm_accept(1., f64::NAN));
        assert_eq!(Run::predict(&[2.], &[-2.], &[1.]), 1.);
    }
    #[test]
    fn al_active_and_slack() {
        let a = Run::augmented(&[1., -1.], &[2., 0.], 4., 1.);
        assert_eq!(a, vec![3., 0.]);
        assert_eq!(
            Run::al_update(&[1., -1.], &[2., 0.], 4., 1., 0),
            vec![6., 0., 4.8]
        );
        let mut r = Run::new(16);
        for _ in 0..16 {
            r.next_iteration(false, 0., 1.);
        }
        assert!(r.al_due(false, false, 10, 0));
        assert!(!r.al_due(false, false, 10, 3));
    }
    #[test]
    fn cd_feasibility_first_and_step_decay() {
        assert!(Run::prefer(true, 0., 4., false, 1., 1.));
        assert!(Run::prefer(false, 1., 4., false, 2., 1.));
        assert!(!Run::prefer(true, 0., 4., true, 0., 4.));
        assert_eq!(Run::cd_candidates(-4., f64::NAN, 0.5, 0.1), vec![-2., -6.]);
        assert_eq!(Run::cd_shrink(1., 0.5, 0.6), 0.6);
        assert!(Run::cd_done(&[0.5, 0.5], 0.5, 1, 10));
    }
}

struct Minimum {
    center: Vec<f64>,
    widths: Vec<f64>,
    height: f64,
}

// The outer loop selects by the original objective, never by the temporary
// repulsion term that is active only within the current local search.
#[wasm_bindgen]
pub struct EscapeSearch {
    remaining: u32,
    inner: u32,
    budget: u32,
    consumed: u32,
    best: f64,
    minima: Vec<Minimum>,
}
#[wasm_bindgen]
impl EscapeSearch {
    #[wasm_bindgen(constructor)]
    pub fn new(loops: u32, inner: u32, total: u32) -> Self {
        Self {
            remaining: loops,
            inner,
            budget: if total == 0 { u32::MAX } else { total },
            consumed: 0,
            best: f64::INFINITY,
            minima: vec![],
        }
    }
    pub fn next_budget(&self, stopped: bool) -> u32 {
        if stopped || self.remaining == 0 {
            return 0;
        }
        self.inner.min(self.budget.saturating_sub(self.consumed))
    }
    pub fn complete(&mut self, used: u32, score: f64, aborted: bool) -> bool {
        self.remaining = if used == 0 || aborted {
            0
        } else {
            self.remaining.saturating_sub(1)
        };
        self.consumed = self.consumed.saturating_add(used);
        if score.is_finite() && score < self.best {
            self.best = score;
            true
        } else {
            false
        }
    }
    pub fn remember(
        &mut self,
        center: &[f64],
        scales: &[f64],
        width: f64,
        score: f64,
        factor: f64,
        floor: f64,
    ) -> bool {
        if !score.is_finite()
            || !factor.is_finite()
            || factor <= 0.
            || !floor.is_finite()
            || floor < 0.
            || !width.is_finite()
            || width <= 0.
            || center.is_empty()
            || center.len() != scales.len()
            || center.iter().any(|v| !v.is_finite())
            || self
                .minima
                .first()
                .is_some_and(|m| m.center.len() != center.len())
        {
            return false;
        }
        let height = (score.abs() * factor).max(floor);
        let widths: Vec<_> = scales.iter().map(|s| s * width).collect();
        if !(height > 0. && height.is_finite()) || widths.iter().any(|v| !v.is_finite() || *v <= 0.)
        {
            return false;
        }
        self.minima.push(Minimum {
            center: center.to_vec(),
            widths,
            height,
        });
        true
    }
    /// Each minimum contributes its own least-squares residual. Appending
    /// sqrt(sum(penalties)) instead gives a different Gauss-Newton matrix.
    /// Layout: total penalty, then one residual (or one gradient row) per well.
    pub fn terms(&self, x: &[f64], gradient: bool) -> Vec<f64> {
        if x.iter().any(|v| !v.is_finite()) {
            return vec![];
        }
        let mut out = vec![0.0];
        for m in &self.minima {
            if x.len() != m.center.len() {
                return vec![];
            }
            let mut d2 = 0.;
            for ((v, c), w) in x.iter().zip(&m.center).zip(&m.widths) {
                let z = (v - c) / w;
                d2 += z * z;
            }
            let shape = (-0.5 * d2).exp();
            let r = m.height.sqrt() * shape;
            out[0] += m.height * shape * shape;
            if gradient {
                for ((v, c), w) in x.iter().zip(&m.center).zip(&m.widths) {
                    out.push(if r == 0. { 0. } else { -r * ((v - c) / w) / w });
                }
            } else {
                out.push(r);
            }
        }
        if out.iter().all(|v| v.is_finite()) {
            out
        } else {
            vec![]
        }
    }
    pub fn penalty(&self, x: &[f64]) -> f64 {
        self.terms(x, false).first().copied().unwrap_or(f64::NAN)
    }

    /// The gradient vanishes at the centre of a Gaussian. Probe opposite
    /// sides in normalized coordinates, changing direction on each restart.
    /// The host still has to restore nonlinear limits and trace the rays.
    pub fn departure(&self, x: &[f64], bounds: &[f64], trial: u32) -> Vec<f64> {
        let Some(m) = self.minima.last() else {
            return vec![];
        };
        let n = x.len();
        if n == 0 || n != m.center.len() || 2 * n != bounds.len() || trial >= 6 {
            return vec![];
        }
        let mut point = x.to_vec();
        let delta = if trial % 2 == 0 { 1. } else { -1. } * [0.05, 0.02, 0.005][trial as usize / 2];
        for j in 0..n {
            let i = (self.minima.len() - 1 + j + trial as usize / 2) % n;
            let (lo, hi) = (bounds[2 * i], bounds[2 * i + 1]);
            if lo.is_nan() || hi.is_nan() || lo > hi || !x[i].is_finite() {
                return vec![];
            }
            let proposed = (x[i] + delta * m.widths[i]).clamp(lo, hi);
            if proposed.is_finite() && (proposed - x[i]).abs() > 1e-12 * m.widths[i] {
                point[i] = proposed;
                return point;
            }
        }
        vec![]
    }
}
#[cfg(test)]
mod global_methods {
    use super::EscapeSearch;
    #[test]
    fn budget_best_and_cancellation() {
        let mut s = EscapeSearch::new(4, 4, 6);
        assert_eq!(s.next_budget(false), 4);
        assert!(s.complete(4, 10., false));
        assert_eq!(s.next_budget(false), 2);
        assert!(!s.complete(2, 12., false));
        assert_eq!(s.next_budget(false), 0);
        let mut s = EscapeSearch::new(2, 4, 0);
        assert_eq!(s.next_budget(true), 0);
        assert!(s.complete(4, 3., false));
        assert_eq!(s.next_budget(false), 4);
        assert!(!s.complete(4, 4., false));
        assert_eq!(s.next_budget(false), 0);
        let mut s = EscapeSearch::new(3, 4, 0);
        s.complete(0, 0., false);
        assert_eq!(s.next_budget(false), 0);
        let mut s = EscapeSearch::new(3, 4, 0);
        s.complete(1, 2., true);
        assert_eq!(s.next_budget(false), 0);
    }
    #[test]
    fn independent_residuals_and_jacobians() {
        let mut s = EscapeSearch::new(3, 10, 0);
        assert!(s.remember(&[2., -1.], &[2., 0.25], 0.5, 16., 0.25, 1.));
        assert!(s.remember(&[1., -0.5], &[1., 1.], 1., 9., 1., 1.));
        let x = [1.8, -0.9];
        let r = s.terms(&x, false);
        let g = s.terms(&x, true);
        assert_eq!(r.len(), 3);
        assert_eq!(g.len(), 5);
        let expected = 4. * (-0.68f64).exp() + 9. * (-0.8f64).exp();
        assert!((r[0] - expected).abs() < 1e-13);
        for i in 0..2 {
            let (mut a, mut b) = (x, x);
            let h = 1e-6;
            a[i] += h;
            b[i] -= h;
            let (p, q) = (s.terms(&a, false), s.terms(&b, false));
            let mut dp = 0.;
            for j in 0..2 {
                let grad = g[1 + j * 2 + i];
                assert!((grad - (p[j + 1] - q[j + 1]) / (2. * h)).abs() < 1e-8);
                dp += 2. * r[1 + j] * grad;
            }
            assert!((dp - (p[0] - q[0]) / (2. * h)).abs() < 1e-8);
        }
        assert!(s.terms(&[1.], true).is_empty());
        assert!(s.terms(&[f64::NAN, 0.], true).is_empty());
        assert!(s.terms(&[f64::MAX, 0.], true).iter().all(|&a| a == 0.));
    }
    #[test]
    fn exit_stationary_basin_with_bounded_restart() {
        let mut s = EscapeSearch::new(2, 10, 0);
        assert!(!s.remember(&[0.], &[1.], 1., f64::NAN, 1., 1.));
        assert!(s.remember(&[0.], &[1.], 1., 3., 1., 1.));
        assert_eq!(s.terms(&[0.], true)[1], 0.);
        assert!(s.departure(&[0.], &[-1., 0.], 0).is_empty());
        let x = s.departure(&[0.], &[-1., 0.], 1)[0];
        assert!(x < 0. && x >= -1.);
        assert!(s.penalty(&[x]) + x * x < s.penalty(&[0.]));
        assert!(s.departure(&[0.], &[1., -1.], 1).is_empty());
    }
    #[test]
    fn gaussian_minima() {
        let mut s = EscapeSearch::new(2, 4, 0);
        assert_eq!(s.penalty(&[2., 1.]), 0.);
        assert!(s.remember(&[2., 1.], &[2., 1.], 0.5, 10., 0.3, 1.));
        assert_eq!(s.penalty(&[2., 1.]), 3.);
        assert!((s.penalty(&[3., 1.]) - 3. / std::f64::consts::E).abs() < 1e-13);
        assert!(s.remember(&[2., 1.], &[2., 1.], 0.5, 0., 0.3, 1.));
        assert_eq!(s.penalty(&[2., 1.]), 4.);
        assert!(s.penalty(&[2.]).is_nan());
    }
}

#[wasm_bindgen]
impl OptimizerLoop {
    // Recovery uses a paired merit probe when the primary SQP step failed.
    // Select the better feasible side and compute the central derivative.
    pub fn recovery_probe(best: f64, plus: f64, minus: f64, h: f64) -> Vec<f64> {
        let p = plus.is_finite() && plus < best;
        let m = minus.is_finite() && minus < if p { plus } else { best };
        let derivative = if plus.is_finite() && minus.is_finite() && h > 0. {
            (plus - minus) / (2. * h)
        } else {
            0.
        };
        vec![
            if m {
                -1.
            } else if p {
                1.
            } else {
                0.
            },
            derivative,
        ]
    }

    pub fn relinearize(base: &[f64], jac: &[f64], step: &[f64], actual: &[f64]) -> bool {
        if step.is_empty() || actual.len() > base.len() || jac.len() != actual.len() * step.len() {
            return true;
        }
        let mut err2 = 0.;
        let mut norm2 = 0.;
        for (i, row) in jac.chunks_exact(step.len()).enumerate() {
            let prediction = row
                .iter()
                .zip(step)
                .fold(base[i], |v, (slope, d)| v + slope * d);
            err2 += (actual[i] - prediction).powi(2);
            norm2 += actual[i].powi(2);
        }
        err2 > 0.2_f64.powi(2) * norm2
    }
}

#[cfg(test)]
mod recovery {
    use super::OptimizerLoop as Run;
    #[test]
    fn fallback_and_model_error() {
        assert_eq!(Run::recovery_probe(2., 1., 0.5, 0.25), vec![-1., 1.]);
        assert_eq!(
            Run::recovery_probe(2., 1., f64::INFINITY, 0.25),
            vec![1., 0.]
        );
        assert_eq!(Run::recovery_probe(1., 2., 2., 0.25), vec![0., 0.]);
        assert!(!Run::relinearize(&[2., 3.], &[2.], &[1.], &[4.]));
        assert!(Run::relinearize(&[2., 3.], &[2.], &[1.], &[3.]));
    }
}

#[cfg(test)]
mod tests {
    use super::OptimizerLoop as Run;
    #[test]
    fn limit_stop_timeout_and_lookahead() {
        let mut r = Run::new(1);
        assert_eq!(r.next_iteration(false, 0., 1.), 0);
        assert_eq!(r.next_iteration(false, 0., 1.), -1);
        assert_eq!(Run::new(9).next_iteration(true, 0., 1.), -1);
        assert_eq!(Run::new(9).next_iteration(false, 1., 1.), -1);
        r.start_search(3, true);
        assert_eq!(r.next_alpha(false, false), 1.);
        assert_eq!(r.next_alpha(false, false), 0.5);
        assert_eq!(r.next_alpha(true, false), 0.);
        r.start_search(2, true);
        assert_eq!(r.next_alpha(false, false), 1.);
        assert_eq!(r.next_alpha(true, true), 1.5);
        assert_eq!(r.next_alpha(true, true), 2.);
        assert_eq!(r.next_alpha(true, true), 0.);
    }
    #[test]
    fn corner_can_release_an_earlier_bound_but_keeps_required_rows() {
        // Without releasing the first bound, the step is zero for both
        // coordinates. The constrained minimum is (0.5, 0) or its reflection.
        for sign in [-1., 1.] {
            let (lo, hi) = if sign > 0. { (0., 3.) } else { (-3., 0.) };
            let sol = Run::box_qp(
                &[0.; 3],
                &[lo, lo, -1.],
                &[hi, hi, 1.],
                &[2., -1., 0., -1., 2., 0., 0., 0., 1.],
                &[-sign, 4. * sign, 2.],
                &[0., 0., 1.],
                &[0.],
                &[],
                &[],
                1e-9,
            );
            assert!((sol[0] - sign * 0.5).abs() < 1e-8);
            assert!(sol[1].abs() < 1e-8 && sol[2].abs() < 1e-8);
            assert!((sol[3] - 0.25).abs() < 1e-8);
        }
        // An inactive linear limit can become the next blocking face.
        let sol = Run::box_qp(
            &[0., 0.],
            &[0., 0.],
            &[3., 3.],
            &[2., -1., -1., 2.],
            &[-1., 4.],
            &[],
            &[],
            &[1., 0.],
            &[-0.125],
            1e-9,
        );
        assert!((sol[0] - 0.125).abs() < 1e-8 && sol[1].abs() < 1e-8);
    }

    #[test]
    fn active_faces_and_sparse_derivatives() {
        assert_eq!(Run::bounded_step(1., 0.25, 0., 1.), -0.25);
        assert_eq!(Run::bounded_step(1., 0.25, 1., 1.), 0.);
        assert_eq!(
            Run::difference_columns(&[2., 4.], &[3., 2.], -0.5, &[1]),
            vec![4.]
        );
        let sol = Run::box_qp(
            &[0., 0.],
            &[-5., -5.],
            &[1., 5.],
            &[1., 0., 0., 1.],
            &[-2., -3.],
            &[],
            &[],
            &[0., 1.],
            &[-2.],
            1e-8,
        );
        assert!((sol[0] - 1.).abs() < 1e-8 && (sol[1] - 2.).abs() < 1e-8);
        assert!(!Run::accept(
            1., 1., 1., 0., 0., 0., true, false, true, false, false, 1.
        ));
        assert!(!Run::accept(
            1.,
            1.,
            0.,
            0.,
            f64::NAN,
            0.,
            true,
            true,
            true,
            true,
            false,
            1.
        ));
    }
}
