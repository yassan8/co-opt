//! Double-precision analysis kernels. All arrays are batched at image or
//! wavelength granularity so no WASM call is needed per ray or detector pixel.
use wasm_bindgen::prelude::*;

/// Mulberry32 + Box-Muller, matching the original ordered stream.
/// Each descriptor contains lower and upper widths, then 0 for uniform or
/// the normal distribution's sigma divisor. A batch starts at an explicit state.
#[wasm_bindgen]
pub fn tolerance_deltas(spec: &[f64], seed: u32, count: usize) -> Vec<f64> {
    if spec.len() % 3 != 0 || spec.is_empty() || count > 128 {
        return vec![];
    }
    let mut state = seed;
    let mut uniform = || {
        state = state.wrapping_add(0x6d2b79f5);
        let mut v = (state ^ (state >> 15)).wrapping_mul(state | 1);
        v ^= v.wrapping_add((v ^ (v >> 7)).wrapping_mul(v | 61));
        f64::from(v ^ (v >> 14)) / 4294967296.
    };
    let mut values = Vec::with_capacity(spec.len() / 3 * count);
    for _ in 0..count {
        for p in spec.chunks_exact(3) {
            let u = uniform();
            if p[2] == 0. {
                values.push(-p[0] + (p[0] + p[1]) * u);
            } else {
                let z = (-2. * u.max(f64::EPSILON).ln()).sqrt()
                    * (std::f64::consts::TAU * uniform()).cos();
                values.push(z * ((if z < 0. { p[0] } else { p[1] }) / p[2]));
            }
        }
    }
    values
}

#[wasm_bindgen]
pub fn wilson_interval(successes: f64, samples: f64) -> Vec<f64> {
    if samples <= 0. {
        return vec![0., 0.];
    }
    let z = 1.959963984540054;
    let p = successes / samples;
    let denom = 1. + z * z / samples;
    let center = (p + z * z / (2. * samples)) / denom;
    let half = z * ((p * (1. - p) + z * z / (4. * samples)) / samples).sqrt() / denom;
    vec![(center - half).clamp(0., 1.), (center + half).clamp(0., 1.)]
}

#[test]
fn trial_batches_preserve_the_random_stream() {
    let spec = [1., 2., 0., 2., 3., 3.];
    let pair = tolerance_deltas(&spec, 42, 2);
    assert_eq!(&pair[..2], &tolerance_deltas(&spec, 42, 1));
    assert_eq!(
        &pair[2..],
        &tolerance_deltas(&spec, 42u32.wrapping_add(0x6d2b79f5u32.wrapping_mul(3)), 1)
    );
    assert!((wilson_interval(0., 100.)[1] - 0.03699349820698568).abs() < 1e-12);
}

#[wasm_bindgen]
pub fn analysis_moments(values: &[f64], sample: bool) -> Vec<f64> {
    let n = values.len();
    if n == 0 || !values.iter().all(|v| v.is_finite()) {
        return vec![];
    }
    let mean = values.iter().sum::<f64>() / n as f64;
    let ss = values.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>();
    let mut result = vec![mean, (ss / (n - usize::from(sample)).max(1) as f64).sqrt()];
    if sample {
        let mut sorted = values.to_vec();
        sorted.sort_unstable_by(f64::total_cmp);
        for p in [0.05, 0.5, 0.95] {
            let x = p * (n - 1) as f64;
            let i = x as usize;
            let j = x.ceil() as usize;
            result.push(sorted[i] + (sorted[j] - sorted[i]) * (x - i as f64));
        }
    }
    result
}

#[wasm_bindgen]
pub fn sensitivity_rss(impacts: &[f64]) -> Vec<f64> {
    let mut squares: Vec<f64> = impacts
        .iter()
        .map(|&v| if v.is_finite() && v > 0. { v * v } else { 0. })
        .collect();
    let total = squares.iter().sum::<f64>();
    if total > 0. {
        for v in &mut squares {
            *v /= total;
        }
    }
    squares
}

