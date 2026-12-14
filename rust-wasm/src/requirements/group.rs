//! Isolated and connected prescription metrics. The caller resolves glass
//! names, surface selections and frame transforms; all dimensions are mm.
use super::{requirement_basis, wasm_bindgen};

/// Return the selected conjugate focal value, EFL, front and back focal
/// distances and both principal points. A reversed isolated prescription
/// respects the actual boundary media when a group ends in glass.
#[wasm_bindgen]
pub fn requirement_cardinal(forward: &[f64], reverse: &[f64], object: f64) -> Vec<f64> {
    let ray = requirement_basis(forward, 1., 0.);
    if ray.len() != 3 || ray[1].abs() <= 1e-12 {
        return vec![];
    }
    let (f, bfl) = (1. / ray[1], ray[0] / ray[1]);
    let conjugate = if object.is_finite() && object != 0. {
        let finite = requirement_basis(forward, 1., -1. / object);
        if finite[1].abs() > 1e-12 {
            1. / finite[1]
        } else {
            f64::NAN
        }
    } else {
        f
    };
    let back = requirement_basis(reverse, 1., 0.);
    let (front, pp1) = if back.len() == 3 && back[1].abs() > 1e-12 {
        let bf = back[0] / back[1];
        (-bf, 1. / back[1] - bf)
    } else {
        let angle = requirement_basis(forward, 0., 1.);
        let ffl = -angle[1] / ray[1];
        (ffl, f + ffl)
    };
    let last = forward
        .chunks_exact(3)
        .take(forward.len() / 3 - 1)
        .map(|s| s[1].max(0.))
        .sum::<f64>();
    vec![conjugate, f, front, bfl, pp1, bfl - f, last]
}

fn distance(a: &[f64], b: &[f64]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn count(x: f64, max: usize) -> Option<usize> {
    (x >= 0. && x <= max as f64 && x.fract() == 0.).then_some(x as usize)
}

/// Topologically sorted groups: vertex count, incoming count, xyz vertices,
/// then (predecessor index, shared flag) pairs. A branch takes the longest
/// distance to any terminal. Distinct branches are never added together.
fn longest(mut data: &[f64]) -> Option<f64> {
    let mut ends: Vec<(&[f64], f64)> = vec![];
    let mut max_len = 0_f64;
    while !data.is_empty() {
        let n = count(data[0], data.len() / 3)?;
        let k = count(*data.get(1)?, ends.len())?;
        let points = data.get(2..2 + n * 3)?;
        let entry = points.get(..3)?;
        data = &data[2 + n * 3..];
        let mut length = 0_f64;
        for edge in data.get(..k * 2)?.chunks_exact(2) {
            let &(parent, upstream) = ends.get(count(edge[0], ends.len())?)?;
            let gap = distance(entry, parent);
            if edge[1] != 0. && (edge[1] != 1. || gap > 1e-6) {
                return None;
            }
            length = length.max(upstream + gap);
        }
        data = &data[k * 2..];
        let mut previous = entry;
        for point in points.chunks_exact(3).skip(1) {
            length += distance(point, previous);
            previous = point;
        }
        max_len = max_len.max(length);
        ends.push((previous, length));
    }
    (!ends.is_empty()).then_some(max_len)
}

#[wasm_bindgen]
pub fn requirement_connected_length(data: &[f64]) -> f64 {
    if data.iter().any(|v| !v.is_finite()) {
        return f64::NAN;
    }
    longest(data).unwrap_or(f64::NAN)
}

#[wasm_bindgen]
pub fn requirement_fringe(frame: &[f64], total: f64) -> f64 {
    if frame.is_empty() || !total.is_finite() || total <= 0. {
        return f64::NAN;
    }
    255. / total * (frame.iter().map(|x| x * x).sum::<f64>() / frame.len() as f64).sqrt()
}

/// A calibration interval with an invalid endpoint cannot bridge a missing
/// measurement. Null heights use NaN on the numeric wire, never zero.
#[wasm_bindgen]
pub fn requirement_profile(
    calibration: &[f64],
    samples: &[f64],
    width: f64,
    height: f64,
    gap: f64,
) -> Vec<f64> {
    if calibration.len() < 4
        || calibration.len() % 2 != 0
        || samples.is_empty()
        || samples.len() % 2 != 0
        || ![width, height, gap]
            .iter()
            .all(|v| v.is_finite() && *v > 0.)
    {
        return vec![];
    }
    let center = (width + gap) * 0.5;
    let mut result = Vec::with_capacity(samples.len() / 2 + 2);
    let mut square = 0.;
    let mut count = 0;
    for sample in samples.chunks_exact(2) {
        let (x, shift) = (sample[0], sample[1]);
        let mut z = f64::NAN;
        if shift.is_finite() && x.is_finite() {
            for c in calibration.windows(4).step_by(2) {
                let (a, b) = (c[0], c[2]);
                if b < a && shift >= b && shift <= a {
                    z = c[1] + (shift - a) / (b - a) * (c[3] - c[1]);
                }
            }
        }
        if z.is_finite() {
            let expected = if (x.abs() - center).abs() < width * 0.5 {
                height
            } else {
                0.
            };
            square += (z - expected).powi(2);
            count += 1;
        }
        result.push(z);
    }
    result.extend([count as f64, (square / count as f64).sqrt()]);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_group_and_branch() {
        let p = requirement_cardinal(&[0.02, 100., 1.], &[], 0.);
        assert_eq!(p, [50., 50., -50., 50., 0., 0., 0.]);
        let layout = [
            2., 0., 0., 0., 0., 3., 4., 0., 2., 1., 3., 4., 0., 3., 4., 2., 0., 1., 1., 1., 3., 4.,
            6., 0., 0.,
        ];
        assert_eq!(requirement_connected_length(&layout), 11.);
        assert!(requirement_connected_length(&layout[..layout.len() - 1]).is_nan());
        assert!(requirement_connected_length(&[1., 1., 0., 0., 0., 0., 1.]).is_nan());
    }
    #[test]
    fn calibrated_profile_requires_valid_intervals() {
        let values = requirement_profile(
            &[2., 0., 1., 1., 0., 2.],
            &[0., 2., 2., 1., -2., 0., 3., 3.],
            2.,
            2.,
            2.,
        );
        assert_eq!(&values[..3], &[0., 1., 2.]);
        assert!(values[3].is_nan());
        assert_eq!(values[4], 3.);
        assert_eq!(values[5], (1_f64 / 3.).sqrt());
        let missing = requirement_profile(&[2., 0., f64::NAN, 1., 0., 2.], &[0., 1.], 2., 2., 2.);
        assert!(missing[0].is_nan() && missing[2].is_nan());
        assert_eq!(requirement_fringe(&[-2., 2.], 4.), 127.5);
    }
}
