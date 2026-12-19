//! Limits are evaluated in prescription units. KKT needs *signed* residuals,
//! whereas the requirements table displays an unsigned violation.
//! Keep both in one calculation, including the equality roundoff allowance.
use super::wasm_bindgen;

fn assess(current: f64, op: u32, target: f64, tol: f64, w: f64) -> [f64; 6] {
    if !current.is_finite() {
        return [f64::NAN; 6];
    }
    let band = tol + 32. * f64::EPSILON * target.abs();
    let delta = current - target;
    // Preserve the exact order of operations at a representable bound.
    let (margin, upper, lower) = match op {
        1 => ((target + tol) - current, delta - tol, f64::NAN),
        2 => (current - (target - tol), -delta - tol, f64::NAN),
        _ => (band - delta.abs(), delta - band, -delta - band),
    };
    let violation = (-margin).max(0.);
    let residual = w.sqrt() * (violation / tol.max(1.));
    [violation, margin, w * violation, residual, upper, lower]
}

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
    let mut result = Vec::with_capacity(values.len() * 6);
    for &current in values {
        result.extend(assess(
            current,
            op,
            target,
            tolerance.max(0.),
            weight.max(0.),
        ));
    }
    result
}

/// Evaluate all measured operands of one optimizer point in a single call.
/// Layout per slot: current, comparison (0/1/2), target, tolerance, weight,
/// hard (0/1), condition group (0..N). Enumerate groups in encounter order.
/// Non-finite currents are failed trials. Invalid settings reject the request.
/// Output: squared cost, sum of worst linear contributions per condition,
/// N triples (amount, contribution, residual), then signed hard constraints.
#[wasm_bindgen]
pub fn requirement_sweep(rows: &[f64], penalty: f64) -> Vec<f64> {
    sweep::<7>(rows, penalty)
}

#[derive(Clone, Default)]
struct RowTotal {
    weight: Option<f64>,
    linear: f64,
    square: f64,
    count: usize,
}

/// Last two columns: editor row index and pooled RMS weight (-1 for a sum).
/// Keep the solver's residuals and signed constraints unchanged. Only slot 1
/// ranks candidates, in the same units and with the same groups as the editor.
#[wasm_bindgen]
pub fn requirement_table_sweep(rows: &[f64], penalty: f64) -> Vec<f64> {
    let mut result = sweep::<9>(rows, penalty);
    if result.is_empty() {
        return result;
    }
    let n = rows.len() / 9;
    // Each condition is represented by the scenario with the largest weighted
    // violation. A row can mix fields and wavelengths, never independent operands.
    let mut selected = vec![usize::MAX; n];
    let mut totals = vec![RowTotal::default(); n];
    for (i, p) in rows.chunks_exact(9).enumerate() {
        let condition = p[6] as usize;
        let row = p[7] as usize;
        if !p[7].is_finite()
            || p[7] != row as f64
            || row >= n
            || !p[8].is_finite()
            || (p[8] < 0. && p[8] != -1.)
            || (p[8] >= 0. && (p[1] == 2. || p[2] != 0. || p[3] != 0. || p[5] != 0.))
        {
            return vec![];
        }
        let total = &mut totals[row];
        if total.weight.is_some_and(|w| w != p[8]) {
            return vec![];
        }
        total.weight = Some(p[8]);
        let prev = selected[condition];
        if prev != usize::MAX {
            if rows[9 * prev + 7] != p[7] {
                return vec![];
            }
            if !rows[9 * prev].is_finite()
                || (p[0].is_finite() && result[3 + 3 * prev] >= result[3 + 3 * i])
            {
                continue;
            }
        }
        selected[condition] = i;
    }
    for i in selected.into_iter().filter(|&i| i != usize::MAX) {
        let r = &rows[9 * i..];
        let total = &mut totals[r[7] as usize];
        total.count += 1;
        total.linear += result[3 + 3 * i];
        if r[8] >= 0. {
            let value = if r[0].is_finite() { r[0] } else { penalty };
            total.square += value * value;
        }
    }
    result[1] = totals
        .into_iter()
        .map(|r| match r.weight {
            Some(weight) if weight >= 0. && r.count > 1 => {
                weight * (r.square / r.count as f64).sqrt()
            }
            _ => r.linear,
        })
        .sum();
    if result[1].is_finite() {
        result
    } else {
        vec![]
    }
}

