import { observeWasmApi } from '../../../src/shared/kernel-observation.ts';
import { opticalWorkersEnabled } from "../../../src/shared/optical-worker-mode.ts";
import {
  REQUIRED_RUST_RAYTRACING_WASM_FUNCTIONS,
  type RequiredRustRayTracingWasmFunction
} from '../../../src/shared/contracts/wasm.ts';

export type RustRayTracingWasm = {
  native?: boolean;
  Slsqp?: typeof import('../../pkg/surface_origins.js').Slsqp;
  EscapeSearch?: typeof import('../../pkg/surface_origins.js').EscapeSearch;
  OptimizerLoop?: typeof import('../../pkg/surface_origins.js').OptimizerLoop;
  psf_detector_hits?: typeof import('../../pkg/surface_origins.js').psf_detector_hits;
  optimizer_spots?: typeof import('../../pkg/surface_origins.js').optimizer_spots;
  optimizer_spots_with_jacobian?: typeof import('../../pkg/surface_origins.js').optimizer_spots_with_jacobian;
  requirement_basis?: typeof import('../../pkg/surface_origins.js').requirement_basis;
  requirement_paraxial?: typeof import('../../pkg/surface_origins.js').requirement_paraxial;
  requirement_geometry?: typeof import('../../pkg/surface_origins.js').requirement_geometry;
  integrate_plane_waves?: typeof import('../../pkg/surface_origins.js').integrate_plane_waves;
  project_scan_band?: typeof import('../../pkg/surface_origins.js').project_scan_band;
  fan_best_focus?: typeof import('../../pkg/surface_origins.js').fan_best_focus;
  spot_statistics?: typeof import('../../pkg/surface_origins.js').spot_statistics;
  warp_detector?: typeof import('../../pkg/surface_origins.js').warp_detector;
  DetectorConvolution?: typeof import('../../pkg/surface_origins.js').DetectorConvolution;
  detector_difference?: typeof import('../../pkg/surface_origins.js').detector_difference;
  mix_spectral_rgba?: typeof import('../../pkg/surface_origins.js').mix_spectral_rgba;
  longitudinal_fan?: typeof import('../../pkg/surface_origins.js').longitudinal_fan;
  transverse_zero?: typeof import('../../pkg/surface_origins.js').transverse_zero;
  chromatic_offsets?: typeof import('../../pkg/surface_origins.js').chromatic_offsets;
  distortion_series?: typeof import('../../pkg/surface_origins.js').distortion_series;
  distortion_affine?: typeof import('../../pkg/surface_origins.js').distortion_affine;
  opd_fan_sections?: typeof import('../../pkg/surface_origins.js').opd_fan_sections;
  tolerance_deltas?: typeof import('../../pkg/surface_origins.js').tolerance_deltas;
  wilson_interval?: typeof import('../../pkg/surface_origins.js').wilson_interval;
  rebin_psf?: typeof import('../../pkg/surface_origins.js').rebin_psf;
  analysis_moments?: typeof import('../../pkg/surface_origins.js').analysis_moments;
  sensitivity_rss?: typeof import('../../pkg/surface_origins.js').sensitivity_rss;
  intensity_rgba?: typeof import('../../pkg/surface_origins.js').intensity_rgba;
  accumulate_fringe_modes?: typeof import('../../pkg/surface_origins.js').accumulate_fringe_modes;
  requirement_curve?: typeof import('../../pkg/surface_origins.js').requirement_curve;
  requirement_sweep?: typeof import('../../pkg/surface_origins.js').requirement_sweep;
  requirement_table_sweep?: typeof import('../../pkg/surface_origins.js').requirement_table_sweep;
  requirement_stop_seed?: typeof import('../../pkg/surface_origins.js').requirement_stop_seed;
  requirement_restore?: typeof import('../../pkg/surface_origins.js').requirement_restore;
  requirement_trials?: typeof import('../../pkg/surface_origins.js').requirement_trials;
  requirement_probes?: typeof import('../../pkg/surface_origins.js').requirement_probes;
  requirement_distortion_shift?: typeof import('../../pkg/surface_origins.js').requirement_distortion_shift;
  requirement_limits?: typeof import('../../pkg/surface_origins.js').requirement_limits;
  requirement_conditions?: typeof import('../../pkg/surface_origins.js').requirement_conditions;
  requirement_arithmetic?: typeof import('../../pkg/surface_origins.js').requirement_arithmetic;
  requirement_weighted_mean?: typeof import('../../pkg/surface_origins.js').requirement_weighted_mean;
  requirement_route?: typeof import('../../pkg/surface_origins.js').requirement_route;
  requirement_route_series?: typeof import('../../pkg/surface_origins.js').requirement_route_series;
  requirement_route_pair?: typeof import('../../pkg/surface_origins.js').requirement_route_pair;
  requirement_cardinal?: typeof import('../../pkg/surface_origins.js').requirement_cardinal;
  requirement_connected_length?: typeof import('../../pkg/surface_origins.js').requirement_connected_length;
  requirement_fringe?: typeof import('../../pkg/surface_origins.js').requirement_fringe;
  requirement_profile?: typeof import('../../pkg/surface_origins.js').requirement_profile;
  requirement_zernike?: typeof import('../../pkg/surface_origins.js').requirement_zernike;
  requirement_endpoints?: typeof import('../../pkg/surface_origins.js').requirement_endpoints;
  requirement_hfov?: typeof import('../../pkg/surface_origins.js').requirement_hfov;
  requirement_chief_angle?: typeof import('../../pkg/surface_origins.js').requirement_chief_angle;
  requirement_spot?: typeof import('../../pkg/surface_origins.js').requirement_spot;
  requirement_seidel_sum?: typeof import('../../pkg/surface_origins.js').requirement_seidel_sum;
  requirement_transfer?: typeof import('../../pkg/surface_origins.js').requirement_transfer;
  requirement_mtf?: typeof import('../../pkg/surface_origins.js').requirement_mtf;
  requirement_edge_shapes?: typeof import('../../pkg/surface_origins.js').requirement_edge_shapes;
  requirement_statistics?: typeof import('../../pkg/surface_origins.js').requirement_statistics;
  intersect_aspheric_rt10: (ray: Float64Array, params: Float64Array, modeOdd: number, maxIter: number, tol: number) => number;
  intersect_aspheric_rt10_batch: (rays: Float64Array, rayCount: number, params: Float64Array, modeOdd: number, maxIter: number, tol: number) => Float64Array;
  intersect_qcon_surface?: (ray: Float64Array, params: Float64Array, modeOdd: number, maxIter: number, tol: number) => number;
  intersect_qcon_surface_batch?: (rays: Float64Array, rayCount: number, params: Float64Array, modeOdd: number, maxIter: number, tol: number) => Float64Array;
  surface_normal_aspheric_rt10: (pt: Float64Array, params: Float64Array, modeOdd: number) => Float64Array;
  surface_normal_aspheric_rt10_batch: (points: Float64Array, count: number, params: Float64Array, modeOdd: number) => Float64Array;
  surface_normal_qcon_surface?: (pt: Float64Array, params: Float64Array, modeOdd: number) => Float64Array;
  surface_normal_qcon_surface_batch?: (points: Float64Array, count: number, params: Float64Array, modeOdd: number) => Float64Array;
  batch_mat3_mul_vec3: (mat: Float64Array, vecs: Float64Array, count: number) => Float64Array;
  transform_ray_to_local_batch: (pos: Float64Array, dir: Float64Array, origin: Float64Array, invMat: Float64Array, count: number) => Float64Array;
  transform_point_to_global_batch: (points: Float64Array, origin: Float64Array, rotMat: Float64Array, count: number) => Float64Array;
  refract_ray_batch: (dirs: Float64Array, normals: Float64Array, n1: Float64Array, n2: Float64Array, count: number) => Float64Array;
  reflect_ray_batch: (dirs: Float64Array, normals: Float64Array, count: number) => Float64Array;
  advance_ray_batch: (pos: Float64Array, dirs: Float64Array, thickness: number, count: number) => Float64Array;
  calculate_surface_origins: (rows: any[]) => any;
  generate_annular_offsets_flat?: (rayCount: number, maxRadius: number, ringCount: number) => Float64Array | number[];
  generate_centered_grid_offsets_flat?: (rayCount: number, halfExtent: number) => Float64Array | number[];
  generate_parallel_start_points_flat?: (
    origin: Float64Array | number[],
    uAxis: Float64Array | number[],
    vAxis: Float64Array | number[],
    offsets: Float64Array | number[],
    count: number
  ) => Float64Array | number[];
  trace_ray_batch_with_system_json: (rayArrayPtr: number, systemMetaJSON: string, rowCount: number, nStart: number) => any;
  run_native_chief_ray_angle_wasm_json?: (reqJson: string) => any;
  run_native_paraxial_metrics_wasm_json?: (reqJson: string) => any;
  run_native_seidel_wasm_json?: (reqJson: string) => any;
  run_native_opd_map_wasm_json?: (reqJson: string) => any;
  candidate_generation_json?: (reqJson:string) => any;
  surface_v1_wasm_json?: (reqJson: string) => any;
  run_nonsequential_trace_wasm_json?: (reqJson: string) => any;
  run_native_opd_rms_waves_wasm_json?: (reqJson: string) => any;
  run_opd_scalar_wasm_json?: (reqJson: string) => any;
  compute_native_opd_grid_rms_waves_wasm_json?: (reqJson: string) => any;
  trace_single_ray_hit_point_with_meta?: (
    ray: Float64Array,
    targetSurfaceIndex: number,
    nStart: number,
    rowMeta: Int32Array,
    rowParams: Float64Array,
    rowOrigins: Float64Array,
    rowInvRots: Float64Array,
    rowRots: Float64Array,
    rowCount: number
  ) => Float64Array | number[];
  solve_image_height_fans_with_meta?: typeof import('../../pkg/surface_origins.js').solve_image_height_fans_with_meta;
  scan_aperture_spokes_with_meta?: typeof import('../../pkg/surface_origins.js').scan_aperture_spokes_with_meta;
  transverse_rms_fans_with_meta?: typeof import('../../pkg/surface_origins.js').transverse_rms_fans_with_meta;
  trace_astigmatism_fans_with_meta?: typeof import('../../pkg/surface_origins.js').trace_astigmatism_fans_with_meta;
  trace_fan_bounds_with_meta?: (
    launch: Float64Array, stop: number, iterations: number, rowMeta: Int32Array,
    rowParams: Float64Array, rowOrigins: Float64Array, rowInvRots: Float64Array,
    rowRots: Float64Array, rowCount: number
  ) => Float64Array | number[];
  trace_ray_batch_paths_with_meta?: RustRayTracingWasm['trace_ray_batch_hit_point_with_meta'];
  trace_ray_batch_hit_point_with_meta?: (
    rays: Float64Array,
    rayCount: number,
    targetSurfaceIndex: number,
    nStart: number,
    rowMeta: Int32Array,
    rowParams: Float64Array,
    rowOrigins: Float64Array,
    rowInvRots: Float64Array,
    rowRots: Float64Array,
    rowCount: number
  ) => Float64Array | number[];
  trace_ray_batch_hit_point_cached?: (
    rays: Float64Array,
    rayCount: number,
    targetSurfaceIndex: number,
    nStart: number,
    metadataHandle: number
  ) => Float64Array | number[];
  trace_ray_batch_hit_point_with_rows_json?: (
    opticalRowsJson: string,
    rays: Float64Array,
    rayCount: number,
    targetSurfaceIndex: number,
    wavelengthUm: number,
    nStart: number
  ) => Float64Array | number[];
  trace_sequential_group_with_rows_json?: (
    opticalRowsJson: string,
    rays: Float64Array,
    rayCount: number,
    wavelengthUm: number,
    nStart: number,
    entryPort: 'front' | 'back',
    frontMediumIndex: number,
  ) => Float64Array | number[];
  trace_sequential_group_path_with_rows_json?: (
    opticalRowsJson: string,
    rays: Float64Array,
    rayCount: number,
    wavelengthUm: number,
    nStart: number,
    entryPort: 'front' | 'back',
    frontMediumIndex: number,
  ) => Float64Array | number[];
  trace_ray_batch_spot_metrics_with_meta?: (
    rays: Float64Array,
    rayCount: number,
    targetSurfaceIndex: number,
    nStart: number,
    referenceX: number,
    referenceY: number,
    rowMeta: Int32Array,
    rowParams: Float64Array,
    rowOrigins: Float64Array,
    rowInvRots: Float64Array,
    rowRots: Float64Array,
    rowCount: number
  ) => Float64Array | number[];
  register_trace_system_metadata?: (
    rowMeta: Int32Array,
    rowParams: Float64Array,
    rowOrigins: Float64Array,
    rowInvRots: Float64Array,
    rowRots: Float64Array,
    rowCount: number
  ) => number;
  register_trace_system_metadata_with_rows_json?: (
    opticalRowsJson: string,
    wavelengthUm: number,
    targetSurfaceIndex: number
  ) => number;
  clear_trace_system_metadata_cache?: () => void;
  trace_ray_batch_spot_metrics_cached?: (
    rays: Float64Array,
    rayCount: number,
    targetSurfaceIndex: number,
    nStart: number,
    referenceX: number,
    referenceY: number,
    metadataHandle: number
  ) => Float64Array | number[];
  trace_spot_metric_jobs_cached?: (
    rays: Float64Array,
    rayOffsets: Uint32Array,
    rayCounts: Uint32Array,
    targetSurfaceIndices: Uint32Array,
    nStarts: Float64Array,
    referenceXs: Float64Array,
    referenceYs: Float64Array,
    metadataHandles: Uint32Array,
    jobCount: number
  ) => Float64Array | number[];
  solve_ray_origins_to_stop_points_with_meta_batch?: (
    initialOrigins: Float64Array,
    dirs: Float64Array,
    stopTargets: Float64Array,
    rayCount: number,
    stopSurfaceIndex: number,
    wavelengthUm: number,
    nStart: number,
    rowMeta: Int32Array,
    rowParams: Float64Array,
    rowOrigins: Float64Array,
    rowInvRots: Float64Array,
    rowRots: Float64Array,
    rowCount: number,
    maxIter: number,
    tolMm: number,
    eps: number,
    maxStep: number
  ) => Float64Array | number[];
  solve_image_height_component_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    conjugateMode: number,
    componentIndex: number,
    targetValue: number,
    initialGuess: number,
    fixedValue: number,
    initialStep: number,
    maxStep: number,
  ) => Float64Array | number[];
  solve_image_height_pair_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    conjugateMode: number,
    targetX: number,
    targetY: number,
    initialX: number,
    initialY: number,
  ) => Float64Array | number[];
  solve_image_height_pair_exact_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    conjugateMode: number,
    targetX: number,
    targetY: number,
    initialX: number,
    initialY: number,
  ) => Float64Array | number[];
  trace_image_height_infinite_candidate_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    angleXDeg: number,
    angleYDeg: number,
  ) => Float64Array | number[];
  trace_image_height_infinite_candidate_exact_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    angleXDeg: number,
    angleYDeg: number,
  ) => Float64Array | number[];
  trace_image_height_infinite_chief_ray_validated?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    angleXDeg: number,
    angleYDeg: number,
  ) => Float64Array | number[];
  trace_image_height_infinite_chief_ray_exact_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    angleXDeg: number,
    angleYDeg: number,
  ) => Float64Array | number[];
  trace_image_height_finite_candidate_with_rows?: (
    opticalSystemRows: any[],
    imageSurfaceIndex: number,
    wavelengthUm: number,
    objectX: number,
    objectY: number,
  ) => Float64Array | number[];
  fft_2d_forward: (realPtr: number, imagPtr: number, rows: number, cols: number, realOutPtr: number, imagOutPtr: number) => any;
  fft_2d_inverse: (realPtr: number, imagPtr: number, rows: number, cols: number, realOutPtr: number, imagOutPtr: number) => any;
  fft_2d_forward_arrays?: (real: Float64Array, imag: Float64Array, rows: number, cols: number) => { real: Float64Array; imag: Float64Array; meta?: any };
  fft_2d_inverse_arrays?: (real: Float64Array, imag: Float64Array, rows: number, cols: number) => { real: Float64Array; imag: Float64Array; meta?: any };
  solve_spd_linear_system?: (aFlat: Float64Array, n: number, b: Float64Array) => Float64Array;
  solve_linear_system?: (aFlat: Float64Array, n: number, b: Float64Array) => Float64Array;
  build_normal_equations?: (jFlat: Float64Array, m: number, n: number, r: Float64Array) => Float64Array;
  generate_fd_perturbation_points?: (x: Float64Array, steps: Float64Array, n: number) => Float64Array;
  assemble_fd_jacobian?: (r0: Float64Array, rBatches: Float64Array, m: number, n: number, steps: Float64Array) => Float64Array;
  optimize_system_in_wasm?: (payloadJson: string) => any;
  optimize_one_iter_from_buffers?: (
    xPtr: number,
    stepsPtr: number,
    r0Ptr: number,
    rBatchesPtr: number,
    varScalesPtr: number,
    outDxPtr: number,
    outXNextPtr: number,
    outMetaPtr: number,
    n: number,
    m: number,
    damping: number,
    trustRadius: number
  ) => number;
  // Phase 1: Linear Algebra Kernels
  vector_add_scaled?: (x: Float64Array, y: Float64Array, alpha: number) => Float64Array;
  vector_dot?: (x: Float64Array, y: Float64Array) => number;
  vector_norm?: (x: Float64Array) => number;
  matrix_vector_multiply?: (aFlat: Float64Array, x: Float64Array, rows: number, cols: number) => Float64Array;
  normal_eq_matvec?: (jFlat: Float64Array, m: number, n: number, v: Float64Array, damping: number) => Float64Array;
  cholesky_factorization?: (aFlat: Float64Array, n: number) => Float64Array;
  bfgs_update?: (hFlat: Float64Array, s: Float64Array, y: Float64Array, n: number) => boolean;
  qr_factorization?: (aFlat: Float64Array, rows: number, cols: number) => Float64Array;
  solve_qp_subproblem_unconstrained?: (hFlat: Float64Array, n: number, g: Float64Array, damping: number) => Float64Array;
  solve_qp_subproblem_kkt_equality?: (hFlat: Float64Array, n: number, g: Float64Array, aFlat: Float64Array, m: number, c: Float64Array, damping: number) => Float64Array;
  backtracking_line_search_armijo?: (
    x: Float64Array,
    p: Float64Array,
    f0: number,
    grad0: Float64Array,
    alphaInit: number,
    rho: number,
    c1: number,
    maxIter: number,
    meritEvalCallback: (trialX: Float64Array) => number
  ) => number;
  update_trust_region_radius?: (
    predictedReduction: number,
    actualReduction: number,
    currentRadius: number,
    eta1: number,
    eta2: number,
    gammaDec: number,
    gammaInc: number,
    minRadius: number,
    maxRadius: number
  ) => number;
  compute_lca_series_from_image_heights?: (
    fieldValues: Float64Array | number[],
    wavelengths: Float64Array | number[],
    referenceWavelength: number,
    imageHeightsFlat: Float64Array | number[]
  ) => any;
  run_native_psf_from_opd_wasm_json?: (reqJson: string) => any;
  run_native_mtf_from_psf_wasm_json?: (reqJson: string) => any;
  run_native_opd_psf_mtf_wasm_json?: (reqJson: string) => any;
  run_native_opd_psf_mtf_batch_wasm_json?: (reqJson: string) => any;
  run_native_distortion_wasm_json?: (reqJson: string) => any;
  run_native_mtf_malacara_from_opd_wasm_json?: (reqJson: string) => any;
  initThreadPool?: (numThreads: number) => Promise<void>;
  malloc?: (size: number) => number;
  free?: (ptr: number) => void;
  memory?: { buffer: ArrayBuffer };
};

