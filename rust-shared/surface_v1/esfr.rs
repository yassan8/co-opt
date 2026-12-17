//! Slanted-edge response on the simulated detector raster. The caller transposes
//! the patch for Y. Pixel centres are unit spaced. Only small 8-bit sRGB patches
//! cross the UI boundary. No resampling of the edge precedes the fit.
//! Method notes: documentation/manual/{ja,en}/image-simulation.html.
use super::{issue, Result};
use serde_json::{json, Value};
use std::f64::consts::{PI, TAU};

const Q: usize = 4;
const STEPS: usize = 128;
const ORDER: usize = 5;

fn invalid() -> super::Issue {
    issue(
        "UNRESOLVED_EDGE",
        "No isolated, sufficiently slanted edge at the detector location",
    )
}
fn hann(t: f64) -> f64 {
    0.5 + 0.5 * (PI * t.clamp(-1., 1.)).cos()
}

// Least-squares degree-five fit in a discrete orthogonal basis. Projections
// use samples on [-1, 1] to avoid large powers of absolute sensor coordinates.
fn fit(xs: &[f64]) -> Vec<f64> {
    let n = xs.len();
    let mut bases: Vec<Vec<f64>> = vec![];
    let mut line = vec![0.; n];
    for order in 0..=ORDER {
        let mut b: Vec<_> = (0..n)
            .map(|i| (2. * i as f64 / (n - 1) as f64 - 1.).powi(order as i32))
            .collect();
        for p in &bases {
            let c: f64 = b.iter().zip(p).map(|(a, v)| a * v).sum();
            for (v, &d) in b.iter_mut().zip(p) {
                *v -= c * d;
            }
        }
        let norm = b.iter().map(|v| v * v).sum::<f64>().sqrt();
        b.iter_mut().for_each(|v| *v /= norm);
        let c: f64 = b.iter().zip(xs).map(|(a, v)| a * v).sum();
        for (v, &d) in line.iter_mut().zip(&b) {
            *v += c * d;
        }
        bases.push(b);
    }
    line
}

fn edge(line: &[f64], center: f64) -> Result<f64> {
    let half = line.len() as f64 / 2.;
    let mut moment = 0.;
    let mut sum = 0.;
    for (i, s) in line.windows(2).enumerate() {
        let x = i as f64 + 0.5;
        let d = (s[1] - s[0]) * hann((x - center) / half);
        moment += x * d;
        sum += d;
    }
    let x = moment / sum;
    if sum.abs() < 0.025 || !(0.46 * half..=1.54 * half).contains(&x) {
        return Err(invalid());
    }
    Ok(x)
}

fn crossing(sfr: &[f64], level: f64) -> Option<f64> {
    let k = sfr.windows(2).position(|s| s[0] > level && s[1] <= level)?;
    Some((k as f64 + (sfr[k] - level) / (sfr[k] - sfr[k + 1])) / (2 * STEPS) as f64)
}

fn measure(image: &[f64], w: usize) -> Result<Value> {
    let h = image.len() / w;
    let mut line = vec![(w as f64 - 1.) / 2.; h];
    let mut residual = 0.;
    for _ in 0..2 {
        let centers = image
            .chunks_exact(w)
            .zip(&line)
            .map(|(row, &cx)| edge(row, cx))
            .collect::<Result<Vec<_>>>()?;
        line = fit(&centers);
        residual = (line
            .iter()
            .zip(&centers)
            .map(|(a, b)| (a - b).powi(2))
            .sum::<f64>()
            / h as f64)
            .sqrt();
    }
    let slope = (line[h - 1] - line[0]) / (h - 1) as f64;
    if residual > 0.8 || !(0.025..=0.26).contains(&slope.abs()) {
        return Err(invalid());
    }

    // Bin by distance normal to the local tangent. A common central strip
    // avoids partial rows at the ends of the oversampled edge spread function.
    let half = Q * w / 4;
    let mut esf = vec![0.; 2 * half + 2];
    let mut count = vec![0usize; esf.len()];
    for (y, row) in image.chunks_exact(w).enumerate() {
        let lo = y.saturating_sub(1);
        let hi = (y + 1).min(h - 1);
        let dy = (line[hi] - line[lo]) / (hi - lo) as f64;
        let scale = Q as f64 / dy.hypot(1.);
        for (x, &value) in row.iter().enumerate() {
            let k = ((x as f64 - line[y]) * scale).floor() as isize + (half + 1) as isize;
            if k >= 0 && (k as usize) < esf.len() {
                esf[k as usize] += value;
                count[k as usize] += 1;
            }
        }
    }
    for (v, n) in esf.iter_mut().zip(count) {
        if n == 0 {
            return Err(invalid());
        }
        *v /= n as f64;
    }
    let lsf: Vec<_> = esf
        .windows(3)
        .enumerate()
        .map(|(i, s)| {
            let t = (i as f64 + 0.5) / half as f64 - 1.;
            0.5 * (s[2] - s[0]) * hann(t)
        })
        .collect();
    let dc = lsf.iter().sum::<f64>().abs();
    if dc < 0.025 {
        return Err(invalid());
    }
    let mut sfr = vec![1.];
    for k in 1..=STEPS {
        let omega = TAU * k as f64 / (2 * STEPS * Q) as f64;
        let (mut re, mut im) = (0., 0.);
        for (i, v) in lsf.iter().enumerate() {
            let (s, c) = (omega * i as f64).sin_cos();
            re += v * c;
            im += v * s;
        }
        // Correct for the two-sample central difference, then normalize at DC.
        sfr.push(re.hypot(im) * omega / (omega.sin() * dc));
    }
    Ok(
        json!({"slope":slope,"fitErrorPx":residual,"sfr50":crossing(&sfr,0.5),
        "sfr10":crossing(&sfr,0.1),"nyquist":sfr[STEPS],"sfr":sfr}),
    )
}