fn sweep<const WIDTH: usize>(rows: &[f64], penalty: f64) -> Vec<f64> {
    if rows.is_empty() || rows.len() % WIDTH != 0 || !(penalty > 0. && penalty.is_finite()) {
        return vec![];
    }
    let n = rows.len() / WIDTH;
    let mut result = Vec::with_capacity(2 + 5 * n);
    result.resize(2 + 3 * n, 0.);
    let mut worst = vec![0_f64; if WIDTH == 7 { n } else { 0 }];
    for (i, p) in rows.chunks_exact(WIDTH).enumerate() {
        if !p[1..].iter().all(|v| v.is_finite())
            || !matches!(p[1], 0. | 1. | 2.)
            || p[4] < 0.
            || !matches!(p[5], 0. | 1.)
            || p[6] < 0.
            || p[6] >= n as f64
            || p[6].fract() != 0.
        {
            return vec![];
        }
        let code = p[1] as u32;
        let group = p[6] as usize;
        let weight = p[4];
        let scale = weight.sqrt();
        let score = assess(p[0], code, p[2], p[3].max(0.), weight);
        let valid = score[0].is_finite() && score[3].is_finite();
        let (amount, contribution, residual) = if valid {
            (score[0], score[2], score[3])
        } else {
            (penalty, penalty * weight, penalty * scale)
        };
        if WIDTH == 7 {
            worst[group] = worst[group].max(contribution);
        }
        result[0] += residual * residual;
        result[2 + 3 * i..5 + 3 * i].copy_from_slice(&[amount, contribution, residual]);
        if p[5] > 0. {
            result.push(if valid { scale * score[4] } else { penalty });
            if code == 0 {
                result.push(if valid { scale * score[5] } else { penalty });
            }
        }
    }
    result[1] = worst.iter().sum();
    if result.iter().all(|v| v.is_finite()) {
        result
    } else {
        vec![]
    }
}

#[test]
fn table_ranks_one_rms_per_row_and_keeps_every_signed_limit() {
    // Condition 0 selects 4 at scenario weight 2 ahead of 6 at weight 1.
    let mut rows = [
        6., 0., 0., 0., 2., 0., 0., 0., 2., 4., 0., 0., 0., 4., 0., 0., 0., 2., 3., 0., 0., 0., 2.,
        0., 1., 0., 2., 12., 1., 10., 0., 3., 0., 2., 1., -1., 2., 2., 3., 0., 4., 1., 3., 2., -1.,
    ];
    let r = requirement_table_sweep(&rows, 1000.);
    assert!((r[1] - (2. * 12.5_f64.sqrt() + 6. + 4.)).abs() < 1e-12);
    let linear: Vec<f64> = rows
        .chunks_exact(9)
        .flat_map(|p| p[..7].iter().copied())
        .collect();
    let original = requirement_sweep(&linear, 1000.);
    assert_eq!(r[0], original[0]);
    assert_eq!(&r[2..], &original[2..]);
    assert_eq!(r[17], 2.);
    rows[0] = f64::NAN;
    assert!(requirement_table_sweep(&rows, 1000.)[1] > 1000.);
    rows[0] = 6.;
    rows[7] = 1.;
    assert!(requirement_table_sweep(&rows, 1000.).is_empty());
    rows[7] = 5.;
    assert!(requirement_table_sweep(&rows, 1000.).is_empty());
    rows[7] = 0.;
    rows[8] = -2.;
    assert!(requirement_table_sweep(&rows, 1000.).is_empty());
    assert!(requirement_table_sweep(&rows[..44], 1000.).is_empty());
}

#[test]
fn table_ranking_does_not_multiply_a_spot_row_by_the_field_count() {
    let sweep = |r: f64, e: f64| {
        requirement_table_sweep(
            &[
                r, 0., 0., 0., 1., 0., 0., 0., 1., r, 0., 0., 0., 1., 0., 1., 0., 1., e, 1., 10.,
                0., 2., 0., 2., 1., -1.,
            ],
            1000.,
        )
    };
    let a = sweep(40., 10.);
    let b = sweep(30., 16.);
    assert_eq!(a[1], 40.);
    assert_eq!(b[1], 42.);
    assert!(b[0] < a[0]); // lower least-squares cost but worse editor total
}

