//! In-process host for the same reverse-communication solver as optimization/slsqp.ts.
//! All probes, ray measurements, reductions and acceptance checks stay in Rust.
//! Input is the normalized subset admitted by src/analysis/direct-slsqp.mjs.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use surface_origins::{
    opd_scalar, requirement_geometry, requirement_hfov, requirement_limits, requirement_paraxial,
    run_native_distortion_wasm_json, slsqp::Slsqp, surface_v1,
};

type Result<T> = std::result::Result<T, String>;
const NO_FEASIBLE: &str = "No feasible point. Original design retained.";

#[derive(Deserialize)]
struct Variable {
    i: usize,
    key: String,
    min: f64,
    max: f64,
    scale: f64,
}
#[derive(Deserialize)]
struct Rule {
    kind: String,
    op: String,
    weight: f64,
    tol: f64,
    target: f64,
    ray: Option<usize>,
    field: Option<usize>,
    left: Option<usize>,
    right: Option<usize>,
    operator: Option<String>,
}
#[derive(Deserialize)]
struct Job {
    rows: Vec<Value>,
    vars: Vec<Variable>,
    rules: Vec<Rule>,
    rays: Vec<Value>,
    source: Vec<Value>,
    object: Vec<Value>,
    fields: Vec<usize>,
    grid: usize,
    limit: u32,
    #[serde(rename = "timeoutMs")]
    timeout: u64,
}
#[derive(Default, Serialize)]
struct Receipt {
    workers: u64,
    peak: u64,
    steps: usize,
    batches: usize,
    fields: usize,
    #[serde(rename = "maxBatch")]
    max_batch: usize,
}

#[derive(Clone)]
struct Sample {
    point: Vec<f64>,
    readings: Vec<Value>,
    objective: f64,
    score: f64,
    slacks: Vec<f64>,
    pupil: f64,
}
impl Sample {
    fn violation(&self) -> f64 {
        self.slacks.iter().map(|s| (-s).max(0.)).sum()
    }
    fn encode(&self, scale: f64) -> Vec<f64> {
        std::iter::once(self.objective / scale)
            .chain(self.slacks.iter().copied())
            .collect()
    }
    fn keep(&self, best: &mut Option<Sample>) {
        if self.violation() == 0. && best.as_ref().is_none_or(|b| self.objective < b.objective) {
            *best = Some(self.clone());
        }
    }
}

// Same field spacing, angular precision and zero-field offset as DIST_AT at
// normalized field 1. A clipped outer field must not be replaced by an inner one.
fn distortion(j: &Job, w: f64) -> Result<f64> {
    if w == 0. {
        return Ok(0.);
    }
    let step = if w <= 5. {
        0.5
    } else if w <= 15. {
        1.
    } else if w <= 40. {
        2.
    } else {
        (w / 25.).ceil()
    };
    let mut x = w * 0.001;
    let mut fields = Vec::new();
    while x <= w + 1e-9 {
        fields.push((x * 1e6).round() / 1e6);
        x += step;
    }
    if fields.last().is_none_or(|s| (s - w).abs() > 1e-9) {
        fields.push(w);
    }
    let response = run_native_distortion_wasm_json(
        json!({
            "opticalSystemRows":j.rows,"sourceRows":j.source,"objectRows":j.object,
            "fieldSamples":fields,"heightMode":false,"wavelength":j.source[0]["wavelength"],
            "distortionMetric":"chief-ray","includeDistortionEndpoint":true
        })
        .to_string(),
    )?;
    response["distortionEndpoint"][1]
        .as_f64()
        .ok_or_else(|| "Missing distortion endpoint".into())
}

