//! Batched kernels for the Web merit editor and the optimizer.
//! Surface selection, wavelength choice and catalog interpolation belong to
//! the caller. All values here are f64, in the same units as the prescription.
use super::wasm_bindgen;

// Isolated lens groups need no stop. Preserve both principal rays in the
// same reduced-angle convention as the full-system calculation.
#[wasm_bindgen]
pub fn requirement_basis(steps: &[f64], mut height: f64, mut alpha: f64) -> Vec<f64> {
    if steps.is_empty() || steps.len() % 3 != 0 || steps.iter().any(|v| !v.is_finite()) {
        return vec![];
    }
    for (i, s) in steps.chunks_exact(3).enumerate() {
        if s[2] <= 0. {
            return vec![];
        }
        alpha += s[0] * height;
        if (i + 1) * 3 < steps.len() && s[1] > 0. {
            height -= s[1] * alpha / s[2];
        }
    }
    vec![height, alpha, steps[steps.len() - 1]]
}

// Rows contain surface power, distance to the next surface and outgoing index.
// Retain the arithmetic order of ray-paraxial.ts (finite object and infinity).
#[wasm_bindgen]
pub fn requirement_paraxial(
    steps: &[f64],
    stop: usize,
    diameter: f64,
    object: f64,
    image_gap: f64,
) -> Vec<f64> {
    if steps.is_empty()
        || steps.len() % 3 != 0
        || stop >= steps.len() / 3
        || !diameter.is_finite()
        || diameter <= 0.
        || !object.is_finite()
        || steps.iter().any(|x| !x.is_finite())
    {
        return vec![];
    }
    let mut alpha = if object != 0. { -1. / object } else { 0. };
    let mut h = 1.;
    let (mut infinity_h, mut infinity_alpha) = (1., 0.);
    let mut total = object;
    let mut entrance = [1., 0., 0., 1.];
    let mut exit = entrance;
    let last = steps.len() / 3 - 1;
    for (i, s) in steps.chunks_exact(3).enumerate() {
        let (power, gap, index) = (s[0], s[1], s[2]);
        if index <= 0. {
            return vec![];
        }
        total += gap;
        alpha += power * h;
        infinity_alpha += power * infinity_h;
        if i < last && gap > 0. {
            h -= gap * alpha / index;
            infinity_h -= gap * infinity_alpha / index;
        }
        let m = if i < stop { &mut entrance } else { &mut exit };
        let [a, b, c, d] = *m;
        let t = gap / index;
        *m = [
            (1. - t * power) * a - t * c,
            (1. - t * power) * b - t * d,
            power * a + c,
            power * b + d,
        ];
    }
    let fl = if infinity_alpha.abs() > 1e-10 {
        1. / infinity_alpha
    } else {
        0.
    };
    let bfl = if infinity_alpha.abs() > 1e-10 {
        infinity_h / infinity_alpha
    } else {
        0.
    };
    let imd = if alpha.abs() > 1e-10 { h / alpha } else { 0. };
    let efl = if alpha.abs() > 1e-12 { 1. / alpha } else { 0. };
    if entrance[0].abs() < 1e-12 || exit[3].abs() < 1e-12 {
        return vec![];
    }
    let enpm = 1. / entrance[0];
    let enpd = enpm.abs() * diameter;
    let enpp = -entrance[1] / entrance[0];
    let (exit_pos, bexp) = if stop == last {
        (0., 1.)
    } else {
        let n = steps[last * 3 + 2];
        let t = steps[last * 3 + 1] / n;
        let a = exit[0] + t * exit[2];
        let b = exit[1] + t * exit[3];
        let l = b * n / exit[3];
        (l, a - (l / n) * exit[2])
    };
    let expd = bexp.abs() * diameter;
    let pmag = if object > 0. && alpha.abs() > 1e-12 {
        (-1. / object) / alpha
    } else {
        0.
    };
    let working = if expd > 0. {
        (imd - exit_pos) / expd
    } else {
        0.
    };
    let obj_f = if pmag.abs() > 1e-12 {
        (working / pmag).abs()
    } else {
        0.
    };
    let img_f = if fl > 0. && enpd > 0. { fl / enpd } else { 0. };
    let na = if working.abs() > 1e-12 {
        1. / (2. * working)
    } else {
        0.
    };
    vec![
        fl,
        efl,
        bfl,
        imd,
        object,
        total + image_gap,
        bexp,
        expd,
        exit_pos - imd,
        enpd,
        enpp,
        enpm,
        pmag,
        obj_f,
        img_f,
        working,
        (na * pmag).abs(),
        na,
    ]
}