#[test]
fn sweep_distinguishes_conditions_scenarios_and_invalid_trials() {
    let mut v = [
        5.,
        1.,
        3.,
        0.,
        4.,
        1.,
        0.,
        2.,
        2.,
        3.,
        0.,
        4.,
        1.,
        0.,
        9.,
        0.,
        6.,
        2.,
        9.,
        0.,
        1.,
        f64::NAN,
        0.,
        7.,
        2.,
        4.,
        1.,
        2.,
    ];
    let r = requirement_sweep(&v, 1000.);
    assert_eq!(r.len(), 18);
    assert_eq!(&r[2..8], &[2., 8., 4., 1., 4., 2.]);
    assert_eq!(&r[11..], &[1000., 4000., 2000., 4., 2., 1000., 1000.]);
    assert!((r[0] - 4000022.25).abs() < 1e-9 && (r[1] - 4017.).abs() < 1e-10);
    v[6] = 4.;
    assert!(requirement_sweep(&v, 1000.).is_empty());
    assert!(requirement_sweep(&v[1..], 1000.).is_empty());
}

/// Process a whole SQP probe, sharing one packed prescription. Rows consist
/// of [dimension code or -1, maximum flag or measured value, comparison,
/// target, tolerance, effective weight, hard flag, start, end, height].
/// The first block of output
/// contains the scaled residual for each measurement. It is followed by the
/// signed feasibility rows in the same order as the full merit evaluator.
/// Empty output always means "retry with full evaluation", never feasible.
#[wasm_bindgen]
pub fn requirement_probes(rows: &[f64], items: &[f64]) -> Vec<f64> {
    if items.is_empty() || items.len() % 10 != 0 {
        return Vec::new();
    }
    let n = items.len() / 10;
    let mut out = Vec::with_capacity(n * 3);
    out.resize(n, 0.);
    for (i, q) in items.chunks_exact(10).enumerate() {
        if !q.iter().all(|v| v.is_finite())
            || !matches!(q[2], 0. | 1. | 2.)
            || q[5] <= 0.
            || !matches!(q[6], 0. | 1.)
        {
            return Vec::new();
        }
        let value = match q[0] {
            -1. => q[1],
            code if (0.0..=9.0).contains(&code)
                && code.fract() == 0.
                && matches!(q[1], 0. | 1.)
                && q[7..=8]
                    .iter()
                    .all(|index| *index >= 0. && index.fract() == 0.) =>
            {
                let v = super::requirement_geometry(
                    rows,
                    code as u32,
                    q[7] as usize,
                    q[8] as usize,
                    q[1] > 0.,
                    q[9],
                );
                if (code == 0. && v.abs() <= 1e-12) || (code == 7. && v >= 1e8) {
                    return Vec::new();
                }
                v
            }
            _ => return Vec::new(),
        };
        let score = assess(value, q[2] as u32, q[3], q[4].max(0.), q[5]);
        out[i] = score[3];
        if q[6] > 0. {
            let scale = q[5].sqrt();
            out.push(scale * score[4]);
            if q[2] == 0. {
                out.push(scale * score[5])
            }
        }
    }
    if out.iter().all(|v| v.is_finite()) {
        out
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod probe_tests {
    use super::*;
    #[test]
    fn mixed_limits_match_individual_measurements_including_both_equality_sides() {
        let mut dims = vec![0.; super::super::WIDTH * 4];
        dims[16] = (super::super::REAL | super::super::THICKNESS) as f64;
        dims[18] = 0.75;
        dims[32] = (super::super::REAL | super::super::GAP) as f64;
        dims[35] = 0.35;
        let input = [
            -1., 1.99, 0., 2., 0.005, 4., 1., 0., 0., 0., 6., 0., 2., 0.8, 0., 2., 1., 0., 0., 0.,
            5., 1., 1., 0.3, 0., 5., 0., 0., 0., 0.,
        ];
        let q = requirement_probes(&dims, &input);
        let ct = [0., 0., 2., 0.4, 0., 1., 1., 2., 0., 0.];
        let single = requirement_probes(&dims, &ct);
        assert!((single[0] - 0.05).abs() < 1e-14 && single[0] == single[1]);
        let e = requirement_limits(&[1.99], 0, 2., 0.005, 4.);
        let t = requirement_limits(&[0.75], 2, 0.8, 0., 2.);
        let d = requirement_limits(&[0.35], 1, 0.3, 0., 5.);
        assert_eq!(
            q,
            vec![e[3], t[3], d[3], 2. * e[4], 2. * e[5], 2f64.sqrt() * t[4]]
        );
        for k in 0..input.len() {
            let mut broken = input;
            broken[k] = f64::NAN;
            assert!(requirement_probes(&dims, &broken).is_empty())
        }
        assert!(requirement_probes(&[], &input).is_empty());
        assert!(requirement_probes(&dims, &input[1..]).is_empty());
    }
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
