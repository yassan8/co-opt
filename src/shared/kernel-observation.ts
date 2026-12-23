import { currentExecution } from './execution';

// Stages are public labels, not method names. Named calls are evidence only
// inside the adapters that have actually invoked the native or WASM kernel.
const nativeStages: Record<string, string> = {
  surface_v1: 'Freeform surface and pupil',
  run_native_spot_raytrace: 'Spot tracing',
  run_native_chief_ray_angle: 'Chief ray',
  run_native_spherical_aberration: 'Spherical aberration',
  run_native_astigmatism: 'Astigmatism',
  run_native_transverse_aberration: 'Transverse aberration',
  run_native_transverse_rms_um: 'Transverse aberration',
  run_native_transverse_rms_batch: 'Transverse aberration',
  run_native_paraxial_metrics: 'Paraxial calculation',
  run_native_seidel: 'Seidel coefficients',
  run_native_opd_map: 'Wavefront (OPD)',
  run_opd_device_map: 'Wavefront (OPD)',
  run_native_opd_rms_waves: 'Wavefront (OPD)',
  run_native_psf_map: 'PSF',
  run_native_mtf_map: 'MTF',
  run_native_optimizer_mtf_batch: 'MTF',
  run_native_through_focus_mtf_map: 'Through-Focus MTF',
  run_native_field_mtf_map: 'Field MTF',
  run_native_distortion: 'Distortion',
  run_native_grid_distortion: 'Grid Distortion',
  run_native_magnification_chromatic_aberration: 'Lateral chromatic aberration',
  run_nonsequential_trace: 'Non-sequential tracing',
  run_optimizer_step: 'Optimizer step',
  evaluate_optimizer_candidates: 'Candidate evaluation',
  evaluate_optimizer_candidates_multi_scenario: 'Candidate evaluation',
};

export function observeNative<T>(command: string, operation: Promise<T>): Promise<T> {
  const owner = currentExecution();
  const stage = nativeStages[command];
  if (!owner || !stage) return operation;
  return operation.then(value => {
    const result = value as any;
    if (result && !result.error && result.ok !== false) {
      owner.add({stage, engine: 'native-rust', accelerator: result.accelerator, rayonWorkersObserved: result.rayonWorkersObserved});
    }
    return value;
  });
}

export function kernelStage(name: string) {
  if (/^(OptimizerLoop|EscapeSearch|Slsqp)\./.test(name)) return "Solver";
  const base = name.replace(/_wasm_json$/, '');
  if (name !== base && nativeStages[base]) return nativeStages[base];
  if (/^run_native_opd_psf_mtf/.test(name)) return 'Pupil transfer';
  if (/^run_native_mtf/.test(name)) return 'MTF';
  if (/^run_native_psf/.test(name)) return 'PSF';
  if (/^compute_native_opd_grid/.test(name)) return 'Wavefront (OPD)';
  if (/^fft_/.test(name)) return 'FFT';
  if (/^(psf_detector_hits|warp_detector|detector_difference|DetectorConvolution\.(?:tile|strip|finish))/.test(name)) return 'Detector';
  if (/^(rebin_psf|mix_spectral_rgba|intensity_rgba)/.test(name)) return 'Image assembly';
  if (/^(solve_image_height|trace_image_height|solve_ray_origins|generate_parallel_start)/.test(name)) return 'Ray aiming';
  if (/^trace_.*spot_metric/.test(name) || name === 'optimizer_spots') return 'Spot tracing';
  if (name === 'optimizer_spots_with_jacobian') return 'Spot derivatives';
  if (/^trace_/.test(name)) return 'Ray tracing';
  if (/^(sensitivity_rss|tolerance_deltas|wilson_interval)/.test(name)) return 'Tolerance statistics';
  if (/^(project_scan_band|accumulate_fringe_modes|integrate_plane_waves)/.test(name)) return 'Signal integration';
  if (/^requirement_/.test(name)) return 'Operand evaluation';
  if (/^(optimize_|build_normal|solve_(spd|linear|qp)|assemble_fd|bfgs_|cholesky_|qr_factorization|normal_eq_)/.test(name)) return 'Solver';
  if (/^(longitudinal_fan|transverse_zero|chromatic_offsets|compute_lca|opd_fan_sections|fan_best_focus|spot_statistics|distortion_series|distortion_affine|analysis_moments)/.test(name)) return 'Result evaluation';
  return null;
}

/** Wrap the API object created by the loader, never a module namespace.
 * Tiny math helpers, setup, shared-memory initialization and capability
 * checks must not make a WebView report a WASM calculation. */
export function observeWasmApi<T extends object>(api: T): T {
  for (const [name, fn] of Object.entries(api)) {
    if (typeof fn !== 'function') continue;
    const stage = kernelStage(name);
    if (!stage) continue;
    // WASM bindings in this API are synchronous. Promise-returning adapters
    // must be observed at their own resolution boundary.
    let previous: ReturnType<typeof currentExecution>;
    const mayUseRayon = name.includes('mtf');
    (api as any)[name] = function (this: unknown, ...args: unknown[]) {
      const out = Reflect.apply(fn, this, args) as any;
      const owner = currentExecution();
      if (owner && (owner !== previous || mayUseRayon) &&
          out != null && out !== false && !out.error && out.ok !== false && typeof out.then !== 'function') {
        owner.add({stage, engine: 'rust-wasm', rayonWorkersObserved: out.rayonWorkersObserved ?? out.mtf?.rayonWorkersObserved});
        previous = owner;
      }
      return out;
    };
  }
  return api;
}
