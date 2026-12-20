//! Reductions on aberration plots, spot intercepts and spectral OTFs.
use super::wasm_bindgen;
use std::f64::consts::TAU;

/// Intercept through the two smallest positive field coordinates. Repeat
/// on the shifted data to preserve the display convention at floating-point
/// precision. Input pairs are field and percent. Missing data stay missing.
/// Return [offset,residual,x1,y1,x2,y2,corrected values...].
#[wasm_bindgen]
pub fn requirement_distortion_shift(samples: &[f64]) -> Vec<f64> {
    if samples.len() % 2 != 0 {
        return vec![];
    }
    let mut first = [f64::NAN; 2];
    let mut second = first;
    for xy in samples.chunks_exact(2) {
        let (x, y) = (xy[0], xy[1]);
        if !x.is_finite() || !y.is_finite() || x <= 1e-12 {
            continue;
        }
        if !first[0].is_finite() || x < first[0] {
            second = first;
            first = [x, y];
        } else if !second[0].is_finite() || x < second[0] {
            second = [x, y]
        }
    }
    let dx = second[0] - first[0];
    let intercept = |bias: f64| {
        let y = first[1] - bias;
        if dx.abs() > 1e-15 {
            y - first[0] * ((second[1] - bias) - y) / dx
        } else {
            y
        }
    };
    let offset = intercept(0.);
    if !offset.is_finite() {
        return vec![];
    }
    let mut residual = intercept(offset);
    if !residual.is_finite() {
        residual = 0.
    }
    let mut result = vec![offset, residual, first[0], first[1], second[0], second[1]];
    result.extend(samples.chunks_exact(2).map(|p| {
        if !p[1].is_finite() {
            f64::NAN
        } else if p[0].abs() <= 1e-12 {
            0.
        } else {
            p[1] - offset - residual
        }
    }));
    result
}

/// The scalar DIST operand uses the same offset and signed endpoint as
/// the graph. Only complete traces can bypass the caller's recovery path.
pub(crate) fn distortion_endpoint(fields: &[f64], percent: &[Option<f64>]) -> Option<[f64; 2]> {
    if fields.len() != percent.len() {
        return None;
    }
    let mut pairs = Vec::with_capacity(2 * fields.len());
    for (&x, &y) in fields.iter().zip(percent) {
        let y = y?;
        if !(x.is_finite() && y.is_finite()) {
            return None;
        }
        pairs.extend_from_slice(&[x, y]);
    }
    let shifted = requirement_distortion_shift(&pairs);
    for (xy, &value) in pairs.chunks_exact_mut(2).zip(shifted.get(6..)?) {
        xy[1] = value;
    }
    let edge: [f64; 2] = requirement_endpoints(&pairs, 1).try_into().ok()?;
    edge.iter().all(|v| v.is_finite()).then_some(edge)
}

#[cfg(test)]
mod offset_tests {
    use super::*;
    #[test]
    fn complete_distortion_only_keeps_signed_outer_value() {
        assert_eq!(
            distortion_endpoint(&[0., 3., 1., 2.], &[Some(0.), Some(-2.), Some(3.), Some(5.)]),
            Some([3., -3.])
        );
        assert_eq!(distortion_endpoint(&[1., 2.], &[Some(0.), None]), None);
        assert_eq!(distortion_endpoint(&[1., 2.], &[None, Some(1.)]), None);
        assert_eq!(distortion_endpoint(&[1.], &[Some(f64::NAN)]), None);
        assert_eq!(distortion_endpoint(&[0.], &[Some(1.)]), None);
        assert_eq!(distortion_endpoint(&[1., 2.], &[Some(0.)]), None);
    }

    #[test]
    fn uneven_unordered_fields_preserve_missing_points() {
        let s = requirement_distortion_shift(&[0., f64::NAN, 3., 7., 1., 3., 2., f64::NAN, 4., 0.]);
        assert!(s[6].is_nan() && s[9].is_nan());
        assert_eq!([s[0], s[7], s[8], s[10]], [1., 6., 2., -1.]);
        assert!(requirement_distortion_shift(&[0., 1.]).is_empty());
        assert_eq!(
            requirement_distortion_shift(&[1., 2., 0., 23.])[6..],
            [0., 0.]
        );
    }
}

/// Field/pupil coordinate and value pairs. SA is the absolute marginal
/// minus paraxial difference in µm. DIST retains its signed percentage.
#[wasm_bindgen]
pub fn requirement_endpoints(data: &[f64], mode: u32) -> Vec<f64> {
    if data.len() % 2 != 0 || mode > 1 {
        return vec![];
    }
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    let (mut first, mut last) = (f64::NAN, f64::NAN);
    for p in data.chunks_exact(2) {
        if !p[0].is_finite() || !p[1].is_finite() {
            continue;
        }
        if p[0] < low {
            low = p[0];
            first = p[1];
        }
        if p[0] >= high {
            high = p[0];
            last = p[1];
        }
    }
    if !high.is_finite() || (mode == 0 && low == high) {
        return vec![];
    }
    vec![
        high,
        if mode == 0 {
            (last - first).abs() * 1000.
        } else {
            last
        },
    ]
}

/// Largest object-space angle from the axis, in degrees. Each pair is a
/// pair of meridional field angles, not a vector of two rotations.
#[wasm_bindgen]
pub fn requirement_hfov(angles: &[f64]) -> f64 {
    if angles.is_empty() || angles.len() % 2 != 0 {
        return f64::NAN;
    }
    let mut largest: f64 = 0.;
    for field in angles.chunks_exact(2) {
        let (x, y) = (field[0].abs(), field[1].abs());
        if !x.is_finite() || !y.is_finite() || x > 90. || y > 90. || (x == 90. && y == 90.) {
            return f64::NAN;
        }
        let angle = if x == 0. || y == 0. || x == 90. || y == 90. {
            x.max(y)
        } else {
            let (sx, cx) = x.to_radians().sin_cos();
            let (sy, cy) = y.to_radians().sin_cos();
            (sx * cy).hypot(sy * cx).atan2(cx * cy).to_degrees()
        };
        largest = largest.max(angle);
    }
    largest
}

