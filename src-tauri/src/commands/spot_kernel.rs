//! Tauri adapter for the same spot and AD kernels as the offline CLI.
#[path = "../../../rust-shared/spot_host.rs"]
mod host;
pub use host::{SpotRequest, SpotResponse, SurfaceSpots};
use host::{compute, compute_surface_spots};

#[tauri::command]
pub fn optimizer_gpu_default() -> Option<bool> {
    host::optimizer_gpu_default()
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

#[tauri::command]
pub async fn run_optimizer_surface_spots(
    requests: Vec<String>,
    gpu_aiming: Option<bool>,
) -> Result<SurfaceSpots, String> {
    tauri::async_runtime::spawn_blocking(move || compute_surface_spots(requests, gpu_aiming))
        .await
        .map_err(|e| e.to_string())?
}
