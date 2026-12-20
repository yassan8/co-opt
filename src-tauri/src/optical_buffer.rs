//! Low-latency small, stateless ray queries in trusted WebView2 windows.
//! Bulk work uses Tauri commands. Other hosts use the local protocol.
//! No COM interface or pointer to Rust allocations is passed to JavaScript.
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use surface_origins::desktop::Session;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2_17, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
};
use windows::{
    core::{w, Interface},
    Win32::{
        Foundation::HANDLE,
        System::Memory::{
            MapViewOfFile, UnmapViewOfFile, FILE_MAP_WRITE, MEMORY_MAPPED_VIEW_ADDRESS,
        },
    },
};

// One producer (top window and same-origin frames), one consumer. Header
// words 0..2: state, kernel name length, payload length. Word 3 is the
// renderer heartbeat (zero = normal). Rust owns counters 4..7: packets,
// packets with live lease, park calls and lost heartbeats. See optical-wait.ts.
// 0 = IDLE, 1 = REQUEST, 2 = RESULT, 3 = RETRY, 4 = CLOSED.
const SIZE: usize = 128 * 1024;
const HEADER: usize = 32;
const NAME: usize = 96;
struct View(MEMORY_MAPPED_VIEW_ADDRESS);
// SAFETY: This is a separate view owned by the worker, not an apartment-
// bound WebView handle. It has no thread affinity. All accesses are atomic.
unsafe impl Send for View {}
impl Drop for View {
    fn drop(&mut self) {
        // SAFETY: One unmap for our one successful MapViewOfFile.
        unsafe {
            let _ = UnmapViewOfFile(self.0);
        }
    }
}
impl View {
    fn header(&self) -> &[AtomicU32; HEADER / 4] {
        // SAFETY: Windows maps a page-aligned, writable SIZE-byte view.
        // Header words are disjoint from the atomic byte region.
        unsafe { &*self.0.Value.cast::<[AtomicU32; HEADER / 4]>() }
    }
    fn data(&self) -> &[AtomicU8] {
        // SAFETY: Owned mapping, kept alive by &self. The peer never
        // supplies a pointer or a length used to construct this slice.
        unsafe {
            std::slice::from_raw_parts(self.0.Value.cast::<AtomicU8>().add(HEADER), SIZE - HEADER)
        }
    }
    fn execute(&self, session: &mut Session) -> Option<()> {
        let header = self.header();
        let len = header[1].load(Ordering::Relaxed) as usize;
        let size = header[2].load(Ordering::Relaxed) as usize;
        let (name, body) = self.data().split_at(NAME);
        let copy = |slice: &[AtomicU8]| {
            slice
                .iter()
                .map(|x| x.load(Ordering::Relaxed))
                .collect::<Vec<_>>()
        };
        let raw = copy(name.get(..len)?);
        let key = std::str::from_utf8(&raw).ok()?;
        // Restrict to deterministic, stateless calls. A timeout is safe
        // to replay over the portable protocol, including on a slow CPU.
        if !matches!(
            key,
            "intersect_aspheric_rt10"
                | "intersect_aspheric_rt10_batch"
                | "intersect_qcon_surface"
                | "intersect_qcon_surface_batch"
                | "surface_normal_aspheric_rt10"
                | "surface_normal_aspheric_rt10_batch"
                | "surface_normal_qcon_surface"
                | "surface_normal_qcon_surface_batch"
                | "batch_mat3_mul_vec3"
                | "transform_ray_to_local_batch"
                | "transform_point_to_global_batch"
                | "advance_ray_batch"
                | "reflect_ray_batch"
                | "refract_ray_batch"
                | "trace_single_ray_hit_point_with_meta"
                | "trace_ray_batch_hit_point_with_meta"
                | "trace_ray_batch_paths_with_meta"
                | "fan_best_focus"
                | "trace_fan_bounds_with_meta"
                | "solve_image_height_fans_with_meta"
                | "transverse_rms_fans_with_meta"
                | "scan_aperture_spokes_with_meta"
                | "longitudinal_fan"
                | "chromatic_offsets"
                | "trace_ray_batch_spot_metrics_with_meta"
                | "solve_ray_origins_to_stop_points_with_meta_batch"
                | "generate_annular_offsets_flat"
                | "generate_centered_grid_offsets_flat"
                | "generate_parallel_start_points_flat"
                | "requirement_curve"
                | "requirement_sweep"
                | "requirement_table_sweep"
                | "OptimizerLoop.glass_scores"
                | "OptimizerLoop.trial"
                | "OptimizerLoop.bounded_step"
                | "OptimizerLoop.difference_columns"
                | "OptimizerLoop.broyden"
                | "OptimizerLoop.merit"
                | "OptimizerLoop.accept"
                | "OptimizerLoop.better"
                | "OptimizerLoop.damping"
                | "OptimizerLoop.global_start_pool"
                | "OptimizerLoop.global_start_choice"
                | "OptimizerLoop.sqp_recovery"
                | "OptimizerLoop.bounded_al"
                | "OptimizerLoop.project_limits"
                | "OptimizerLoop.box_qp"
                | "OptimizerLoop.lm_step"
                | "OptimizerLoop.predict"
                | "OptimizerLoop.lm_accept"
                | "OptimizerLoop.lm_damping"
                | "OptimizerLoop.augmented"
                | "OptimizerLoop.al_update"
                | "OptimizerLoop.cd_candidates"
                | "OptimizerLoop.prefer"
                | "OptimizerLoop.cd_shrink"
                | "OptimizerLoop.cd_done"
                | "OptimizerLoop.recovery_probe"
                | "OptimizerLoop.relinearize"
                | "run_native_distortion_wasm_json"
                | "run_native_seidel_wasm_json"
                | "solve_linear_system"
                | "solve_spd_linear_system"
                | "build_normal_equations"
                | "normal_eq_matvec"
                | "assemble_fd_jacobian"
                | "assemble_fd_jacobian_grouped"
                | "solve_qp_subproblem_unconstrained"
                | "solve_qp_subproblem_kkt_equality"
                | "update_trust_region_radius"
                | "requirement_trials"
                | "requirement_restore"
                | "requirement_stop_seed"
                | "requirement_probes"
                | "requirement_distortion_shift"
                | "requirement_limits"
                | "requirement_conditions"
                | "requirement_arithmetic"
                | "requirement_weighted_mean"
                | "requirement_route"
                | "requirement_route_series"
                | "requirement_route_pair"
                | "requirement_cardinal"
                | "requirement_connected_length"
                | "requirement_fringe"
                | "requirement_profile"
                | "requirement_zernike"
                | "requirement_endpoints"
                | "requirement_hfov"
                | "requirement_chief_angle"
                | "requirement_spot"
                | "requirement_seidel_sum"
                | "requirement_transfer"
                | "requirement_mtf"
                | "requirement_geometry"
                | "requirement_statistics"
                | "requirement_paraxial"
                | "requirement_basis"
                | "trace_image_height_infinite_candidate_exact_with_rows"
                | "trace_image_height_infinite_chief_ray_exact_with_rows"
                | "trace_image_height_infinite_chief_ray_validated"
                | "trace_image_height_infinite_candidate_with_rows"
                | "trace_image_height_finite_candidate_with_rows"
                | "solve_image_height_pair_exact_with_rows"
                | "solve_image_height_pair_with_rows"
                | "solve_image_height_component_with_rows"
        ) {
            return None;
        }
        let packet = copy(body.get(..size)?);
        let out = session.run(key, &packet).ok()?;
        for (dst, b) in body.get(..out.len())?.iter().zip(&out) {
            dst.store(*b, Ordering::Relaxed);
        }
        header[2].store(out.len() as u32, Ordering::Relaxed);
        Some(())
    }
    fn serve(self, closed: Arc<AtomicBool>) {
        let mut session = Session::default();
        let mut wait = super::optical_wait::WaitPolicy::new(Instant::now());
        let header = self.header();
        let state = &header[0];
        while !closed.load(Ordering::Relaxed) {
            match state.load(Ordering::Acquire) {
                1 => {
                    let signal = header[3].load(Ordering::Acquire);
                    let expired = wait.expired;
                    wait.spin(Instant::now(), signal);
                    if wait.expired && !expired {
                        header[7].fetch_add(1, Ordering::Relaxed);
                    }
                    header[4].fetch_add(1, Ordering::Relaxed);
                    if signal != 0 && !wait.expired {
                        header[5].fetch_add(1, Ordering::Relaxed);
                    }
                    let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        self.execute(&mut session)
                    }));
                    state.store(
                        if matches!(ok, Ok(Some(()))) { 2 } else { 3 },
                        Ordering::Release,
                    );
                    wait.completed(Instant::now());
                }
                4 => break,
                _ => {
                    let expired = wait.expired;
                    if wait.spin(Instant::now(), header[3].load(Ordering::Acquire)) {
                        std::hint::spin_loop();
                    } else {
                        if wait.expired && !expired {
                            header[7].fetch_add(1, Ordering::Relaxed);
                        }
                        header[6].fetch_add(1, Ordering::Relaxed);
                        thread::park_timeout(Duration::from_millis(2));
                    }
                }
            }
        }
    }
}

