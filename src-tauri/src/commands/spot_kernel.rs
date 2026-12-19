//! Native counterpart of the browser's packed spot/AD call. Only the
//! wavelength-resolved FP64 table and field frames cross the IPC boundary.
use serde::{Deserialize, Serialize};
use surface_origins::optimizer_spot::{trace_fields, SpotEngine};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotRequest {
    grid: bool,
    count: usize,
    rings: usize,
    stop: usize,
    stop_only: bool,
    wavelength: f64,
    fields: Vec<f64>,
    meta: Vec<i32>,
    params: Vec<Option<f64>>,
    positions: Vec<f64>,
    inv: Vec<f64>,
    rotations: Vec<f64>,
    keys: Vec<i32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotResponse {
    values: Vec<f64>,
    backend: &'static str,
    rayon_workers_observed: usize,
    jobs: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    accelerator: Option<&'static str>,
    gpu_aimed_rays: usize,
    kernel_ms: f64,
}

fn validated_params(r: &SpotRequest) -> Result<Vec<f64>, String> {
    let rows = r.meta.len() / 4;
    let jobs = r.fields.len() / 25;
    if !(3..=2048).contains(&rows)
        || r.meta.len() != 4 * rows
        || r.params.len() != 24 * rows
        || r.positions.len() != 3 * rows
        || r.inv.len() != 9 * rows
        || r.rotations.len() != 9 * rows
        || !(1..=2048).contains(&jobs)
        || jobs * 25 != r.fields.len()
        || r.stop == 0
        || r.stop >= rows - 1
        || r.keys.len() > 128
        || !(1..=10).contains(&r.rings)
        || !(1..=1048576).contains(&r.count)
        || r.count * jobs > 8_388_608
        || !(r.wavelength > 0.)
        || (1..rows).any(|i| r.meta[i * 4] != 0 || r.meta[i * 4 + 1] & !(2 | 8) != 0)
    {
        return Err("Unsupported spot layout".into());
    }
    // JSON represents non-finite radii and optional limits with null.
    r.params
        .iter()
        .copied()
        .enumerate()
        .map(|(i, v)| match v {
            Some(v) => Ok(v),
            None if matches!(i % 24, 0 | 12 | 17) => Ok(f64::INFINITY),
            None if matches!(i % 24, 13 | 14 | 18 | 19) => Ok(f64::NAN),
            _ => Err("Invalid wavelength-resolved parameters".to_owned()),
        })
        .collect()
}

impl SpotRequest {
    /// One monochromatic frame. Directions and aperture limits use the same
    /// FP64 encoding as the optimization command, including infinite planes.
    pub(super) fn detector_hits(&self, size: usize, wavelength: f64) -> Result<Vec<f64>, String> {
        if !self.grid
            || self.fields.len() != 25
            || !self.keys.is_empty()
            || self.count != size * size
            || self.wavelength != wavelength
        {
            return Err("Detector frame does not match the pupil grid and wavelength".into());
        }
        let params = validated_params(self)?;
        let points = surface_origins::optimizer_spot::psf_detector_hits(
            &self.fields,
            self.count,
            self.stop,
            self.stop_only,
            wavelength,
            &self.meta,
            &params,
            &self.positions,
            &self.inv,
            &self.rotations,
        );
        if points.len() % 2 != 0 || points.iter().any(|p| !p.is_finite()) {
            return Err("Invalid PSF detector points".into());
        }
        Ok(points)
    }
}

// The option belongs to one run. Never mutate the environment or
// initialize CUDA merely to open an optimization panel.
#[tauri::command]
pub fn optimizer_gpu_default() -> Option<bool> {
    #[cfg(all(windows, feature = "cubecl-cuda"))]
    {
        Some(co_opt_gpu::Engine::selected() == Some(co_opt_gpu::Engine::CubeCl))
    }
    #[cfg(not(all(windows, feature = "cubecl-cuda")))]
    {
        None
    }
}

#[cfg(all(windows, feature = "cubecl-cuda"))]
fn use_gpu(requested: Option<bool>) -> bool {
    requested.or_else(optimizer_gpu_default).unwrap_or(false)
}

fn compute(r: SpotRequest, _gpu_aiming: Option<bool>) -> Result<SpotResponse, String> {
    let params = validated_params(&r)?;
    let jobs = r.fields.len() / 25;
    let stride = if r.keys.is_empty() {
        3
    } else {
        7 + 4 * r.keys.len()
    };
    let mut engine = SpotEngine {
        parallel: true,
        ..Default::default()
    };
    #[cfg(all(windows, feature = "cubecl-cuda"))]
    if use_gpu(_gpu_aiming) {
        engine.aim = Some(desktop_aim);
    }
    let started = std::time::Instant::now();
    let values = trace_fields(
        r.grid,
        &r.fields,
        r.count,
        r.rings,
        r.stop,
        r.stop_only,
        r.wavelength,
        &r.meta,
        &params,
        &r.positions,
        &r.inv,
        &r.rotations,
        &r.keys,
        false,
        &mut engine,
    );
    if values.len() != stride * jobs || !values.iter().all(|x| x.is_finite()) {
        return Err("Invalid spot or singular derivative".to_owned());
    }
    Ok(SpotResponse {
        values,
        rayon_workers_observed: engine.workers,
        backend: "native-rust-spot-rayon",
        jobs,
        accelerator: (engine.accepted_gpu_rays > 0).then_some("cubecl-cuda"),
        gpu_aimed_rays: engine.accepted_gpu_rays,
        kernel_ms: started.elapsed().as_secs_f64() * 1000.,
    })
}

#[cfg(all(windows, feature = "cubecl-cuda"))]
fn desktop_aim(rows: &[f64], samples: &[f64]) -> Result<Vec<f64>, String> {
    checked_device(|| co_opt_gpu::aim_pupil(rows, samples))
}

#[cfg(all(windows, feature = "cubecl-cuda"))]
fn desktop_seed(rows: &[f64], samples: &[f64]) -> Result<Vec<f64>, String> {
    checked_device(|| co_opt_gpu::predict_pupil(rows, samples))
}

#[cfg(all(windows, feature = "cubecl-cuda"))]
fn desktop_trace(
    train: Vec<f64>,
    offsets: Vec<f64>,
    faces: usize,
    stop: usize,
    columns: usize,
) -> Result<Vec<f64>, String> {
    checked_device(|| co_opt_gpu::trace_spot_bundle(train, offsets, faces, stop, columns))
}

#[cfg(all(windows, feature = "cubecl-cuda"))]
fn checked_device(run: impl FnOnce() -> Result<Vec<f64>, String>) -> Result<Vec<f64>, String> {
    static FAILURE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    if let Some(error) = FAILURE.get() {
        return Err(error.clone());
    }
    run().map_err(|error| {
        FAILURE.get_or_init(|| {
            eprintln!("GPU spot calculation unavailable, using native CPU: {error}");
            error.clone()
        });
        error
    })
}

#[tauri::command]
pub async fn run_optimizer_spot_kernel(
    request: SpotRequest,
    gpu_aiming: Option<bool>,
) -> Result<SpotResponse, String> {
    tauri::async_runtime::spawn_blocking(move || compute(request, gpu_aiming))
        .await
        .map_err(|e| e.to_string())?
}

/// Each v1 request is already resolved for one field, one wavelength and
/// one candidate. Preserve its exact sampling, input precision, ordering
/// and optical error envelope. Parallelism is between independent traces.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceSpots {
    answers: Vec<serde_json::Value>,
    backend: &'static str,
    rayon_workers_observed: usize,
    gpu_aimed_rays: usize,
    gpu_traced_rays: usize,
    gpu_differentiated_rays: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    accelerator: Option<&'static str>,
    kernel_ms: f64,
}

