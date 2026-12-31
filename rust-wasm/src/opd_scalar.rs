//! Scalar OPD evaluation for native hosts and WebAssembly workers. Chief ray, pupil geometry, reference
//! and transmitted-ray tests come from the same solver that draws the map.
//! Do not send millions of grid cells through a JavaScript or IPC boundary.
#[cfg(feature = "native-rayon")]
#[path = "opd_delta.rs"]
pub mod delta;
#[cfg(feature = "native-rayon")]
#[path = "opd_device.rs"]
mod device;
#[cfg(feature = "native-rayon")]
#[path = "opd_mirror.rs"]
mod mirror;
use super::{solve_linear, PackedMeta};
#[cfg(feature = "native-rayon")]
pub use device::{detector, Device};
#[cfg(feature = "native-rayon")]
#[path = "opd_display.rs"]
mod display;
#[cfg(feature = "native-rayon")]
pub use display::map;
#[cfg(feature = "native-rayon")]
pub(crate) use display::MapStrip;
#[cfg(feature = "native-rayon")]
use rayon::prelude::*;
use serde_json::{json, Value};
#[cfg(feature = "native-rayon")]
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed};

#[cfg(feature = "native-rayon")]
#[derive(Default)]
struct Workers {
    seen: AtomicU64,
    active: AtomicUsize,
    peak: AtomicUsize,
}

#[cfg(feature = "native-rayon")]
pub(super) struct Job<'a> {
    workers: &'a Workers,
    device: Device,
    mode: delta::Mode<'a>,
    field: usize,
    gpu: std::sync::OnceLock<Result<(usize, usize), &'static str>>,
    seen: AtomicU64,
}

#[cfg(feature = "native-rayon")]
impl Job<'_> {
    fn work<R>(&self, f: impl FnOnce() -> R) -> R {
        if let Some(index) = rayon::current_thread_index() {
            let bit = 1u64.checked_shl(index as u32).unwrap_or(0);
            self.seen.fetch_or(bit, Relaxed);
            self.workers.seen.fetch_or(bit, Relaxed);
        }
        let now = self.workers.active.fetch_add(1, Relaxed) + 1;
        self.workers.peak.fetch_max(now, Relaxed);
        let result = f();
        self.workers.active.fetch_sub(1, Relaxed);
        result
    }
}

#[cfg(not(feature = "native-rayon"))]
pub(super) type Job<'a> = ();

pub(super) fn validate(request: &Value) -> Result<u64, String> {
    let n = request["gridSize"].as_u64().ok_or("Missing pupil grid")?;
    if !(17..=2049).contains(&n)
        || !matches!(
            request["referenceMode"].as_str(),
            Some(
                "exit-pupil"
                    | "real-exit-pupil"
                    | "afocal-image-space"
                    | "image-sphere"
                    | "optalix-direct"
            )
        )
        || !matches!(
            request["opdDisplayMode"].as_str(),
            Some("raw" | "pistonTiltRemoved")
        )
        || request.get("pupilTransfer").is_some()
        || request.get("angularAnalysis").is_some()
        || request["opticalSystemRows"]
            .as_array()
            .is_none_or(|r| r.is_empty() || r.len() > 4096)
    {
        return Err("Unsupported scalar wavefront request".into());
    }
    Ok(n)
}

#[cfg(feature = "native-rayon")]
/// Execute independent fields on the host pool. Failures stay attached to the
/// original index. In particular, never treat a failed field as zero RMS.
pub fn batch(requests: &[Value], device: Device) -> Result<Value, String> {
    batch_mode(requests, device, delta::Mode::Full)
}