struct Link {
    closed: Arc<AtomicBool>,
    worker: thread::Thread,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Relaxed);
        self.worker.unpark();
    }
}
#[derive(Default)]
pub struct Links(Mutex<HashMap<String, Link>>);
impl Links {
    pub fn detach(&self, label: &str) {
        if let Ok(mut l) = self.0.lock() {
            l.remove(label);
        }
    }
}
fn trusted_host(
    webview: &tauri::webview::PlatformWebview,
) -> windows::core::Result<(ICoreWebView2Environment12, ICoreWebView2_17)> {
    // SAFETY: called on the owning WebView thread, without dispatcher re-entry.
    unsafe {
        let env: ICoreWebView2Environment12 = webview.environment().cast()?;
        let core: ICoreWebView2_17 = webview.controller().CoreWebView2()?.cast()?;
        // Already on the UI thread. Query COM directly, never re-enter
        // the dispatcher here while it owns the platform WebView lock.
        let mut location = windows::core::PWSTR::null();
        core.Source(&mut location)?;
        let current = webview2_com::take_pwstr(location);
        let trusted = tauri::Url::parse(&current)
            .map(|url| super::kernel_transport::allowed(&url.origin().ascii_serialization()))
            .unwrap_or(false);
        if !trusted {
            return Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_ACCESSDENIED,
            ));
        }
        Ok((env, core))
    }
}