// row = flags, signed radius, thickness, effective gap, semidiameter, conic,
// then ten even or odd polynomial coefficients. NaN asks the editor to use
// its standard evaluation (including live-table recovery for missing cells).
const WIDTH: usize = 16;
const REAL: u32 = 1;
const GAP: u32 = 2;
const ELEMENT: u32 = 4;
const DISTANCE: u32 = 8;
const THICKNESS: u32 = 16;
const ATTACHED: u32 = 32;
const ODD: u32 = 64;
fn has(row: &[f64], flag: u32) -> bool {
    row[0] as u32 & flag != 0
}
fn sag(row: &[f64], height: f64) -> f64 {
    let radius = row[1];
    if !radius.is_finite() || radius == 0. {
        return 0.;
    }
    let r2 = height * height;
    let radicand = 1. - (1. + row[5]) * r2 / (radius.abs() * radius.abs());
    if radicand < 0. {
        return 0.;
    }
    let base = r2 / (radius.abs() * (1. + radicand.sqrt()));
    let mut extra = 0.;
    for (i, c) in row[6..].iter().enumerate() {
        if *c != 0. {
            extra += c * height.powi(2 * i as i32 + if has(row, ODD) { 3 } else { 4 });
        }
    }
    base.copysign(radius) + extra
}
fn edge(rows: &[f64], i: usize, height: f64, air: bool) -> f64 {
    let row = |j: usize| &rows[j * WIDTH..(j + 1) * WIDTH];
    let count = rows.len() / WIDTH;
    let r = row(i);
    let positive = |v: f64| v.is_finite() && v > 0.;
    if !air {
        let h = if positive(height) {
            height
        } else if positive(r[4]) {
            r[4]
        } else {
            10.
        };
        let back = if i + 1 < count && has(row(i + 1), REAL) {
            sag(row(i + 1), h)
        } else {
            0.
        };
        return r[2] - sag(r, h) - back;
    }
    if !has(r, GAP) {
        return f64::NAN;
    }
    let prev = if has(r, ATTACHED) && has(r, REAL) {
        Some(i)
    } else {
        (0..i).rev().find(|&j| has(row(j), REAL))
    };
    let next = (i + 1..count).find(|&j| has(row(j), REAL));
    let (Some(a), Some(b)) = (prev, next) else {
        return f64::NAN;
    };
    let h = if positive(height) {
        height
    } else {
        [row(a)[4], row(b)[4]]
            .into_iter()
            .filter(|v| positive(*v))
            .reduce(f64::min)
            .unwrap_or(10.)
    };
    r[3] - sag(row(a), h) + sag(row(b), h)
}