#[cfg(feature = "native-rayon")]
pub fn batch_mode(requests: &[Value], device: Device, mode: delta::Mode) -> Result<Value, String> {
    if requests.is_empty() || requests.len() > 64 || rayon::current_num_threads() > 64 {
        return Err("Expected 1..64 fields and 1..64 workers".into());
    }
    if !matches!(mode, delta::Mode::Full)
        && (requests
            .iter()
            .any(|r| r["gridSize"].as_u64().unwrap_or(0) > 512)
            || requests
                .iter()
                .map(|r| r["gridSize"].as_u64().unwrap_or(0).pow(2))
                .sum::<u64>()
                > 524288)
    {
        return Err("Derivative batch too large".into());
    }
    let mut pixels = 0;
    for request in requests {
        let n = validate(request)?;
        pixels += n * n;
    }
    // Bound simultaneous grids independently of requested CPU concurrency.
    if pixels > 8_500_000 {
        return Err("Scalar pupil batch too large".into());
    }
    let workers = Workers::default();
    let results: Vec<_> = requests
        .par_iter()
        .enumerate()
        .map(|(field, req)| {
            let job = Job {
                mode,
                field,
                workers: &workers,
                device,
                gpu: Default::default(),
                seen: AtomicU64::new(0),
            };
            let result = super::run_opd_internal(req, None, None, None, Some(&job), None);
            match result {
                Ok(mut data) => {
                    match job.gpu.get() {
                        Some(Ok((rays, retries))) => {
                            data["accelerator"] = json!(device.accelerator());
                            data["cudaRays"] = json!(rays);
                            data["cpuRetriedRays"] = json!(retries);
                        }
                        Some(Err(reason)) => data["fallback"] = json!(reason),
                        None => {}
                    }
                    data["rayonWorkers"] = json!(job.seen.load(Relaxed).count_ones());
                    data
                }
                Err(error) => json!({"error":error}),
            }
        })
        .collect();
    Ok(json!({
        "results": results, "workers": workers.seen.load(Relaxed).count_ones(),
        "peak": workers.peak.load(Relaxed), "threads": rayon::current_num_threads(),
    }))
}

pub(super) type Ray = [f64; 6];
pub(super) type State = [f64; 8];
pub(super) type Hit = ([f64; 5], Option<State>);

#[derive(Clone, Copy)]
pub(super) struct Sample {
    pub x: f64,
    pub y: f64,
    pub waves: f64,
    pub reference_um: Option<f64>,
}

pub(super) struct Reduction {
    pub rms: f64,
    pub requested: usize,
    pub valid: usize,
    pub corrected: usize,
    pub reference_rms: Option<f64>,
    pub fit: Value,
}

// Reduction order is independent of scheduling, including the fit and
// residual pass. Squaring the residuals avoids cancellation on nearly flat OPDs.
fn reduce(
    rows: Vec<Vec<Sample>>,
    requested: usize,
    tilt: bool,
    piston: bool,
) -> Result<Reduction, String> {
    let mut normal = [[0.; 3]; 3];
    let mut rhs = [0.; 3];
    let mut corrected = 0;
    let mut reference_sum = 0.;
    let mut count = 0;
    for sample in rows.iter().flatten() {
        count += 1;
        if let Some(um) = sample.reference_um {
            corrected += 1;
            reference_sum += um * um;
        }
        if tilt {
            let basis = [1., sample.x, sample.y];
            for i in 0..3 {
                rhs[i] += basis[i] * sample.waves;
                for j in 0..3 {
                    normal[i][j] += basis[i] * basis[j];
                }
            }
        }
    }
    if count == 0 {
        return Err("No valid OPD samples".into());
    }
    let coeff = if tilt && count > 3 {
        solve_linear(normal.iter().map(|r| r.to_vec()).collect(), rhs.to_vec())
    } else {
        None
    };
    let values = rows.iter().flatten().map(|s| match &coeff {
        Some(c) => s.waves - (c[0] + c[1] * s.x + c[2] * s.y),
        None => s.waves,
    });
    let rms = super::finite_opd_rms(values, piston).ok_or("No finite OPD samples")?;
    if !rms.is_finite() {
        return Err("Nonfinite wavefront RMS".into());
    }
    Ok(Reduction {
        rms, requested, valid:count, corrected,
        reference_rms: (corrected>0).then(||(reference_sum/corrected as f64).sqrt()),
        fit: coeff.map(|c|json!({"sampleCount":count,"basis":"pistonTilt","piston":c[0],"tiltX":c[1],"tiltY":c[2]})).unwrap_or_default(),
    })
}

