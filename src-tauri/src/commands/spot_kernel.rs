//! Tauri adapter for the same spot and AD kernels as the offline CLI.
#[path = "../../../rust-shared/spot_host.rs"]
mod host;
use host::{compute, compute_surface_spots};
#[cfg(test)]
#[path = "spot_kernel_tests.rs"]
mod tests;
pub use host::{RayBackend, SpotRequest, SpotResponse, SurfaceSpots};

#[path = "../../../rust-shared/direct_slsqp.rs"]
mod direct_slsqp;

/// A complete solve uses one IPC round trip. Only the normalised numeric
/// packet crosses this boundary. Stop and status stay on the UI thread.
#[tauri::command]
pub async fn run_direct_slsqp(packet: serde_json::Value) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if packet["op"] != "slsqp.direct" || packet.to_string().len() > 32 * 1024 * 1024 {
            return Err("Invalid direct SLSQP request".into());
        }
        let solve = || direct_slsqp::run_until(&packet, super::optimizer::is_stop_requested);
        if rayon::current_num_threads() > 64 {
            return rayon::ThreadPoolBuilder::new()
                .num_threads(64)
                .build()
                .map_err(|e| e.to_string())?
                .install(solve);
        }
        solve()
    })
    .await
    .map_err(|e| e.to_string())?
}

// Report what this build can request. A successful device result is still
// required for every trace; listing a backend does not initialize a driver.
#[tauri::command]
pub fn ray_backends() -> serde_json::Value {
    let available: Vec<_> = [RayBackend::Cpu, RayBackend::Cubecl, RayBackend::CudaOxide]
        .into_iter()
        .filter(|backend| backend.compiled())
        .collect();
    serde_json::json!({ "available": available, "selected": RayBackend::default_setting() })
}

#[tauri::command]
pub async fn run_opd_device_map(
    request: serde_json::Value,
    ray_backend: RayBackend,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        surface_origins::opd_scalar::map(&request, ray_backend.device())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn run_opd_rms_batch(
    requests: Vec<serde_json::Value>,
    ray_backend: RayBackend,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let compute = || surface_origins::opd_scalar::batch(&requests, ray_backend.device());
        if rayon::current_num_threads() > 64 {
            return rayon::ThreadPoolBuilder::new()
                .num_threads(64)
                .build()
                .map_err(|e| e.to_string())?
                .install(compute);
        }
        compute()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn optimizer_gpu_default() -> Option<bool> {
    host::optimizer_gpu_default()
}

#[tauri::command]
pub async fn run_optimizer_spot_kernel(
    request: SpotRequest,
    gpu_aiming: Option<bool>,
    ray_backend: Option<RayBackend>,
) -> Result<SpotResponse, String> {
    let backend = ray_backend.unwrap_or_else(|| gpu_aiming.into());
    tauri::async_runtime::spawn_blocking(move || compute(request, backend))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn run_spot_diagram_batch(
    requests: Vec<String>,
    ray_backend: RayBackend,
) -> Result<SurfaceSpots, String> {
    tauri::async_runtime::spawn_blocking(move || host::resolved_spots(requests, ray_backend, true))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn run_optimizer_surface_spots(
    requests: Vec<String>,
    gpu_aiming: Option<bool>,
    ray_backend: Option<RayBackend>,
) -> Result<SurfaceSpots, String> {
    let backend = ray_backend.unwrap_or_else(|| gpu_aiming.into());
    tauri::async_runtime::spawn_blocking(move || compute_surface_spots(requests, backend))
        .await
        .map_err(|e| e.to_string())?
}
