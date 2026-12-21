// Adapted from Jacob Williams' Modern Fortran SLSQP 1.6.0 (e28b14fc).
// Copyright (c) 2016-2025 Jacob Williams, (c) 1988 Dieter Kraft,
// (c) 1994 Association for Computing Machinery. See LICENSE in this directory.
//! LSQ → LSEI → LSI → LDP → NNLS. Rows are mathematical rows except inside
//! NNLS, where a column represents one candidate active inequality.
use super::{dot, hessian::Hessian, norm};

type Matrix = Vec<Vec<f64>>;
type Solution = Result<(Vec<f64>, Vec<f64>), i32>;

// Unit Householder vector for z -> (+/-||z||, 0, ...).
fn reflector(z: &[f64]) -> Vec<f64> {
    if z.len() < 2 {
        return Vec::new();
    }
    let len = norm(z);
    if len == 0. {
        return Vec::new();
    }
    let mut v = z.iter().map(|x| x / len).collect::<Vec<_>>();
    v[0] += if z[0] > 0. { 1. } else { -1. };
    let factor = 1. / norm(&v);
    v.iter_mut().for_each(|x| *x *= factor);
    v
}
fn reflect(v: &[f64], z: &mut [f64]) {
    if v.is_empty() {
        return;
    }
    let d = 2. * dot(v, z);
    for (a, &b) in z.iter_mut().zip(v) {
        *a -= d * b;
    }
}

fn rotate(v: &mut [f64], i: usize, c: f64, s: f64) {
    let x = v[i];
    v[i] = c * x + s * v[i + 1];
    v[i + 1] = c * v[i + 1] - s * x;
}

/// Lawson–Hanson nonnegative least squares. Keep passive columns triangular.
/// A rejected dependent column must never disturb the accepted factorization.
fn nnls(mut cols: Matrix, mut b: Vec<f64>) -> Result<Vec<f64>, i32> {
    let n = cols.len();
    let mut order: Vec<_> = (0..n).collect();
    let mut x = vec![0.; n];
    let mut k = 0;
    let mut iterations = 0;
    'outer: while k < n && k < b.len() {
        let mut w: Vec<_> = order[k..]
            .iter()
            .map(|&j| dot(&b[k..], &cols[j][k..]))
            .collect();
        loop {
            let mut best = 0.;
            let mut pos = 0;
            for (i, &wi) in w.iter().enumerate() {
                if wi > best {
                    pos = i;
                    best = wi;
                }
            }
            if best <= 0. {
                break 'outer;
            }
            w[pos] = 0.;
            let j = order[k + pos];
            let col = &cols[j];
            let diag = norm(&col[k..]);
            if diag == 0. || diag * 0.01 < norm(&col[..k]) * f64::EPSILON {
                continue;
            }
            let h = reflector(&col[k..]);
            let mut z = b.clone();
            reflect(&h, &mut z[k..]);
            let pivot = if h.is_empty() {
                col[k]
            } else if col[k] > 0. {
                -diag
            } else {
                diag
            };
            if z[k] / pivot <= 0. || !pivot.is_finite() {
                continue;
            }
            b = z;
            order.swap(k, k + pos);
            for &q in &order[k + 1..] {
                reflect(&h, &mut cols[q][k..]);
            }
            cols[j][k] = pivot;
            cols[j][k + 1..].fill(0.);
            k += 1;
            break;
        }
        loop {
            iterations += 1;
            if iterations > 3 * n {
                return Err(3);
            }
            let mut z = b[..k].to_vec();
            for i in (0..k).rev() {
                let col = &cols[order[i]];
                let v = z[i] / col[i];
                if !v.is_finite() {
                    return Err(3);
                }
                z[i] = v;
                for a in 0..i {
                    z[a] -= col[a] * v;
                }
            }
            let mut hit = None;
            let mut alpha = 2.;
            for (i, &j) in order[..k].iter().enumerate() {
                if z[i] <= 0. {
                    let t = if x[j] == 0. { 0. } else { x[j] / (x[j] - z[i]) };
                    if t < alpha {
                        hit = Some(i);
                        alpha = t;
                    }
                }
            }
            if hit.is_none() {
                for (i, &j) in order[..k].iter().enumerate() {
                    x[j] = z[i];
                }
                continue 'outer;
            }
            for (i, &j) in order[..k].iter().enumerate() {
                x[j] += alpha * (z[i] - x[j]);
            }
            // After a variable hits zero, chase the bulge by Givens rotations.
            while let Some(pos) = hit {
                let removed = order[pos];
                x[removed] = 0.;
                for i in pos..k - 1 {
                    let j = order[i + 1];
                    order[i] = j;
                    let r = cols[j][i].hypot(cols[j][i + 1]);
                    if r == 0. {
                        return Err(3);
                    }
                    let (c, s) = (cols[j][i] / r, cols[j][i + 1] / r);
                    for col in &mut cols {
                        rotate(col, i, c, s);
                    }
                    rotate(&mut b, i, c, s);
                    cols[j][i] = r;
                    cols[j][i + 1] = 0.;
                }
                k -= 1;
                order[k] = removed;
                hit = order[..k].iter().position(|&j| x[j] <= 0.);
            }
            if k == 0 {
                continue 'outer;
            }
        }
    }
    Ok(x)
}

