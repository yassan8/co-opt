//! Detector samples in mm, W and nm. Preserve spectral groups, remove
//! piston and tilt per group, and average their MTF magnitudes incoherently.
use super::wasm_bindgen;
use std::f64::consts::TAU;

const WIDTH: usize = 8; // x, y, power, OPL, wavelength, pupil x/y, spectral group

fn fitted_plane(hits: &[&[f64]]) -> [f64; 3] {
    let mut m = [[0.; 4]; 3];
    for s in hits {
        let row = [1., s[5], s[6], s[3]];
        for i in 0..3 {
            for j in 0..4 {
                m[i][j] += s[2] * row[i] * row[j];
            }
        }
    }
    for col in 0..3 {
        let mut pivot = col;
        for i in col + 1..3 {
            if m[i][col].abs() > m[pivot][col].abs() {
                pivot = i;
            }
        }
        // A single-ray or line pupil has no unique plane. Retain the
        // established unfitted convention used by the route display.
        if m[pivot][col].abs() < 1e-18 {
            return [0.; 3];
        }
        m.swap(pivot, col);
        let div = m[col][col];
        for v in &mut m[col][col..] {
            *v /= div;
        }
        for i in 0..3 {
            if i == col {
                continue;
            }
            let factor = m[i][col];
            for j in col..4 {
                m[i][j] -= factor * m[col][j];
            }
        }
    }
    [m[0][3], m[1][3], m[2][3]]
}

fn spectral_result(group: &[&[f64]], freq: f64, axis: u32) -> [f64; 5] {
    let power: f64 = group.iter().map(|s| s[2]).sum();
    if !(power > 0.) {
        return [0.; 5];
    }
    let [p, a, b] = fitted_plane(group);
    let mut var = 0.;
    let mut re = [0.; 2];
    let mut im = [0.; 2];
    for hit in group {
        let r = hit[3] - p - a * hit[5] - b * hit[6];
        var += hit[2] * r * r;
        if freq > 0. {
            for i in 0..2 {
                if axis == 0 || axis == i as u32 + 1 {
                    let (sin, cos) = (TAU * freq * hit[i]).sin_cos();
                    re[i] += hit[2] * cos;
                    im[i] -= hit[2] * sin;
                }
            }
        }
    }
    var /= power;
    let waves = var.max(0.).sqrt() / (group[0][4] * 1e-6).max(1e-15);
    let strehl = (-(TAU * waves).powi(2)).exp();
    [
        power,
        power * var,
        power * strehl,
        re[0].hypot(im[0]),
        re[1].hypot(im[1]),
    ]
}

#[wasm_bindgen]
pub fn requirement_route(data: &[f64], frequency: f64, axis: u32) -> Vec<f64> {
    if data.is_empty() || data.len() % WIDTH != 0 || axis > 2 || !frequency.is_finite() {
        return vec![];
    }
    let mut groups: Vec<Vec<&[f64]>> = vec![];
    let (mut power, mut x, mut y, mut opl) = (0., 0., 0., 0.);
    for hit in data.chunks_exact(WIDTH) {
        if !hit.iter().all(|v| v.is_finite())
            || hit[2] < 0.
            || hit[4] <= 0.
            || hit[7] < 0.
            || hit[7] > groups.len() as f64
            || hit[7].fract() != 0.
        {
            return vec![];
        }
        let g = hit[7] as usize;
        if g == groups.len() {
            groups.push(vec![]);
        }
        groups[g].push(hit);
        power += hit[2];
        x += hit[0] * hit[2];
        y += hit[1] * hit[2];
        opl += hit[3] * hit[2];
    }
    let w = if power > 0. { power } else { 1. };
    x /= w;
    y /= w;
    opl /= w;
    let spot = (data
        .chunks_exact(WIDTH)
        .map(|s| ((s[0] - x).powi(2) + (s[1] - y).powi(2)) * s[2])
        .sum::<f64>()
        / w)
        .sqrt();
    let mut spectra = vec![[0.; 5]; groups.len()];
    // Only independent wavelength groups may run concurrently. Keep both
    // per-ray and spectral reductions in prescription order.
    let min_groups = if data.len() / WIDTH >= 2048 {
        2
    } else {
        usize::MAX
    };
    crate::parallel::records(&mut spectra, 1, min_groups, |i, chunk| {
        chunk[0] = spectral_result(&groups[i], frequency, axis);
    });
    let mut sums = [0.; 5];
    for row in spectra {
        for i in 0..5 {
            sums[i] += row[i];
        }
    }
    let spec = if sums[0] > 0. { sums[0] } else { 1. };
    let tx = sums[3] / spec;
    let ty = sums[4] / spec;
    let mtf = if frequency <= 0. {
        1.
    } else {
        match axis {
            1 => tx,
            2 => ty,
            _ => 0.5 * (tx + ty),
        }
    };
    vec![
        opl,
        x,
        y,
        power,
        spot,
        spot * 1000.,
        (sums[1] / spec).max(0.).sqrt() * 1000.,
        sums[2] / spec,
        mtf,
    ]
}

#[wasm_bindgen]
pub fn requirement_route_pair(opl_a: f64, opl_b: f64, a: f64, b: f64) -> Vec<f64> {
    if ![opl_a, opl_b, a, b].iter().all(|v| v.is_finite()) || a < 0. || b < 0. {
        return vec![];
    }
    vec![
        opl_a - opl_b,
        if a + b > 0. {
            2. * (a * b).sqrt() / (a + b)
        } else {
            f64::NAN
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incoherent_mtf_and_tilt_removal_are_per_wavelength() {
        let mut h = vec![];
        for (i, w) in [480., 650.].iter().enumerate() {
            for x in [-1., 1.] {
                for y in [-1., 1.] {
                    h.extend([
                        x * 0.025 + 0.05 * i as f64,
                        0.,
                        1.,
                        100. + x + y + 2. * i as f64,
                        *w,
                        x,
                        y,
                        i as f64,
                    ]);
                }
            }
        }
        let v = requirement_route(&h, 10., 1);
        assert_eq!(v[0], 101.);
        assert!((v[1] - 0.025).abs() < 1e-14);
        assert_eq!(v[3], 8.);
        assert!((v[4] - 0.025 * 2_f64.sqrt()).abs() < 1e-14);
        assert_eq!(v[4] * 1000., v[5]);
        assert_eq!(v[6], 0.);
        assert_eq!(v[7], 1.);
        assert!(v[8] < 1e-12);
        assert_eq!(requirement_route(&h, 10., 2)[8], 1.);
        assert!((requirement_route(&h, 10., 0)[8] - 0.5).abs() < 1e-14);
        // Two opposite phase ramps must not cancel across wavelengths.
        assert!((requirement_route(&h, 20., 1)[8] - 1.).abs() < 1e-14);
        assert!(requirement_route(&h[1..], 0., 0).is_empty());
        h[7] = 100000000.;
        assert!(requirement_route(&h, 0., 0).is_empty());
    }
    #[test]
    fn pairs_need_a_signal_for_visibility() {
        assert_eq!(requirement_route_pair(3., 5., 4., 1.), [-2., 0.8]);
        assert!(requirement_route_pair(3., 5., 0., 0.)[1].is_nan());
    }
}