pub fn api(input: &Value) -> Result<Value> {
    let bad = || issue("INVALID_INPUT", "Expected a 32–512 px RGB patch");
    let length = |key: &str| {
        input[key]
            .as_u64()
            .filter(|n| (32..=512).contains(n))
            .map(|n| n as usize)
            .ok_or_else(bad)
    };
    let (w, h) = (length("width")?, length("height")?);
    let rgb = input["rgb"]
        .as_array()
        .filter(|v| v.len() == w * h * 3)
        .ok_or_else(bad)?;
    let lut: [f64; 256] = std::array::from_fn(|i| {
        let t = i as f64 / 255.;
        if t <= 0.04045 {
            t / 12.92
        } else {
            ((t + 0.055) / 1.055).powf(2.4)
        }
    });
    let channel = |v: &Value| {
        v.as_u64()
            .and_then(|v| u8::try_from(v).ok())
            .map(|i| lut[i as usize])
            .ok_or_else(bad)
    };
    let lum = rgb
        .chunks_exact(3)
        .map(|v| Ok(0.2126 * channel(&v[0])? + 0.7152 * channel(&v[1])? + 0.0722 * channel(&v[2])?))
        .collect::<Result<Vec<_>>>()?;
    measure(&lum, w)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn chart(blur: f64, sign: f64, slope: f64) -> Vec<f64> {
        let w = 144;
        (0..w * w)
            .map(|i| {
                let x = (i % w) as f64 - 71.5;
                let y = (i / w) as f64 - 71.5;
                let t = (x - slope * y) / slope.hypot(1.);
                0.47 + sign * 0.28 * (2. * t / blur).clamp(-1., 1.)
            })
            .collect()
    }
    #[test]
    fn box_response_and_opposite_polarities() {
        // A linear ramp of width 4 px has a rectangular derivative.
        // The first 50% crossing solves sin(4πf)/(4πf)=1/2.
        for sign in [-1., 1.] {
            let r = measure(&chart(4., sign, sign * 0.08749), 144).unwrap();
            let s = r["sfr"].as_array().unwrap();
            assert_eq!(s[0], 1.);
            assert!((r["sfr50"].as_f64().unwrap() - 0.15083864).abs() < 0.004);
            assert!((r["sfr10"].as_f64().unwrap() - 0.22698216).abs() < 0.004);
            for (k, v) in s.iter().enumerate().skip(1) {
                let a = 4. * PI * k as f64 / (2 * STEPS) as f64;
                assert!((v.as_f64().unwrap() - (a.sin() / a).abs()).abs() < 0.012);
            }
        }
    }
    #[test]
    fn no_extrapolation_and_no_invented_value() {
        let r = measure(&chart(0.6, 1., 0.08749), 144).unwrap();
        assert!(r["sfr50"].is_null() && r["sfr10"].is_null());
        assert!(measure(&chart(4., 1., 0.), 144).is_err());
        assert!(measure(&[0.2; 4096], 64).is_err());
        assert!(api(&json!({"width":256,"height":256,"rgb":[255]})).is_err());
    }
}
