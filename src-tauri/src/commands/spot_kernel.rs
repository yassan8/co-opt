//! Native counterpart of the browser's packed spot/AD call. Only the
//! wavelength-resolved FP64 table and field frames cross the IPC boundary.
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use surface_origins::optimizer_spot::optimizer_spots_with_jacobian;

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

fn compute(r: SpotRequest) -> Result<SpotResponse, String> {
    let params = validated_params(&r)?;
    let jobs = r.fields.len() / 25;
    let stride = if r.keys.is_empty() {
        3
    } else {
        7 + 4 * r.keys.len()
    };
    let groups = r
        .fields
        .par_chunks_exact(25)
        .map(|field| {
            let values = optimizer_spots_with_jacobian(
                r.grid,
                field,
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
            );
            if values.len() != stride || !values.iter().all(|x| x.is_finite()) {
                return Err("Invalid spot or singular derivative".to_owned());
            }
            Ok((rayon::current_thread_index(), values))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let observed = groups
        .iter()
        .filter_map(|(id, _)| *id)
        .collect::<BTreeSet<_>>()
        .len();
    Ok(SpotResponse {
        values: groups.into_iter().flat_map(|(_, v)| v).collect(),
        rayon_workers_observed: observed,
        backend: "native-rust-spot-rayon",
        jobs,
    })
}

#[tauri::command]
pub async fn run_optimizer_spot_kernel(request: SpotRequest) -> Result<SpotResponse, String> {
    tauri::async_runtime::spawn_blocking(move || compute(request))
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
}

fn compute_surface_spots(requests: Vec<String>) -> Result<SurfaceSpots, String> {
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
    let groups: Vec<_> = jobs
        .into_par_iter()
        .map(|q| {
            let answer = surface_origins::surface_v1::execute(&q);
            (rayon::current_thread_index(), answer)
        })
        .collect();
    let observed = groups
        .iter()
        .filter_map(|(id, _)| *id)
        .collect::<BTreeSet<_>>()
        .len();
    Ok(SurfaceSpots {
        answers: groups.into_iter().map(|(_, answer)| answer).collect(),
        backend: "native-rust-surface-spot-rayon",
        rayon_workers_observed: observed,
    })
}

#[tauri::command]
pub async fn run_optimizer_surface_spots(requests: Vec<String>) -> Result<SurfaceSpots, String> {
    tauri::async_runtime::spawn_blocking(move || compute_surface_spots(requests))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod surface_tests {
    use super::compute_surface_spots;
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