let rustWasmApi: RustRayTracingWasm | null = null;
let rustWasmInitPromise: Promise<RustRayTracingWasm | null> | null = null;
let rustWasmInitError: string | null = null;
let rustWasmLastInitAttemptMs = 0;
let rustWasmThreadPoolPromise: Promise<boolean> | null = null;
let rustWasmThreadPoolInitialized = false;
let rustWasmThreadPoolInitError: string | null = null;
const RUST_WASM_RETRY_COOLDOWN_MS = 1000;
const RUST_WASM_THREAD_POOL_INIT_TIMEOUT_MS = 3000;
const isNodeRuntime = (() => {
  const hasProcessNode = (typeof process !== 'undefined') && !!(process as any)?.versions?.node;
  // Diagnostics install a lightweight `window = globalThis` shim before importing
  // the browser-compatible tracing modules. A window symbol alone therefore does
  // not prove that this is a browser; require a real DOM or worker importScripts.
  const hasBrowserGlobals = (
    typeof document !== 'undefined'
    || (typeof self !== 'undefined' && typeof (self as any)?.importScripts === 'function')
  );
  const isElectronRenderer = (typeof process !== 'undefined') && String((process as any)?.type || '').toLowerCase() === 'renderer';
  return hasProcessNode && !hasBrowserGlobals && !isElectronRenderer;
})();