impl Job {
    fn validate(&self) -> Result<Vec<f64>> {
        let n = self.rows.len();
        if !(4..=4096).contains(&n)
            || !(1..=256).contains(&self.vars.len())
            || !self.rules.iter().any(|r| r.op == "=")
            || self
                .rows
                .iter()
                .filter(|r| r["object type"] == "Stop")
                .count()
                != 1
            || self.rows.len().saturating_mul(self.fields.len()) > 65536
            || self.rules.len() > 4096
            || self.fields.len() > 64
            || self.source.len() != 1
            || self.source[0]["wavelength"].as_f64().is_none()
            || self.object.is_empty()
            || self.fields.iter().any(|&k| k >= self.object.len())
            || !matches!(self.grid, 32 | 64 | 128 | 256 | 512 | 1024)
            || !(1..=100000).contains(&self.limit)
            || !(1000..=1800000).contains(&self.timeout)
            || self.rays.len() > 64
            || self.rays.iter().any(|q| {
                q["surfaces"].as_array().is_none_or(|s| {
                    s.len() != n - 2
                        || s.iter()
                            .any(|v| !v["shape"]["base"].is_object() || !v["aperture"].is_object())
                }) || !matches!(
                    q["op"].as_str(),
                    Some("rayCoordinate" | "entrancePupilDiameter")
                )
            })
        {
            return Err("Invalid direct SLSQP input".into());
        }
        for (i, r) in self.rules.iter().enumerate() {
            let valid = match r.kind.as_str() {
                "REAY" | "ENPD_REAL" => r.ray.is_some_and(|k| k < self.rays.len()),
                "OPD_RMS_WAVES" => r.field.is_some_and(|k| self.fields.contains(&k)),
                "REQMATH" => {
                    r.left.is_some_and(|k| k < i)
                        && r.right.is_some_and(|k| k < i)
                        && matches!(r.operator.as_deref(), Some("+" | "-" | "*" | "/"))
                }
                "EFL" | "TSL" | "HFOV" | "DIST_AT" | "THIC" | "ALL_EDGE_ELEMENT"
                | "ALL_EDGE_AIR" => true,
                _ => false,
            };
            if !valid || r.weight <= 0. || r.tol < 0. || !matches!(r.op.as_str(), "=" | ">=" | "<=")
            {
                return Err(format!("Invalid direct requirement {}", i + 1));
            }
        }
        self.vars
            .iter()
            .map(|v| {
                if v.i == 0
                    || v.i >= n - 1
                    || v.min >= v.max
                    || v.scale <= 0.
                    || match v.key.as_str() {
                        "semidia" => v.min <= 0.,
                        "thickness" => v.min < 0.,
                        "radius" => v.min * v.max <= 0.,
                        _ => true,
                    }
                {
                    return Err("Invalid direct variable".into());
                }
                self.rows[v.i][&v.key]
                    .as_f64()
                    .filter(|x| (v.min..=v.max).contains(x))
                    .ok_or_else(|| "Invalid initial point".into())
            })
            .collect()
    }

