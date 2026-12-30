//! Wavelength × incidence map. Optical constants are resolved once per
//! wavelength. The scalar FP64 evaluator also handles metals, evanescent
//! waves and critical incidence. Only the eligible lossless grid can use GPU.
use super::{film::Stack, invalid, json, read, wave::Engine, Result, Value};
use std::collections::BTreeSet;

type Power = [f64; 4];

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Options {
    angles_deg: Vec<f64>,
    #[serde(default)]
    engine: Engine,
}

fn exact(s: &Stack, cosine: f64) -> Result<Power> {
    let a = s.coefficients(cosine)?;
    let [rs, rp] = a.reflection();
    let [ts, tp] = a.transmission();
    Ok([rs, rp, ts, tp])
}

fn cpu(data: &[Stack], cosines: &[f64]) -> Result<(Vec<Power>, usize)> {
    let line = |&c: &f64| data.iter().map(|s| exact(s, c)).collect::<Result<Vec<_>>>();
    #[cfg(feature = "native-rayon")]
    if cosines.len() * data.len() >= 256 {
        use rayon::prelude::*;
        let batches = cosines
            .par_iter()
            .map(|c| Ok((rayon::current_thread_index(), line(c)?)))
            .collect::<Result<Vec<_>>>()?;
        let n = batches
            .iter()
            .filter_map(|(i, _)| *i)
            .collect::<BTreeSet<_>>()
            .len();
        return Ok((batches.into_iter().flat_map(|(_, row)| row).collect(), n));
    }
    Ok((
        cosines
            .iter()
            .map(line)
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect(),
        0,
    ))
}

fn packet(data: &[Stack], cosines: &[f64]) -> std::result::Result<Vec<f32>, String> {
    let n = data[0].indices.len();
    let max_beta = 1. - cosines.last().unwrap().powi(2);
    let mut packet = Vec::with_capacity(4 + cosines.len() + 2 * n * data.len());
    packet.extend([data.len() as f32, cosines.len() as f32, n as f32, 0.]);
    packet.extend(cosines.iter().map(|c| *c as f32));
    for stack in data {
        let limit = stack.indices[0].re.powi(2) * max_beta;
        if stack.indices.len() != n {
            return Err("Inconsistent layer count".into());
        }
        for (z, &h) in stack.indices.iter().zip(&stack.phase) {
            if z.im != 0. {
                return Err("Absorbing layer or substrate requires FP64".into());
            }
            if !(0.5..=5.).contains(&z.re) || z.re * z.re - limit < 0.01 || h * z.re > 64. {
                return Err(
                    "Critical angle, high index contrast or thick film requires FP64".into(),
                );
            }
            packet.extend([z.re as f32, h as f32]);
        }
    }
    Ok(packet)
}

fn audit(data: &[Stack], cosines: &[f64], powers: &[Power]) -> std::result::Result<f64, String> {
    let (nx, ny) = (data.len(), cosines.len());
    if powers.len() != nx * ny
        || powers.iter().any(|q| {
            q.iter().any(|x| !x.is_finite() || !(0.0..=1.).contains(x))
                || (q[0] + q[2] - 1.).abs() > 1e-6
                || (q[1] + q[3] - 1.).abs() > 1e-6
        })
    {
        return Err("Invalid GPU film energy".into());
    }
    // Include maxima and minima as well as a regular lattice. For each
    // row and column, inspect a wavelength/angle with a steep response.
    let mut check = BTreeSet::new();
    for j in 0..=8 {
        for i in 0..=8 {
            check.insert((j * (ny - 1) / 8) * nx + i * (nx - 1) / 8);
        }
    }
    for k in 0..2 {
        let range = 0..powers.len();
        let order = |&a: &usize, &b: &usize| powers[a][k].total_cmp(&powers[b][k]);
        check.insert(range.clone().min_by(order).unwrap());
        check.insert(range.max_by(order).unwrap());
    }
    let change = |p: usize, d: usize| {
        (powers[p][0] - powers[p - d][0])
            .abs()
            .max((powers[p][1] - powers[p - d][1]).abs())
    };
    for y in 0..ny {
        let row = y * nx;
        if let Some(i) = (row + 1..row + nx).max_by(|&a, &b| change(a, 1).total_cmp(&change(b, 1)))
        {
            check.insert(i);
        }
    }
    for x in 0..nx {
        if let Some(i) = (x + nx..powers.len())
            .step_by(nx)
            .max_by(|&a, &b| change(a, nx).total_cmp(&change(b, nx)))
        {
            check.insert(i);
        }
    }
    let mut worst: f64 = 0.;
    for id in check {
        let reference =
            exact(&data[id % nx], cosines[id / nx]).map_err(|_| "Cannot check grid in FP64")?;
        for (a, b) in reference.into_iter().zip(powers[id]) {
            worst = worst.max((a - b).abs());
        }
    }
    if worst > 2e-5 {
        return Err(format!("Film map FP64 audit error {:.3e}", worst));
    }
    Ok(worst)
}