export function getMissingRequiredRustRayTracingWasmFunctions(api: unknown): RequiredRustRayTracingWasmFunction[] {
  return REQUIRED_RUST_RAYTRACING_WASM_FUNCTIONS.filter((name) => {
    const fn = (api as any)?.[name];
    return typeof fn !== 'function';
  });
}

function normalizeBaseUrl(): string {
  const fromLocation = (() => {
    try {
      const path = String((globalThis as any)?.location?.pathname || '/');
      if (path.startsWith('/co-opt/')) return '/co-opt/';
      return '/';
    } catch {
      return '/';
    }
  })();

  try {
    const raw = (import.meta as any)?.env?.BASE_URL;
    const sRaw = typeof raw === 'string' && raw.length > 0 ? raw : fromLocation;
    const withLeadingSlash = sRaw.startsWith('/') ? sRaw : `/${sRaw}`;
    const normalized = withLeadingSlash.endsWith('/') ? withLeadingSlash : `${withLeadingSlash}/`;
    if (normalized === '/' && fromLocation !== '/') return fromLocation;
    return normalized;
  } catch {
    return fromLocation;
  }
}

async function importSurfaceOriginsModule(): Promise<any> {
  try {
    if (isNodeRuntime) {
      try {
        if (typeof (globalThis as any).self === 'undefined') {
          (globalThis as any).self = globalThis;
        }
      } catch {}
      const moduleUrl = new URL('../../pkg/surface_origins.js', import.meta.url).href;
      const mod = await import(/* @vite-ignore */ moduleUrl);
      return mod;
    }
    const baseUrl = normalizeBaseUrl();
    const g = (typeof globalThis !== 'undefined') ? (globalThis as any) : null;
    const mod = await g?.__cooptSurfaceOriginsModulePromise;
    if (mod) return mod;
    if (g?.__cooptSurfaceOriginsModule) return g.__cooptSurfaceOriginsModule;
    const loader = await import('../surface-origins-loader.ts');
    const ensured = await loader.ensureSurfaceOriginsModuleLoaded?.();
    if (ensured) return ensured;
    const retried = await g?.__cooptSurfaceOriginsModulePromise;
    if (retried) return retried;
    if (g?.__cooptSurfaceOriginsModule) return g.__cooptSurfaceOriginsModule;
    const tried = Array.isArray(g?.__cooptSurfaceOriginsModuleUrlTried)
      ? ` tried=${JSON.stringify(g.__cooptSurfaceOriginsModuleUrlTried)}`
      : '';
    throw new Error(`surface_origins browser module is not available at base URL ${baseUrl}${tried}`);
  } catch (e) {
    throw new Error(`surface_origins module import failed (${String((e as any)?.message || e || 'failed')})`);
  }
}