    fn apply(&mut self, point: &[f64], stop: usize) -> Result<()> {
        if point.len() != self.vars.len() || point.iter().any(|x| !x.is_finite()) {
            return Err("Invalid direct point".into());
        }
        for (v, &x) in self.vars.iter().zip(point) {
            if x < v.min || x > v.max {
                return Err("Point out of bounds".into());
            }
            self.rows[v.i][&v.key] = json!(x);
            for q in &mut self.rays {
                q["continueChief"] = json!(true);
                let s = &mut q["surfaces"][v.i - 1];
                match v.key.as_str() {
                    "radius" => s["shape"]["base"]["c"] = json!(1. / x),
                    "thickness" => s["gapMm"] = json!(x),
                    _ => {
                        s["aperture"]["outerRadiusMm"] = json!(x);
                        if v.i == stop {
                            q["pupilRadiusMm"] = json!(x);
                            q["originZMm"] = json!(-(2. * x).max(10.));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn sample(
        &mut self,
        point: &[f64],
        stop: usize,
        w: f64,
        receipt: &mut Receipt,
    ) -> Result<Sample> {
        self.apply(point, stop)?;
        let mut steps = Vec::new();
        // Same stride and flags as packRequirementDimensions (spherical subset).
        let mut dimensions = vec![0.; self.rows.len() * 16];
        let mut previous = 1.;
        for (i, row) in self
            .rows
            .iter()
            .enumerate()
            .skip(1)
            .take(self.rows.len() - 2)
        {
            let n = row["__cooptResolvedRindex"]
                .as_f64()
                .ok_or("Missing refractive index")?;
            let t = row["thickness"].as_f64().ok_or("Missing thickness")?;
            let h = row["semidia"].as_f64().ok_or("Missing semidiameter")?;
            let radius = if row["radius"] == "INF" {
                f64::INFINITY
            } else {
                row["radius"].as_f64().ok_or("Invalid radius")?
            };
            let glass = row["material"] != "AIR";
            let gap = i == stop || (!glass && t.abs() > 1e-12);
            let flags = 1 | 8 | (if gap { 2 } else { 16 }) | (if glass { 4 } else { 0 });
            dimensions[i * 16..i * 16 + 5].copy_from_slice(&[flags as f64, radius, t, t, h]);
            steps.extend_from_slice(&[(n - previous) / radius, t, n]);
            previous = n;
        }
        let dia = 2.
            * self.rows[stop]["semidia"]
                .as_f64()
                .ok_or("Missing physical stop")?;
        let para = requirement_paraxial(&steps, stop - 1, dia, 0., 0.);
        let pupil = *para
            .get(9)
            .filter(|x| x.is_finite() && **x > 0.)
            .ok_or("No paraxial pupil")?;
        let edge = |op| requirement_geometry(&dimensions, op, 0, 0, false, 0.);
        let mut values: Vec<f64> = Vec::new();
        for ray in &self.rays {
            let id = if ray["op"] == "rayCoordinate" {
                "yMm"
            } else {
                "diameterMm"
            };
            let out = surface_v1::execute(ray);
            let value = out["result"]["rows"]
                .as_array()
                .and_then(|rr| rr.iter().find(|r| r["id"] == id))
                .and_then(|r| r["value"].as_f64())
                .ok_or_else(|| {
                    format!(
                        "Real ray not transmitted ({} {:?}): {}",
                        id, ray["fieldNumber"], out["error"]
                    )
                })?;
            values.push(value);
        }
        let dist = if self.rules.iter().any(|r| r.kind == "DIST_AT") {
            distortion(self, w)?
        } else {
            0.
        };
        let mut rms = vec![f64::NAN; self.object.len()];
        if !self.fields.is_empty() {
            // OPD uses the recomputed paraxial grid. ENPD_REAL above uses physical
            // stop aiming instead. A saved entrance diameter can be stale.
            let wave = &self.source[0]["wavelength"];
            let requests:Vec<_>=self.fields.iter().map(|&f|json!({
                "opticalSystemRows":self.rows,"sourceRows":self.source,"objectRows":self.object,
                "objectIndex":f,"surfaceIndex":self.rows.len()-1,"gridSize":self.grid,
                "wavelengthUm":wave,"opdReferenceWavelengthUm":wave,"opdWaveNormalization":"trace",
                "pupilRadiusMm":pupil/2.,"pupilSamplingMode":"entrance","chiefRayMode":"stop-center",
                "preserveImageHeightChiefRay":false,"resolveImageHeightChiefRayInRuntime":false,
                "aimPupilSamplesToStop":false,"aimPupilSamplesAtReferenceWavelength":false,
                "includeMeridionalTermSamples":false,"excludeObjectSpaceOpl":false,
                "pupilNormalizationMode":"fixed-entrance-pupil",
                "exitPupilReferencePointMode":"chief-ray-intersection",
                "referenceSphereOptions":{"referenceSphereWavelengthMode":"per-wavelength"},
                "referenceMode":"real-exit-pupil","opdDisplayMode":"pistonTiltRemoved"
            })).collect();
            let out = opd_scalar::batch(&requests, opd_scalar::Device::Cpu)?;
            receipt.workers = receipt
                .workers
                .max(out["workers"].as_u64().unwrap_or_default());
            receipt.peak = receipt.peak.max(out["peak"].as_u64().unwrap_or_default());
            receipt.batches += 1;
            receipt.max_batch = receipt.max_batch.max(requests.len());
            for (i, &f) in self.fields.iter().enumerate() {
                let r = &out["results"][i];
                if r["usedObjectIndex"] != f || r["hitCount"].as_u64().unwrap_or(0) == 0 {
                    return Err("Missing OPD field".into());
                }
                rms[f] = r["rmsWaves"].as_f64().ok_or("Invalid OPD")?;
                receipt.fields += 1;
            }
        }
        let mut s = Sample {
            point: point.to_vec(),
            readings: vec![],
            slacks: vec![],
            objective: 0.,
            score: 0.,
            pupil,
        };
        let mut results: Vec<f64> = vec![];
        for r in &self.rules {
            let y = match r.kind.as_str() {
                "REAY" | "ENPD_REAL" => values[r.ray.unwrap()],
                "EFL" => para[1],
                "TSL" => para[5],
                "HFOV" => w,
                "DIST_AT" => dist,
                "THIC" => edge(6),
                "ALL_EDGE_ELEMENT" => edge(8),
                "ALL_EDGE_AIR" => edge(9),
                "OPD_RMS_WAVES" => rms[r.field.unwrap()],
                "REQMATH" => {
                    let a = results[r.left.unwrap()];
                    let b = results[r.right.unwrap()];
                    match r.operator.as_deref() {
                        Some("*") => a * b,
                        Some("/") => a / b,
                        Some("+") => a + b,
                        _ => a - b,
                    }
                }
                _ => return Err("Unresolved direct operand".into()),
            };
            if !y.is_finite() {
                return Err(format!("Nonfinite {}", r.kind));
            }
            results.push(y);
            let op = match r.op.as_str() {
                "<=" => 1,
                ">=" => 2,
                _ => 0,
            };
            let penalty = requirement_limits(&[y], op, r.target, r.tol, r.weight);
            s.score += penalty[2];
            if op == 0 {
                s.objective += penalty[3] * penalty[3];
            } else {
                s.slacks.push(-r.weight.sqrt() * penalty[4]);
            }
            s.readings.push(
                json!({"current":y,"status":if penalty[0]==0.{"OK"}else{"NG"},
                "_violation":penalty[0],"_contribution":penalty[2]}),
            );
        }
        if !s.objective.is_finite() || !s.score.is_finite() {
            return Err("Invalid objective".into());
        }
        Ok(s)
    }
}

pub fn run(packet: &Value) -> Result<Value> {
    let mut job: Job = serde_json::from_value(packet.clone()).map_err(|e| e.to_string())?;
    let x = job.validate()?;
    let stop = job
        .rows
        .iter()
        .position(|r| r["object type"] == "Stop")
        .filter(|&s| s > 0 && s + 1 < job.rows.len())
        .ok_or("Invalid stop")?;
    let angles: Vec<_> = job
        .object
        .iter()
        .flat_map(|r| {
            [
                r["xHeightAngle"].as_f64().unwrap_or(f64::NAN),
                r["yHeightAngle"].as_f64().unwrap_or(f64::NAN),
            ]
        })
        .collect();
    let w = requirement_hfov(&angles);
    if !w.is_finite() {
        return Err("Invalid fields".into());
    }
    let bounds: Vec<_> = job.vars.iter().flat_map(|v| [v.min, v.max]).collect();
    let scales: Vec<_> = job.vars.iter().map(|v| v.scale).collect();
    let mut solver = Slsqp::new(&x, &bounds, &scales, 0, job.limit, 1e-11);
    let deadline = Instant::now() + Duration::from_millis(job.timeout);
    let check = || {
        if Instant::now() >= deadline {
            Err("Direct SLSQP timed out")
        } else {
            Ok(())
        }
    };
    let mut receipt = Receipt::default();
    let mut best = None;
    let mut last = job.sample(&x, stop, w, &mut receipt)?;
    last.keep(&mut best);
    let scale = if last.objective > 0. {
        last.objective
    } else {
        1.
    };
    let mut input = last.encode(scale);
    let mut trial: Option<Sample> = None;
    let reply = loop {
        check()?;
        let r = solver.advance(&input);
        receipt.steps += 1;
        if r.len() < 7 || !r.iter().all(|v| v.is_finite()) {
            return Err("Invalid solver response".into());
        }
        let point = &r[7..];
        match r[0] as i32 {
            -2 => {
                let p = trial
                    .take()
                    .filter(|p| p.point == point)
                    .ok_or("Invalid SLSQP acceptance")?;
                p.keep(&mut best);
                last = p;
                input.clear();
            }
            -1 | 1 => {
                let sample = job.sample(point, stop, w, &mut receipt).ok();
                input = sample.as_ref().map(|s| s.encode(scale)).unwrap_or_default();
                // A finite difference probe is never eligible for adoption.
                if r[0] == 1. {
                    trial = sample;
                }
            }
            _ => break r,
        }
    };
    let mut mode = reply[0] as i32;
    let mut refinements = 0;
    let mut refined = false;
    if matches!(mode, 0 | 9) && last.violation() > 0. {
        for _ in 0..if mode == 9 { 8 } else { 3 } {
            check()?;
            let point = solver.refine(&last.point, &last.encode(scale));
            if point.is_empty() || point == last.point {
                break;
            }
            refinements += 1;
            let Ok(candidate) = job.sample(&point, stop, w, &mut receipt) else {
                break;
            };
            if candidate.violation() == 0. {
                candidate.keep(&mut best);
                refined = true;
                break;
            }
            if candidate.violation() >= last.violation() {
                break;
            }
            last = candidate;
        }
        if !refined && mode == 0 {
            mode = 13;
        }
    }
    let selected = best.ok_or(NO_FEASIBLE)?;
    check()?;
    let final_sample = job.sample(&selected.point, stop, w, &mut receipt)?;
    check()?;
    if final_sample.violation() != 0. {
        return Err(NO_FEASIBLE.into());
    }
    let reason = match mode {
        0 => "converged",
        2 => "too-many-equalities",
        3 => "nnls-limit",
        4 => "incompatible-constraints",
        5 => "singular-lsq",
        6 => "singular-equalities",
        7 => "rank-deficient",
        8 => "no-descent",
        9 => "iteration-limit",
        10 => "invalid-optical-sample",
        11 => "invalid-problem",
        13 => "boundary-unverified",
        _ => return Err("Unexpected SLSQP exit".into()),
    };
    Ok(
        json!({"point":final_sample.point,"score":final_sample.score,"objective":final_sample.objective,
        "pupilDiameter":final_sample.pupil,"readings":final_sample.readings,"receipt":receipt,
        "stats":{"mode":mode,"reason":reason,"engine":"native-rust","iteration":reply[1],
        "accepted":reply[2],"evaluations":reply[3],"backtracks":reply[4],"restorations":reply[5],
        "invalid":reply[6],"refinements":refinements,"refined":refined,
        "equalities":0,"inequalities":final_sample.slacks.len()}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job() -> Value {
        json!({
          "grid":32, "limit":8, "timeoutMs":5000,
          "fields":[], "source":[{"wavelength":0.5876}],
          "object":[{"xHeightAngle":0,"yHeightAngle":10}],
          "rays":[],
          "rows":[{"object type":"Object"},
            {"radius":50,"thickness":4,"semidia":8,"material":"1.5","__cooptResolvedRindex":1.5},
            {"radius":-50,"thickness":3,"semidia":8,"material":"AIR","__cooptResolvedRindex":1},
            {"object type":"Stop","radius":"INF","thickness":40,"semidia":3,"material":"AIR","__cooptResolvedRindex":1},
            {"object type":"Image"}],
          "vars":[{"i":3,"key":"thickness","min":38,"max":44,"scale":1}],
          "rules":[{"kind":"TSL","op":"=","target":50,"tol":0,"weight":1},
                    {"kind":"TSL","op":"<=","target":49,"tol":0,"weight":4}]
        })
    }
    #[test]
    fn retains_only_accepted_feasible_points() {
        let mut input = job();
        let r = run(&input).unwrap();
        let length = r["readings"][0]["current"].as_f64().unwrap();
        assert!(length <= 49. && length > 48.99999);
        assert_eq!(input["rows"][3]["thickness"], 40);
        input["rules"][1]["target"] = json!(32);
        assert_eq!(run(&input).unwrap_err(), NO_FEASIBLE);
    }
    #[test]
    fn rejects_invalid_constraints_before_solving() {
        let mut input = job();
        input["rules"][1]["kind"] = json!("UNKNOWN");
        assert!(run(&input).is_err());
        input["rules"][1]["kind"] = json!("REQMATH");
        assert!(run(&input).is_err());
        input = job();
        input["vars"][0]["i"] = json!(90);
        assert!(run(&input).is_err());
    }
}