/// PSF (bottom-left origin) or detector (top-left origin) to a Canvas RGBA buffer.
/// For a PSF, center is the intensity centroid of samples above 30% of peak.
#[wasm_bindgen]
pub fn intensity_rgba(
    values: &[f64],
    width: usize,
    psf: bool,
    log_scale: bool,
    center: &mut [f64],
) -> Vec<u8> {
    if width == 0 || values.is_empty() || values.len() % width != 0 || center.len() != 2 {
        return vec![];
    }
    let height = values.len() / width;
    let peak = values.iter().copied().fold(0_f64, f64::max);
    let norm = if psf {
        if peak > 0. {
            peak
        } else {
            1.
        }
    } else {
        peak.max(1e-30)
    };
    // Samples below half a display code on the first colour ramp quantize
    // to pure blue. Skip the logarithm only inside that same 8-bit bin.
    let first_bin = 0.49 / (2. * 255.);
    let blue_limit = if log_scale {
        (first_bin * 1000_f64.ln_1p()).exp_m1() / 1000.
    } else {
        first_bin
    };
    let mut pixels = vec![255; values.len() * 4];
    let (mut mass, mut cx, mut cy) = (0., 0., 0.);
    let color = |x: f64| (255. * x.clamp(0., 1.)).round() as u8;
    for (y, row) in values.chunks_exact(width).enumerate() {
        let yy = if psf { height - 1 - y } else { y };
        for (x, &v) in row.iter().enumerate() {
            if psf && v > 0. && v >= 0.3 * peak {
                mass += v;
                cx += x as f64 * v;
                cy += yy as f64 * v;
            }
            let mut t = v.max(0.) / norm;
            let offset = 4 * (yy * width + x);
            let rgb = if psf && t < blue_limit {
                [0, 0, 255]
            } else if psf {
                if log_scale {
                    t = (1000. * t).ln_1p() / 1000_f64.ln_1p();
                }
                if t <= 0.5 {
                    [0, color(2. * t), color(1. - 2. * t)]
                } else {
                    let u = (t - 0.5) * 2.;
                    [color(u), color(1. - u), 0]
                }
            } else {
                if log_scale {
                    t = (1. + 999. * t).log10() / 3.;
                }
                [
                    color(2.3 * t),
                    color((t - 0.12) * 1.55),
                    color((t - 0.56) * 2.5),
                ]
            };
            pixels[offset..offset + 3].copy_from_slice(&rgb);
        }
    }
    center[0] = if mass > 0. {
        cx / mass
    } else {
        (width - 1) as f64 / 2.
    };
    center[1] = if mass > 0. {
        cy / mass
    } else {
        (height - 1) as f64 / 2.
    };
    pixels
}

/// Each group of columns is one wavelength/coherence mode, packed as
/// DC, signed fringe amplitude with pixel visibility, initial phase and step.
/// Integrate one column across all wavelengths in contiguous scratch memory.
/// Read/write the strided detector image only once per spectral block.
#[wasm_bindgen]
pub fn accumulate_fringe_modes(
    columns: &[f64],
    power: &mut [f64],
    electrons: &mut [f64],
    conversion: &[f64],
) -> bool {
    if conversion.is_empty()
        || columns.is_empty()
        || columns.len() % conversion.len() != 0
        || (!electrons.is_empty() && electrons.len() != power.len())
    {
        return false;
    }
    let stride = columns.len() / conversion.len();
    let width = stride / 4;
    if stride % 4 != 0 || power.len() % width != 0 {
        return false;
    }
    let height = power.len() / width;
    let mut column = vec![0.; height];
    let mut charge = vec![0.; height];
    for x in 0..width {
        for y in 0..height {
            column[y] = power[y * width + x];
            if !electrons.is_empty() {
                charge[y] = electrons[y * width + x];
            }
        }
        for (mode, &factor) in columns.chunks_exact(stride).zip(conversion) {
            let c = &mode[4 * x..4 * x + 4];
            if c[0] == 0. && c[1] == 0. {
                continue;
            }
            let mut phase = c[2];
            let (ds, dc) = c[3].sin_cos();
            let (mut s, mut co) = phase.sin_cos();
            for y in 0..height {
                let intensity = (c[0] + c[1] * co).max(0.);
                column[y] += intensity;
                if !electrons.is_empty() {
                    charge[y] += intensity * factor;
                }
                (co, s) = (co * dc - s * ds, co * ds + s * dc);
                if y % 256 == 255 {
                    phase += c[3] * 256.;
                    (s, co) = phase.sin_cos();
                }
            }
        }
        for y in 0..height {
            power[y * width + x] = column[y];
            if !electrons.is_empty() {
                electrons[y * width + x] = charge[y];
            }
        }
    }
    true
}