async function initRustRayTracingModule(mod: any): Promise<any> {
  if (typeof mod?.default !== 'function') return null;
  if (!isNodeRuntime) {
    const reloadWasmUrl = (globalThis as any).__cooptSurfaceOriginsReloadWasmUrl;
    const exportsObj = await mod.default(reloadWasmUrl || undefined);
    delete (globalThis as any).__cooptSurfaceOriginsReloadWasmUrl;
    return exportsObj || null;
  }

  // Node.js only - load WASM from filesystem
  try {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    
    const wasmUrl = new URL('../../pkg/surface_origins_bg.wasm', import.meta.url);
    const wasmPath = fileURLToPath(wasmUrl);
    const bytes = await readFile(wasmPath);
    const exportsObj = await mod.default({ module_or_path: bytes });
    return exportsObj || null;
  } catch {
    // Fail silently in browser context
    return null;
  }
}

export function getRustRayTracingWasmSync(): RustRayTracingWasm | null {
  return rustWasmApi;
}

export function getRustRayTracingWasmInitError(): string | null {
  return rustWasmInitError;
}

export async function reloadRustRayTracingWasm(): Promise<RustRayTracingWasm | null> {
  if (isNodeRuntime) return preloadRustRayTracingWasm();
  rustWasmApi = null;
  rustWasmInitPromise = null;
  rustWasmInitError = null;
  rustWasmThreadPoolPromise = null;
  rustWasmThreadPoolInitialized = false;
  rustWasmThreadPoolInitError = null;
  try {
    const loader = await import('../surface-origins-loader.ts');
    const mod = await loader.reloadSurfaceOriginsModule?.();
    if (!mod) throw new Error('surface_origins reload did not return a module');
    (globalThis as any).__cooptSurfaceOriginsReloadWasmUrl = `${normalizeBaseUrl()}rust-wasm/pkg/surface_origins_bg.wasm?v=${Date.now()}`;
    const api = await preloadRustRayTracingWasm();
    return api;
  } catch (error) {
    rustWasmInitError = String((error as any)?.message || error || 'Rust WASM reload failed');
    return null;
  }
}

