//! Incoherent OTF of traced pupil samples on a common physical image plane.
use num_complex::Complex64 as C;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::f64::consts::TAU;

#[derive(Clone, Copy)]
pub(crate) struct Sample {
    pub entrance: [f64; 2],
    pub angular: [f64; 2], // n times image-space direction cosines
    pub hit: [f64; 2],     // local image coordinates (mm)
    pub phase: f64,        // waves at the chief image point
}

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}
fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

/// Least squares P/T/D in direction-cosine coordinates on the transmitted pupil.
pub(crate) fn remove_defocus(samples: &mut [Option<Sample>]) -> Result<(), String> {
    let mut normal = vec![vec![0.; 4]; 4];
    let mut rhs = vec![0.; 4];
    let basis = |[x, y]: [f64; 2]| [1., x, y, x * x + y * y];
    for s in samples.iter().flatten() {
        let a = basis(s.angular);
        for i in 0..4 {
            rhs[i] += a[i] * s.phase;
            for j in 0..4 {
                normal[i][j] += a[i] * a[j];
            }
        }
    }
    let c = super::solve_linear(normal, rhs).ok_or("Insufficient pupil for defocus removal")?;
    for s in samples.iter_mut().flatten() {
        s.phase -= basis(s.angular)
            .iter()
            .zip(&c)
            .map(|(a, b)| a * b)
            .sum::<f64>();
    }
    Ok(())
}

