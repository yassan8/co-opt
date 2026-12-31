//! In-process host for the same reverse-communication solver as optimization/slsqp.ts.
//! All probes, ray measurements, reductions and acceptance checks stay in Rust.
//! Input is the normalized subset admitted by src/analysis/direct-slsqp.mjs.
use opd_scalar::delta::{Anchor, Mode, Stats, Trace};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::Ordering::Relaxed;
use std::time::{Duration, Instant};
use surface_origins::{
    opd_scalar, requirement_geometry, requirement_hfov, requirement_limits, requirement_paraxial,
    run_native_distortion_wasm_json, slsqp::Slsqp, surface_v1,
};

type Result<T> = std::result::Result<T, String>;
const NO_FEASIBLE: &str = "No feasible point. Original design retained.";

#[derive(Clone, Deserialize)]
struct Variable {
    i: usize,
    key: String,
    min: f64,
    max: f64,
    scale: f64,
}
#[derive(Clone, Deserialize)]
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
#[derive(Clone, Deserialize)]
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
    #[serde(rename = "probeBatches")]
    probe_batches: usize,
    #[serde(rename = "maxProbes")]
    max_probes: usize,
    #[serde(rename = "metalRays")]
    metal_rays: usize,
    #[serde(rename = "metalFields")]
    metal_fields: usize,
    #[serde(rename = "maxMetalGroup")]
    max_metal_group: usize,
    #[serde(rename = "cpuRetries")]
    cpu_retries: usize,
    #[serde(rename = "fallbackFields")]
    fallback_fields: usize,
    #[serde(rename = "boundaryChecks")]
    boundary_checks: usize,
    #[serde(rename = "metalPolicy")]
    metal_policy: &'static str,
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
    near_wave_limit: bool,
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
        mode: Mode,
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
            let out = opd_scalar::batch_mode(&requests, opd_scalar::Device::Cpu, mode)?;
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
            near_wave_limit: false,
            objective: 0.,
            score: 0.,
            pupil,
        };
        let mut results: Vec<f64> = vec![];
        let mut wave_dependent: Vec<bool> = vec![];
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
            let wave = r.kind == "OPD_RMS_WAVES"
                || (r.kind == "REQMATH"
                    && (wave_dependent[r.left.unwrap()] || wave_dependent[r.right.unwrap()]));
            wave_dependent.push(wave);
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
                if wave && penalty[1].abs() <= 1e-6 * r.target.abs().max(1.) {
                    s.near_wave_limit = true;
                }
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

// Each probe writes only its own lens and counters. The driver still
// consumes responses in order and rejects any invalid optical sample.
struct Scheduler {
    send: Option<Trace>,
    forced: bool,
    width: usize,
    anchors: Vec<Anchor>,
    baseline: Option<f64>,
    attempts: usize,
    label: &'static str,
}
impl Scheduler {
    fn new(job: &Job, bytes: usize) -> Self {
        let cells = job.grid * job.grid * job.fields.len();
        let width = rayon::current_num_threads()
            .min(8)
            .min(1_048_576 / cells.max(1))
            .min(48_000_000 / (bytes.saturating_mul(job.fields.len().max(1))).max(1))
            .max(1);
        // Balance the final group instead of comparing two-column tails
        // against a full eight-column CPU timing.
        let probes = job.vars.len() * 2;
        let width = probes.div_ceil(probes.div_ceil(width));
        let setting = std::env::var("COOPT_SLSQP_METAL").unwrap_or_default();
        let forced = setting == "1";
        #[cfg(target_os = "macos")]
        let send = Some(crate::physical_gpu::differences as Trace);
        #[cfg(not(target_os = "macos"))]
        let send: Option<Trace> = None;
        let label = if send.is_none() {
            "cpu-platform"
        } else if setting == "0" {
            "cpu-selected"
        } else if cells == 0
            || cells > 524288
            || job.grid > 512
            || job.rows.len() > 129
            || (!forced && (cells < 32768 || cells * job.rows.len() < 400000))
        {
            "cpu-size"
        } else if forced {
            "metal-requested"
        } else {
            "auto"
        };
        let send = send.filter(|_| !label.starts_with("cpu"));
        Self {
            send,
            forced,
            width,
            anchors: vec![],
            baseline: None,
            attempts: 0,
            label,
        }
    }
    fn reference(&mut self, n: usize) -> Mode<'_> {
        self.anchors.clear();
        if self.send.is_none() {
            return Mode::Full;
        }
        self.anchors.resize_with(n, Anchor::new);
        Mode::Save(&self.anchors)
    }
    fn probes(
        &mut self,
        job: &Job,
        points: Vec<Vec<f64>>,
        stop: usize,
        w: f64,
        receipt: &mut Receipt,
    ) -> Vec<(Vec<f64>, Option<Sample>)> {
        let use_gpu = self.send.is_some() && (self.forced || self.baseline.is_some());
        let send = self.send;
        let anchors = &self.anchors;
        let start = Instant::now();
        let k = points.len();
        let results = points
            .into_par_iter()
            .map(|p| {
                let mut local = Receipt::default();
                let stats = Stats::default();
                let mode = match (send, use_gpu) {
                    (Some(provider), true) => Mode::Probe(anchors, provider, &stats),
                    _ => Mode::Full,
                };
                let mut copy = job.clone();
                let mut sample = copy.sample(&p, stop, w, &mut local, mode).ok();
                // Near wave-dependent constraints, rebuild the numerical
                // sample at full precision before computing a derivative.
                if use_gpu && sample.as_ref().is_none_or(|s| s.near_wave_limit) {
                    local.boundary_checks += 1;
                    sample = copy.sample(&p, stop, w, &mut local, Mode::Full).ok();
                } else if sample.is_some() {
                    local.metal_rays = stats.rays.load(Relaxed);
                    local.metal_fields = stats.fields.load(Relaxed);
                }
                local.max_metal_group = stats.max_group.load(Relaxed);
                local.cpu_retries = stats.retraced.load(Relaxed);
                local.fallback_fields = stats.failed.load(Relaxed);
                (p, sample, local)
            })
            .collect::<Vec<_>>();
        let cost = start.elapsed().as_secs_f64() / k as f64;
        let rays: usize = results.iter().map(|(_, _, r)| r.metal_rays).sum();
        if use_gpu {
            self.attempts += 1;
            receipt.metal_rays += rays;
            for (_, _, r) in &results {
                receipt.metal_fields += r.metal_fields;
                receipt.max_metal_group = receipt.max_metal_group.max(r.max_metal_group);
                receipt.cpu_retries += r.cpu_retries;
                receipt.fallback_fields += r.fallback_fields;
            }
            if rays == 0 {
                self.label = "cpu-no-verified-deltas";
                self.send = None;
            } else if !self.forced
                && self.attempts > 1
                && k == self.width
                && cost > 1.05 * self.baseline.unwrap_or(f64::INFINITY)
            {
                self.label = "cpu-faster";
                self.send = None;
            }
        } else if self.send.is_some() {
            self.baseline = Some(cost)
        }
        receipt.probe_batches += 1;
        receipt.max_probes = receipt.max_probes.max(k);
        results
            .into_iter()
            .map(|(p, s, r)| {
                receipt.boundary_checks += r.boundary_checks;
                receipt.workers = receipt.workers.max(r.workers);
                receipt.peak = receipt.peak.max(r.peak);
                receipt.batches += r.batches;
                receipt.fields += r.fields;
                receipt.max_batch = receipt.max_batch.max(r.max_batch);
                (p, s)
            })
            .collect()
    }
}