fn coordinate(i: usize, n: usize, cells: bool) -> f64 {
    if cells {
        -1. + (2. * i as f64 + 1.) / n as f64
    } else {
        -1. + 2. * i as f64 / (n - 1) as f64
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate(
    job: &Job,
    n: usize,
    cells: bool,
    tilt: bool,
    piston: bool,
    packed: &PackedMeta,
    target: usize,
    stop: usize,
    object_n: f64,
    launch: impl Fn(f64, f64) -> Option<Ray> + Sync,
    finish: impl Fn(usize, usize, Ray, Hit) -> Result<Option<Sample>, String> + Sync,
) -> Result<Reduction, String> {
    let coordinate = |i| coordinate(i, n, cells);
    let trace = |ray: &Ray| {
        let mut checks = super::OpdTraceCheckpoints::new(None, Some(stop), target.checked_sub(1));
        let hit = super::trace_single_ray_hit_point_with_meta_core_impl(
            ray,
            target,
            object_n,
            &packed.row_meta,
            &packed.row_params,
            &packed.row_origins,
            &packed.row_inv_rots,
            &packed.row_rots,
            packed.row_count,
            Some(&mut checks),
        );
        (hit, checks.previous_state)
    };
    #[cfg(feature = "native-rayon")]
    if !matches!(job.device, Device::Cpu) {
        match device::evaluate(
            job,
            n,
            0..n,
            packed,
            target,
            object_n,
            coordinate,
            &launch,
            &trace,
            &finish,
        ) {
            Ok(field) => {
                let _ = job.gpu.set(Ok((field.gpu_rays, field.retries)));
                return reduce(field.rows, field.requested, tilt, piston);
            }
            Err(reason) => {
                let _ = job.gpu.set(Err(reason));
            }
        }
    }
    #[cfg(feature = "native-rayon")]
    match job.mode {
        delta::Mode::Save(slots) => {
            if let (Some(slot), Some(train)) = (
                slots.get(job.field),
                device::train(packed, target, object_n),
            ) {
                return delta::capture(
                    job, slot, train, n, tilt, piston, coordinate, &launch, &trace, &finish,
                );
            }
        }
        delta::Mode::Probe(slots, send, stats) => {
            if let Some(base) = slots.get(job.field).and_then(|s| s.get()) {
                if let Some(result) = job.work(|| {
                    delta::evaluate(
                        base, send, stats, n, tilt, piston, packed, target, object_n, coordinate,
                        &launch, &trace, &finish,
                    )
                }) {
                    return Ok(result);
                }
            }
            stats.failed.fetch_add(1, Relaxed);
        }
        delta::Mode::Full => {}
    }
    // Reuse only exact reflected launches on a certified coaxial prescription.
    // Each sample still has its own reference, aperture result and fit position.
    #[cfg(feature = "native-rayon")]
    let symmetric = matches!(job.device, Device::Cpu)
        && std::env::var_os("COOPT_OPD_MIRROR_X").as_deref() != Some(std::ffi::OsStr::new("0"))
        && device::train(packed, target, object_n).is_some();
    let trace_row = |y| {
        #[cfg(feature = "native-rayon")]
        let mut pairs = symmetric.then(|| mirror::Pairs::new(n));
        let v = coordinate(y);
        let mut row = Vec::with_capacity(n);
        let mut requested = 0;
        for x in 0..n {
            let u = coordinate(x);
            if u * u + v * v > 1.0 + 1e-9 {
                continue;
            }
            requested += 1;
            let Some(ray) = launch(u, v) else { continue };
            #[cfg(feature = "native-rayon")]
            let hit = match &mut pairs {
                Some(cache) => cache.trace(x, ray, &trace),
                None => trace(&ray),
            };
            #[cfg(not(feature = "native-rayon"))]
            let hit = trace(&ray);
            if let Some(sample) = finish(x, y, ray, hit)? {
                row.push(sample);
            }
        }
        Ok::<_, String>((requested, row))
    };
    #[cfg(feature = "native-rayon")]
    let rows = (0..n)
        .into_par_iter()
        .map(|y| job.work(|| trace_row(y)))
        .collect::<Vec<_>>();
    #[cfg(not(feature = "native-rayon"))]
    let rows = {
        let _ = job;
        (0..n).map(trace_row).collect::<Vec<_>>()
    };
    let mut requested = 0;
    let mut transmitted = Vec::with_capacity(n);
    for row in rows {
        let (pixels, samples) = row?;
        requested += pixels;
        transmitted.push(samples);
    }
    reduce(transmitted, requested, tilt, piston)
}
