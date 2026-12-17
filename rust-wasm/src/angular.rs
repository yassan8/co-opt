//! Far-field PSF and optical transfer in angular units.
//! We sample the *physical* exit bundle, including pupil magnification.
//! A phase in waves is interpolated before exponentiation. The signed
//! convention for the incident field is exp(-i 2π OPD), OPD = chief - ray.
use crate::{fft2d_forward_internal, psf_pupil, value_to_f64};
use num_complex::Complex64;
use serde_json::{json, Value};
use std::f64::consts::TAU;

type V = [f64; 2];
type Grid = Vec<Vec<f64>>;
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy)]
pub(super) struct Ray {
    pub position: V, // mm on the reference plane
    pub angle: V,    // mrad relative to the primary chief
    pub incident: V, // plane coordinates for collimated, direction cosines for finite
    pub opd: f64,    // unwrapped, in waves at the tracing wavelength
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1]]
}
fn det(a: V, b: V) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn span(rays: &[Option<Ray>], axis: V) -> V {
    rays.iter()
        .flatten()
        .fold([f64::INFINITY, f64::NEG_INFINITY], |a, r| {
            let v = dot(r.position, axis);
            [a[0].min(v), a[1].max(v)]
        })
}
fn tangent(x: f64, y: f64) -> V {
    let h = x.hypot(y);
    if h <= 1e-12 {
        [0., 1.]
    } else {
        [x / h, y / h]
    }
}
fn fft_psf(re: &Grid, im: &Grid) -> Result<Grid> {
    let (mut r, i) = fft2d_forward_internal(re, im)?;
    let mut energy = 0.;
    for (v, q) in r.iter_mut().flatten().zip(i.iter().flatten()) {
        *v = *v * *v + q * q;
        energy += *v;
    }
    if !energy.is_finite() || energy <= 0. {
        return Err("No afocal PSF energy".into());
    }
    for x in r.iter_mut().flatten() {
        *x /= energy
    }
    Ok(r)
}

// 2-D DFT bins in the optical transfer plane are periodic. Requests beyond
// the projected width are physically zero; never wrap them back into the passband.
fn interpolate(a: &Grid, x: f64, y: f64) -> f64 {
    let n = a.len() as isize;
    let i = x.floor() as isize;
    let j = y.floor() as isize;
    let u = x - i as f64;
    let v = y - j as f64;
    let g = |p: isize, q: isize| a[q.rem_euclid(n) as usize][p.rem_euclid(n) as usize];
    (1. - v) * ((1. - u) * g(i, j) + u * g(i + 1, j))
        + v * ((1. - u) * g(i, j + 1) + u * g(i + 1, j + 1))
}

struct Pupil {
    real: Grid,
    imaginary: Grid,
    pitch: f64,
    step_error: f64, // largest phase step sampled along a grid edge in waves
}