fn compute_surface_spots(
    requests: Vec<String>,
    _gpu_aiming: Option<bool>,
) -> Result<SurfaceSpots, String> {
    use serde_json::Value;
    if !(1..=24).contains(&requests.len())
        || requests.iter().map(String::len).sum::<usize>() > 50 * 1024 * 1024
    {
        return Err("Invalid surface spot batch size".into());
    }
    let mut total = 0;
    let jobs = requests
        .iter()
        .map(|text| {
            let q: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
            let count = q["rayCount"].as_u64().unwrap_or(0);
            if q["version"] != 1
                || q["op"] != "spotRequirement"
                || q["returnRays"] == true
                || !(1..=1_048_576).contains(&count)
            {
                return Err("Invalid surface spot request".to_owned());
            }
            total += count;
            if total > 8_388_608 {
                return Err("Surface spot ray budget exceeded".to_owned());
            }
            Ok(q)
        })
        .collect::<Result<Vec<_>, String>>()?;
    let start = std::time::Instant::now();
    #[cfg(all(windows, feature = "cubecl-cuda"))]
    let device =
        use_gpu(_gpu_aiming).then_some(desktop_seed as surface_origins::optimizer_spot::AimBatch);
    #[cfg(not(all(windows, feature = "cubecl-cuda")))]
    let device = None;
    #[cfg(all(windows, feature = "cubecl-cuda"))]
    let trace = device.map(|_| desktop_trace as surface_origins::surface_v1::SpotTrace);
    #[cfg(not(all(windows, feature = "cubecl-cuda")))]
    let trace = None;
    let (answers, counts) =
        surface_origins::surface_v1::spot_batch_with_trace(&jobs, device, trace);
    Ok(SurfaceSpots {
        answers,
        gpu_aimed_rays: counts.aimed,
        gpu_traced_rays: counts.traced,
        gpu_differentiated_rays: counts.differentiated,
        accelerator: (counts.aimed > 0).then_some("cubecl-cuda"),
        kernel_ms: start.elapsed().as_secs_f64() * 1000.,
        backend: "native-rust-surface-spot-rayon",
        rayon_workers_observed: counts.workers,
    })
}