// Operations and flag layout are shared with geometryRequirement in the editor.
#[wasm_bindgen]
pub fn requirement_geometry(
    rows: &[f64],
    op: u32,
    start: usize,
    end: usize,
    maximum: bool,
    height: f64,
) -> f64 {
    if rows.is_empty() || rows.len() % WIDTH != 0 {
        return f64::NAN;
    }
    let n = rows.len() / WIDTH;
    let row = |i: usize| &rows[i * WIDTH..(i + 1) * WIDTH];
    if start >= n || end >= n {
        return f64::NAN;
    }
    match op {
        0 => return row(start)[3],
        1 => return row(start)[1].abs(),
        2 => {
            if start == end {
                return 0.;
            }
            return (start.min(end)..start.max(end))
                .map(row)
                .filter(|r| has(r, DISTANCE))
                .map(|r| r[3])
                .filter(|v| v.is_finite())
                .reduce(|a, b| a + b)
                .unwrap_or(f64::NAN);
        }
        3 | 4 => return edge(rows, start, height, op == 4),
        _ => {}
    }
    let mut result = f64::NAN;
    for (i, r) in rows.chunks_exact(WIDTH).enumerate() {
        let value = match op {
            5 if has(r, GAP) => r[3],
            6 if has(r, THICKNESS) => r[2],
            7 if has(r, REAL) => {
                if r[1].is_nan() || r[1].abs() <= 1e-12 || (maximum && r[1].is_infinite()) {
                    return f64::NAN;
                }
                r[1].abs()
            }
            8 if has(r, ELEMENT) => edge(rows, i, height, false),
            9 if has(r, GAP) => edge(rows, i, height, true),
            _ => continue,
        };
        if value.is_finite() {
            result = if maximum {
                result.max(value)
            } else {
                result.min(value)
            };
        }
    }
    result
}

// Modes: scalar, longitudinal (pupil coordinate, L), or (x,y) offsets.
// Return sufficient statistics so callers can combine orthogonal series
// without rounding intermediate RMS values or changing the order of sums.
#[wasm_bindgen]
pub fn requirement_statistics(data: &[f64], mode: u32) -> Vec<f64> {
    let mut sum = 0.;
    let mut squares = 0.;
    let mut weight = 0.;
    let mut max = 0_f64;
    let stride = if mode == 0 { 1 } else { 2 };
    if mode > 2 || data.len() % stride != 0 {
        return vec![];
    }
    for (i, p) in data.chunks_exact(stride).enumerate() {
        if p.iter().any(|v| !v.is_finite()) {
            continue;
        }
        if mode == 1 {
            if i == 0 {
                continue;
            }
            let w = 2. * p[0] * (p[0] - data[2 * i - 2]);
            sum += w * p[1];
            squares += w * p[1] * p[1];
            weight += w;
        } else {
            let r2 = p[0] * p[0] + if mode == 2 { p[1] * p[1] } else { 0. };
            max = max.max(r2);
            sum += p[0];
            squares += r2;
            weight += 1.;
        }
    }
    let mean = sum / weight;
    vec![
        weight,
        squares,
        (squares / weight).sqrt(),
        (squares / weight - mean * mean).max(0.).sqrt(),
        2. * max.sqrt(),
    ]
}

// Signed real-ray diagram values. Samples are triples (pupil or field,
// meridional or distortion, sagittal). Lengths arrive in mm. A missing ray
// breaks the polyline, it must never be interpreted as a perfect correction.
fn curve_at(curve: &[(f64, f64)], x: f64) -> f64 {
    if !x.is_finite() {
        return f64::NAN;
    }
    let i = curve.partition_point(|&(p, _)| p < x);
    for j in [i, i.saturating_sub(1)] {
        if let Some(&(u, v)) = curve.get(j) {
            if (u - x).abs() <= 1e-10 {
                return v;
            }
        }
    }
    if i == 0 || i >= curve.len() {
        return f64::NAN;
    }
    let (p, a) = curve[i - 1];
    let (q, b) = curve[i];
    a + (x - p) * (b - a) / (q - p)
}

