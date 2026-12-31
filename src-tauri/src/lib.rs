#[cfg(any(windows,target_os="macos"))]
#[path="../../rust-shared/physical_gpu.rs"]
mod physical_gpu;
pub mod commands;
mod kernel_transport;
#[cfg(windows)]
mod optical_buffer;
#[cfg(windows)]
mod optical_wait;

fn configure_native_rayon_pool() {
    // Optimizer MTF batches are CPU-bound and do not share the WebView's WASM
    // worker gate.  Establish the native pool before any analysis command can
    // lazily create Rayon’s default pool, using the OS-visible CPU count.
    let threads = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1)
        .max(1);
    // A smaller pool is useful on battery power and for reproducible
    // comparisons to a single CPU worker. Never oversubscribe the host.
    let threads=std::env::var("RAYON_NUM_THREADS").ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&n| n>0 && n<=threads).unwrap_or(threads);
    let _ = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|index| format!("coopt-rayon-{}", index))
        .build_global();
}

/// Reuse the production command registry in the desktop verification executable.
pub fn desktop_builder() -> tauri::Builder<tauri::Wry> {
    configure_native_rayon_pool();
    #[cfg(any(windows,target_os="macos"))]
    physical_gpu::install();

    #[cfg(all(windows, any(feature = "cuda", feature = "cubecl-cuda")))]
    if co_opt_gpu::Engine::selected().is_some() {
        surface_origins::accelerator::install(|field, n| {
            use std::sync::OnceLock;
            static FAILURE: OnceLock<String> = OnceLock::new();
            if let Some(err) = FAILURE.get() { return Err(err.clone()); }
            let engine = co_opt_gpu::Engine::selected().ok_or("GPU disabled")?;
            match co_opt_gpu::forward(engine, field, n) {
                Ok(output) => Ok((output, engine.id())),
                Err(err) => {
                    // Suppress repeated initialization and driver failures for this process.
                    FAILURE.get_or_init(|| {
                        eprintln!("{} unavailable, using RustFFT: {err}", engine.id());
                        err.clone()
                    });
                    Err(err)
                }
            }
        });
    }
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.manage(optical_buffer::Links::default())
        .on_window_event(|window, event| {
            use tauri::Manager;
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<optical_buffer::Links>().detach(window.label());
            }
        });
    builder
        .register_asynchronous_uri_scheme_protocol("cooptkernel", |ctx, req, reply| {
            kernel_transport::receive(ctx.webview_label(), req, reply)
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            optical_buffer::attach_optical_buffer,
            #[cfg(windows)]
            optical_buffer::wake_optical_buffer,
            commands::optics::optics_echo,
            commands::optics::run_raytrace_preview,
            commands::optics::run_native_spot_raytrace,
            commands::spot_kernel::optimizer_gpu_default,
            commands::spot_kernel::ray_backends,
            commands::spot_kernel::run_direct_slsqp,
            commands::spot_kernel::run_opd_rms_batch,
            commands::spot_kernel::run_opd_device_map,
            commands::spot_kernel::run_optimizer_spot_kernel,
            commands::spot_kernel::run_optimizer_surface_spots,
            commands::spot_kernel::run_spot_diagram_batch,
            commands::psf_kernel::run_psf_spectrum,
            commands::mtf_kernel::run_physical_mtf,
            commands::optics::run_native_chief_ray_angle,
            commands::optics::run_native_spherical_aberration,
            commands::optics::run_native_astigmatism,
            commands::optics::run_native_transverse_aberration,
            commands::optics::run_native_transverse_rms_um,
            commands::optics::run_native_transverse_rms_batch,
            commands::optics::run_native_opd_map,
            commands::optics::run_native_opd_rms_waves,
            commands::optics::run_native_psf_map,
            commands::optics::run_native_mtf_map,
            commands::optics::run_native_optimizer_mtf_batch,
            commands::optics::run_native_through_focus_mtf_map,
            commands::optics::run_native_field_mtf_map,
            commands::optics::log_native_astigmatism_debug,
            commands::optics::run_native_distortion,
            commands::optics::run_native_grid_distortion,
            commands::optics::run_native_magnification_chromatic_aberration,
            commands::optimizer::run_optimizer_step,
            commands::optics::run_nonsequential_trace,
            commands::optimizer::evaluate_optimizer_candidates,
            commands::optimizer::evaluate_optimizer_candidates_multi_scenario,
            commands::optimizer::optimizer_request_stop,
            commands::optimizer::optimizer_clear_stop,
            commands::optimizer::optimizer_drop_session,
            commands::power::start_prevent_display_sleep,
            commands::power::stop_prevent_display_sleep,
            commands::analysis::recommend_wavefront_grid,
            commands::analysis::recommend_wavefront_grid_for_time,
            commands::analysis::run_analysis_preview,
            commands::analysis::run_analysis_compute,
            commands::analysis::run_native_paraxial_metrics,
            commands::analysis::run_native_seidel,
            commands::analysis::run_system_data_report,
            commands::io::read_text_file,
            commands::io::write_text_file,
            commands::io::export_free_cad_document,
            commands::ai::ai_chat_stub,
            commands::project::load_default_project,
            commands::usage::desktop_usage_preference,
            commands::settings::read_desktop_setting,
            commands::settings::write_desktop_setting,
            commands::settings::get_desktop_settings_path,
            commands::window::open_render_window,
            commands::window::sync_render_rows,
            commands::zemax::generate_zmx_text,
            commands::zemax::parse_zmx_text,
        ])
}

pub fn run() {
    desktop_builder()
        .manage(commands::usage::UsageHost::default())
        .setup(|app| {
            let _ = commands::settings::ensure_desktop_settings_file(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running co-opt-pro tauri application");
}
