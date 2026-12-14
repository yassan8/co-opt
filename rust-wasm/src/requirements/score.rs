//! Limits are evaluated in prescription units. KKT needs *signed* residuals,
//! whereas the requirements table displays an unsigned violation.
//! Keep both in one calculation, including the equality roundoff allowance.
use super::wasm_bindgen;

#[wasm_bindgen]
pub fn requirement_limits(
    values: &[f64],
    op: u32,
    target: f64,
    tolerance: f64,
    weight: f64,
) -> Vec<f64> {
    if !target.is_finite() || !tolerance.is_finite() || !weight.is_finite() || op > 2 {
        return vec![];
    }
    let tol = tolerance.max(0.);
    let band = tol + 32. * f64::EPSILON * target.abs();
    let w = weight.max(0.);
    let mut result = Vec::with_capacity(values.len() * 6);
    for &current in values {
        if !current.is_finite() {
            result.extend([f64::NAN; 6]);
            continue;
        }
        let delta = current - target;
        // Preserve the exact order of operations at the boundary. In the
        // inequalities compare to the representable upper/lower bound.
        let (margin, upper, lower) = match op {
            1 => ((target + tol) - current, delta - tol, f64::NAN),
            2 => (current - (target - tol), -delta - tol, f64::NAN),
            _ => (band - delta.abs(), delta - band, -delta - band),
        };
        let violation = (-margin).max(0.);
        let residual = w.sqrt() * (violation / tol.max(1.));
        result.extend([violation, margin, w * violation, residual, upper, lower]);
    }
    result
}

/// Worst cell and root mean square across the requested field/wavelength grid.
/// The first invalid cell takes precedence over every valid cell.
#[wasm_bindgen]
pub fn requirement_conditions(pairs: &[f64], op: u32) -> Vec<f64> {
    if pairs.is_empty() || pairs.len() % 2 != 0 || op > 2 {
        return vec![];
    }
    let mut worst = 0;
    let mut sum = 0.;
    for (i, p) in pairs.chunks_exact(2).enumerate() {
        let (x, amount) = (p[0], p[1]);
        if !x.is_finite() || !amount.is_finite() {
            return vec![i as f64, f64::NAN];
        }
        let (old, v) = (pairs[2 * worst], pairs[2 * worst + 1]);
        if amount > v || (amount == v && if op == 2 { x < old } else { x > old }) {
            worst = i;
        }
        sum += x * x;
    }
    vec![worst as f64, (sum / (pairs.len() / 2) as f64).sqrt()]
}

/// Four operations on evaluated rows. A missing reference or undefined
/// quotient stays invalid. The editor maps this to its standard FAIL sentinel.
#[wasm_bindgen]
pub fn requirement_arithmetic(op: u32, left: f64, right: f64) -> f64 {
    if !left.is_finite() || !right.is_finite() {
        return f64::NAN;
    }
    match op {
        0 => left + right,
        1 => left - right,
        2 => left * right,
        3 if right.abs() > 1e-12 => left / right,
        _ => f64::NAN,
    }
}

#[wasm_bindgen]
pub fn requirement_weighted_mean(pairs: &[f64]) -> f64 {
    if pairs.len() % 2 != 0 {
        return f64::NAN;
    }
    let (mut total, mut weight) = (0., 0.);
    for p in pairs.chunks_exact(2) {
        if p[0].is_finite() && p[1].is_finite() && p[1] > 0. {
            total += p[0] * p[1];
            weight += p[1];
        }
    }
    if weight > 0. {
        total / weight
    } else {
        f64::NAN
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_bands_and_signed_residuals() {
        let v = requirement_limits(&[3., 8., f64::NAN], 1, 4., 2., 4.);
        assert_eq!(&v[0..5], &[0., 3., 0., 0., -3.]);
        assert_eq!(&v[6..11], &[2., -2., 8., 2., 2.]);
        assert!(v[12..].iter().all(|x| x.is_nan()));
        let g = requirement_limits(&[4., 2.], 2, 5., 1., 0.);
        assert_eq!(&g[0..5], &[0., 0., 0., 0., 0.]);
        assert_eq!(&g[6..11], &[2., -2., 0., 0., 2.]);
        let e = requirement_limits(&[5., 5.1, 5.2], 0, 5., 0.1, 9.);
        assert_eq!(e[0], 0.);
        assert_eq!(e[6], 0.);
        assert!((e[12] - 0.1).abs() < 1e-13);
        assert!(e[16] > 0. && e[17] < 0.);
        assert!(requirement_limits(&[1.], 9, 1., 0., 1.).is_empty());
    }
    #[test]
    fn conditions_and_math_preserve_invalid_and_zero() {
        let p = [3., 0., 4., 0.];
        let result = requirement_conditions(&p, 1);
        assert_eq!(result, [1., 12.5_f64.sqrt()]);
        assert_eq!(requirement_conditions(&p, 2)[0], 0.);
        let missing = requirement_conditions(&[0., 1., f64::NAN, 0., 5., 5.], 0);
        assert_eq!(missing[0], 1.);
        assert!(missing[1].is_nan());
        assert_eq!(requirement_arithmetic(1, 0., 3.), -3.);
        assert!(requirement_arithmetic(3, 4., -1e-13).is_nan());
        assert_eq!(requirement_weighted_mean(&[0., 1., 1., 3., 9., -1.]), 0.75);
        assert!(requirement_weighted_mean(&[1., 0.]).is_nan());
    }
}