fn device(
    data: &[Stack],
    cosines: &[f64],
) -> std::result::Result<(Vec<Power>, String, f64), String> {
    let buf = packet(data, cosines)?;
    let n = data.len() * cosines.len();
    #[cfg(target_arch = "wasm32")]
    let (values, backend) = super::wave::web(&buf, n, "film")?;
    #[cfg(not(target_arch = "wasm32"))]
    let (values, backend) = crate::accelerator::film(&buf, n)?;
    if values.len() != 4 * n {
        return Err("Invalid GPU film map length".into());
    }
    let powers = values
        .chunks_exact(4)
        .map(|v| std::array::from_fn(|i| v[i] as f64))
        .collect::<Vec<_>>();
    let worst = audit(data, cosines, &powers)?;
    Ok((powers, backend, worst))
}

pub(super) fn evaluate(options: &Value, nm: &[f64], data: &[Stack]) -> Result<Value> {
    let o: Options = read(options)?;
    let (nx, ny) = (nm.len(), o.angles_deg.len());
    if !(1..=2049).contains(&nx)
        || !(1..=1025).contains(&ny)
        || nx * ny > 65536
        || nm.windows(2).any(|v| v[1] <= v[0])
        || o.angles_deg.iter().any(|a| !(0.0..90.).contains(a))
        || o.angles_deg.windows(2).any(|v| v[1] <= v[0])
    {
        return Err(invalid("Ascending wavelengths and angles in [0,90) required, at most 2049 × 1025 and 65536 cells"));
    }
    let cosines = o
        .angles_deg
        .iter()
        .map(|a| a.to_radians().cos())
        .collect::<Vec<_>>();
    let mut engine = json!({"backend":"cpu"});
    let try_gpu = match o.engine {
        Engine::Auto => nx * ny * (data[0].indices.len() - 2) >= 131072,
        Engine::Cpu => false,
        Engine::Gpu => true,
    };
    let (values, workers) = if try_gpu {
        match device(data, &cosines) {
            Ok((v, b, e)) => {
                engine = json!({"backend":b,"maxAuditError":e});
                (v, 0)
            }
            Err(e) if e == "pending" => return Ok(json!({"pending":true})),
            Err(e) => {
                engine["fallback"] = json!(e);
                cpu(data, &cosines)?
            }
        }
    } else {
        cpu(data, &cosines)?
    };
    let column = |i: usize| values.iter().map(|v| v[i]).collect::<Vec<_>>();
    Ok(json!({"anglesDeg":o.angles_deg,"wavelengthsNm":nm,
        "rs":column(0),"rp":column(1),"ts":column(2),"tp":column(3),
        "engine":engine,"rayonWorkers":workers}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface_v1::physical::film::Film;
    #[test]
    fn map_limits_energy_and_native_audit() {
        let film: Film = read(&json!({"layers":[{"n":1.38,"thicknessNm":96.}]})).unwrap();
        let nm = [450., 550., 650.];
        let data = nm.map(|w| film.at(w, 1., 1.52, 0.).unwrap());
        let angles = [0., 25., 55., 80.];
        let v = evaluate(&json!({"anglesDeg":angles,"engine":"cpu"}), &nm, &data).unwrap();
        let cosines = angles.map(|a: f64| a.to_radians().cos());
        let (mut cols, _) = cpu(&data, &cosines).unwrap();
        for (i, [rs, rp, ts, tp]) in cols.iter().copied().enumerate() {
            assert!((rs + ts - 1.).abs() < 1e-12 && (rp + tp - 1.).abs() < 1e-12);
            assert_eq!(v["rp"][i], rp);
        }
        assert_eq!(packet(&data, &cosines).unwrap().len(), 4 + 4 + 3 * 3 * 2);
        assert_eq!(audit(&data, &cosines, &cols).unwrap(), 0.);
        cols[6][0] += 0.001;
        cols[6][2] -= 0.001;
        assert!(audit(&data, &cosines, &cols).is_err());
        let absorp = film.at(550., 1., 0.4, 2.5).unwrap();
        assert!(packet(&[absorp], &cosines).is_err());
        assert!(packet(&[film.at(550., 1.52, 1., 0.).unwrap()], &cosines).is_err());
        assert!(evaluate(&json!({"anglesDeg":[60,0]}), &nm, &data).is_err());
        assert!(evaluate(&json!({"anglesDeg":[90]}), &nm, &data).is_err());
    }
}
