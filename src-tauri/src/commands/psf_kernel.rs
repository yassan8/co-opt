//! A spectral PSF batch retains the wavefront and the detector in Rust. The
//! WebView receives the final, individual intensities in their original order.
//! Never interpolate a field from its neighbors or reduce its pupil samples.
use super::{
    optics::{run_native_psf_map, NativePsfMapRequest, NativePsfRayHit},
    spot_kernel::SpotRequest,
};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, time::Instant};
use tauri::{ipc::Response, AppHandle};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PsfJob {
    opd: Value,
    detector: SpotRequest,
    pixel_size_um: f64,
    diffraction_fwhm_um: f64,
    fft_size: u32,
}

struct Frame {
    image: Vec<Vec<f64>>,
    header: Value,
    worker: Option<usize>,
}

fn check(job: &PsfJob) -> Result<(usize, f64), String> {
    let input = &job.opd;
    let size = input["gridSize"].as_u64().unwrap_or_default() as usize;
    let wavelength = input["wavelengthUm"].as_f64().unwrap_or_default();
    let surfaces = input["opticalSystemRows"]
        .as_array()
        .map(Vec::len)
        .unwrap_or_default();
    if !(32..=1024).contains(&size)
        || !(size..=2048).contains(&(job.fft_size as usize))
        || !(3..=2048).contains(&surfaces)
        || input["surfaceIndex"].as_u64() != Some((surfaces - 1) as u64)
        || input["opdWaveNormalization"] != "trace"
        || !(wavelength > 0. && job.pixel_size_um > 0. && job.diffraction_fwhm_um > 0.)
    {
        return Err("Invalid spectral PSF request".into());
    }
    Ok((size, wavelength))
}

fn compute(job: PsfJob, app: &AppHandle, parallel: bool) -> Result<Frame, String> {
    let (size, wl) = check(&job)?;
    let start = Instant::now();
    let pupil = surface_origins::psf_pupil(&job.opd)?;
    if pupil.raw.len() != size
        || pupil.display.len() != size
        || pupil
            .raw
            .iter()
            .chain(&pupil.display)
            .any(|r| r.len() != size)
    {
        return Err("The OPD grid size did not match the requested sampling".into());
    }
    let mut mask = vec![vec![false; size]; size];
    let mut grid = vec![vec![0.; size]; size];
    let (mut count, mut mean, mut sum_sq) = (0usize, 0., 0.);
    for y in 0..size {
        for x in 0..size {
            let Some(raw) = pupil.raw[y][x].filter(|v| v.is_finite()) else {
                continue;
            };
            let um = pupil.display[y][x].filter(|v| v.is_finite()).unwrap_or(raw) * wl;
            mask[y][x] = true;
            grid[y][x] = um;
            // Same piston-removed RMS as the multi-field summary.
            count += 1;
            let delta = um - mean;
            mean += delta / count as f64;
            sum_sq += delta * (um - mean);
        }
    }
    if count == 0 {
        return Err("No valid pupil samples".into());
    }
    let opd_ms = start.elapsed().as_secs_f64() * 1e3;
    let hits = job.detector.detector_hits(size, wl)?;
    let n = hits.len() / 2;
    let rays = hits
        .chunks_exact(2)
        .map(|h| NativePsfRayHit {
            x_um: h[0],
            y_um: h[1],
            weight: Some(1.),
        })
        .collect();
    let detector_ms = start.elapsed().as_secs_f64() * 1e3 - opd_ms;
    let mut output = run_native_psf_map(
        NativePsfMapRequest {
            job_id: Some(format!("psf-spectrum-{wl}")),
            grid_opd: grid,
            pupil_mask: mask,
            grid_amplitude: Vec::new(),
            wavelength_um: wl,
            pixel_size_um: Some(job.pixel_size_um),
            remove_tilt: Some(false),
            zero_pad_to: Some(job.fft_size),
            recenter_if_wrapped: Some(false),
            propagation_mode: Some("auto".into()),
            target_hit_x_grid_mm: pupil.hit_x_mm,
            target_hit_y_grid_mm: pupil.hit_y_mm,
            ray_hits_um: rays,
            hybrid_output_size: Some(512),
            diffraction_fwhm_x_um: Some(job.diffraction_fwhm_um),
            diffraction_fwhm_y_um: Some(job.diffraction_fwhm_um),
            include_complex_field: false,
        },
        app.clone(),
    )?;
    let psf_ms = start.elapsed().as_secs_f64() * 1e3 - opd_ms - detector_ms;
    let image = std::mem::take(&mut output.psf_data);
    let width = image.len();
    if width == 0 || image.iter().any(|row| row.len() != width) {
        return Err("Invalid intensity grid".into());
    }
    Ok(Frame {
        worker: if parallel {
            rayon::current_thread_index()
        } else {
            None
        },
        image,
        header: json!({
            "width":width, "result":output, "opdRmsUm":(sum_sq / count as f64).max(0.).sqrt(),
            "conditions":pupil.conditions, "detectorHits":n,
            "timingMs":{"opd":opd_ms,"detector":detector_ms,"psf":psf_ms}
        }),
    })
}

