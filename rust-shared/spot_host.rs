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
    #[allow(dead_code)]
    pub(crate) fn detector_hits(&self, size: usize, wavelength: f64) -> Result<Vec<f64>, String> {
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

// Immutable per run. No process-wide switch and no device probe when reading
// settings. CLI and Desktop use the same selector and acceptance accounting.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RayBackend {
    #[default]
    Cpu,
    Cubecl,
    CudaOxide,
}

impl RayBackend {
    pub fn compiled(self) -> bool {
        match self {
            Self::Cpu => true,
            Self::Cubecl => cfg!(all(windows, feature = "cubecl-cuda")),
            Self::CudaOxide => cfg!(all(windows, feature = "cuda-oxide")),
        }
    }

    pub fn default_setting() -> Self {
        let selected = match std::env::var("COOPT_GPU").unwrap_or_default().trim() {
            "cuda-oxide" => Self::CudaOxide,
            "cubecl" => Self::Cubecl,
            _ => Self::Cpu,
        };
        if selected.compiled() {
            selected
        } else {
            Self::Cpu
        }
    }

    pub fn device(self) -> surface_origins::opd_scalar::Device {
        use surface_origins::opd_scalar::Device;
        match self {
            Self::Cpu => Device::Cpu,
            #[cfg(all(windows, feature = "cubecl-cuda"))]
            Self::Cubecl => Device::Cuda(co_opt_gpu::trace_wavefront),
            #[cfg(all(windows, feature = "cuda-oxide"))]
            Self::CudaOxide => Device::Oxide(co_opt_gpu::oxide::trace_wavefront),
            #[allow(unreachable_patterns)]
            _ => Device::Unavailable,
        }
    }

    fn accelerator(self, accepted: usize) -> Option<&'static str> {
        if accepted == 0 {
            return None;
        }
        self.device().accelerator()
    }

    fn aim(self, estimate: bool) -> Option<surface_origins::optimizer_spot::AimBatch> {
        match (self, estimate) {
            #[cfg(all(windows, feature = "cubecl-cuda"))]
            (Self::Cubecl, false) => Some(desktop_aim),
            #[cfg(all(windows, feature = "cubecl-cuda"))]
            (Self::Cubecl, true) => Some(desktop_seed),
            #[cfg(all(windows, feature = "cuda-oxide"))]
            (Self::CudaOxide, false) => Some(co_opt_gpu::oxide::aim_pupil),
            #[cfg(all(windows, feature = "cuda-oxide"))]
            (Self::CudaOxide, true) => Some(co_opt_gpu::oxide::predict_pupil),
            _ => None,
        }
    }

    fn trace(self) -> Option<surface_origins::surface_v1::SpotTrace> {
        match self {
            #[cfg(all(windows, feature = "cubecl-cuda"))]
            Self::Cubecl => Some(desktop_trace),
            #[cfg(all(windows, feature = "cuda-oxide"))]
            Self::CudaOxide => Some(co_opt_gpu::oxide::trace_spot_bundle),
            _ => None,
        }
    }
}

// Preserve the original Desktop checkbox and IPC shape.
impl From<Option<bool>> for RayBackend {
    fn from(enabled: Option<bool>) -> Self {
        match enabled {
            Some(true) => Self::Cubecl,
            Some(false) => Self::Cpu,
            None => Self::default_setting(),
        }
    }
}

#[allow(dead_code)] // Backward-compatible Desktop command, not used in the CLI.
pub(crate) fn optimizer_gpu_default() -> Option<bool> {
    RayBackend::Cubecl
        .compiled()
        .then(|| RayBackend::default_setting() != RayBackend::Cpu)
}

pub(crate) fn compute(
    r: SpotRequest,
    backend: impl Into<RayBackend>,
) -> Result<SpotResponse, String> {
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
    let backend = backend.into();
    engine.aim = backend.aim(false);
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
        accelerator: backend.accelerator(engine.accepted_gpu_rays),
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
    cpu_reference_fields: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    accelerator: Option<&'static str>,
    kernel_ms: f64,
}

