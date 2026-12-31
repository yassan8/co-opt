// Adapted from Jacob Williams' Modern Fortran SLSQP 1.6.0 (e28b14fc).
// Copyright (c) 2016-2025 Jacob Williams, (c) 1988 Dieter Kraft,
// (c) 1994 Association for Computing Machinery. See LICENSE in this directory.
//! Double precision SLSQP, based on slsqp_core.f90 (slsqpb, lsq, lsei,
//! lsi, ldp, nnls, ldl). This is the positive-accuracy, inexact line search
//! path with the Lawson–Hanson solver. Rust owns each solve, including the
//! bounded numerical derivatives. The host only evaluates optical prescriptions.
//!
//! c[0..meq] = 0, c[meq..] >= 0. Box bounds are handled separately.
//! The first entry of each sample is the scalar objective.
mod hessian;
mod least_squares;
#[cfg(test)]
mod tests;

use hessian::Hessian;
use least_squares::lsq;
use wasm_bindgen::prelude::*;

fn dot(a: &[f64], b: &[f64]) -> f64 {
    debug_assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn norm(a: &[f64]) -> f64 {
    let s = dot(a, a);
    if s.is_normal() {
        s.sqrt()
    } else {
        a.iter().fold(0., |n, x| n.hypot(*x))
    }
}
fn penalty(v: &[f64], eq: usize, mu: Option<&[f64]>) -> f64 {
    v[1..]
        .iter()
        .enumerate()
        .map(|(j, &c)| {
            let violation = if j < eq { c.abs() } else { (-c).max(0.) };
            violation * mu.map_or(1., |p| p[j])
        })
        .sum()
}
fn lagrangian(j: &[Vec<f64>], lambda: &[f64]) -> Vec<f64> {
    let mut g = j[0].clone();
    for (row, &dual) in j[1..].iter().zip(lambda) {
        for (g, a) in g.iter_mut().zip(row) {
            *g -= a * dual;
        }
    }
    g
}
struct Update {
    lambda: Vec<f64>,
    grad: Vec<f64>,
    step: Vec<f64>,
}

struct Direction {
    update: Update,
    slope: f64,
    merit: f64,
    augmented: bool,
}
struct Solver {
    n: usize,
    eq: usize,
    accuracy: f64,
    limit: u32,
    iterations: u32,
    resets: u32,
    recoveries: u32,
    hessian: Hessian,
    mu: Vec<f64>,
    previous: Option<Update>,
    relaxed: bool,
}
impl Solver {
    fn new(n: usize, eq: usize, limit: u32, accuracy: f64) -> Self {
        Self {
            n,
            eq,
            limit,
            accuracy,
            iterations: 0,
            resets: 1,
            recoveries: 0,
            hessian: Hessian::identity(n),
            mu: vec![],
            previous: None,
            relaxed: false,
        }
    }
    fn reset(&mut self) -> Result<(), i32> {
        self.resets += 1;
        if self.resets > 5 {
            return Err(if self.relaxed { 0 } else { 8 });
        }
        self.hessian = Hessian::identity(self.n);
        Ok(())
    }

    /// One major SQP iteration, including recovery with a bounded slack
    /// variable if the ordinary linearization has no feasible point.
    fn direction(
        &mut self,
        values: &[f64],
        jac: &[Vec<f64>],
        bounds: &[[f64; 2]],
    ) -> Result<Direction, i32> {
        if self.eq > self.n || values.len() <= self.eq {
            return Err(2);
        }
        self.mu.resize(values.len() - 1, 0.);
        if let Some(old) = self.previous.take() {
            let mut y = lagrangian(jac, &old.lambda);
            for (yi, gi) in y.iter_mut().zip(old.grad) {
                *yi -= gi;
            }
            if !self.hessian.update(&old.step, y) {
                self.reset()?;
            }
        }
        loop {
            if self.iterations >= self.limit {
                return Err(9);
            }
            self.iterations += 1;
            let solve = |slack| lsq(&self.hessian, jac, values, self.eq, bounds, slack);
            let (step, lambda, relaxation, augmented) = match solve(None) {
                Ok((s, r)) => (s, r, 1., false),
                Err(code) if code == 4 || (code == 6 && self.n == self.eq) => {
                    self.recoveries += 1;
                    let mut weight = 100.;
                    let (mut s, r) = loop {
                        match solve(Some(weight)) {
                            Err(4) if weight < 1e7 => weight *= 10.,
                            result => break result?,
                        }
                    };
                    let loss = s.pop().unwrap().clamp(0., 1.);
                    (s, r, 1. - loss, true)
                }
                Err(code) => return Err(code),
            };
            let gs = dot(&jac[0], &step);
            let mut stationarity = gs.abs();
            for (i, &dual) in lambda.iter().enumerate() {
                let a = dual.abs();
                self.mu[i] = a.max(0.5 * (self.mu[i] + a));
                stationarity += a * values[1 + i].abs();
            }
            let violation = penalty(values, self.eq, None);
            if !augmented && stationarity < self.accuracy && violation < self.accuracy {
                return Err(0);
            }
            let cost = penalty(values, self.eq, Some(&self.mu));
            let slope = gs - cost * relaxation;
            let merit = values[0] + cost;
            if !slope.is_finite() || !merit.is_finite() {
                return Err(11);
            }
            if slope < 0. {
                let grad = lagrangian(jac, &lambda);
                return Ok(Direction {
                    update: Update { lambda, grad, step },
                    merit,
                    slope,
                    augmented,
                });
            }
            self.reset()?;
        }
    }

    fn accepted(&mut self, dir: Direction, old: &[f64], new: &[f64]) -> bool {
        let change = (old[0] - new[0]).abs();
        let violation = penalty(new, self.eq, None);
        let step = norm(&dir.update.step);
        let converged = |tol| !dir.augmented && violation < tol && (change < tol || step < tol);
        self.relaxed = converged(10. * self.accuracy);
        self.previous = Some(dir.update);
        converged(self.accuracy)
    }
}

// One call requests a single prescription. No pointers to host memory
// survive a return, and two optimizations cannot share working arrays.
enum Phase {
    Initial,
    Probe {
        column: usize,
        delta: f64,
        attempt: u8,
    },
    Trial {
        direction: Direction,
        line: u8,
    },
    Accepted {
        converged: bool,
    },
    Done(i32),
}
struct Driver {
    solver: Solver,
    phase: Phase,
    scale: Vec<f64>,
    limits: Vec<[f64; 2]>,
    x: Vec<f64>,
    requested: Vec<f64>,
    values: Vec<f64>,
    jac: Vec<Vec<f64>>,
    probe: Option<(f64, Vec<f64>)>,
    accepted: u32,
    evaluations: u32,
    backtracks: u32,
    invalid: u32,
    previous_stall: bool,
    local_differences: bool,
}
impl Driver {
    fn new(
        x: &[f64],
        bounds: &[f64],
        scale: &[f64],
        eq: usize,
        limit: u32,
        accuracy: f64,
    ) -> Result<Self, i32> {
        let n = x.len();
        if n == 0
            || n > 2048
            || limit == 0
            || !accuracy.is_finite()
            || accuracy <= 0.
            || bounds.len() != 2 * n
            || scale.len() != n
            || !scale.iter().all(|v| v.is_finite() && *v > 0.)
        {
            return Err(11);
        }
        if eq > n {
            return Err(2);
        }
        let mut limits = Vec::with_capacity(n);
        for (i, pair) in bounds.chunks_exact(2).enumerate() {
            if !(x[i].is_finite() && pair[0] <= x[i] && x[i] <= pair[1]) {
                return Err(11);
            }
            limits.push([pair[0], pair[1]]);
        }
        Ok(Self {
            solver: Solver::new(n, eq, limit, accuracy),
            phase: Phase::Initial,
            scale: scale.to_vec(),
            limits,
            x: x.to_vec(),
            requested: x.to_vec(),
            values: vec![],
            jac: vec![],
            probe: None,
            accepted: 0,
            evaluations: 0,
            backtracks: 0,
            invalid: 0,
            previous_stall: false,
            local_differences: false,
        })
    }

    fn steps(&self) -> Vec<[f64; 2]> {
        self.limits
            .iter()
            .enumerate()
            .map(|(i, &[l, h])| {
                [
                    (l - self.x[i]) / self.scale[i],
                    (h - self.x[i]) / self.scale[i],
                ]
            })
            .collect()
    }
    fn trial(&mut self, dir: Direction, line: u8) -> Phase {
        for (i, &d) in dir.update.step.iter().enumerate() {
            let [l, h] = self.limits[i];
            self.requested[i] = (self.x[i] + self.scale[i] * d).clamp(l, h);
        }
        Phase::Trial {
            direction: dir,
            line,
        }
    }

    fn perturbation(&self, col: usize, attempt: u8) -> Option<(f64, f64)> {
        let [l, h] = self.limits[col];
        let x = self.x[col];
        let inc = self.scale[col]
            * if self.local_differences {
                f64::EPSILON.sqrt()
            } else {
                f64::EPSILON.cbrt()
            };
        // Keep a representable probe for a large offset and small scale.
        let inc = inc.max(4. * f64::EPSILON * x.abs());
        let sign = if h - x >= x - l { 1. } else { -1. };
        let d = inc
            * 0.1_f64.powi(i32::from(attempt / 2))
            * if attempt % 2 == 0 { sign } else { -sign };
        let q = (x + d).clamp(l, h);
        let delta = (q - x) / self.scale[col];
        if q.is_finite() && delta != 0. && ((q - x).abs() >= d.abs() * 0.5 || attempt >= 6) {
            Some((q, delta))
        } else {
            None
        }
    }

    // Prefer central differences. Near a bound use a legal one-sided probe.
    // Retry the opposite side and smaller distances when a ray cannot be traced.
    fn next_probe(&mut self, mut col: usize, mut attempt: u8) -> Phase {
        while col < self.x.len() {
            let [l, h] = self.limits[col];
            if l < h {
                while attempt < 8 {
                    if let Some((q, delta)) = self.perturbation(col, attempt) {
                        self.requested.clone_from(&self.x);
                        self.requested[col] = q;
                        return Phase::Probe {
                            column: col,
                            delta,
                            attempt,
                        };
                    }
                    attempt += 1;
                    if self.probe.is_some() {
                        break;
                    }
                }
                if let Some((dx, v)) = self.probe.take() {
                    for j in 0..v.len() {
                        self.jac[j][col] = (v[j] - self.values[j]) / dx;
                    }
                } else {
                    return Phase::Done(10);
                }
            }
            col += 1;
            attempt = 0;
        }
        if self.jac.iter().flatten().any(|v| !v.is_finite()) {
            return Phase::Done(11);
        }
        let bounds = self.steps();
        match self.solver.direction(&self.values, &self.jac, &bounds) {
            Ok(d) => self.trial(d, 1),
            Err(code) => Phase::Done(code),
        }
    }

    fn feed(&mut self, v: &[f64]) -> Phase {
        let phase = std::mem::replace(&mut self.phase, Phase::Done(11));
        if let Phase::Done(code) = phase {
            return Phase::Done(code);
        }
        if let Phase::Accepted { converged } = phase {
            if !v.is_empty() {
                return Phase::Done(11);
            }
            if converged {
                return Phase::Done(0);
            }
            if self.solver.iterations >= self.solver.limit {
                return Phase::Done(9);
            }
            return self.next_probe(0, 0);
        }
        self.evaluations += 1;
        if !v.is_empty() && !self.values.is_empty() && v.len() != self.values.len() {
            return Phase::Done(11);
        }
        let valid = !v.is_empty() && v.iter().all(|x| x.is_finite());
        if !valid {
            self.invalid += 1;
        }
        match phase {
            Phase::Initial => {
                if !valid {
                    return Phase::Done(10);
                }
                if v.len() <= self.solver.eq || self.x.len().saturating_mul(v.len()) > 4_000_000 {
                    return Phase::Done(11);
                }
                self.values = v.to_vec();
                self.jac = vec![vec![0.; self.x.len()]; v.len()];
                self.next_probe(0, 0)
            }
            Phase::Probe {
                column,
                delta,
                attempt,
            } => {
                if let Some((d, a)) = self.probe.take() {
                    for i in 0..a.len() {
                        let first = (a[i] - self.values[i]) / d;
                        self.jac[i][column] = if valid {
                            let second = (v[i] - self.values[i]) / delta;
                            (d * second - delta * first) / (d - delta)
                        } else {
                            first
                        };
                    }
                    self.next_probe(column + 1, 0)
                } else if !valid {
                    self.next_probe(column, attempt + 1)
                } else if attempt % 2 == 0 {
                    self.probe = Some((delta, v.to_vec()));
                    self.next_probe(column, attempt + 1)
                } else {
                    for i in 0..v.len() {
                        self.jac[i][column] = (v[i] - self.values[i]) / delta;
                    }
                    self.next_probe(column + 1, 0)
                }
            }
            Phase::Trial {
                mut direction,
                line,
            } => {
                let change = if valid {
                    v[0] + penalty(v, self.solver.eq, Some(&self.solver.mu)) - direction.merit
                } else {
                    f64::INFINITY
                };
                // At a fully determined equality solution, the gain in the L1
                // penalty can exactly cancel the objective increase. Do not
                // backtrack from a feasible correction for an unresolvable
                // Armijo decrease. The ordinary convergence tests still apply.
                let roundoff = 4. * f64::EPSILON * direction.merit.abs();
                let closes_gap = valid
                    && !direction.augmented
                    && self.solver.eq == self.x.len()
                    && direction.slope.abs() <= roundoff
                    && change.abs() <= roundoff
                    && norm(&direction.update.step) <= f64::EPSILON.sqrt()
                    && penalty(&self.values, self.solver.eq, None) >= self.solver.accuracy
                    && penalty(v, self.solver.eq, None) < self.solver.accuracy;
                if change.is_finite()
                    && (change <= direction.slope / 10. || line > 10 || closes_gap)
                {
                    // At an aperture boundary, a finite difference may
                    // gain or lose a ray. Two forced steps smaller than the
                    // probe while still infeasible signal a bad local model.
                    // Rebuild it once on a shorter stencil, preserving the
                    // real merit, constraints, counts and iteration budget.
                    let stalled = !self.local_differences
                        && line > 10
                        && change > direction.slope / 10.
                        && norm(&direction.update.step) < f64::EPSILON.cbrt()
                        && penalty(v, self.solver.eq, None) >= self.solver.accuracy;
                    let converged = self.solver.accepted(direction, &self.values, v);
                    if stalled && self.previous_stall && !converged {
                        self.local_differences = true;
                        self.solver.hessian = Hessian::identity(self.solver.n);
                        self.solver.previous = None;
                        self.solver.mu.fill(0.);
                        self.solver.relaxed = false;
                    }
                    self.previous_stall = stalled;
                    self.x.clone_from(&self.requested);
                    self.values.copy_from_slice(v);
                    self.accepted += 1;
                    return Phase::Accepted { converged };
                }
                if line > 10 {
                    return Phase::Done(10);
                }
                let alpha = if change.is_finite() {
                    (direction.slope / (2. * (direction.slope - change))).clamp(0.1, 1.)
                } else {
                    0.1
                };
                for s in &mut direction.update.step {
                    *s *= alpha;
                }
                direction.slope *= alpha;
                self.backtracks += 1;
                self.trial(direction, line + 1)
            }
            _ => unreachable!(),
        }
    }
    fn advance(&mut self, values: &[f64]) -> Vec<f64> {
        self.phase = self.feed(values);
        let (mode, x) = match &self.phase {
            Phase::Probe { .. } => (-1, &self.requested),
            Phase::Trial { .. } => (1, &self.requested),
            Phase::Accepted { .. } => (-2, &self.x),
            Phase::Done(code) => (*code, &self.x),
            Phase::Initial => unreachable!(),
        };
        let mut out = vec![
            mode as f64,
            self.solver.iterations as f64,
            self.accepted as f64,
            self.evaluations as f64,
            self.backtracks as f64,
            self.solver.recoveries as f64,
            self.invalid as f64,
        ];
        out.extend_from_slice(x);
        out
    }
}

/// Reverse communication protocol shared by Web and native Desktop.
/// Feed [objective, equalities..., inequalities...] at the initial point,
/// then at each requested point. Modes −1 and 1 request a derivative sample
/// and a line search sample respectively. Empty input rejects an invalid
/// trial. Mode −2 publishes an accepted point, acknowledged by empty input.
/// Zero means convergence, other positive terminal modes are diagnostics.
#[wasm_bindgen]
pub struct Slsqp {
    inner: Result<Box<Driver>, i32>,
}
#[wasm_bindgen]
impl Slsqp {
    #[wasm_bindgen(constructor)]
    pub fn new(
        x: &[f64],
        bounds: &[f64],
        scale: &[f64],
        eq: u32,
        limit: u32,
        accuracy: f64,
    ) -> Self {
        Self {
            inner: Driver::new(x, bounds, scale, eq as usize, limit, accuracy).map(Box::new),
        }
    }
    /// co-opt post-check. A converged point may be a few ulps outside
    /// an editor interval. At the iteration limit a nonlinear equality
    /// can also retain a small residual. Propose a local minimum-norm
    /// correction using the last Jacobian. Keep the termination code and
    /// require another unmodified optical evaluation before committing.
    pub fn refine(&self, point: &[f64], values: &[f64]) -> Vec<f64> {
        let Ok(d) = &self.inner else { return vec![] };
        let at_limit = matches!(d.phase, Phase::Done(9)) && d.accepted > 0;
        if !(matches!(d.phase, Phase::Done(0)) || at_limit)
            || point.len() != d.x.len()
            || values.len() != d.values.len()
            || values.len() <= 1
            || !values.iter().all(|v| v.is_finite())
            || (!at_limit && penalty(values, d.solver.eq, None) > 10. * d.solver.accuracy)
        {
            return vec![];
        }
        let mut bounds = Vec::with_capacity(point.len());
        for ((&x, &[lo, hi]), &scale) in point.iter().zip(&d.limits).zip(&d.scale) {
            if !(x.is_finite() && lo <= x && x <= hi) {
                return vec![];
            }
            bounds.push([(lo - x) / scale, (hi - x) / scale]);
        }
        let mut jac = d.jac.clone();
        jac[0].fill(0.);
        let mut rhs = values.to_vec();
        let metric = Hessian::identity(point.len());
        for j in d.solver.eq + 1..rhs.len() {
            // Allow for rounding while converting scaled steps back to
            // the original variables. Do not offset equalities.
            let size = jac[j]
                .iter()
                .enumerate()
                .map(|(i, g)| g.abs() * (1. + (point[i] / d.scale[i]).abs()))
                .sum::<f64>();
            rhs[j] -= 32. * f64::EPSILON * size;
        }
        let proposal = |r: &[f64]| lsq(&metric, &jac, r, d.solver.eq, &bounds, None);
        let Ok((step, _)) = proposal(&rhs).or_else(|_| proposal(values)) else {
            return vec![];
        };
        let radius = if at_limit {
            0.01
        } else {
            d.solver.accuracy.sqrt()
        };
        let distance = step
            .iter()
            .enumerate()
            .map(|(i, s)| (point[i] - d.x[i]) / d.scale[i] + s)
            .collect::<Vec<_>>();
        if !step.iter().all(|s| s.is_finite()) || norm(&distance) > radius {
            return vec![];
        }
        step.iter()
            .enumerate()
            .map(|(i, s)| {
                let [lo, hi] = d.limits[i];
                (point[i] + s * d.scale[i]).clamp(lo, hi)
            })
            .collect()
    }
    pub fn advance(&mut self, values: &[f64]) -> Vec<f64> {
        match &mut self.inner {
            Ok(driver) => driver.advance(values),
            Err(code) => vec![*code as f64, 0., 0., 0., 0., 0., 0.],
        }
    }
}

// Read-only lookahead. Never advance the optimizer with speculative values.
// A retry, a bound or an invalid ray can change the sequence of requests.
#[cfg(feature = "native-rayon")]
impl Slsqp {
    pub fn probe_batch(&self, limit: usize) -> Vec<Vec<f64>> {
        let Ok(driver) = &self.inner else {
            return vec![];
        };
        let Phase::Probe {
            column, attempt, ..
        } = driver.phase
        else {
            return vec![];
        };
        let mut points = vec![driver.requested.clone()];
        if attempt > 1 {
            return points;
        }
        for col in column..driver.x.len() {
            for side in 0..2 {
                if col == column && side <= attempt {
                    continue;
                }
                if points.len() >= limit {
                    return points;
                }
                if let Some((q, _)) = driver.perturbation(col, side) {
                    let mut x = driver.x.clone();
                    x[col] = q;
                    points.push(x);
                }
            }
        }
        points
    }
}