pub fn run(packet: &Value) -> Result<Value> {
    run_until(packet, || false)
}

pub fn run_until(packet: &Value, stopped: impl Fn() -> bool) -> Result<Value> {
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
        if stopped() {
            return Err("Direct SLSQP stopped");
        }
        if Instant::now() >= deadline {
            Err("Direct SLSQP timed out")
        } else {
            Ok(())
        }
    };
    let mut receipt = Receipt::default();
    let mut best = None;
    let mut schedule = Scheduler::new(&job, packet.to_string().len());
    let mut cache = Vec::new();
    check()?;
    let mut last = job.sample(
        &x,
        stop,
        w,
        &mut receipt,
        schedule.reference(job.fields.len()),
    )?;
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
            -1 => {
                if !cache
                    .iter()
                    .any(|(p, _): &(Vec<f64>, Option<Sample>)| p == point)
                {
                    cache = schedule.probes(
                        &job,
                        solver.probe_batch(schedule.width),
                        stop,
                        w,
                        &mut receipt,
                    );
                }
                let idx = cache
                    .iter()
                    .position(|(p, _)| p == point)
                    .ok_or("SLSQP probe mismatch")?;
                input = cache
                    .swap_remove(idx)
                    .1
                    .map(|s| s.encode(scale))
                    .unwrap_or_default();
            }
            1 => {
                cache.clear();
                trial = job
                    .sample(
                        point,
                        stop,
                        w,
                        &mut receipt,
                        schedule.reference(job.fields.len()),
                    )
                    .ok();
                input = trial.as_ref().map(|s| s.encode(scale)).unwrap_or_default();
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
            let Ok(candidate) = job.sample(&point, stop, w, &mut receipt, Mode::Full) else {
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
    receipt.metal_policy = schedule.label;
    let final_sample = job.sample(&selected.point, stop, w, &mut receipt, Mode::Full)?;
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
    fn respects_stop_before_any_work() {
        assert_eq!(
            run_until(&job(), || true).unwrap_err(),
            "Direct SLSQP stopped"
        );
    }
    #[test]
    fn parallel_stencils_match_serial_including_one_sided_bounds() {
        let mut j = job();
        j["vars"]
            .as_array_mut()
            .unwrap()
            .push(json!({"i":1,"key":"thickness","min":4,"max":8,"scale":1}));
        let solve = |n| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(n)
                .build()
                .unwrap()
                .install(|| run(&j).unwrap())
        };
        let one = solve(1);
        let many = solve(4);
        assert_eq!(one["receipt"]["maxProbes"], 1);
        assert!(many["receipt"]["maxProbes"].as_u64().unwrap() >= 2);
        for key in ["point", "readings", "stats", "score"] {
            assert_eq!(one[key], many[key]);
        }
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