pub(crate) fn compute_surface_spots(
    requests: Vec<String>,
    backend: impl Into<RayBackend>,
) -> Result<SurfaceSpots, String> {
    resolved_spots(requests, backend.into(), false)
}

pub(super) fn resolved_spots(
    requests: Vec<String>,
    backend: RayBackend,
    diagram: bool,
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
            if diagram
                && (total > 131_072 || !q["gradient"].is_null() || !q["targetFace"].is_null())
            {
                return Err("Invalid image diagram request".to_owned());
            }
            if total > 8_388_608 {
                return Err("Surface spot ray budget exceeded".to_owned());
            }
            Ok(q)
        })
        .collect::<Result<Vec<_>, String>>()?;
    let start = std::time::Instant::now();
    let device = backend.aim(true);
    let trace = backend.trace();
    let (answers, counts) = if diagram {
        surface_origins::surface_v1::spot_diagram_batch(&jobs, device, trace)
    } else {
        surface_origins::surface_v1::spot_batch_with_reference(
            &jobs,
            device,
            trace,
            backend == RayBackend::CudaOxide,
        )
    };
    Ok(SurfaceSpots {
        answers,
        gpu_aimed_rays: counts.aimed,
        gpu_traced_rays: counts.traced,
        gpu_differentiated_rays: counts.differentiated,
        cpu_reference_fields: counts.reference_fields,
        accelerator: backend.accelerator(counts.aimed),
        kernel_ms: start.elapsed().as_secs_f64() * 1000.,
        backend: "native-rust-surface-spot-rayon",
        rayon_workers_observed: counts.workers,
    })
}

#[cfg(test)]
mod surface_tests {
    fn compute_surface_spots(requests: Vec<String>) -> Result<super::SurfaceSpots, String> {
        super::compute_surface_spots(requests, Some(false))
    }

    #[test]
    fn gpu_preferences_are_per_run() {
        use super::RayBackend::*;
        assert_eq!(super::RayBackend::from(Some(true)), Cubecl);
        assert_eq!(super::RayBackend::from(Some(false)), Cpu);
        for mode in [Cpu, Cubecl, CudaOxide] {
            assert_eq!(mode.accelerator(0), None);
            assert_eq!(mode.aim(true).is_some(), mode.compiled() && mode != Cpu);
            assert_eq!(mode.trace().is_some(), mode.aim(true).is_some());
        }
        assert_eq!(
            CudaOxide.accelerator(1),
            CudaOxide.compiled().then_some("cuda-oxide")
        );
        assert_eq!(super::optimizer_gpu_default().is_some(), Cubecl.compiled());
    }
    use serde_json::{json, Value};

    fn spot() -> Value {
        let mut q: Value =
            serde_json::from_str(include_str!("../tests/fixtures/surface-e1.json")).unwrap();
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
    fn diagram_reuses_the_chief_reference_and_limits_the_response() {
        let run =
            |q: &Value| super::resolved_spots(vec![q.to_string()], super::RayBackend::Cpu, true);
        let mut q = spot();
        assert!(run(&q).is_err());
        q.as_object_mut().unwrap().remove("gradient");
        let control = compute_surface_spots(vec![q.to_string()]).unwrap();
        let result = run(&q).unwrap();
        let mut a = result.answers[0]["result"].clone();
        let coords = a.as_object_mut().unwrap().remove("imagePointsUm").unwrap();
        let points = coords.as_array().unwrap();
        assert_eq!(a, control.answers[0]["result"]);
        assert_eq!(points.len(), 2 * a["passed"].as_u64().unwrap() as usize);
        let rms = (points
            .chunks_exact(2)
            .map(|p| {
                let x = p[0].as_f64().unwrap() - points[0].as_f64().unwrap();
                let y = p[1].as_f64().unwrap() - points[1].as_f64().unwrap();
                x * x + y * y
            })
            .sum::<f64>()
            / (points.len() / 2) as f64)
            .sqrt();
        assert!((rms - a["spotRmsUm"].as_f64().unwrap()).abs() < 1e-9);
        q["rayCount"] = json!(131_073);
        assert!(run(&q).is_err());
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