// [little-endian u32 JSON length][UTF-8 metadata][padding to 8 bytes]
// followed by contiguous row-major FP64 intensity matrices in input order.
fn encode(frames: Vec<Frame>) -> Result<Vec<u8>, String> {
    let workers = frames
        .iter()
        .filter_map(|frame| frame.worker)
        .collect::<BTreeSet<_>>();
    let meta = serde_json::to_vec(&json!({
        "version":1,"backend":"native-rust-psf-spectrum",
        "rayonWorkersObserved":workers.len(),
        "frames":frames.iter().map(|frame|&frame.header).collect::<Vec<_>>(),
    }))
    .map_err(|e| e.to_string())?;
    let start = (meta.len() + 4).next_multiple_of(8);
    let size = frames.iter().map(|f| f.image.len().pow(2)).sum::<usize>();
    let mut out = Vec::with_capacity(start + size * 8);
    out.extend((meta.len() as u32).to_le_bytes());
    out.extend(meta);
    out.resize(start, 0);
    for frame in frames {
        for row in frame.image {
            for v in row {
                out.extend(v.to_le_bytes());
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn run_psf_spectrum(
    jobs: Vec<PsfJob>,
    app: AppHandle,
    webview: tauri::Webview,
    transfer: Option<String>,
) -> Result<Response, String> {
    if !(1..=4).contains(&jobs.len()) {
        return Err("Invalid PSF batch length".into());
    }
    let mut pupil_samples = 0;
    let mut image_samples = 0;
    for j in &jobs {
        let (size, _) = check(j)?;
        pupil_samples += size * size;
        image_samples += (j.fft_size as usize).max(512).pow(2);
    }
    if pupil_samples > 1_048_576 || image_samples > 4_194_304 {
        return Err("Split this PSF batch to limit peak memory".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let frames = if jobs.len() > 1 {
            jobs.into_par_iter()
                .map(|job| compute(job, &app, true))
                .collect::<Result<Vec<_>, _>>()?
        } else {
            jobs.into_iter()
                .map(|job| compute(job, &app, false))
                .collect::<Result<Vec<_>, _>>()?
        };
        encode(frames)
    })
    .await
    .map_err(|e| e.to_string())??;
    #[cfg(windows)]
    let bytes = crate::optical_buffer::spectrum_reply(webview, transfer, bytes).await;
    #[cfg(not(windows))]
    let _ = (webview, transfer);
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binary_response_preserves_order_precision_and_observed_workers() {
        let values = [1.0, f64::EPSILON, std::f64::consts::PI];
        let frames = values
            .iter()
            .enumerate()
            .map(|(i, &v)| Frame {
                header: json!({"width":1,"label":"強度"}),
                image: vec![vec![v]],
                worker: Some(i % 2),
            })
            .collect();
        let bytes = encode(frames).unwrap();
        let n = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
        let head: Value = serde_json::from_slice(&bytes[4..n + 4]).unwrap();
        assert_eq!(head["rayonWorkersObserved"], 2);
        let p = (4 + n).next_multiple_of(8);
        for (i, x) in values.iter().enumerate() {
            let start = p + i * 8;
            assert_eq!(&bytes[start..start + 8], &x.to_le_bytes());
        }
    }
}