/// Mean irradiance over each rectangular pixel for a superposition of
/// scalar plane waves. Rows are [intensity, OPD µm, phase rad, l, m, group].
/// The spectrum carries [nm, normalized power] pairs. The field at the
/// detector centre is the phase origin, with positive y pointing upwards.
#[wasm_bindgen]
pub fn integrate_plane_waves(
    paths: &[f64],
    spectrum: &[f64],
    width: usize,
    pitch_um: f64,
    image: &mut [f64],
) -> bool {
    use std::f64::consts::TAU;
    fn sinc(t: f64) -> f64 {
        if t.abs() < 1e-8 {
            1.
        } else {
            t.sin() / t
        }
    }
    if width == 0
        || image.is_empty()
        || image.len() % width != 0
        || !pitch_um.is_finite()
        || pitch_um <= 0.
        || paths.is_empty()
        || paths.len() % 6 != 0
        || spectrum.is_empty()
        || spectrum.len() % 2 != 0
        || !paths.iter().chain(spectrum.iter()).all(|x| x.is_finite())
        || paths
            .chunks_exact(6)
            .any(|p| p[0] < 0. || p[3] * p[3] + p[4] * p[4] > 1. + 1e-12)
        || spectrum.chunks_exact(2).any(|w| w[0] <= 0. || w[1] < 0.)
    {
        return false;
    }
    let height = image.len() / width;
    let (cx, cy) = ((width - 1) as f64 / 2., (height - 1) as f64 / 2.);
    let total = spectrum.chunks_exact(2).map(|w| w[1]).sum::<f64>();
    if !total.is_finite() || total <= 0. {
        return false;
    }
    let dc = paths.chunks_exact(6).map(|p| p[0]).sum::<f64>();
    image.fill(dc);
    for (i, a) in paths.chunks_exact(6).enumerate() {
        for b in paths[..i * 6].chunks_exact(6) {
            // Mutually incoherent paths contribute only their own intensity.
            if a[5] != b[5] || a[0] == 0. || b[0] == 0. {
                continue;
            }
            let amplitude = 2. * a[0].sqrt() * b[0].sqrt();
            for wave in spectrum.chunks_exact(2) {
                if wave[1] == 0. {
                    continue;
                }
                let k = TAU * 1000. / wave[0];
                let dx = k * pitch_um * (a[3] - b[3]);
                let dy = k * pitch_um * (a[4] - b[4]);
                let phase = (k * (a[1] - b[1]) + (a[2] - b[2])) % TAU;
                // Exact pixel-area average of each pair's cross term.
                let scale = amplitude * (wave[1] / total) * sinc(dx / 2.) * sinc(dy / 2.);
                let (ds, dc) = dx.sin_cos();
                for (y, row) in image.chunks_exact_mut(width).enumerate() {
                    let origin = phase + (cy - y as f64) * dy - cx * dx;
                    for (part, chunk) in row.chunks_mut(128).enumerate() {
                        let (mut s, mut c) = (origin + part as f64 * 128. * dx).sin_cos();
                        for v in chunk {
                            *v += scale * c;
                            (s, c) = (s * dc + c * ds, c * dc - s * ds);
                        }
                    }
                }
            }
        }
    }
    for v in image {
        if !v.is_finite() {
            return false;
        }
        *v = (*v).max(0.);
    }
    true
}

#[cfg(test)]
mod plane_wave_tests {
    use super::*;
    #[test]
    fn independent_groups_wavelengths_and_phase() {
        let mut paths = [
            1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0.,
        ];
        let mut image = [0.; 4];
        let mono = [500., 1.];
        assert!(integrate_plane_waves(&paths, &mono, 2, 1., &mut image));
        assert_eq!(image, [9.; 4]);
        paths[17] = 1.;
        paths[7] = 0.25;
        assert!(integrate_plane_waves(&paths, &mono, 2, 1., &mut image));
        assert_eq!(image, [1.; 4]);
        assert!(integrate_plane_waves(
            &paths,
            &[500., 3., 1000., 1.],
            2,
            1.,
            &mut image
        ));
        assert!((image[0] - 1.5).abs() < 1e-12);
    }
    #[test]
    fn one_fringe_per_pixel_averages_to_dc_on_either_axis() {
        for axis in [9, 10] {
            let mut paths = [1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0.];
            paths[axis] = 0.5;
            let mut image = [0.; 6];
            assert!(integrate_plane_waves(
                &paths,
                &[500., 1.],
                3,
                1.,
                &mut image
            ));
            assert!(image.iter().all(|v| (*v - 2.).abs() < 1e-12));
            paths[axis] = 1.1;
            assert!(!integrate_plane_waves(
                &paths,
                &[500., 1.],
                3,
                1.,
                &mut image
            ));
        }
    }
}