/// Minimum norm under G x ≥ h via the nonnegative dual problem.
fn ldp(g: &[Vec<f64>], h: &[f64], n: usize) -> Solution {
    if g.is_empty() {
        return Ok((vec![0.; n], vec![]));
    }
    let cols = g
        .iter()
        .zip(h)
        .map(|(row, &rhs)| {
            let mut c = row.clone();
            c.push(rhs);
            c
        })
        .collect();
    let mut b = vec![0.; n + 1];
    b[n] = 1.;
    let mut lambda = nnls(cols, b)?;
    let fac = 1. - dot(h, &lambda);
    if !fac.is_finite() || fac < f64::EPSILON {
        return Err(4);
    }
    let mut x = vec![0.; n];
    for (j, row) in g.iter().enumerate() {
        lambda[j] /= fac;
        for i in 0..n {
            x[i] += row[i] * lambda[j];
        }
    }
    Ok((x, lambda))
}

/// QR reduction to a least-distance problem. E has at least as many rows
/// as columns, including the equality-only case.
fn lsi(mut e: Matrix, mut f: Vec<f64>, mut g: Matrix, mut h: Vec<f64>) -> Solution {
    let n = e[0].len();
    let m = e.len();
    if n == 0 {
        // With a unique equality solution, do not clip it to a different
        // infeasible point. Ask the outer SQP for an augmented subproblem.
        return if h.iter().any(|&r| r > 64. * f64::EPSILON) {
            Err(4)
        } else {
            Ok((vec![], vec![0.; g.len()]))
        };
    }
    for j in 0..n {
        let mut col: Vec<_> = e[j..].iter().map(|r| r[j]).collect();
        let u = reflector(&col);
        for i in j..n {
            for k in j..m {
                col[k - j] = e[k][i];
            }
            reflect(&u, &mut col);
            for k in j..m {
                e[k][i] = col[k - j];
            }
        }
        reflect(&u, &mut f[j..]);
        let pivot = e[j][j].abs();
        if !pivot.is_finite() || pivot < f64::EPSILON {
            return Err(if g.is_empty() { 7 } else { 5 });
        }
    }
    for (i, row) in g.iter_mut().enumerate() {
        for j in 0..n {
            for k in 0..j {
                row[j] -= row[k] * e[k][j];
            }
            row[j] /= e[j][j];
        }
        h[i] -= dot(row, &f[..n]);
    }
    let (mut x, lambda) = ldp(&g, &h, n)?;
    for j in (0..n).rev() {
        x[j] = (x[j] + f[j] - dot(&e[j][j + 1..], &x[j + 1..])) / e[j][j];
    }
    Ok((x, lambda))
}

