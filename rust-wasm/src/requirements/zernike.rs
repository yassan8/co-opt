//! Design requirement for the circular pupil. OPD input is in waves, not
//! length. Solve for piston and tilt together with the other terms, including
//! on an asymmetrically clipped pupil. Missing rays never enter the fit.
use super::wasm_bindgen;
use crate::{median_f64, solve_spd_linear_system_internal};
const MAX: usize = 45; // radial orders 0..8

// OSA storage. Plain integers keep the historical co-opt sequence
// 0, -|m|, +|m|. An explicit N prefix selects Noll's parity convention.
fn nm(j: usize) -> (usize, isize) {
    let mut n = 0;
    while (n + 1) * (n + 2) / 2 <= j {
        n += 1;
    }
    (n, (2 * j) as isize - (n * (n + 2)) as isize)
}
fn osa(index: usize, noll: bool) -> usize {
    let (n, _) = nm(index - 1);
    let offset = index - 1 - n * (n + 1) / 2;
    let abs = if n % 2 == 0 {
        2 * ((offset + 1) / 2)
    } else {
        1 + 2 * (offset / 2)
    };
    let positive = if noll {
        index % 2 == 0
    } else {
        offset % 2 == n % 2
    };
    let m = if positive {
        abs as isize
    } else {
        -(abs as isize)
    };
    ((n * (n + 2)) as isize + m) as usize / 2
}
#[derive(Clone, Copy)]
struct Term {
    n: usize,
    m: isize,
    coeff: [f64; 5],
}
impl Term {
    fn new(j: usize) -> Self {
        let (n, m) = nm(j);
        let a = m.unsigned_abs();
        let norm = if a == 0 {
            ((n + 1) as f64).sqrt()
        } else {
            ((2 * n + 2) as f64).sqrt()
        };
        let fac = [1., 1., 2., 6., 24., 120., 720., 5040., 40320.];
        let mut coeff = [0.; 5];
        for k in 0..=(n - a) / 2 {
            let sign = if k % 2 == 0 { 1. } else { -1. };
            coeff[k] =
                norm * sign * fac[n - k] / (fac[k] * fac[(n + a) / 2 - k] * fac[(n - a) / 2 - k]);
        }
        Self { n, m, coeff }
    }
    fn at(&self, r: f64, theta: f64) -> f64 {
        let a = self.m.unsigned_abs();
        let mut radial = 0.;
        for k in 0..=(self.n - a) / 2 {
            radial = radial * r * r + self.coeff[k];
        }
        let phase = a as f64 * theta;
        radial * r.powi(a as i32) * if self.m < 0 { phase.sin() } else { phase.cos() }
    }
}

fn reject_outliers(data: &mut Vec<[f64; 3]>, sigma: f64, floor: f64, min_points: f64) {
    if sigma <= 0. || (data.len() as f64) < min_points.max(10.) {
        return;
    }
    let median = median_f64(data.iter().map(|p| p[2]).collect());
    let mad = median_f64(data.iter().map(|p| (p[2] - median).abs()).collect());
    if !(mad > 0.) {
        return;
    }
    let limit = (sigma * 1.4826 * mad).max(floor);
    let keep = |p: &&[f64; 3]| (p[2] - median).abs() <= limit;
    if data.iter().filter(keep).count() >= 10 {
        data.retain(|p| keep(&p));
    }
}

// Deterministic partial normal equations. A fixed block size makes the
// grouping independent of thread count and common to WASM and native runs.
fn fit(points: &[[f64; 3]], count: usize) -> Option<Vec<f64>> {
    let terms: Vec<Term> = (0..count).map(Term::new).collect();
    const BLOCK: usize = 4096;
    let stride = count * (count + 1);
    let mut partial = vec![0.; points.len().div_ceil(BLOCK) * stride];
    crate::parallel::records(&mut partial, stride, 2, |block, buf| {
        let start = block * BLOCK;
        let mut v = [0.; MAX];
        for &[r, theta, z] in &points[start..(start + BLOCK).min(points.len())] {
            for (i, t) in terms.iter().enumerate() {
                let a = t.at(r, theta);
                v[i] = a;
                for j in 0..=i {
                    buf[i * count + j] += a * v[j];
                }
                buf[count * count + i] += a * z;
            }
        }
    });
    let mut matrix = vec![0.; stride];
    for buf in partial.chunks_exact(stride) {
        for (a, x) in matrix.iter_mut().zip(buf) {
            *a += x;
        }
    }
    for i in 0..count {
        for j in 0..i {
            matrix[j * count + i] = matrix[i * count + j];
        }
    }
    let (lhs, rhs) = matrix.split_at(count * count);
    let mut c = solve_spd_linear_system_internal(lhs, count, rhs)?;
    // Refit the residual on the original samples. Summed normal equations
    // alone lose significant digits with high orders on a partially lit pupil.
    let mut residuals = vec![0.; points.len().div_ceil(BLOCK) * count];
    crate::parallel::records(&mut residuals, count, 2, |block, buf| {
        let start = block * BLOCK;
        let mut row = [0.; MAX];
        for &[r, theta, z] in &points[start..(start + BLOCK).min(points.len())] {
            let mut residual = z;
            for (i, t) in terms.iter().enumerate() {
                row[i] = t.at(r, theta);
                residual -= row[i] * c[i];
            }
            for i in 0..count {
                buf[i] += row[i] * residual;
            }
        }
    });
    let mut projected = vec![0.; count];
    for samples in residuals.chunks_exact(count) {
        for (p, s) in projected.iter_mut().zip(samples) {
            *p += s;
        }
    }
    let adjustment = solve_spd_linear_system_internal(lhs, count, &projected)?;
    for (v, d) in c.iter_mut().zip(adjustment) {
        *v += d;
    }
    Some(c)
}