#[tauri::command]
pub async fn run_optimizer_surface_spots(
    requests: Vec<String>,
    gpu_aiming: Option<bool>,
) -> Result<SurfaceSpots, String> {
    tauri::async_runtime::spawn_blocking(move || compute_surface_spots(requests, gpu_aiming))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod surface_tests {
    fn compute_surface_spots(requests: Vec<String>) -> Result<super::SurfaceSpots, String> {
        super::compute_surface_spots(requests, Some(false))
    }

    #[test]
    fn gpu_preferences_are_per_run() {
        #[cfg(all(windows, feature = "cubecl-cuda"))]
        {
            assert!(super::use_gpu(Some(true)));
            assert!(!super::use_gpu(Some(false)));
            assert_eq!(Some(super::use_gpu(None)), super::optimizer_gpu_default());
        }
        #[cfg(not(all(windows, feature = "cubecl-cuda")))]
        assert_eq!(super::optimizer_gpu_default(), None);
    }
    use serde_json::{json, Value};

    fn spot() -> Value {
        let mut q: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/surface-e1.json")).unwrap();
        q["op"] = json!("spotRequirement");
        q["pupilRule"]["domain"] = json!("stop");
        q["stopSurfaceId"] = json!("S1");
        q["surfaces"][0]["aperture"] = json!({"outerRadiusMm":4.0});
        q["pattern"] = json!("annular");
        q["ringCount"] = json!(3);
        q["rayCount"] = json!(64);
        q["rayNormal"] = json!(true);
        q
    }

    #[test]
    fn spot_values_derivatives_and_failures_keep_their_input_positions() {
        let a = spot();
        let mut b = a.clone();
        b["surfaces"][0]["shape"]["base"]["c"] = json!(0.025);
        let mut invalid = a.clone();
        invalid["pattern"] = json!("other");
        let requests = [a, invalid, b];
        let result =
            compute_surface_spots(requests.iter().map(Value::to_string).collect()).unwrap();
        assert!((1..=3).contains(&result.rayon_workers_observed));
        assert_eq!(
            (
                result.gpu_aimed_rays,
                result.gpu_traced_rays,
                result.gpu_differentiated_rays
            ),
            (0, 0, 0)
        );
        assert!(result.accelerator.is_none());
        assert_eq!(result.answers.len(), 3);
        for (q, answer) in requests.iter().zip(&result.answers) {
            assert_eq!(*answer, surface_origins::surface_v1::execute(q));
        }
        let a = &result.answers[0]["result"];
        let b = &result.answers[2]["result"];
        assert!(a["spotRmsUm"].is_number() && b["spotRmsUm"].is_number());
        assert_ne!(a["spotRmsUm"], b["spotRmsUm"]);
        assert_eq!(a["rayNormal"].as_array().unwrap().len(), 3);
        assert_eq!(result.answers[1]["ok"], false);
    }

    #[test]
    fn only_bounded_spot_batches_can_reach_rayon() {
        assert!(compute_surface_spots(vec![]).is_err());
        assert!(compute_surface_spots(vec![spot().to_string(); 25]).is_err());
        for (key, value) in [
            ("op", json!("optimize")),
            ("returnRays", json!(true)),
            ("rayCount", json!(0)),
            ("rayCount", json!(1_048_577)),
        ] {
            let mut q = spot();
            q[key] = value;
            assert!(compute_surface_spots(vec![q.to_string()]).is_err());
        }
        let mut q = spot();
        q["rayCount"] = json!(1_048_576);
        assert!(compute_surface_spots(vec![q.to_string(); 9]).is_err());
    }
}
