import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../runtime';
import { cliKernel } from '../../analysis/cli-engine';
import { desktopKernels } from './kernel-runtime';

// WKWebView can install Tauri only in the main frame. A same-document
// analysis pane can then use the app's native scheme but lacks its own
// async invoke callback registry. Register calls in the owning frame.
// No file access, settings, general IPC bridge or cross-origin messages.
const opticalCommands = new Set([
  'run_native_spot_raytrace', 'run_native_spherical_aberration', 'run_native_chief_ray_angle',
  'run_native_paraxial_metrics', 'run_native_seidel', 'run_native_astigmatism',
  'run_native_transverse_aberration', 'run_native_transverse_rms_um', 'run_native_transverse_rms_batch',
  'run_native_opd_map', 'run_native_opd_rms_waves', 'run_native_psf_map', 'run_native_optimizer_mtf_batch',
  'run_native_mtf_map', 'run_native_through_focus_mtf_map', 'run_native_field_mtf_map',
  'run_native_distortion', 'run_native_grid_distortion', 'run_native_magnification_chromatic_aberration',
  'ray_backends', 'run_direct_slsqp', 'run_opd_rms_batch', 'run_opd_device_map', 'run_spot_diagram_batch',
  'run_physical_mtf', 'optimizer_gpu_default', 'run_optimizer_spot_kernel', 'run_optimizer_surface_spots', 'run_optimizer_step',
  'evaluate_optimizer_candidates', 'evaluate_optimizer_candidates_multi_scenario',
  'optimizer_request_stop', 'optimizer_clear_stop', 'optimizer_drop_session',
]);

function owner() {
  if (typeof window === 'undefined' || window === window.parent || !desktopKernels()) return null;
  try {
    if (window.parent !== window.top || window.parent.location.protocol !== location.protocol ||
        window.parent.location.host !== location.host || !window.frameElement?.hasAttribute('data-coopt-window')) return null;
    const api = (window.parent as any).__TAURI_INTERNALS__;
    return typeof api?.invoke === 'function' ? api : null;
  } catch { return null; }
}

export function hasOpticalHost():boolean {
  return isTauriRuntime() || !!owner();
}

export function invokeOptics<T>(name:string, args?:object):Promise<T> {
  const cli=cliKernel();
  if (cli && (name==='run_optimizer_spot_kernel' || name==='run_optimizer_surface_spots')) {
    return cli({...args,op:name==='run_optimizer_spot_kernel' ? 'spot' : 'surface-spots'});
  }
  if (!isTauriRuntime() && opticalCommands.has(name)) {
    const host = owner();
    if (host) return host.invoke(name, args);
  }
  // Retain the original frame's permission checks for all other commands.
  return invoke<T>(name, args as Record<string,unknown> | undefined);
}