// Keep the ordinary seven-option operand response compact. The analysis view
// requests an eighth flag (1) for diagnostics on the *same* input grid.
// Append finite count, three (RMS, PV, maximum magnitude) tuples in waves
// and the reconstructed, edge-inclusive grid. Report all measured points,
// including any omitted by robust fitting, so a bad fit cannot hide a peak.
fn pupil(i: usize, size: usize) -> Option<(f64, f64)> {
    let x = 2. * (i % size) as f64 / (size - 1) as f64 - 1.;
    let y = 2. * (i / size) as f64 / (size - 1) as f64 - 1.;
    let r = x.hypot(y);
    (r <= 1. + 1e-12).then(|| (r.min(1.), y.atan2(x)))
}
fn compare_wavefront(out: &mut Vec<f64>, grid: &[f64], size: usize) {
    let terms: Vec<_> = out[3..]
        .iter()
        .enumerate()
        .map(|(j, &c)| (Term::new(j), c))
        .collect();
    let offset = out.len();
    out.resize(offset + 10 + grid.len(), f64::NAN);
    let (head, map) = out.split_at_mut(offset + 10);
    crate::parallel::records(map, size, 64, |row, line| {
        for (col, w) in line.iter_mut().enumerate() {
            let i = row * size + col;
            if !grid[i].is_finite() {
                continue;
            }
            if let Some((r, theta)) = pupil(i, size) {
                *w = terms.iter().map(|(t, c)| c * t.at(r, theta)).sum();
            }
        }
    });
    let mut count = 0;
    let mut stats = [(0.0_f64, f64::INFINITY, f64::NEG_INFINITY); 3];
    for (&a, &b) in grid.iter().zip(map.iter()) {
        if !b.is_finite() {
            continue;
        }
        count += 1;
        for ((ss, lo, hi), value) in stats.iter_mut().zip([a, b, a - b]) {
            *ss += value * value;
            *lo = lo.min(value);
            *hi = hi.max(value);
        }
    }
    head[offset] = count as f64;
    for (dst, (ss, lo, hi)) in head[offset + 1..].chunks_exact_mut(3).zip(stats) {
        dst.copy_from_slice(&[(ss / count as f64).sqrt(), hi - lo, lo.abs().max(hi.abs())]);
    }
}