/// Eliminate equality rows by right Householder transformations. Recover
/// their multipliers from stationarity *before* returning to lens coordinates.
fn lsei(
    mut c: Matrix,
    d: &[f64],
    mut e: Matrix,
    f: &[f64],
    mut g: Matrix,
    mut h: Vec<f64>,
) -> Solution {
    let n = f.len();
    let eq = c.len();
    if eq > n {
        return Err(2);
    }
    let mut x = vec![0.; n];
    let mut reflectors = Vec::with_capacity(eq);
    for i in 0..eq {
        let u = reflector(&c[i][i..]);
        for row in c[i..].iter_mut().chain(&mut e).chain(&mut g) {
            reflect(&u, &mut row[i..]);
        }
        reflectors.push(u);
        if c[i][i].abs() < f64::EPSILON || !c[i][i].is_finite() {
            return Err(6);
        }
        x[i] = (d[i] - dot(&c[i][..i], &x[..i])) / c[i][i];
    }
    let tail = |rows: &[Vec<f64>]| rows.iter().map(|r| r[eq..].to_vec()).collect();
    let rhs = f
        .iter()
        .zip(&e)
        .map(|(&b, r)| b - dot(&r[..eq], &x[..eq]))
        .collect();
    for (b, r) in h.iter_mut().zip(&g) {
        *b -= dot(&r[..eq], &x[..eq]);
    }
    let (free, dual) = lsi(tail(&e), rhs, tail(&g), h)?;
    x[eq..].copy_from_slice(&free);
    let mut lambda = vec![0.; eq];
    if eq > 0 {
        let residual: Vec<_> = e.iter().zip(f).map(|(r, &b)| dot(r, &x) - b).collect();
        for i in (0..eq).rev() {
            let mut v = 0.;
            for (row, &t) in e.iter().zip(&residual) {
                v += row[i] * t;
            }
            for (row, &t) in g.iter().zip(&dual) {
                v -= row[i] * t;
            }
            for j in i + 1..eq {
                v -= c[j][i] * lambda[j];
            }
            lambda[i] = v / c[i][i];
            reflect(&reflectors[i], &mut x[i..]);
        }
    }
    lambda.extend(dual);
    if x.iter().chain(&lambda).all(|z| z.is_finite()) {
        Ok((x, lambda))
    } else {
        Err(5)
    }
}

/// Solve min || E s − f ||₂ subject to linearized constraints and step bounds.
/// A zero-row bound is omitted. In the inconsistent case a single extra
/// column and a positive diagonal let the solver relax the linearization.
pub(super) fn lsq(
    b: &Hessian,
    jac: &[Vec<f64>],
    values: &[f64],
    eq: usize,
    bounds: &[[f64; 2]],
    slack: Option<f64>,
) -> Solution {
    let (e, f) = b.least_squares(&jac[0], slack);
    let mut a = jac[1..].to_vec();
    let n = f.len();
    if slack.is_some() {
        for (j, row) in a.iter_mut().enumerate() {
            row.push(if j < eq {
                -values[j + 1]
            } else {
                (-values[j + 1]).max(0.)
            });
        }
    }
    let mut g = a.split_off(eq);
    let mut d: Vec<_> = values[1..].iter().map(|x| -x).collect();
    let mut h = d.split_off(eq);
    for sign in [1., -1.] {
        for j in 0..n {
            let limits = bounds.get(j).copied().unwrap_or([0., 1.]);
            let z = if sign > 0. { limits[0] } else { limits[1] };
            if z.is_finite() {
                let mut row = vec![0.; n];
                row[j] = sign;
                g.push(row);
                h.push(sign * z);
            }
        }
    }
    let (mut step, mut dual) = lsei(a, &d, e, &f, g, h)?;
    dual.truncate(values.len() - 1);
    for (s, &[lo, hi]) in step.iter_mut().zip(bounds) {
        *s = s.clamp(lo, hi);
    }
    Ok((step, dual))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nnls_with_nontrivial_active_set() {
        let cols = vec![vec![1., 1., 0.], vec![1., 0., 0.], vec![0., 1., 1.]];
        let x = nnls(cols, vec![2., 1., 2.]).unwrap();
        assert!(x[0].abs() < 1e-12 && (x[1] - 2.).abs() < 1e-12 && (x[2] - 1.5).abs() < 1e-12);
    }

    #[test]
    fn least_distance_inconsistent_and_nearly_parallel_constraints() {
        assert_eq!(ldp(&[vec![1.], vec![-1.]], &[3., -1.], 1).unwrap_err(), 4);
        let (x, y) = ldp(
            &[vec![1., 0.], vec![1., 1e-10], vec![0., 1.]],
            &[2., 1., 3.],
            2,
        )
        .unwrap();
        assert!((x[0] - 2.).abs() < 1e-12 && (x[1] - 3.).abs() < 1e-12);
        assert_eq!(y[1], 0.);
    }
}
