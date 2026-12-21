// Adapted from Jacob Williams' Modern Fortran SLSQP 1.6.0 (e28b14fc).
// Copyright (c) 2016-2025 Jacob Williams, (c) 1988 Dieter Kraft,
// (c) 1994 Association for Computing Machinery. See LICENSE in this directory.
//! Packed LDLᵀ factors. The SQP step needs the square root, never a matrix inverse.
use super::dot;

#[derive(Clone)]
pub(super) struct Hessian {
    n: usize,
    // Each column starts with D[j], followed by the strict lower part of L[:,j].
    ld: Vec<f64>,
}

impl Hessian {
    pub(super) fn identity(n: usize) -> Self {
        let mut ld = vec![0.; n * (n + 1) / 2];
        let mut k = 0;
        for j in 0..n {
            ld[k] = 1.;
            k += n - j;
        }
        Self { n, ld }
    }

    /// B=Eᵀ E and Eᵀ f=−g. Append a slack column only during feasibility recovery.
    pub(super) fn least_squares(&self, g: &[f64], slack: Option<f64>) -> (Vec<Vec<f64>>, Vec<f64>) {
        let n = self.n + usize::from(slack.is_some());
        let mut e = vec![vec![0.; n]; n];
        let mut f = vec![0.; n];
        let mut k = 0;
        for j in 0..self.n {
            let d = self.ld[k].sqrt();
            e[j][j] = d;
            for i in j + 1..self.n {
                e[j][i] = self.ld[k + i - j] * d;
            }
            let mut v = -g[j];
            for i in 0..j {
                v -= e[i][j] * f[i];
            }
            f[j] = v / d;
            k += self.n - j;
        }
        if let Some(d) = slack {
            e[self.n][self.n] = d;
        }
        (e, f)
    }

    fn product(&self, s: &[f64]) -> Vec<f64> {
        let mut k = 0;
        let mut v = vec![0.; self.n];
        for j in 0..self.n {
            let end = k + self.n - j;
            let d = self.ld[k] * (s[j] + dot(&self.ld[k + 1..end], &s[j + 1..]));
            v[j] += d;
            for i in j + 1..self.n {
                v[i] += self.ld[k + i - j] * d;
            }
            k = end;
        }
        v
    }

    /// Rank-one modification by sigma z zᵀ. For a downdate compute the
    /// sequence backwards first, avoiding cancellation at the last pivot.
    fn modify(&mut self, mut z: Vec<f64>, sigma: f64) -> bool {
        let n = self.n;
        let mut t = 1. / sigma;
        let mut work = Vec::new();
        let mut k = 0;
        if sigma < 0. {
            work = z.clone();
            for j in 0..n {
                let v = work[j];
                t += v * v / self.ld[k];
                for i in j + 1..n {
                    work[i] -= v * self.ld[k + i - j];
                }
                k += n - j;
            }
            if t >= 0. {
                t = f64::EPSILON / sigma;
            }
            for j in (0..n).rev() {
                k -= n - j;
                let u = work[j];
                work[j] = t;
                t -= u * u / self.ld[k];
            }
        }
        for j in 0..n {
            let v = z[j];
            let delta = v / self.ld[k];
            let next = if sigma < 0. { work[j] } else { t + delta * v };
            let alpha = next / t;
            self.ld[k] *= alpha;
            if !(self.ld[k] > 0. && self.ld[k].is_finite()) {
                return false;
            }
            let beta = delta / next;
            for i in j + 1..n {
                let l = &mut self.ld[k + i - j];
                if alpha > 4. {
                    let old = *l;
                    *l = t / next * old + beta * z[i];
                    z[i] -= v * old;
                } else {
                    z[i] -= v * *l;
                    *l += beta * z[i];
                }
            }
            k += n - j;
            t = next;
        }
        self.ld.iter().all(|v| v.is_finite())
    }

    /// Powell damping on the change in Lagrangian gradient.
    pub(super) fn update(&mut self, s: &[f64], mut y: Vec<f64>) -> bool {
        let bs = self.product(s);
        let sbs = dot(s, &bs);
        let mut sy = dot(s, &y);
        if !(sbs > 0. && sbs.is_finite() && sy.is_finite()) {
            return false;
        }
        if sy < 0.2 * sbs {
            let theta = 0.8 * sbs / (sbs - sy);
            for (v, &b) in y.iter_mut().zip(&bs) {
                *v = theta * *v + (1. - theta) * b;
            }
            sy = 0.2 * sbs;
        }
        self.modify(y, 1. / sy) && self.modify(bs, -1. / sbs)
    }
}