// Rasterize local triangles instead of assuming uniform spacing in the exit
// pupil. The amplitude follows conservation of flux through each ray tube.
fn pupil(rays: &[Option<Ray>], n: usize, size: usize) -> Result<Pupil> {
    let [x0, x1] = span(rays, [1., 0.]);
    let [y0, y1] = span(rays, [0., 1.]);
    let pitch = (x1 - x0).max(y1 - y0) / (n - 1) as f64;
    if !pitch.is_finite() || pitch < 1e-12 {
        return Err("Degenerate afocal pupil".into());
    }
    let mut out = Pupil {
        real: vec![vec![0.; size]; size],
        imaginary: vec![vec![0.; size]; size],
        pitch,
        step_error: 0.,
    };
    let mut sign = 0.;
    let mut count = 0;
    for j in 0..n - 1 {
        for i in 0..n - 1 {
            let a = j * n + i;
            let corners = [rays[a], rays[a + 1], rays[a + n + 1], rays[a + n]];
            for (k, l) in [(0, 1), (1, 2), (2, 3), (3, 0)] {
                if let (Some(p), Some(q)) = (corners[k], corners[l]) {
                    out.step_error = out.step_error.max((p.opd - q.opd).abs());
                }
            }
            let mut valid = corners.into_iter().flatten();
            let (Some(a), Some(b), Some(c)) = (valid.next(), valid.next(), valid.next()) else {
                continue;
            };
            let mut draw = |a: Ray, b: Ray, c: Ray| -> Result<()> {
                let u = sub(b.position, a.position);
                let v = sub(c.position, a.position);
                let area = det(u, v);
                let entrance = det(sub(b.incident, a.incident), sub(c.incident, a.incident));
                if area.abs() < pitch * pitch * 1e-12 || entrance.abs() < 1e-24 {
                    return Ok(());
                }
                if sign == 0. {
                    sign = (area * entrance).signum()
                }
                if area * entrance * sign < 0. {
                    return Err("The projected pupil folds. Select another reference plane or use geometric MTF.".into());
                }
                let amp = (entrance / area).abs().sqrt();
                let bounds = |axis: usize, start: f64| {
                    let min = a.position[axis].min(b.position[axis]).min(c.position[axis]);
                    let max = a.position[axis].max(b.position[axis]).max(c.position[axis]);
                    (((min - start) / pitch - 1e-8).ceil() as usize)
                        ..=(((max - start) / pitch + 1e-8).floor() as usize).min(n - 1)
                };
                for y in bounds(1, y0) {
                    for x in bounds(0, x0) {
                        if out.real[y][x] != 0. || out.imaginary[y][x] != 0. {
                            continue;
                        }
                        let r = sub([x0 + x as f64 * pitch, y0 + y as f64 * pitch], a.position);
                        let s = det(r, v) / area;
                        let t = det(u, r) / area;
                        if s.min(t) < -1e-8 || s + t > 1. + 1e-8 {
                            continue;
                        }
                        let phase = -TAU * (a.opd + s * (b.opd - a.opd) + t * (c.opd - a.opd));
                        let (q, p) = phase.sin_cos();
                        out.real[y][x] = amp * p;
                        out.imaginary[y][x] = amp * q;
                        count += 1;
                    }
                }
                Ok(())
            };
            draw(a, b, c)?;
            if let Some(d) = valid.next() {
                draw(a, c, d)?;
            }
        }
    }
    if count < 9 {
        return Err(
            "Too few afocal pupil samples. Increase sampling or check the apertures.".into(),
        );
    }
    Ok(out)
}

fn geometric(
    rays: &[Option<Ray>],
    n: usize,
    axes: [V; 2],
    freq: &[f64],
) -> Result<Vec<[Complex64; 2]>> {
    let mut sums = vec![[Complex64::default(); 2]; freq.len()];
    let mut weight = 0.;
    for (k, ray) in rays.iter().enumerate() {
        let Some(r) = ray else {
            continue;
        };
        let derivative = |step: usize, index: usize| {
            let a = if index > 0 { rays[k - step] } else { None };
            let b = if index + 1 < n { rays[k + step] } else { None };
            let mut d = sub(b.unwrap_or(*r).incident, a.unwrap_or(*r).incident);
            if a.is_some() && b.is_some() {
                d = d.map(|v| v * 0.5);
            }
            d
        };
        let w = det(derivative(1, k % n), derivative(n, k / n)).abs();
        if w <= 0. {
            continue;
        }
        weight += w;
        let angles = axes.map(|axis| -TAU * dot(r.angle, axis));
        for (z, &f) in sums.iter_mut().zip(freq) {
            for m in 0..2 {
                z[m] += Complex64::from_polar(w, angles[m] * f);
            }
        }
    }
    if !weight.is_finite() || weight <= 0. {
        return Err("No valid angular ray weights".into());
    }
    for z in sums.iter_mut().flatten() {
        *z /= weight;
    }
    Ok(sums)
}

// Re-bin normalized photon counts on one grid in mrad. Use a common origin
// (primary chief), preserving chromatic displacements and total flux.
fn add_line(mix: &mut Grid, psf: &Grid, scale: f64, weight: f64) {
    let n = mix.len();
    let half = (n / 2) as f64;
    for y in 0..n {
        for x in 0..n {
            let value = weight * psf[(y + n / 2) % n][(x + n / 2) % n];
            let v = half + (y as f64 - half) * scale;
            let u = half + (x as f64 - half) * scale;
            let j = v.floor() as usize;
            let i = u.floor() as usize;
            let fv = v - j as f64;
            let fu = u - i as f64;
            for (row, wy) in [(j, 1. - fv), ((j + 1).min(n - 1), fv)] {
                mix[row][i] += value * wy * (1. - fu);
                mix[row][(i + 1).min(n - 1)] += value * wy * fu;
            }
        }
    }
}

fn number(v: &Value) -> Option<f64> {
    value_to_f64(v).filter(|q| q.is_finite())
}