pub(crate) fn evaluate(
    samples: &[Option<Sample>],
    n: usize,
    chief: [f64; 2],
    wave: f64,
    options: &Value,
) -> Result<Value, String> {
    let freqs: Vec<f64> = serde_json::from_value(options["frequencies"].clone())
        .map_err(|_| "Expected frequencies in lp/mm")?;
    if freqs.is_empty() || freqs.iter().any(|&f| !f.is_finite() || f < 0.) {
        return Err("Invalid spatial frequencies".into());
    }
    let hits = samples.iter().flatten().count();
    // The bounding box is already fitted to the illuminated rays. A few
    // isolated hits cannot support a 2-D correlation, even at zero frequency.
    if options["validateCoverage"] == true && (hits < 16 || hits * 20 < samples.len()) {
        return Err(format!(
            "Insufficient transmitted pupil: {}/{} rays",
            hits,
            samples.len()
        ));
    }
    let geometric = match options["method"].as_str() {
        Some("geometric") => true,
        Some("diffraction") => false,
        _ => return Err("Unknown MTF method".into()),
    };
    let mut t: [f64; 2] = serde_json::from_value(options["direction"].clone())
        .map_err(|_| "Expected field direction")?;
    let norm = t[0].hypot(t[1]);
    if norm == 0. || !norm.is_finite() {
        return Err("Invalid field direction".into());
    }
    t = [t[0] / norm, t[1] / norm];
    let section = if options["section"].is_object() {
        Some(super::focus_section::Section::new(
            &options["section"],
            chief,
            t,
            wave,
        )?)
    } else {
        None
    };
    let rotated;
    let samples = if section.is_some() {
        rotated = samples
            .iter()
            .map(|p| {
                p.map(|mut s| {
                    let [x, y] = s.angular;
                    s.angular = [x * t[1] - y * t[0], x * t[0] + y * t[1]];
                    s
                })
            })
            .collect::<Vec<_>>();
        rotated.as_slice()
    } else {
        samples
    };
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for p in samples.iter().flatten() {
        for k in 0..2 {
            min[k] = min[k].min(p.angular[k]);
            max[k] = max[k].max(p.angular[k]);
        }
    }
    let mesh = if let Some(s) = &section {
        s.mesh(min, max, n)?
    } else {
        n
    };
    let step = [
        (max[0] - min[0]) / (mesh - 1) as f64,
        (max[1] - min[1]) / (mesh - 1) as f64,
    ];
    // A collimated bundle can still have a geometric OTF. Its angular
    // spread is only required for rasterizing a diffraction pupil.
    if !geometric && step.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return Err("Insufficient transmitted pupil".into());
    }
    let mut weights = vec![0.; samples.len()];
    let mut pupil = if geometric {
        Vec::new()
    } else {
        vec![C::default(); mesh * mesh]
    };
    // The box is only a broad-phase filter. Rounding an outer vertex to
    // 30.999999999999996 must not drop the last pixel of a 32-point mesh.
    // At most two barycentric weights can be negative at the accepted edge.
    const EDGE_TOLERANCE: f64 = 1e-9;
    let padding = 2. * EDGE_TOLERANCE * (mesh - 1) as f64;
    for row in 0..n - 1 {
        for col in 0..n - 1 {
            let a = row * n + col;
            let b = a + 1;
            let c = a + n;
            let d = c + 1;
            let triangles = if samples[a].is_some() && samples[d].is_some() {
                [[a, b, d], [a, d, c]]
            } else {
                [[a, b, c], [b, c, d]]
            };
            for ids in triangles {
                let [Some(p), Some(q), Some(r)] = ids.map(|id| samples[id]) else {
                    continue;
                };
                if geometric {
                    let area =
                        cross(sub(q.entrance, p.entrance), sub(r.entrance, p.entrance)).abs() / 6.;
                    for i in ids {
                        weights[i] += area;
                    }
                    continue;
                }
                // Rasterize only traced, connected triangles. Do not fill vignetted holes.
                let uv = |s: Sample| {
                    [
                        (s.angular[0] - min[0]) / step[0],
                        (s.angular[1] - min[1]) / step[1],
                    ]
                };
                let (pa, qa, ra) = (uv(p), uv(q), uv(r));
                let e = sub(qa, pa);
                let g = sub(ra, pa);
                let det = cross(e, g);
                if det.abs() < 1e-12 {
                    continue;
                }
                let bounds = |k: usize| {
                    (
                        (pa[k].min(qa[k]).min(ra[k]) - padding).ceil().max(0.) as usize,
                        (pa[k].max(qa[k]).max(ra[k]) + padding)
                            .floor()
                            .min((mesh - 1) as f64) as usize,
                    )
                };
                let (x0, x1) = bounds(0);
                let (y0, y1) = bounds(1);
                for y in y0..=y1 {
                    for x in x0..=x1 {
                        let offset = sub([x as f64, y as f64], pa);
                        let b = cross(offset, g) / det;
                        let c = cross(e, offset) / det;
                        if b >= -EDGE_TOLERANCE
                            && c >= -EDGE_TOLERANCE
                            && b + c <= 1. + EDGE_TOLERANCE
                        {
                            let phase = p.phase + b * (q.phase - p.phase) + c * (r.phase - p.phase);
                            pupil[y * mesh + x] = C::from_polar(1., TAU * phase);
                        }
                    }
                }
            }
        }
    }
    let dc = if geometric {
        weights.iter().sum()
    } else {
        pupil.iter().filter(|p| p.norm_sqr() > 0.).count() as f64
    };
    if dc <= 0. {
        return Err("Empty transmitted pupil".into());
    }
    if let Some(s) = section {
        let mut out = s.render(pupil, mesh, min, step, dc)?;
        out["chief"] = json!(chief);
        out["hits"] = json!(hits);
        out["samples"] = json!(samples.len());
        return Ok(out);
    }
    let mut cache: HashMap<(isize, isize), (C, f64)> = HashMap::new();
    let mut correlation = |dx: isize, dy: isize| -> (C, f64) {
        *cache.entry((dx, dy)).or_insert_with(|| {
            let mut v = C::default();
            let mut overlap = 0.;
            if dx.unsigned_abs() < n && dy.unsigned_abs() < n {
                for y in (-dy).max(0)..(n as isize - dy.max(0)) {
                    for x in (-dx).max(0)..(n as isize - dx.max(0)) {
                        let a = pupil[y as usize * n + x as usize];
                        let b = pupil[(y + dy) as usize * n + (x + dx) as usize];
                        if a.norm_sqr() > 0. && b.norm_sqr() > 0. {
                            v += b * a.conj();
                            overlap += 1.;
                        }
                    }
                }
            }
            (v / dc, overlap / dc)
        })
    };
    let mut axes = Vec::new();
    for axis in [t, [-t[1], t[0]]] {
        let mut re = Vec::new();
        let mut im = Vec::new();
        let mut ideal = Vec::new();
        for &f in &freqs {
            let (mut h, mut clear) = (C::default(), 0.);
            if geometric {
                for (s, &wt) in samples.iter().zip(&weights) {
                    if wt > 0. {
                        if let Some(p) = s {
                            h += C::from_polar(wt, -TAU * f * dot(sub(p.hit, chief), axis));
                        }
                    }
                }
                h /= dc;
                clear = 1.;
            } else {
                let x = f * wave * 0.001 * axis[0] / step[0];
                let y = f * wave * 0.001 * axis[1] / step[1];
                if x.abs() < n as f64 && y.abs() < n as f64 {
                    let ix = x.floor() as isize;
                    let iy = y.floor() as isize;
                    let fx = x - ix as f64;
                    let fy = y - iy as f64;
                    for (dx, wx) in [(0, 1. - fx), (1, fx)] {
                        for (dy, wy) in [(0, 1. - fy), (1, fy)] {
                            let wt = wx * wy;
                            if wt > 0. {
                                let (v, a) = correlation(ix + dx, iy + dy);
                                h += v * wt;
                                clear += a * wt;
                            }
                        }
                    }
                }
            }
            re.push(h.re);
            im.push(h.im);
            ideal.push(clear);
        }
        axes.push(json!({"real":re,"imag":im,"ideal":ideal}));
    }
    Ok(json!({"axes":axes,"chief":chief,"direction":t,"hits":hits,"samples":samples.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometric_doublet_has_cosine_otf_without_a_diffraction_cutoff() {
        // A square beam, two equally weighted spots separated by 50 µm.
        // At f = 10 lp/mm they cancel, and at f = 20 lp/mm they are in phase.
        let samples = (0..16)
            .map(|i| {
                let x = (i % 4) as f64;
                let y = (i / 4) as f64;
                Some(Sample {
                    entrance: [x, y],
                    angular: [0., 0.],
                    hit: [1., 2. + if y < 2. { -0.025 } else { 0.025 }],
                    phase: 5. * x + y,
                })
            })
            .collect::<Vec<_>>();
        let frequencies = [0., 5., 10., 20., 100.];
        let transfer = evaluate(
            &samples, 4, [1.,2.], 0.55,
            &json!({"method":"geometric","direction":[0.,1.],"frequencies":frequencies,"validateCoverage":true}),
        ).unwrap();
        for (i, f) in frequencies.iter().enumerate() {
            let expected = (TAU * f * 0.025).cos();
            assert!((transfer["axes"][0]["real"][i].as_f64().unwrap() - expected).abs() < 1e-12);
            assert!(transfer["axes"][0]["imag"][i].as_f64().unwrap().abs() < 1e-12);
            assert!((transfer["axes"][1]["real"][i].as_f64().unwrap() - 1.).abs() < 1e-12);
        }
    }

    #[test]
    fn reject_sparse_mtf_instead_of_plotting_a_curve() {
        let mut samples = vec![None; 32 * 32];
        for i in 0..12 {
            samples[i] = Some(Sample {
                entrance: [0., 0.],
                angular: [0., 0.],
                hit: [0., 0.],
                phase: 0.,
            });
        }
        let result = evaluate(
            &samples,
            32,
            [0., 0.],
            0.55,
            &json!({"method":"diffraction","frequencies":[10.],"direction":[0.,1.],"validateCoverage":true}),
        );
        assert!(result.unwrap_err().contains("12/1024"));
    }

    #[test]
    fn one_mesh_shift_includes_the_last_row_and_preserves_a_vignetted_hole() {
        let n = 32;
        // The outer vertex lands one ULP below 31 after division by the pitch.
        let span = 0.0067_f64;
        let pitch = span / (n - 1) as f64;
        assert!(span / pitch < (n - 1) as f64);
        let angle = |i: usize| if i == n - 1 { span } else { i as f64 * pitch };
        let mut samples = (0..n * n)
            .map(|i| {
                Some(Sample {
                    entrance: [0., 0.],
                    angular: [angle(i % n), angle(i / n)],
                    hit: [0., 0.],
                    phase: 0.,
                })
            })
            .collect::<Vec<_>>();
        let options = json!({"method":"diffraction","direction":[0.,1.],
            "frequencies":[0.,pitch/(0.55 * 0.001)],"validateCoverage":true});
        for removed in [0, 1] {
            if removed == 1 {
                samples[n / 2 * n + n / 2] = None;
            }
            let transfer = evaluate(&samples, n, [0., 0.], 0.55, &options).unwrap();
            // A missing interior sample removes two pairs at a one-pixel shift.
            let overlap = (n * (n - 1) - 2 * removed) as f64 / (n * n - removed) as f64;
            for axis in transfer["axes"].as_array().unwrap() {
                for key in ["ideal", "real"] {
                    assert_eq!(axis[key][0], 1.);
                    let value = axis[key][1].as_f64().unwrap();
                    assert!((value - overlap).abs() < 1e-12, "{value} vs {overlap}");
                }
            }
        }
    }

    #[test]
    fn circular_pupil_matches_incoherent_diffraction_limit() {
        let n = 129;
        let na = 0.0625;
        let wavelength = 0.55;
        let cutoff = 2. * na / (wavelength * 0.001);
        let xy = |i| 2. * i as f64 / (n - 1) as f64 - 1.;
        let samples = (0..n * n)
            .map(|i| {
                let x = xy(i % n);
                let y = xy(i / n);
                (x * x + y * y <= 1.).then_some(Sample {
                    entrance: [x, y],
                    angular: [na * x, na * y],
                    hit: [0., 0.],
                    phase: 0.,
                })
            })
            .collect::<Vec<_>>();
        let freq = [0., 10., 30., cutoff, cutoff * 1.1];
        for angle in [[0., 1.], [0.6, 0.8]] {
            let request = json!({"method":"diffraction","direction":angle,"frequencies":freq});
            let transfer = evaluate(&samples, n, [0., 0.], wavelength, &request).unwrap();
            for axis in transfer["axes"].as_array().unwrap() {
                for (i, f) in freq.iter().enumerate() {
                    let u = (f / cutoff).min(1.);
                    let expected = 2. / std::f64::consts::PI * (u.acos() - u * (1. - u * u).sqrt());
                    assert!((axis["real"][i].as_f64().unwrap() - expected).abs() < 0.012);
                    assert!(axis["imag"][i].as_f64().unwrap().abs() < 1e-10);
                }
            }
        }
        let geometric = evaluate(
            &samples,
            n,
            [0., 0.],
            wavelength,
            &json!({"method":"geometric","direction":[0.,1.],"frequencies":freq}),
        )
        .unwrap();
        assert!(geometric["axes"][0]["real"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| (v.as_f64().unwrap() - 1.).abs() < 1e-10));
    }
}
