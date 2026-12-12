//! Ray-fan and field reductions. Missing hits remain NaN across the WASM boundary.
use wasm_bindgen::prelude::*;

/// End of each ray, immediately previous point and last distinct axial point.
/// The latter two can differ for a zero-thickness image surface.
#[wasm_bindgen]
pub fn longitudinal_fan(paths: &[f64], surface_z: f64, plane_z: f64) -> Vec<f64> {
    if paths.len() % 9 != 0 {
        return vec![];
    }
    let mut output = vec![f64::NAN; paths.len() / 3];
    for (p, out) in paths.chunks_exact(9).zip(output.chunks_exact_mut(3)) {
        let (dx, dy, dz) = (p[0] - p[6], p[1] - p[7], p[2] - p[8]);
        let denom = dx * dx + dy * dy;
        if denom >= 1e-12 {
            let t = -(p[0] * dx + p[1] * dy) / denom;
            out[0] = p[2] + t * dz - surface_z;
        }
        let dz = p[2] - p[5];
        if dz.abs() >= 1e-10 {
            let t = (plane_z - p[2]) / dz;
            out[1] = p[0] + t * (p[0] - p[3]);
            out[2] = p[1] + t * (p[1] - p[4]);
        }
    }
    output
}

#[wasm_bindgen]
pub fn transverse_zero(pairs: &[f64]) -> f64 {
    let mut pts: Vec<_> = pairs
        .chunks_exact(2)
        .filter(|p| p[0].abs() <= 1. && p[1].is_finite())
        .collect();
    if pts.len() < 3 {
        return f64::NAN;
    }
    pts.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap());
    let mut best = 0;
    for i in 1..pts.len() {
        if pts[i][1].abs() < pts[best][1].abs() {
            best = i;
        }
    }
    let left = best.saturating_sub(1).min(pts.len() - 3);
    let (mut x, mut y, mut xy, mut xx) = (0., 0., 0., 0.);
    for p in &pts[left..left + 3] {
        x += p[0];
        y += p[1];
        xy += p[0] * p[1];
        xx += p[0] * p[0];
    }
    let denom = 3. * xx - x * x;
    if denom.abs() < 1e-12 {
        return f64::NAN;
    }
    let a = (3. * xy - x * y) / denom;
    let b = (y - a * x) / 3.;
    let zero = -b / a;
    if a.abs() < 1e-12 || !zero.is_finite() || zero.abs() > 1.5 {
        pts[best][0]
    } else {
        zero
    }
}

/// Lateral colour relative to the primary wavelength, without filling gaps.
#[wasm_bindgen]
pub fn chromatic_offsets(heights: &[f64], reference: &[f64]) -> Vec<f64> {
    if reference.is_empty() || heights.len() % reference.len() != 0 {
        return vec![];
    }
    heights
        .iter()
        .zip(reference.iter().cycle())
        .map(|(h, r)| h - r)
        .collect()
}

/// Intercept from the closest chief ray, scale from the next five field heights.
/// Then return [reference height, distortion ratio] per field.
#[wasm_bindgen]
pub fn distortion_series(ideal: &[f64], real: &[f64]) -> Vec<f64> {
    let mut pairs: Vec<_> = ideal
        .iter()
        .copied()
        .zip(real.iter().copied())
        .filter(|(a, b)| a.is_finite() && b.is_finite())
        .collect();
    pairs.sort_by(|a, b| a.0.abs().partial_cmp(&b.0.abs()).unwrap());
    let Some(&(_, offset)) = pairs.first() else {
        return vec![];
    };
    let (mut xy, mut xx) = (0., 0.);
    for (x, y) in pairs.into_iter().filter(|p| p.0.abs() > 1e-12).take(5) {
        xy += x * (y - offset);
        xx += x * x;
    }
    let scale = xy / xx;
    if xx <= 1e-20 || !scale.is_finite() || scale.abs() <= 1e-12 {
        return vec![];
    }
    let mut values = vec![scale, offset];
    for (i, x) in ideal.iter().enumerate() {
        let y = real.get(i).copied().unwrap_or(f64::NAN);
        let z = offset + scale * x;
        values.push(z);
        values.push(if !z.is_finite() || !y.is_finite() {
            f64::NAN
        } else if (z - offset).abs() <= 1e-12 {
            0.
        } else {
            (y - z) / (z - offset).abs()
        });
    }
    values
}