// Keep the multi-MiB, read-only image separate from the mutable 128 KiB
// request slot. One new mapping per reply, and no reuse across navigations.
fn post_spectrum(
    window: tauri::webview::PlatformWebview,
    id: &str,
    bytes: &[u8],
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY;
    let (env, core) = trusted_host(&window)?;
    let tag = windows::core::HSTRING::from(format!(r#"{{"cooptPsf":"{id}"}}"#));
    // SAFETY: CreateSharedBuffer owns exactly bytes.len() writable bytes.
    // It stays alive for the copy. No pointer escapes or is used after
    // posting. WebView2 keeps the read-only script view alive independently.
    unsafe {
        let shared = env.CreateSharedBuffer(bytes.len() as u64)?;
        let mut dst = std::ptr::null_mut();
        shared.Buffer(&mut dst)?;
        if dst.is_null() {
            return Err(windows::core::Error::from_win32());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), dst, bytes.len());
        core.PostSharedBufferToScript(&shared, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &tag)
    }
}

// A short acknowledgment is unambiguous: a regular PSF response always
// contains the metadata length, metadata and aligned FP64 planes.
pub(crate) async fn spectrum_reply(
    webview: tauri::Webview,
    id: Option<String>,
    bytes: Vec<u8>,
) -> Vec<u8> {
    let Some(id) = id.filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())) else {
        return bytes;
    };
    if bytes.len() < 256 * 1024 {
        return bytes;
    }
    let original = Arc::new(bytes);
    let data = original.clone();
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let scheduled = webview.with_webview(move |platform| {
        let posted = post_spectrum(platform, &id, &data).is_ok();
        drop(data);
        let _ = tx.try_send(posted);
    });
    if scheduled.is_ok() && rx.recv().await == Some(true) {
        b"PSF1".to_vec()
    } else {
        // Older hosts receive the very same packet without recalculation.
        Arc::unwrap_or_clone(original)
    }
}

fn post(webview: tauri::webview::PlatformWebview) -> windows::core::Result<Link> {
    // SAFETY: all COM work stays on the WebView thread. The worker
    // obtains its own mapping before the WebView releases the handle.
    let mapping = unsafe {
        let (env, core) = trusted_host(&webview)?;
        let buffer = env.CreateSharedBuffer(SIZE as u64)?;
        let mut handle = HANDLE::default();
        buffer.FileMappingHandle(&mut handle)?;
        let addr = MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, SIZE);
        if addr.Value.is_null() {
            return Err(windows::core::Error::from_win32());
        }
        let view = View(addr);
        for word in view.header() {
            word.store(0, Ordering::Release);
        }
        core.PostSharedBufferToScript(
            &buffer,
            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
            w!("{\"cooptOptics\":1,\"waitControl\":1}"),
        )?;
        view
    };
    let closed = Arc::new(AtomicBool::new(false));
    let stop = closed.clone();
    let task = thread::Builder::new()
        .name("coopt-short-rays".into())
        .spawn(move || mapping.serve(stop))
        .map_err(|_| windows::core::Error::from_win32())?;
    Ok(Link {
        closed,
        worker: task.thread().clone(),
    })
}
#[tauri::command]
pub async fn attach_optical_buffer(webview: tauri::Webview) -> Result<(), String> {
    use tauri::Manager;
    let window = webview.clone();
    webview
        .with_webview(move |platform| {
            if let Ok(link) = post(platform) {
                if let Ok(mut l) = window.state::<Links>().0.lock() {
                    l.insert(window.label().to_owned(), link);
                }
            }
        })
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn wake_optical_buffer(webview: tauri::Webview, state: tauri::State<'_, Links>) {
    if let Ok(links) = state.0.lock() {
        if let Some(l) = links.get(webview.label()) {
            l.worker.unpark()
        }
    }
}
