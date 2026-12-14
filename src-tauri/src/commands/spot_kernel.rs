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