export function getRustRayTracingWasmThreadPoolInitError(): string | null {
  return rustWasmThreadPoolInitError;
}

export async function ensureRustRayTracingWasmThreadPool(
  api: RustRayTracingWasm,
): Promise<boolean> {
  if (!opticalWorkersEnabled()) return false;
  if (rustWasmThreadPoolInitialized) return true;
  if (typeof api.initThreadPool !== 'function') return false;
  if (isNodeRuntime) return false;

  const isolated = (globalThis as any).crossOriginIsolated === true;
  const hasSharedArrayBuffer = typeof (globalThis as any).SharedArrayBuffer === 'function';
  if (!isolated || !hasSharedArrayBuffer) {
    rustWasmThreadPoolInitError = !isolated
      ? 'crossOriginIsolated is false; WASM threads are disabled.'
      : 'SharedArrayBuffer is unavailable; WASM threads are disabled.';
    return false;
  }

  if (!rustWasmThreadPoolPromise) {
    const hardwareConcurrency = Number((globalThis as any).navigator?.hardwareConcurrency || 1);
    const threadCount = Math.max(1, Math.min(4, Math.floor(hardwareConcurrency)));
    const timeoutPromise = new Promise<boolean>((resolve) => {
      setTimeout(() => {
        rustWasmThreadPoolInitError = `WASM thread pool initialization timed out after ${RUST_WASM_THREAD_POOL_INIT_TIMEOUT_MS} ms`;
        resolve(false);
      }, RUST_WASM_THREAD_POOL_INIT_TIMEOUT_MS);
    });
    rustWasmThreadPoolPromise = Promise.race([
      api.initThreadPool(threadCount).then(() => true),
      timeoutPromise,
    ])
      .then(() => {
        if (rustWasmThreadPoolInitError) return false;
        rustWasmThreadPoolInitialized = true;
        return true;
      })
      .catch((error) => {
        rustWasmThreadPoolInitError = String((error as any)?.message || error || 'WASM thread pool init failed');
        return false;
      });
  }
  return rustWasmThreadPoolPromise;
}