// Positive D means convergence towards a focus on the outgoing chief.
// In the image medium the signed radius is R=1000*n/D mm. Rationalize
// n*(hypot(R,r)-|R|) so weak vergences remain accurate at D -> 0.
fn refer_to_vergence(r: &mut Ray, diopters: f64, index: f64, wavelength_um: f64) {
    if diopters == 0. {
        return;
    }
    let r2 = dot(r.position, r.position);
    let c = diopters / (1000. * index);
    let ideal_um = diopters * r2 / (1. + (1. + c * c * r2).sqrt());
    r.opd -= ideal_um / wavelength_um;
    for i in 0..2 {
        r.angle[i] += 1000. * (c * r.position[i]).atan();
    }
}

pub(super) fn run(req: &Value) -> Result<Value> {
    let options = &req["angularAnalysis"];
    let kind = options["kind"]
        .as_str()
        .ok_or("Specify angularAnalysis.kind as psf or mtf")?;
    let method = options["method"].as_str().unwrap_or("diffraction");
    let defocus = match options.get("defocusDiopters") {
        None => 0.,
        Some(v) => number(v).ok_or("Invalid optical power in diopters")?,
    };
    let is_psf = kind == "psf";
    if !matches!(kind, "mtf" | "psf")
        || !matches!(method, "geometric" | "diffraction")
        || is_psf && method == "geometric"
    {
        return Err("Choose angular PSF, diffraction MTF or geometric MTF".into());
    }
    let lines = match req.get("angularLines") {
        Some(v) => v
            .as_array()
            .ok_or("angularLines must be an array")?
            .as_slice(),
        None => std::slice::from_ref(req),
    };
    if lines.is_empty() || lines.len() > 64 {
        return Err("Expected 1 to 64 spectral lines".into());
    }
    let n = lines[0]["gridSize"].as_u64().unwrap_or(65) as usize;
    if !(17..=512).contains(&n) || lines.len() * n * n > 2_097_152 {
        return Err(
            "Afocal pupil size must be 17 to 512 with at most 2097152 total samples".into(),
        );
    }
    let size = options["fftSize"]
        .as_u64()
        .map(|v| v as usize)
        .unwrap_or_else(|| (4 * n).next_power_of_two().min(1024));
    if method == "diffraction" && (size < 2 * n || size > 1024 || !size.is_power_of_two()) {
        return Err(
            "Angular FFT size must be a power of two from twice the grid size through 1024".into(),
        );
    }
    let freq: Vec<f64> = if is_psf {
        vec![]
    } else {
        let xs = options["frequenciesCyclesPerMrad"]
            .as_array()
            .ok_or("MTF requires frequenciesCyclesPerMrad")?;
        if xs.is_empty() || xs.len() > 2049 {
            return Err("Expected 1 to 2049 angular frequencies".into());
        }
        xs.iter()
            .map(|v| {
                number(v)
                    .filter(|f| *f >= 0.)
                    .ok_or_else(|| "Invalid angular frequency".to_owned())
            })
            .collect::<Result<_>>()?
    };
    let mut curve = vec![[Complex64::default(); 2]; freq.len()];
    let mut weights = 0.;
    let mut records = vec![];
    let mut plane = Value::Null;
    let mut axes = [[0., 1.], [1., 0.]];
    let mut mixture = vec![];
    let mut pitch_mrad: f64 = 0.;
    let mut undersampled = false;
    let mut images = Vec::new();
    if is_psf && lines.len() * size * size > 8_388_608 {
        return Err("Reduce angular PSF size or spectral lines".into());
    }
    for (line_no, line) in lines.iter().enumerate() {
        if line["referenceMode"] != "afocal-image-space"
            || line["gridSize"].as_u64().unwrap_or(n as u64) != n as u64
        {
            return Err(
                "Angular analyses require a common afocal pupil size and reference mode".into(),
            );
        }
        let weight = match line.get("spectralWeight") {
            Some(v) => number(v)
                .filter(|v| *v >= 0.)
                .ok_or("Invalid spectral weight")?,
            None => 1.,
        };
        if weight == 0. {
            continue;
        }
        weights += weight;
        let mut q = line.clone();
        q["gridSize"] = n.into();
        q["opdWaveNormalization"] = "trace".into();
        q["opdDisplayMode"] = "raw".into();
        q["angularAnalysis"] = options.clone();
        let mut trace = psf_pupil(&q).map_err(|e| format!("Angular line {}: {e}", line_no + 1))?;
        let c = &trace.conditions;
        let wavelength = number(&c["wavelengthUm"]).ok_or("Missing wavelength")?;
        let index = number(&c["imageSpaceIndex"]).ok_or("Missing image index")?;
        if defocus != 0. {
            for ray in trace.angular_rays.iter_mut().flatten() {
                refer_to_vergence(ray, defocus, index, wavelength);
            }
        }
        let rays = &trace.angular_rays;
        if plane.is_null() {
            plane = c["afocalPlane"].clone();
            let t = tangent(
                number(&c["usedObjectX"]).unwrap_or(0.),
                number(&c["usedObjectY"]).unwrap_or(0.),
            );
            axes = [t, [t[1], -t[0]]];
        } else if plane != c["afocalPlane"] {
            return Err(
                "All wavelengths must use the same primary chief and field reference plane".into(),
            );
        }
        if rays.len() != n * n || plane.is_null() {
            return Err("Missing afocal pupil geometry".into());
        }
        let mut info = json!({"wavelengthUm":wavelength,"weight":weight,"imageSpaceIndex":index,
            "hitCount":c["hitCount"],"sampleCount":c["sampleCount"],"pupilSamplingMode":c["pupilSamplingMode"]});
        let transfer = if method == "geometric" {
            geometric(rays, n, axes, &freq)?
        } else {
            let pupil = pupil(rays, n, size)?;
            let pitch = pupil.pitch;
            // λ[µm]/(n·L[mm]) gives image-space angular sampling in mrad.
            let pixel = wavelength / (index * size as f64 * pitch);
            let support = axes.map(|axis| {
                let [lo, hi] = span(rays, axis);
                hi - lo
                    + if line["pupilGridSampling"] == "cell-centered" {
                        pitch
                    } else {
                        0.
                    }
            });
            let cutoff = support.map(|d| d * index / wavelength);
            undersampled |= pupil.step_error > 0.5;
            info["projectedWidthsMm"] = json!(support);
            info["cutoffsCyclesPerMrad"] = json!(cutoff);
            info["pixelSizeMrad"] = pixel.into();
            info["maxPhaseStepWaves"] = pupil.step_error.into();
            let psf = fft_psf(&pupil.real, &pupil.imaginary)?;
            drop(pupil);
            if is_psf {
                pitch_mrad = pitch_mrad.max(pixel);
                images.push((psf, pixel, weight));
                vec![]
            } else {
                let (real, imag) = fft2d_forward_internal(&psf, &vec![vec![0.; size]; size])?;
                freq.iter()
                    .map(|&f| {
                        std::array::from_fn(|i| {
                            if f >= cutoff[i] {
                                return Complex64::default();
                            }
                            let shift = f * wavelength / (index * pitch);
                            let [x, y] = axes[i].map(|u| u * shift);
                            Complex64::new(interpolate(&real, x, y), interpolate(&imag, x, y))
                        })
                    })
                    .collect()
            }
        };
        for (sum, v) in curve.iter_mut().zip(transfer) {
            for m in 0..2 {
                sum[m] += weight * v[m];
            }
        }
        records.push(info);
    }
    if !weights.is_finite() || weights <= 0. {
        return Err("No positive spectral weights".into());
    }
    let mut out = json!({"kind":kind,"method":method,"referenceMode":"afocal-image-space","afocalPlane":plane,
        "gridSize":n,"fftSize":if method=="diffraction"{Some(size)}else{None},
        "lines":records,"axes":axes,"defocusDiopters":defocus,"undersampled":undersampled});
    if is_psf {
        mixture.resize(size, vec![0.; size]);
        for (psf, pixel, weight) in images {
            add_line(&mut mixture, &psf, pixel / pitch_mrad, weight / weights);
        }
        out["pixelSizeMrad"] = pitch_mrad.into();
        out["centerIndex"] = (size / 2).into();
        out["psf"] = json!(mixture);
    } else {
        out["frequenciesCyclesPerMrad"] = json!(freq);
        for (index, key) in ["tangential", "sagittal"].into_iter().enumerate() {
            out[key] = json!(curve
                .iter()
                .map(|v| (v[index].norm() / weights).min(1.))
                .collect::<Vec<_>>());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::afocal::tests::fixture;
    fn round_pupil(grid: usize, angle: usize, kind: &str) -> Value {
        let mut req = fixture(false, angle, 40.);
        req["gridSize"] = grid.into();
        req["pupilGridSampling"] = "cell-centered".into();
        req["angularAnalysis"] = json!({"kind":kind,"frequenciesCyclesPerMrad":[0.,1./0.55,2./0.55,3./0.55,4./0.55,8./0.55]});
        req
    }

    #[test]
    fn afocal_vergence_sign_and_units() {
        let mut ray = Ray {
            position: [0., 2.],
            angle: [0., -2.0_f64.atan2(1500.) * 1000.],
            incident: [0., 2.],
            opd: 1.5 * (1500.0_f64.hypot(2.) - 1500.) * 1000. / 0.55,
        };
        refer_to_vergence(&mut ray, 1., 1.5, 0.55);
        assert!(ray.angle[1].abs() < 1e-12 && ray.opd.abs() < 1e-9);
        let mut q = round_pupil(64, 0, "mtf");
        let nominal = run(&q).unwrap();
        q["angularAnalysis"]["defocusDiopters"] = 0.2.into();
        let pos = run(&q).unwrap();
        q["angularAnalysis"]["defocusDiopters"] = (-0.2).into();
        let neg = run(&q).unwrap();
        let m = |v: &Value| v["tangential"][2].as_f64().unwrap();
        assert!(m(&nominal) > m(&pos) && (m(&pos) - m(&neg)).abs() < 1e-10);
    }

    #[test]
    fn afocal_clear_aperture_psf_and_mtf() {
        let r = run(&round_pupil(64, 0, "psf")).unwrap();
        let data: Grid = serde_json::from_value(r["psf"].clone()).unwrap();
        let center = data.len() / 2;
        assert!((data.iter().flatten().sum::<f64>() - 1.).abs() < 1e-10);
        let pixel = number(&r["pixelSizeMrad"]).unwrap();
        assert!((pixel - 0.55 / 16.).abs() < 1e-12, "pixel {pixel}");
        assert!(data[center][center + 5] < 0.001 * data[center][center]);
        assert!(!r["undersampled"].as_bool().unwrap());
        let mut req = round_pupil(128, 0, "mtf");
        let result = run(&req).unwrap();
        for axis in ["tangential", "sagittal"] {
            for (i, x) in [0.0_f64, 0.25, 0.5, 0.75, 1., 2.].into_iter().enumerate() {
                let expected = if x >= 1. {
                    0.
                } else {
                    4. / TAU * (x.acos() - x * (1. - x * x).sqrt())
                };
                let v = result[axis][i].as_f64().unwrap();
                assert!(
                    (v - expected).abs() < 0.006,
                    "{axis} {x}: {v} vs {expected}"
                );
            }
        }
        req["angularAnalysis"]["method"] = "geometric".into();
        req["objectIndex"] = 1.into();
        let geometric = run(&req).unwrap();
        for v in ["tangential", "sagittal"]
            .iter()
            .flat_map(|a| geometric[*a].as_array().unwrap())
        {
            assert!((v.as_f64().unwrap() - 1.).abs() < 1e-10);
        }
    }

    #[test]
    fn afocal_spectrum_has_unit_flux_and_physical_width() {
        let mut a = round_pupil(64, 0, "psf");
        let mut b = a.clone();
        a["spectralWeight"] = 2.into();
        b["wavelengthUm"] = 0.44.into();
        let r = run(&json!({"angularAnalysis":{"kind":"psf"},"angularLines":[a,b]})).unwrap();
        let data: Grid = serde_json::from_value(r["psf"].clone()).unwrap();
        assert!((data.iter().flatten().sum::<f64>() - 1.).abs() < 1e-10);
        assert!((number(&r["pixelSizeMrad"]).unwrap() - 0.55 / 16.).abs() < 1e-12);
        let mut scope = fixture(true, 0, 20.);
        scope["angularAnalysis"] = json!({"kind":"mtf","frequenciesCyclesPerMrad":[0.]});
        let r = run(&scope).unwrap();
        let width = number(&r["lines"][0]["projectedWidthsMm"][0]).unwrap();
        assert!(
            (width - 4.).abs() < 0.15,
            "exit diameter={width}, not the 8 mm entrance diameter"
        );
    }

    #[test]
    fn afocal_invalid_grids_and_mixed_fields_fail() {
        let a = round_pupil(32, 0, "psf");
        let b = round_pupil(32, 1, "psf");
        assert!(run(&json!({"angularAnalysis":{"kind":"psf"},"angularLines":[a,b]})).is_err());
        let mut q = round_pupil(32, 0, "psf");
        q["angularAnalysis"]["fftSize"] = 32.into();
        assert!(run(&q).is_err());
        assert!(run(&round_pupil(5120, 0, "mtf")).is_err());
    }
}
