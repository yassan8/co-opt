//! One detector, one object direction per field. Wavelengths share the
//! reference-wavelength aim, so lateral colour survives spectral integration.
use super::{normalize_coord_trans_row, run_native_opd_map_value_with_rows, solve_exact_field};
use num_complex::Complex64;
use serde_json::{json, Value};
use std::f64::consts::TAU;

const AIM_TOLERANCE_MM: f64 = 1.0e-6;

fn rows(line: &Value) -> Result<Vec<Value>, String> {
    let data = line["rows"]
        .as_array()
        .filter(|r| r.len() > 1)
        .ok_or("Missing MTF surfaces")?;
    Ok(data.iter().map(normalize_coord_trans_row).collect())
}

fn number(x: &Value) -> Result<f64, String> {
    x.as_f64()
        .filter(|x| x.is_finite())
        .ok_or_else(|| "Invalid MTF data".to_string())
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn aim(
    reference: &Value,
    image: usize,
    target: [f64; 2],
    seed: [f64; 2],
    infinite: bool,
) -> Result<([f64; 2], [f64; 2]), String> {
    let optics = rows(reference)?;
    let wavelength = number(&reference["wavelength"])?;
    let solve = |xy: [f64; 2], guess: [f64; 2]| {
        let res = solve_exact_field(
            &optics,
            image,
            wavelength,
            if infinite { 0 } else { 1 },
            xy[0],
            xy[1],
            guess[0],
            guess[1],
        );
        let hit = [res[3], res[4]];
        (res[0] == 1.
            && res[1].is_finite()
            && res[2].is_finite()
            && distance(hit, xy) <= AIM_TOLERANCE_MM)
            .then_some(([res[1], res[2]], hit))
    };
    if let Some(result) = solve(target, seed) {
        return Ok(result);
    }
    // A steep edge can lie outside the valid domain of the paraxial seed.
    // Continue from the centre, never accept the last unconverged iterate.
    let mut result = ([0., 0.], [0., 0.]);
    for i in 1..=8 {
        let t = i as f64 / 8.;
        let factor = if i > 1 { i as f64 / (i - 1) as f64 } else { 0. };
        let guess = if i == 1 {
            [seed[0] * t, seed[1] * t]
        } else {
            [result.0[0] * factor, result.0[1] * factor]
        };
        result = solve([target[0] * t, target[1] * t], guess).ok_or("Unreachable image height")?;
    }
    Ok(result)
}

fn phase_shift(axis: usize, dir: [f64; 2], delta: [f64; 2], f: f64) -> Complex64 {
    let shift = if axis == 0 {
        dir[0] * delta[0] + dir[1] * delta[1]
    } else {
        -dir[1] * delta[0] + dir[0] * delta[1]
    };
    Complex64::from_polar(1., -TAU * f * shift)
}

/// Keep the shared spectrum separate from each field for native batch evaluation.
pub fn calculate_point(spec: &Value, req: &Value) -> Result<Value, String> {
    let target = [number(&req["field"][0])?, number(&req["field"][1])?];
    let image = spec["surface"].as_u64().ok_or("Invalid image surface")? as usize;
    let infinite = spec["infinite"] == true;
    let by_height = req["position"] == "ImageHeight";
    let (position, point, reference_hit) = if by_height {
        let seed = [number(&req["seed"][0])?, number(&req["seed"][1])?];
        let (p, hit) = aim(&spec["reference"], image, target, seed, infinite)?;
        (if infinite { "Angle" } else { "Rectangle" }, p, Some(hit))
    } else {
        (
            req["position"].as_str().ok_or("Invalid field")?,
            target,
            None,
        )
    };
    let length = target[0].hypot(target[1]);
    let dir = if length > 0. {
        [target[0] / length, target[1] / length]
    } else {
        [0., 1.]
    };
    let field = json!({"position":position,"xHeightAngle":point[0],"yHeightAngle":point[1],
        "xHeight":point[0],"yHeight":point[1]});
    let frequencies: Vec<f64> = serde_json::from_value(spec["frequencies"].clone())
        .map_err(|_| "Invalid MTF frequencies")?;
    let mut otf = vec![vec![Complex64::default(); frequencies.len()]; 2];
    let mut limits = vec![vec![0.; frequencies.len()]; 2];
    let mut lines = Vec::new();
    let mut sum = 0.;
    let mut centre = None;
    let section = spec["section"].is_object();
    let method = match spec.get("method").and_then(Value::as_str) {
        None | Some("diffraction") => "diffraction",
        Some("geometric") if !section && spec["removeDefocus"] != true => "geometric",
        Some("geometric") => return Err("Geometric MTF uses the actual image surface".into()),
        _ => return Err("Unknown MTF method".into()),
    };
    let mut config = spec["section"].clone();
    for line in spec["lines"].as_array().ok_or("Missing spectrum")? {
        let wavelength = number(&line["wavelength"])?;
        let weight = number(&line["weight"])?;
        if weight <= 0. || wavelength <= 0. {
            return Err("Invalid MTF spectrum".into());
        }
        let optics = rows(line)?;
        if section && lines.is_empty() && wavelength != number(&spec["reference"]["wavelength"])? {
            return Err("Start with the reference wavelength".into());
        }
        let input = json!({"objectRows":[field],"objectIndex":0,"surfaceIndex":image,
            "gridSize":spec["grid"],"wavelengthUm":wavelength,"aimPupilSamplesToStop":true,
            "pupilSamplingMode":"stop","resolveImageHeightChiefRayInRuntime":true,
            "pupilTransfer":{"method":method,"frequencies":frequencies,"direction":dir,
                "removeDefocus":spec["removeDefocus"],"section":config,"validateCoverage":true}});
        let part = run_native_opd_map_value_with_rows(&input, Some(&optics), None, None)?;
        let chief = [number(&part["chief"][0])?, number(&part["chief"][1])?];
        if by_height
            && wavelength == number(&spec["reference"]["wavelength"])?
            && distance(chief, target) > AIM_TOLERANCE_MM
        {
            return Err("Chief missed the requested image height".into());
        }
        if section {
            config["reference"] = part["reference"].clone();
            let mut section_line = part;
            section_line["wavelengthUm"] = json!(wavelength);
            section_line["weight"] = json!(weight);
            lines.push(section_line);
            continue;
        }
        let origin = centre.get_or_insert(chief);
        let delta = [chief[0] - origin[0], chief[1] - origin[1]];
        let mut mono = Vec::new();
        for axis in 0..2 {
            let a = &part["axes"][axis];
            let mut values = Vec::new();
            for (i, &f) in frequencies.iter().enumerate() {
                let h = Complex64::new(number(&a["real"][i])?, number(&a["imag"][i])?);
                otf[axis][i] += h * phase_shift(axis, dir, delta, f) * weight;
                limits[axis][i] += number(&a["ideal"][i])? * weight;
                values.push(h.norm());
            }
            mono.push(values);
        }
        sum += weight;
        lines.push(json!({"wavelengthUm":wavelength,"chief":chief,"mtf":mono,
            "hits":part["hits"],"samples":part["samples"],"pupilBox":part["pupilBox"]}));
    }
    if section && !lines.is_empty() {
        return Ok(
            json!({"backend":"rust-focus-section","field":target,"object":point,
            "referenceHit":reference_hit,"lines":lines}),
        );
    }
    if sum <= 0. {
        return Err("Missing MTF spectrum".into());
    }
    let curves: Vec<_> = otf
        .iter()
        .map(|axis| {
            axis.iter()
                .map(|v| (v.norm() / sum).min(1.))
                .collect::<Vec<_>>()
        })
        .collect();
    for v in limits.iter_mut().flatten() {
        *v /= sum;
    }
    Ok(
        json!({"backend":"rust-physical-pupil","method":method,"field":target,"object":point,
        "referenceHit":reference_hit,"lines":lines,"tangential":curves[0],"sagittal":curves[1],
        "idealTangential":limits[0],"idealSagittal":limits[1]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lateral_colour_cancels_opposite_phase_along_the_field() {
        let d = [0., 1.];
        let offset = [0., 0.05];
        assert!((phase_shift(0, d, offset, 10.) + Complex64::new(1., 0.)).norm() < 1e-12);
        assert!((phase_shift(1, d, offset, 10.) - Complex64::new(1., 0.)).norm() < 1e-12);
    }
}