/// Integrate a batch of complex slit fields on a common camera grid.
/// fields: [Re[n], Im[n]] per X position. Fourier: rows of [cos[n], sin[n]].
/// samples: [grid index, 4 interpolation weights, open Re, open Im,
///           reference power, measurement power, Re cross, Im cross].
/// All power and cross terms already include spectral density, dλ, splitter
/// phase and sagittal quadrature. Preserve the sign of the imaginary term.
#[wasm_bindgen]
pub fn project_scan_band(
    n: usize,
    fields: &[f64],
    fourier: &[f64],
    samples: &[f64],
    weights: &[f64],
    min_open_power: f64,
    intensity: &mut [f64],
    fringe: &mut [f64],
) -> bool {
    const STRIDE: usize = 11;
    if n == 0
        || n > fields.len() / 2
        || weights.is_empty()
        || samples.len() % STRIDE != 0
        || fields.len() % (2 * n) != 0
        || fourier.len() % (2 * n) != 0
        || samples.len() / STRIDE % weights.len() != 0
    {
        return false;
    }
    let pixels = samples.len() / STRIDE / weights.len();
    let grid = fourier.len() / (2 * n);
    if pixels == 0
        || grid < 4
        || intensity.len() % pixels != 0
        || intensity.len() / pixels != fields.len() / (2 * n)
        || (!fringe.is_empty() && intensity.len() != fringe.len())
    {
        return false;
    }
    let mut projected = vec![[0., 0.]; grid];
    for (q, field) in fields.chunks_exact(2 * n).enumerate() {
        let (re, im) = field.split_at(n);
        for (p, row) in projected.iter_mut().zip(fourier.chunks_exact(2 * n)) {
            let (cos, sin) = row.split_at(n);
            let (mut a, mut b) = (0., 0.);
            for i in 0..n {
                a += re[i] * cos[i] - im[i] * sin[i];
                b += re[i] * sin[i] + im[i] * cos[i];
            }
            *p = [a, b];
        }
        for (pixel, nodes) in samples.chunks_exact(STRIDE * weights.len()).enumerate() {
            let out = q * pixels + pixel;
            let mut sum = intensity[out];
            let mut cross = if fringe.is_empty() { 0. } else { fringe[out] };
            for (v, w) in nodes.chunks_exact(STRIDE).zip(weights) {
                let open_power = v[5] * v[5] + v[6] * v[6];
                let (mut a, mut b) = (0., 0.);
                if open_power > min_open_power {
                    let start = v[0] as usize;
                    if start > grid - 4 {
                        return false;
                    }
                    let data = &projected[start..start + 4];
                    let interpolate = |k: usize| {
                        v[1] * data[0][k]
                            + v[2] * data[1][k]
                            + v[3] * data[2][k]
                            + v[4] * data[3][k]
                    };
                    let (r, i) = (interpolate(0), interpolate(1));
                    a = (r * v[5] + i * v[6]) / open_power;
                    b = (i * v[5] - r * v[6]) / open_power;
                }
                sum += w * (v[7] + v[8] * (a * a + b * b) + v[9] * a - v[10] * b);
                cross += w * (v[9] * a - v[10] * b);
            }
            intensity[out] = sum;
            if !fringe.is_empty() {
                fringe[out] = cross;
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moments_and_contributions() {
        let stats = analysis_moments(&[3., 1., 2.], true);
        assert_eq!(stats, vec![2., 1., 1.1, 2., 2.9]);
        assert_eq!(analysis_moments(&[1., 3.], false), vec![2., 1.]);
        assert_eq!(
            sensitivity_rss(&[3., 4., -1., f64::NAN]),
            vec![0.36, 0.64, 0., 0.]
        );
    }
    #[test]
    fn two_wavelengths_do_not_interfere_with_each_other() {
        let mut p = [0.; 2];
        let mut e = [0.; 2];
        let pi = std::f64::consts::PI;
        assert!(accumulate_fringe_modes(
            &[2., 2., 0., pi, 2., 2., pi, pi],
            &mut p,
            &mut e,
            &[2., 3.]
        ));
        assert_eq!(p, [4., 4.]);
        assert_eq!(e, [8., 12.]);
    }
    #[test]
    fn complex_projection_and_pixel_sum() {
        let mut image = [0.; 2];
        let mut fringe = [0.; 2];
        let node = [0., 1., 0., 0., 0., 1., 0., 1., 1., 0., 2.];
        assert!(project_scan_band(
            1,
            &[0., 1., 0., -1.],
            &[1., 0., 0., 0., 0., 0., 0., 0.],
            &node.repeat(2),
            &[0.25, 0.75],
            0.,
            &mut image,
            &mut fringe
        ));
        assert_eq!(image, [0., 4.]);
        assert_eq!(fringe, [-2., 2.]);
    }
    #[test]
    fn psf_center_and_orientation() {
        let mut center = [0.; 2];
        let image = intensity_rgba(&[1., 0., 0., 0.], 2, true, false, &mut center);
        assert_eq!(center, [0., 1.]);
        assert_eq!(&image[8..12], &[255, 0, 0, 255]);
    }
}