/// 0 spherical, 1 meridional field curvature, 2 sagittal field curvature,
/// 3 astigmatic separation, 4 distortion (%), 5 even part of the transverse
/// fan (coma including higher orders), 6 signed meridional ray fan.
/// The first value is the requested ordinate. Remaining pairs are the
/// underlying diagram in normalized coordinates, shared with the editor.
#[wasm_bindgen]
pub fn requirement_curve(samples: &[f64], mode: u32, coordinate: f64) -> Vec<f64> {
    if mode > 6 || samples.len() % 3 != 0 || !coordinate.is_finite() {
        return vec![];
    }
    let field = (1..=4).contains(&mode);
    let scale = if field {
        samples
            .chunks_exact(3)
            .filter_map(|r| r[0].is_finite().then_some(r[0].abs()))
            .fold(0., f64::max)
    } else {
        1.
    };
    if scale <= 0. {
        return vec![];
    }
    let mut curve: Vec<_> = samples
        .chunks_exact(3)
        .filter_map(|r| {
            let u = if field { r[0].abs() / scale } else { r[0] };
            if !u.is_finite() || u.abs() > 1. + 1e-9 {
                return None;
            }
            let v = match mode {
                2 => r[2] * 1000.,
                3 => (r[1] - r[2]) * 1000.,
                4 => r[1],
                _ => r[1] * 1000.,
            };
            Some((u.clamp(-1., 1.), if v.is_finite() { v } else { f64::NAN }))
        })
        .collect();
    curve.sort_by(|a, b| a.0.total_cmp(&b.0));
    curve.dedup_by(|a, b| (a.0 - b.0).abs() <= 1e-12);
    if curve.len() < 2 {
        return vec![];
    }
    if mode == 5 {
        let zero = curve_at(&curve, 0.);
        // Merge the two sets of knots before interpolation. Unpaired edge
        // rays and missing centre rays cannot be used as coma measurements.
        let mut knots = curve.iter().map(|&(x, _)| x.abs()).collect::<Vec<_>>();
        knots.push(0.);
        knots.sort_by(f64::total_cmp);
        knots.dedup_by(|a, b| (*a - *b).abs() <= 1e-12);
        curve = knots
            .into_iter()
            .map(|x| {
                let even = (curve_at(&curve, x) + curve_at(&curve, -x)) * 0.5 - zero;
                (x, even)
            })
            .collect();
    }
    let mut result = Vec::with_capacity(1 + curve.len() * 2);
    result.push(curve_at(&curve, coordinate));
    for (x, y) in curve {
        result.extend([x, y]);
    }
    result
}

#[cfg(test)]
mod curve_tests {
    use super::*;
    #[test]
    fn real_ray_diagrams_keep_the_sign_and_units() {
        let r = [10., -0.004, 0.002, 0., 0., 0., 5., -0.003, 0.002];
        assert_eq!(requirement_curve(&r, 3, 0.75)[0], -5.5);
        assert_eq!(requirement_curve(&r, 1, 0.25)[0], -1.5);
        assert_eq!(requirement_curve(&r, 2, 0.5)[0], 2.);
        assert_eq!(requirement_curve(&r, 4, 1.)[0], -0.004);
        assert_eq!(
            requirement_curve(&[0., 0., 0., 1., -0.25, 0.], 0, 0.5)[0],
            -125.
        );
    }
    #[test]
    fn paired_coma_cancels_odd_terms_and_chief_offset() {
        let rays = [
            -1., 0.007, 0., -0.5, 0.005, 0., 0., 0.006, 0., 0.5, 0.011, 0., 1., 0.019, 0.,
        ];
        let y = requirement_curve(&rays, 5, 0.5);
        assert_eq!(y, vec![2., 0., 0., 0.5, 2., 1., 7.]);
        assert_eq!(requirement_curve(&rays, 6, -0.5)[0], 5.);
        assert!(requirement_curve(&rays[3..], 5, 0.8)[0].is_nan());
        assert!(
            requirement_curve(&[0., 0., 0., 0.5, f64::NAN, 0., 1., 1., 0.], 0, 0.7)[0].is_nan()
        );
        assert!(requirement_curve(&[0., 0.], 0, 0.).is_empty());
    }
}