/// Weighted local least-squares affine detector reference. Eliminate both
/// right hand sides with the same row operations and partial pivoting.
#[wasm_bindgen]
pub fn distortion_affine(samples: &[f64]) -> Vec<f64> {
    let mut pts: Vec<_> = samples
        .chunks_exact(4)
        .filter(|s| s.iter().all(|v| v.is_finite()))
        .collect();
    let sx = pts.iter().map(|p| p[0].abs()).fold(0., f64::max);
    let sy = pts.iter().map(|p| p[1].abs()).fold(0., f64::max);
    if pts.len() < 3 || sx <= 1e-12 || sy <= 1e-12 {
        return vec![];
    }
    let radius = |p: &[f64]| (p[0] / sx).powi(2) + (p[1] / sy).powi(2);
    pts.sort_by(|a, b| radius(a).total_cmp(&radius(b)));
    let n = pts.len().min(13);
    let mut matrix = [[0.; 5]; 3];
    for p in &pts[..n] {
        let weight = 1. / (0.05 + radius(p));
        let row = [p[0] / sx, p[1] / sy, 1., p[2], p[3]];
        for i in 0..3 {
            for j in 0..5 {
                matrix[i][j] += weight * row[i] * row[j];
            }
        }
    }
    for col in 0..3 {
        let mut pivot = col;
        for i in col + 1..3 {
            if matrix[i][col].abs() > matrix[pivot][col].abs() {
                pivot = i;
            }
        }
        if matrix[pivot][col].abs() <= 1e-14 {
            return vec![n as f64];
        }
        matrix.swap(pivot, col);
        let scale = matrix[col][col];
        for v in &mut matrix[col][col..] {
            *v /= scale;
        }
        for i in 0..3 {
            if i == col {
                continue;
            }
            let v = matrix[i][col];
            for j in col..5 {
                matrix[i][j] -= v * matrix[col][j];
            }
        }
    }
    vec![
        n as f64,
        matrix[0][3] / sx,
        matrix[1][3] / sy,
        matrix[0][4] / sx,
        matrix[1][4] / sy,
        matrix[2][3],
        matrix[2][4],
    ]
}

/// Physical entrance-pupil fan sections packed as [tangent count, (pupil, OPD)...].
/// NaN marks a break in the polyline, so no line is drawn through a vignetted zone.
#[wasm_bindgen]
pub fn opd_fan_sections(xyo: &[f64], n: usize, object_x: f64, object_y: f64) -> Vec<f64> {
    use std::collections::BTreeMap;
    if n < 3 || n % 2 == 0 || n.checked_mul(n).and_then(|m| m.checked_mul(3)) != Some(xyo.len()) {
        return vec![];
    }
    let r = object_x.hypot(object_y);
    let (tx, ty) = if r > 1e-12 {
        (-object_x / r, object_y / r)
    } else {
        (0., 1.)
    };
    let step = 2. / (n - 1) as f64;
    let half_width = (step * 0.30).max(0.005);
    let gap = (step * 1.75).max(0.04);
    let scale = 1. / (step * 0.5).max(1e-4);
    let mut sections = [BTreeMap::new(), BTreeMap::new()];
    for p in xyo.chunks_exact(3) {
        if !p.iter().all(|v| v.is_finite()) {
            continue;
        }
        let t = -p[0] * tx + p[1] * ty;
        let s = p[0] * ty + p[1] * tx;
        for (map, (axis, off)) in sections.iter_mut().zip([(t, s.abs()), (s, t.abs())]) {
            if off > half_width || !axis.is_finite() {
                continue;
            }
            // Match Math.round's tie toward positive infinity for negative coordinates.
            let key = (axis * scale + 0.5).floor() as i64;
            let entry = map.entry(key).or_insert((axis, p[2], off));
            if off < entry.2 {
                *entry = (axis, p[2], off);
            }
        }
    }
    let mut out = vec![0.];
    for (index, map) in sections.into_iter().enumerate() {
        if map.is_empty() {
            return vec![];
        }
        let mut prev: Option<f64> = None;
        for (u, value, _) in map.into_values() {
            if let Some(v) = prev {
                if (u - v).abs() > gap {
                    out.extend([(u + v) * 0.5, f64::NAN]);
                }
            }
            out.extend([u, value]);
            prev = Some(u);
        }
        if index == 0 {
            out[0] = (out.len() / 2) as f64;
        }
    }
    out
}

#[test]
fn opd_sections_keep_pupil_gaps() {
    let mut input = vec![f64::NAN; 27];
    input[..12].copy_from_slice(&[0., -1., 2., 0., 1., 4., -1., 0., 3., 1., 0., 5.]);
    let out = opd_fan_sections(&input, 3, 0., 0.);
    assert_eq!(&out[..4], &[3., -1., 2., 0.]);
    assert!(out[4].is_nan() && out[10].is_nan());
    assert_eq!(&out[11..], &[1., 5.]);
    assert!(opd_fan_sections(&[], usize::MAX, 0., 0.).is_empty());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fan_geometry_and_missing_measurements() {
        assert_eq!(
            longitudinal_fan(&[1., 0., 5., 2., 0., 3., 2., 0., 3.], 3., 6.),
            vec![4., 0.5, 0.]
        );
        assert_eq!(transverse_zero(&[-1., -1.5, 0., -0.5, 1., 0.5]), 0.5);
        let d = chromatic_offsets(&[1., 2., 3., 4.], &[1., f64::NAN]);
        assert_eq!(d[2], 2.);
        assert!(d[1].is_nan() && d[3].is_nan());
    }
    #[test]
    fn reference_scale_and_offset() {
        let d = distortion_series(&[0., 1., 2.], &[1., 3., 5.]);
        assert_eq!(d, vec![2., 1., 1., 0., 3., 0., 5., 0.]);
        let a = distortion_affine(&[
            -1., -1., 1., -3., 1., -1., 5., -3., -1., 1., 1., -1., 1., 1., 5., -1.,
        ]);
        for (x, y) in a.iter().zip([4., 2., 0., 0., 1., 3., -2.]) {
            assert!((x - y).abs() < 1e-12);
        }
        assert_eq!(a.len(), 7);
    }
}