/// Options: coefficient number (0 = RSS, no piston/tilt), Noll flag,
/// MAD multiplier (zero disables), absolute floor in waves, minimum samples,
/// order safety factor and optional rotational symmetry. Outputs in λ, µm,
/// retained sample count and OSA coefficients in waves.
#[wasm_bindgen]
pub fn requirement_zernike(grid: &[f64], size: usize, wl: f64, options: &[f64]) -> Vec<f64> {
    if !(4..=4096).contains(&size)
        || grid.len() != size * size
        || !wl.is_finite()
        || wl <= 0.
        || (options.len() != 7 && !(options.len() == 8 && options[7] == 1.))
        || options.iter().any(|v| !v.is_finite())
        || !(0.0..=37.).contains(&options[0])
        || options[0].fract() != 0.
        || options[5] <= 0.
    {
        return vec![];
    }
    let index = options[0] as usize;
    let j = if index > 0 {
        osa(index, options[1] != 0.)
    } else {
        0
    };
    let mut pts = Vec::new();
    for (i, &z) in grid.iter().enumerate() {
        if !z.is_finite() {
            continue;
        }
        if let Some((r, theta)) = pupil(i, size) {
            pts.push([r, theta, z]);
        }
    }
    reject_outliers(&mut pts, options[2], options[3], options[4]);
    let order = 8_usize.min((pts.len() as f64 / options[5]).sqrt().floor() as usize);
    let terms = (order + 1) * (order + 2) / 2;
    if order < 2 || j >= terms || pts.len() < terms {
        return vec![];
    }
    let Some(mut c) = fit(&pts, terms) else {
        return vec![];
    };
    if options[6] != 0. {
        for (i, v) in c.iter_mut().enumerate() {
            if nm(i).1 != 0 {
                *v = 0.;
            }
        }
    }
    let v = if index == 0 {
        c[3..].iter().map(|x| x * x).sum::<f64>().sqrt()
    } else {
        c[j]
    };
    let mut out = vec![v, v * wl, pts.len() as f64];
    drop(pts);
    out.extend(c);
    if options.len() == 8 {
        compare_wavefront(&mut out, grid, size);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn comparison_reconstructs_each_sample_and_preserves_rejected_points() {
        let n = 33;
        let mut z = vec![f64::NAN; n * n];
        for (i, v) in z.iter_mut().enumerate() {
            let x = (i % n) as f64 / 16. - 1.;
            let y = (i / n) as f64 / 16. - 1.;
            // The clipped segment and nonzero odd component catch image flips.
            if x > -0.65 && i % 19 != 0 {
                *v = 0.07 + 0.19 * y - 0.13 * x * y + 0.28 * (x * x + y * y);
            }
        }
        let mid = n * n / 2;
        z[mid] += 12.;
        let expected = z
            .iter()
            .enumerate()
            .filter(|(i, v)| v.is_finite() && pupil(*i, n).is_some())
            .count();
        let opts = [0., 0., 6., 0., 20., 3., 0., 1.];
        let fit = requirement_zernike(&z, n, 0.55, &opts[..7]);
        let full = requirement_zernike(&z, n, 0.55, &opts);
        assert_eq!(fit.len(), 48);
        assert_eq!(fit[2] as usize, expected - 1);
        assert_eq!(&full[..48], fit.as_slice());
        assert_eq!(full[48] as usize, expected);
        assert!((full[55] - 12. / (expected as f64).sqrt()).abs() < 1e-11);
        assert!((full[56] - 12.).abs() < 1e-11);
        assert!((full[57] - 12.).abs() < 1e-11);
        assert_eq!(full.len(), 58 + n * n);
        for (i, &w) in full[58..].iter().enumerate() {
            if !z[i].is_finite() || pupil(i, n).is_none() {
                assert!(w.is_nan());
                continue;
            }
            let diff = if i == mid { 12. } else { 0. };
            assert!((z[i] - w - diff).abs() < 1e-11);
        }
        assert!(requirement_zernike(&z, n, 0.55, &[0., 0., 6., 0., 20., 3., 0., 2.]).is_empty());
    }

    #[test]
    fn indexing_and_missing_samples() {
        assert_eq!(
            (1..=15).map(|i| osa(i, true)).collect::<Vec<_>>(),
            vec![0, 2, 1, 4, 3, 5, 7, 8, 6, 9, 12, 13, 11, 14, 10]
        );
        assert_eq!(
            (1..=15).map(|i| osa(i, false)).collect::<Vec<_>>(),
            vec![0, 1, 2, 4, 3, 5, 7, 8, 6, 9, 12, 11, 13, 10, 14]
        );
        let n = 33;
        let mut z = vec![f64::NAN; n * n];
        for (i, v) in z.iter_mut().enumerate() {
            let x = (i % n) as f64 / 16. - 1.;
            let y = (i / n) as f64 / 16. - 1.;
            // Missing sector and samples. Joint fit must preserve the sign
            // and scale of defocus and both astigmatism orientations.
            if x > 0.6 || i % 13 == 3 {
                continue;
            }
            *v = 0.1 + x - 2. * y - 0.25 * 3_f64.sqrt() * (2. * (x * x + y * y) - 1.)
                + 0.11 * 6_f64.sqrt() * 2. * x * y
                + 0.06 * 6_f64.sqrt() * (x * x - y * y);
        }
        for (id, expected) in [
            (4., -0.25),
            (5., 0.11),
            (6., 0.06),
            (
                0.,
                (0.25_f64.powi(2) + 0.11_f64.powi(2) + 0.06_f64.powi(2)).sqrt(),
            ),
        ] {
            let r = requirement_zernike(&z, n, 0.55, &[id, 1., 0., 0., 20., 3., 0.]);
            assert!(
                (r[0] - expected).abs() < 1e-12,
                "index {id}: {} vs {expected}",
                r[0]
            );
            assert!((r[1] - expected * 0.55).abs() < 1e-12);
        }
        assert!(requirement_zernike(&z, n, 0.55, &[38., 1., 0., 0., 20., 3., 0.]).is_empty());
        assert!(
            requirement_zernike(&[f64::NAN; 64], 8, 0.55, &[4., 1., 0., 0., 20., 3., 0.])
                .is_empty()
        );
    }
}