#[wasm_bindgen]
pub fn requirement_chief_angle(dx: f64, dy: f64, dz: f64) -> f64 {
    let r = dx.hypot(dy);
    if !r.is_finite() || !dz.is_finite() || r.hypot(dz) <= 1e-12 {
        return f64::NAN;
    }
    r.atan2(dz.abs()).to_degrees()
}

#[wasm_bindgen]
pub fn requirement_spot(xy: &[f64], x: f64, y: f64, scale: f64) -> Vec<f64> {
    if xy.len() % 2 != 0 || ![x, y, scale].iter().all(|v| v.is_finite()) || scale <= 0. {
        return vec![];
    }
    let (mut sum, mut max, mut n) = (0., 0_f64, 0);
    for p in xy.chunks_exact(2) {
        if !p[0].is_finite() || !p[1].is_finite() {
            continue;
        }
        let r2 = ((p[0] - x) * scale).powi(2) + ((p[1] - y) * scale).powi(2);
        sum += r2;
        max = max.max(r2);
        n += 1;
    }
    if n == 0 {
        return vec![];
    }
    vec![(sum / n as f64).sqrt(), 2. * max.sqrt()]
}

#[wasm_bindgen]
pub fn requirement_seidel_sum(values: &[f64]) -> f64 {
    values
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .reduce(|a, b| a + b)
        .unwrap_or(f64::NAN)
}

/// Per line: weight, chief x/y, unit field direction x/y, followed by
/// (real, imaginary, diffraction limit) for every tangential then sagittal
/// frequency. Shift each OTF to the same origin before summing.
#[wasm_bindgen]
pub fn requirement_transfer(data: &[f64], freq: &[f64]) -> Vec<f64> {
    let count = freq.len();
    let stride = 5 + 6 * count;
    if count == 0
        || data.is_empty()
        || data.len() % stride != 0
        || !data.iter().chain(freq).all(|v| v.is_finite())
    {
        return vec![];
    }
    let total: f64 = data.chunks_exact(stride).map(|line| line[0]).sum();
    if !(total > 0.) {
        return vec![];
    }
    let mut out = vec![0.; 4 * count];
    crate::parallel::records(&mut out, 2, 512, |i, result| {
        let mut real = 0.;
        let mut imag = 0.;
        let mut ideal = 0.;
        for line in data.chunks_exact(stride) {
            let (ux, uy) = if i < count {
                (line[3], line[4])
            } else {
                (-line[4], line[3])
            };
            let shift = ux * (line[1] - data[1]) + uy * (line[2] - data[2]);
            let (s, c) = (-TAU * freq[i % count] * shift).sin_cos();
            let w = line[0] / total;
            let a = &line[5 + i * 3..];
            real += w * (a[0] * c - a[1] * s);
            imag += w * (a[0] * s + a[1] * c);
            ideal += w * a[2];
        }
        result[0] = real.hypot(imag).min(1.);
        result[1] = ideal;
    });
    out
}

#[wasm_bindgen]
pub fn requirement_mtf(t: f64, s: f64, axis: u32) -> f64 {
    match axis {
        1 => t,
        2 => s,
        0 if t.is_finite() && s.is_finite() => (t + s) * 0.5,
        _ => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hfov_uses_the_most_oblique_object_direction() {
        assert_eq!(requirement_hfov(&[0., 0., 0., -7.4, 3., 0.]), 7.4);
        assert_eq!(requirement_hfov(&[0., 0.]), 0.);
        assert_eq!(requirement_hfov(&[-90., 0.]), 90.);
        // An incoming direction proportional to (-3,4,5) is 45° off axis.
        let x = (-3_f64).atan2(5.).to_degrees();
        let y = 4_f64.atan2(5.).to_degrees();
        assert!((requirement_hfov(&[x, y, 44., 0.]) - 45.).abs() < 1e-12);
        for bad in [&[][..], &[0.], &[0., f64::NAN], &[91., 0.], &[90., 90.]] {
            assert!(requirement_hfov(bad).is_nan());
        }
    }

    #[test]
    fn ends_spots_and_chief_angles() {
        let p = [1., -0.01, 0., 0.002, 0.2, 0.4, 2., f64::NAN];
        assert_eq!(requirement_endpoints(&p, 0), [1., 12.]);
        assert_eq!(requirement_endpoints(&p, 1), [1., -0.01]);
        assert_eq!(requirement_chief_angle(3., 4., -5.), 45.);
        assert!(requirement_chief_angle(0., 0., 0.).is_nan());
        assert_eq!(
            requirement_spot(&[4., 6., -2., -2.], 1., 2., 1000.),
            [5000., 10000.]
        );
        assert_eq!(requirement_seidel_sum(&[1., f64::NAN, -3.]), -2.);
    }
    #[test]
    fn lateral_color_is_a_phase_not_an_mtf_average() {
        let r = requirement_transfer(
            &[
                1., 0., 0., 1., 0., 1., 0., 0.9, 1., 0., 0.8, 1., 0.05, 0., 1., 0., 1., 0., 0.7,
                1., 0., 0.6,
            ],
            &[10.],
        );
        assert!(r[0] < 1e-13);
        assert_eq!(r[2], 1.);
        assert!((r[1] - 0.8).abs() < 1e-13);
        assert!((requirement_mtf(r[0], r[2], 0) - 0.5).abs() < 1e-13);
    }
}