export async function preloadRustRayTracingWasm(): Promise<RustRayTracingWasm | null> {
  if (rustWasmApi) return rustWasmApi;
  const now = Date.now();
  if (
    rustWasmInitError
    && (now - rustWasmLastInitAttemptMs) < RUST_WASM_RETRY_COOLDOWN_MS
  ) {
    return null;
  }
  if (!rustWasmInitPromise) {
    rustWasmInitPromise = (async () => {
      try {
        rustWasmLastInitAttemptMs = Date.now();
        const mod = await importSurfaceOriginsModule();
        const initExports = await initRustRayTracingModule(mod);
        const api: RustRayTracingWasm = {
          native: mod.native === true,
          Slsqp: mod.Slsqp,
          EscapeSearch: mod.EscapeSearch,
          OptimizerLoop: mod.OptimizerLoop,
          intersect_aspheric_rt10: mod.intersect_aspheric_rt10,
          intersect_aspheric_rt10_batch: mod.intersect_aspheric_rt10_batch,
          intersect_qcon_surface: mod.intersect_qcon_surface,
          intersect_qcon_surface_batch: mod.intersect_qcon_surface_batch,
          surface_normal_aspheric_rt10: mod.surface_normal_aspheric_rt10,
          surface_normal_aspheric_rt10_batch: mod.surface_normal_aspheric_rt10_batch,
          surface_normal_qcon_surface: mod.surface_normal_qcon_surface,
          surface_normal_qcon_surface_batch: mod.surface_normal_qcon_surface_batch,
          batch_mat3_mul_vec3: mod.batch_mat3_mul_vec3,
          transform_ray_to_local_batch: mod.transform_ray_to_local_batch,
          transform_point_to_global_batch: mod.transform_point_to_global_batch,
          refract_ray_batch: mod.refract_ray_batch,
          reflect_ray_batch: mod.reflect_ray_batch,
          advance_ray_batch: mod.advance_ray_batch,
          calculate_surface_origins: mod.calculate_surface_origins,
          generate_annular_offsets_flat: mod.generate_annular_offsets_flat,
          generate_centered_grid_offsets_flat: mod.generate_centered_grid_offsets_flat,
          generate_parallel_start_points_flat: mod.generate_parallel_start_points_flat,
          register_trace_system_metadata: mod.register_trace_system_metadata,
          register_trace_system_metadata_with_rows_json: mod.register_trace_system_metadata_with_rows_json,
          clear_trace_system_metadata_cache: mod.clear_trace_system_metadata_cache,
          psf_detector_hits: mod.psf_detector_hits,
          optimizer_spots: mod.optimizer_spots,
          optimizer_spots_with_jacobian: mod.optimizer_spots_with_jacobian,
          requirement_basis: mod.requirement_basis,
          requirement_paraxial: mod.requirement_paraxial,
          requirement_geometry: mod.requirement_geometry,
          integrate_plane_waves: mod.integrate_plane_waves,
          project_scan_band: mod.project_scan_band,
          fan_best_focus: mod.fan_best_focus,
          spot_statistics: mod.spot_statistics,
          warp_detector: mod.warp_detector,
          DetectorConvolution: mod.DetectorConvolution,
          detector_difference: mod.detector_difference,
          mix_spectral_rgba: mod.mix_spectral_rgba,
          longitudinal_fan: mod.longitudinal_fan,
          transverse_zero: mod.transverse_zero,
          chromatic_offsets: mod.chromatic_offsets,
          distortion_series: mod.distortion_series,
          distortion_affine: mod.distortion_affine,
          opd_fan_sections: mod.opd_fan_sections,
          tolerance_deltas: mod.tolerance_deltas,
          wilson_interval: mod.wilson_interval,
          rebin_psf: mod.rebin_psf,
          analysis_moments: mod.analysis_moments,
          sensitivity_rss: mod.sensitivity_rss,
          intensity_rgba: mod.intensity_rgba,
          accumulate_fringe_modes: mod.accumulate_fringe_modes,
          requirement_curve: mod.requirement_curve,
          requirement_sweep: mod.requirement_sweep,
          requirement_table_sweep: mod.requirement_table_sweep,
          requirement_stop_seed: mod.requirement_stop_seed,
          requirement_restore: mod.requirement_restore,
      requirement_trials: mod.requirement_trials,
      requirement_probes: mod.requirement_probes,
          requirement_distortion_shift: mod.requirement_distortion_shift,
          requirement_limits: mod.requirement_limits,
          requirement_conditions: mod.requirement_conditions,
          requirement_arithmetic: mod.requirement_arithmetic,
          requirement_weighted_mean: mod.requirement_weighted_mean,
          requirement_route: mod.requirement_route,
          requirement_route_series: mod.requirement_route_series,
          requirement_route_pair: mod.requirement_route_pair,
          requirement_cardinal: mod.requirement_cardinal,
          requirement_connected_length: mod.requirement_connected_length,
          requirement_fringe: mod.requirement_fringe,
          requirement_profile: mod.requirement_profile,
          requirement_zernike: mod.requirement_zernike,
          requirement_endpoints: mod.requirement_endpoints,
          requirement_hfov: mod.requirement_hfov,
          requirement_chief_angle: mod.requirement_chief_angle,
          requirement_spot: mod.requirement_spot,
          requirement_seidel_sum: mod.requirement_seidel_sum,
          requirement_transfer: mod.requirement_transfer,
          requirement_mtf: mod.requirement_mtf,
          requirement_edge_shapes: mod.requirement_edge_shapes,
          requirement_statistics: mod.requirement_statistics,
          trace_ray_batch_spot_metrics_cached: mod.trace_ray_batch_spot_metrics_cached,
          trace_spot_metric_jobs_cached: mod.trace_spot_metric_jobs_cached,
          trace_ray_batch_with_system_json: mod.trace_ray_batch_with_system_json,
          run_native_chief_ray_angle_wasm_json: mod.run_native_chief_ray_angle_wasm_json,
          run_native_paraxial_metrics_wasm_json: mod.run_native_paraxial_metrics_wasm_json,
          run_native_seidel_wasm_json: mod.run_native_seidel_wasm_json,
          run_native_opd_map_wasm_json: mod.run_native_opd_map_wasm_json,
          run_native_opd_rms_waves_wasm_json: mod.run_native_opd_rms_waves_wasm_json,
          run_opd_scalar_wasm_json: mod.run_opd_scalar_wasm_json,
          candidate_generation_json: mod.candidate_generation_json,
          surface_v1_wasm_json: mod.surface_v1_wasm_json,
          run_nonsequential_trace_wasm_json: mod.run_nonsequential_trace_wasm_json,
          compute_native_opd_grid_rms_waves_wasm_json: mod.compute_native_opd_grid_rms_waves_wasm_json,
          trace_single_ray_hit_point_with_meta: mod.trace_single_ray_hit_point_with_meta,
          trace_ray_batch_hit_point_with_meta: mod.trace_ray_batch_hit_point_with_meta,
          trace_ray_batch_paths_with_meta: mod.trace_ray_batch_paths_with_meta,
          solve_image_height_fans_with_meta: mod.solve_image_height_fans_with_meta,
          scan_aperture_spokes_with_meta: mod.scan_aperture_spokes_with_meta,
          transverse_rms_fans_with_meta: mod.transverse_rms_fans_with_meta,
          trace_astigmatism_fans_with_meta: mod.trace_astigmatism_fans_with_meta,
          trace_fan_bounds_with_meta: mod.trace_fan_bounds_with_meta,
          trace_ray_batch_hit_point_cached: mod.trace_ray_batch_hit_point_cached,
          trace_ray_batch_hit_point_with_rows_json: mod.trace_ray_batch_hit_point_with_rows_json,
          trace_sequential_group_with_rows_json: mod.trace_sequential_group_with_rows_json,
          trace_sequential_group_path_with_rows_json: mod.trace_sequential_group_path_with_rows_json,
          trace_ray_batch_spot_metrics_with_meta: mod.trace_ray_batch_spot_metrics_with_meta,
          solve_ray_origins_to_stop_points_with_meta_batch: mod.solve_ray_origins_to_stop_points_with_meta_batch,
          solve_image_height_component_with_rows: mod.solve_image_height_component_with_rows,
          solve_image_height_pair_with_rows: mod.solve_image_height_pair_with_rows,
          solve_image_height_pair_exact_with_rows: mod.solve_image_height_pair_exact_with_rows,
          trace_image_height_infinite_candidate_with_rows: mod.trace_image_height_infinite_candidate_with_rows,
          trace_image_height_infinite_candidate_exact_with_rows: mod.trace_image_height_infinite_candidate_exact_with_rows,
          trace_image_height_infinite_chief_ray_validated: (mod as any).trace_image_height_infinite_chief_ray_validated,
          trace_image_height_infinite_chief_ray_exact_with_rows: mod.trace_image_height_infinite_chief_ray_exact_with_rows,
          trace_image_height_finite_candidate_with_rows: mod.trace_image_height_finite_candidate_with_rows,
          fft_2d_forward: mod.fft_2d_forward,
          fft_2d_inverse: mod.fft_2d_inverse,
          fft_2d_forward_arrays: mod.fft_2d_forward_arrays,
          fft_2d_inverse_arrays: mod.fft_2d_inverse_arrays,
          solve_spd_linear_system: mod.solve_spd_linear_system,
          solve_linear_system: mod.solve_linear_system,
          build_normal_equations: mod.build_normal_equations,
          generate_fd_perturbation_points: mod.generate_fd_perturbation_points,
          assemble_fd_jacobian: mod.assemble_fd_jacobian,
          optimize_system_in_wasm: mod.optimize_system_in_wasm,
          optimize_one_iter_from_buffers: mod.optimize_one_iter_from_buffers,
          vector_add_scaled: mod.vector_add_scaled,
          vector_dot: mod.vector_dot,
          vector_norm: mod.vector_norm,
          matrix_vector_multiply: mod.matrix_vector_multiply,
          normal_eq_matvec: mod.normal_eq_matvec,
          cholesky_factorization: mod.cholesky_factorization,
          bfgs_update: mod.bfgs_update,
          qr_factorization: mod.qr_factorization,
          solve_qp_subproblem_unconstrained: mod.solve_qp_subproblem_unconstrained,
          solve_qp_subproblem_kkt_equality: mod.solve_qp_subproblem_kkt_equality,
          backtracking_line_search_armijo: mod.backtracking_line_search_armijo,
          update_trust_region_radius: mod.update_trust_region_radius,
          compute_lca_series_from_image_heights: mod.compute_lca_series_from_image_heights,
          run_native_psf_from_opd_wasm_json: mod.run_native_psf_from_opd_wasm_json,
          run_native_mtf_from_psf_wasm_json: mod.run_native_mtf_from_psf_wasm_json,
          run_native_opd_psf_mtf_wasm_json: mod.run_native_opd_psf_mtf_wasm_json,
          run_native_opd_psf_mtf_batch_wasm_json: mod.run_native_opd_psf_mtf_batch_wasm_json,
          run_native_distortion_wasm_json: mod.run_native_distortion_wasm_json,
          run_native_mtf_malacara_from_opd_wasm_json: mod.run_native_mtf_malacara_from_opd_wasm_json,
          initThreadPool: mod.initThreadPool,
          malloc: mod.malloc,
          free: mod.free,
          memory: mod.memory || initExports?.memory
        };
        if (
          typeof api.intersect_aspheric_rt10 !== 'function' ||
          typeof api.intersect_aspheric_rt10_batch !== 'function' ||
          typeof api.surface_normal_aspheric_rt10 !== 'function' ||
          typeof api.surface_normal_aspheric_rt10_batch !== 'function' ||
          typeof api.batch_mat3_mul_vec3 !== 'function' ||
          typeof api.transform_ray_to_local_batch !== 'function' ||
          typeof api.transform_point_to_global_batch !== 'function' ||
          typeof api.refract_ray_batch !== 'function' ||
          typeof api.reflect_ray_batch !== 'function' ||
          typeof api.advance_ray_batch !== 'function' ||
          typeof api.calculate_surface_origins !== 'function' ||
          (mod.native ?
            typeof api.fft_2d_forward_arrays !== 'function' || typeof api.fft_2d_inverse_arrays !== 'function' :
            typeof api.trace_ray_batch_with_system_json !== 'function' ||
            typeof api.fft_2d_forward !== 'function' || typeof api.fft_2d_inverse !== 'function')
        ) {
          rustWasmInitError = 'Rust WASM exports are missing required functions.';
          rustWasmApi = null;
          return null;
        }
        rustWasmApi = mod.native ? api : observeWasmApi(api);
        rustWasmInitError = null;
        return api;
      } catch (error) {
        rustWasmInitError = String((error as any)?.message || error || 'Rust WASM init failed');
        rustWasmApi = null;
        return null;
      }
    })();
  }

  try {
    return await rustWasmInitPromise;
  } finally {
    rustWasmInitPromise = null;
  }
}
