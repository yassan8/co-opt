/* tslint:disable */
/* eslint-disable */

export class EscapeSearch {
    free(): void;
    [Symbol.dispose](): void;
    complete(used: number, score: number, aborted: boolean): boolean;
    constructor(loops: number, inner: number, total: number);
    next_budget(stopped: boolean): number;
    penalty(x: Float64Array): number;
    remember(center: Float64Array, scales: Float64Array, width: number, score: number, factor: number, floor: number): boolean;
}

export class OptimizerLoop {
    free(): void;
    [Symbol.dispose](): void;
    static accept(cost0: number, score0: number, v0: number, cost: number, score: number, v: number, constrained: boolean, feasible: boolean, hard: boolean, limits_ok: boolean, allow_nonmonotone: boolean, ceiling: number): boolean;
    al_due(slow: boolean, severe: boolean, interval: number, rejects: number): boolean;
    static al_update(c: Float64Array, lambda: Float64Array, mu: number, violation: number, stagnation: number): Float64Array;
    static augmented(c: Float64Array, lambda: Float64Array, mu: number, violation: number): Float64Array;
    static better(score: number, v: number, candidate: number, violation: number): boolean;
    static bounded_step(x: number, h: number, low: number, high: number): number;
    static box_qp(x: Float64Array, lo: Float64Array, hi: Float64Array, h: Float64Array, g: Float64Array, rows: Float64Array, values: Float64Array, limits: Float64Array, offsets: Float64Array, damping: number): Float64Array;
    static broyden(j: Float64Array, dx: Float64Array, dr: Float64Array): Float64Array;
    static cd_candidates(x: number, previous: number, fraction: number, minimum: number): Float64Array;
    static cd_done(steps: Float64Array, minimum: number, stall: number, limit: number): boolean;
    static cd_shrink(step: number, decay: number, minimum: number): number;
    static damping(current: number, scale: number, accepted: boolean, rho: number): number;
    static difference_columns(base: Float64Array, probe: Float64Array, step: number, support: Uint32Array): Float64Array;
    jacobian_mode(reusable: boolean, secant: boolean, forced: boolean, periodic: number, full_period: number, reuse_due: boolean, rejects: number, reject_period: number): number;
    static lm_accept(cost: number, trial: number): boolean;
    static lm_damping(lambda: number, rho: number, up: number, down: number): number;
    static lm_step(h: Float64Array, rhs: Float64Array, lambda: number, scales: Float64Array, radius: number): Float64Array;
    static merit(r: Float64Array, c: Float64Array, penalty: number): number;
    constructor(limit: number);
    next_alpha(accepted: boolean, allow_ahead: boolean): number;
    next_iteration(stopped: boolean, elapsed: number, deadline: number): number;
    static predict(h: Float64Array, g: Float64Array, step: Float64Array): number;
    static prefer(feasible: boolean, violation: number, score: number, old_feasible: boolean, old_violation: number, old_score: number): boolean;
    static recovery_probe(best: number, plus: number, minus: number, h: number): Float64Array;
    static relinearize(base: Float64Array, jac: Float64Array, step: Float64Array, actual: Float64Array): boolean;
    start_search(backtracks: number, ahead: boolean): void;
    static trial(x: Float64Array, dx: Float64Array, factor: number): Float64Array;
}

export function advance_ray_batch(pos: Float64Array, dirs: Float64Array, thickness: number, count: number): Float64Array;

export function assemble_fd_jacobian(r0: Float64Array, r_batches: Float64Array, m: number, n: number, steps: Float64Array): Float64Array;

export function assemble_fd_jacobian_grouped(r0: Float64Array, r_batches: Float64Array, m: number, n: number, col_indices: Uint32Array, steps: Float64Array): Float64Array;

/**
 * Phase 3: Armijo backtracking line search with JS merit callback
 *
 * Finds alpha in {alpha_init, alpha_init*rho, ...} satisfying:
 *   f(x + alpha * p) <= f0 + c1 * alpha * (grad0^T p)
 *
 * Returns accepted alpha, or 0.0 on failure.
 */
export function backtracking_line_search_armijo(x: Float64Array, p: Float64Array, f0: number, grad0: Float64Array, alpha_init: number, rho: number, c1: number, max_iter: number, merit_eval_callback: Function): number;

export function batch_mat3_mul_vec3(mat: Float64Array, vecs: Float64Array, count: number): Float64Array;

/**
 * BFGS Hessian approximation update
 * Updates H in-place using: H_new = H + (y*y^T)/(y^T*s) - (H*s*(H*s)^T)/(s^T*H*s)
 * where s = step, y = gradient_difference
 * H is stored in row-major flat format
 */
export function bfgs_update(h_flat: Float64Array, s: Float64Array, y: Float64Array, n: number): boolean;

export function build_normal_equations(j_flat: Float64Array, m: number, n: number, r: Float64Array): Float64Array;

export function calculate_surface_origins(optical_system_rows: any[]): any;

/**
 * Cholesky factorization: A = L * L^T
 * Returns lower triangular matrix L in row-major flat format
 * Returns empty vector on failure (not positive definite)
 */
export function cholesky_factorization(a_flat: Float64Array, n: number): Float64Array;

export function clear_trace_system_metadata_cache(): void;

export function compute_lca_series_from_image_heights(field_values: Float64Array, wavelengths: Float64Array, reference_wavelength: number, image_heights_flat: Float64Array): any;

export function compute_native_opd_grid_rms_waves_wasm_json(req_json: string): any;

/**
 *
 * * High-performance 2D FFT for PSF calculation
 * * Input: real[rows*cols], imag[rows*cols] (WASM memory pointers)
 * * Output: real_out[rows*cols], imag_out[rows*cols]
 * * Returns: metadata JSON with timing info
 *
 */
export function fft_2d_forward(real_ptr: number, imag_ptr: number, rows: number, cols: number, real_out_ptr: number, imag_out_ptr: number): any;

/**
 *
 * * 2D Inverse FFT (IFFT)
 *
 */
export function fft_2d_inverse(real_ptr: number, imag_ptr: number, rows: number, cols: number, real_out_ptr: number, imag_out_ptr: number): any;

export function free(ptr: number, size: number): void;

export function generate_annular_offsets_flat(ray_count: number, max_radius: number, ring_count: number): Float64Array;

export function generate_centered_grid_offsets_flat(ray_count: number, half_extent: number): Float64Array;

export function generate_fd_perturbation_points(x: Float64Array, steps: Float64Array, n: number): Float64Array;

export function generate_parallel_start_points_flat(origin: Float64Array, u_axis: Float64Array, v_axis: Float64Array, offsets: Float64Array, count: number): Float64Array;

export function intersect_aspheric_rt10(ray: Float64Array, params: Float64Array, mode_odd: number, max_iter: number, tol: number): number;

export function intersect_aspheric_rt10_batch(rays: Float64Array, ray_count: number, params: Float64Array, mode_odd: number, max_iter: number, tol: number): Float64Array;

export function intersect_qcon_surface(ray: Float64Array, params: Float64Array, _mode_odd: number, max_iter: number, tol: number): number;

export function intersect_qcon_surface_batch(rays: Float64Array, ray_count: number, params: Float64Array, _mode_odd: number, max_iter: number, tol: number): Float64Array;

export function malloc(size: number): number;

/**
 * Matrix-vector multiplication: result = A * x
 * A is stored in row-major order (flat array)
 */
export function matrix_vector_multiply(a_flat: Float64Array, x: Float64Array, rows: number, cols: number): Float64Array;

export function normal_eq_matvec(j_flat: Float64Array, m: number, n: number, v: Float64Array, damping: number): Float64Array;

export function optimize_one_iter_from_buffers(x_ptr: number, steps_ptr: number, r0_ptr: number, r_batches_ptr: number, var_scales_ptr: number, out_dx_ptr: number, out_x_next_ptr: number, out_meta_ptr: number, n: number, m: number, damping: number, trust_radius: number): number;

export function optimize_system_in_wasm(payload_json: string): string;

export function optimizer_spots(grid: boolean, fields: Float64Array, count: number, rings: number, stop: number, stop_only: boolean, wavelength: number, meta: Int32Array, params: Float64Array, positions: Float64Array, inv: Float64Array, rotations: Float64Array): Float64Array;

/**
 * QR factorization using Householder reflections
 * Returns (Q, R) where Q is orthogonal and R is upper triangular
 * Both stored in row-major flat format
 * Returns empty vectors on failure
 */
export function qr_factorization(a_flat: Float64Array, rows: number, cols: number): Float64Array;

export function reflect_ray_batch(dirs: Float64Array, normals: Float64Array, count: number): Float64Array;

export function refract_ray_batch(dirs: Float64Array, normals: Float64Array, n1: Float64Array, n2: Float64Array, count: number): Float64Array;

export function register_trace_system_metadata(row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): number;

export function register_trace_system_metadata_with_rows_json(optical_rows_json: string, wavelength_um: number, target_surface_index: number): number;

export function requirement_basis(steps: Float64Array, height: number, alpha: number): Float64Array;

export function requirement_geometry(rows: Float64Array, op: number, start: number, end: number, maximum: boolean, height: number): number;

export function requirement_paraxial(steps: Float64Array, stop: number, diameter: number, object: number, image_gap: number): Float64Array;

export function requirement_statistics(data: Float64Array, mode: number): Float64Array;

export function run_native_chief_ray_angle_wasm_json(req_json: string): any;

export function run_native_distortion_wasm_json(req_json: string): any;

export function run_native_mtf_from_psf_wasm_json(req_json: string): any;

/**
 * Compute MTF with Malacara/Hopkins-style pupil autocorrelation directly from OPD grid.
 * This is intended for strict Rust/WASM-only MTF in web runtime (no JS fallback).
 */
export function run_native_mtf_malacara_from_opd_wasm_json(req_json: string): any;

export function run_native_opd_map_wasm_json(req_json: string): any;

/**
 * Batch multiple OPD+PSF+MTF jobs in a single JS→WASM call.
 *
 * Input JSON:
 * ```json
 * {
 *   "jobs": [ { ... run_native_opd_psf_mtf_wasm_json request ... } ]
 * }
 * ```
 */
export function run_native_opd_psf_mtf_batch_wasm_json(req_json: string): any;

export function run_native_opd_psf_mtf_wasm_json(req_json: string): any;

export function run_native_opd_rms_waves_wasm_json(req_json: string): any;

export function run_native_paraxial_metrics_wasm_json(req_json: string): any;

export function run_native_psf_from_opd_wasm_json(req_json: string): any;

export function run_native_seidel_wasm_json(req_json: string): any;

export function run_nonsequential_trace_wasm_json(request_json: string): any;

export function solve_image_height_component_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, conjugate_mode: number, component_index: number, target_value: number, initial_guess: number, fixed_value: number, initial_step: number, max_step: number): Float64Array;

export function solve_image_height_pair_exact_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, conjugate_mode: number, target_x: number, target_y: number, initial_x: number, initial_y: number): Float64Array;

export function solve_image_height_pair_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, conjugate_mode: number, target_x: number, target_y: number, initial_x: number, initial_y: number): Float64Array;

export function solve_linear_system(a_flat: Float64Array, n: number, b: Float64Array): Float64Array;

/**
 * Phase 2: Solve equality-constrained QP subproblem for SQP
 *   min 0.5 * dx^T * H * dx + g^T * dx
 *   s.t. A * dx + c = 0
 *
 * KKT system:
 *   [H  A^T][dx] = [-g]
 *   [A   0 ][ν ]   [-c]
 *
 * Returns packed vector of length (n + 1):
 *   [dx_0, ..., dx_{n-1}, predicted_reduction]
 * On failure returns [NaN; n + 1].
 */
export function solve_qp_subproblem_kkt_equality(h_flat: Float64Array, n: number, g: Float64Array, a_flat: Float64Array, m: number, c: Float64Array, damping: number): Float64Array;

/**
 * Phase 2: Solve unconstrained QP subproblem for SQP
 *   min 0.5 * dx^T * H * dx + g^T * dx
 * by solving linear system:
 *   H * dx = -g
 *
 * Returns packed vector of length (n + 1):
 *   [dx_0, ..., dx_{n-1}, predicted_reduction]
 * On failure returns [NaN; n + 1].
 */
export function solve_qp_subproblem_unconstrained(h_flat: Float64Array, n: number, g: Float64Array, damping: number): Float64Array;

export function solve_ray_origins_to_stop_points_with_meta_batch(initial_origins: Float64Array, dirs: Float64Array, stop_targets: Float64Array, ray_count: number, stop_surface_index: number, wavelength_um: number, n_start: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number, max_iter: number, tol_mm: number, eps: number, max_step: number): Float64Array;

export function solve_spd_linear_system(a_flat: Float64Array, n: number, b: Float64Array): Float64Array;

export function surface_normal_aspheric_rt10(pt: Float64Array, params: Float64Array, mode_odd: number): Float64Array;

export function surface_normal_aspheric_rt10_batch(points: Float64Array, count: number, params: Float64Array, mode_odd: number): Float64Array;

export function surface_normal_qcon_surface(pt: Float64Array, params: Float64Array, _mode_odd: number): Float64Array;

export function surface_normal_qcon_surface_batch(points: Float64Array, count: number, params: Float64Array, _mode_odd: number): Float64Array;

export function trace_image_height_finite_candidate_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, object_x: number, object_y: number): Float64Array;

export function trace_image_height_infinite_candidate_exact_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_image_height_infinite_candidate_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_image_height_infinite_chief_ray_exact_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_ray_batch_hit_point_cached(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, metadata_handle: number): Float64Array;

export function trace_ray_batch_hit_point_with_meta(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function trace_ray_batch_hit_point_with_rows_json(optical_rows_json: string, rays: Float64Array, ray_count: number, target_surface_index: number, wavelength_um: number, n_start: number): Float64Array;

export function trace_ray_batch_spot_metrics_cached(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, reference_x: number, reference_y: number, metadata_handle: number): Float64Array;

export function trace_ray_batch_spot_metrics_with_meta(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, reference_x: number, reference_y: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

/**
 * Phase 3: High-performance batch tracing with system metadata embedded in JSON
 * Full ray-tracing loop implemented in Rust with direct WASM memory access
 * Input: rayArrayPtr (pointer to rays in WASM heap), systemMetaJSON (metadata as JSON), rowCount, nStart
 * Output: JsValue containing result metadata with traced ray count
 */
export function trace_ray_batch_with_system_json(ray_array_ptr: number, system_meta_json: string, row_count: number, n_start: number): any;

/**
 * Surface-by-surface companion for Render. Results are stored in traversal
 * order as `[status, opl_um, x, y, z, dx, dy, dz]` for every ray and every
 * saved row. The tracing physics is exactly the same as the final-state API.
 */
export function trace_sequential_group_path_with_rows_json(optical_rows_json: string, rays: Float64Array, ray_count: number, wavelength_um: number, n_start: number, entry_port: string, front_medium_index: number): Float64Array;

/**
 * Exact Sequential Group tracing for the Hybrid Port router.
 *
 * `entry_port` is `front` or `back`.  Back entry traverses the same packed
 * physical surfaces in descending order; radii, conics and polynomial/Qcon/
 * Toric coefficients are never sign-rewritten.
 */
export function trace_sequential_group_with_rows_json(optical_rows_json: string, rays: Float64Array, ray_count: number, wavelength_um: number, n_start: number, entry_port: string, front_medium_index: number): Float64Array;

export function trace_single_ray_hit_point_with_meta(ray: Float64Array, target_surface_index: number, n_start: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function trace_spot_metric_jobs_cached(rays: Float64Array, ray_offsets: Uint32Array, ray_counts: Uint32Array, target_surface_indices: Uint32Array, n_starts: Float64Array, reference_xs: Float64Array, reference_ys: Float64Array, metadata_handles: Uint32Array, job_count: number): Float64Array;

export function transform_point_to_global_batch(points: Float64Array, origin: Float64Array, rot_mat: Float64Array, count: number): Float64Array;

export function transform_ray_to_local_batch(pos: Float64Array, dir: Float64Array, origin: Float64Array, inv_mat: Float64Array, count: number): Float64Array;

/**
 * Phase 3: Trust-region radius update helper
 *
 * ratio = actual_reduction / predicted_reduction
 * - ratio < eta1: shrink radius by gamma_dec
 * - ratio > eta2: expand radius by gamma_inc
 * - otherwise keep radius
 */
export function update_trust_region_radius(predicted_reduction: number, actual_reduction: number, current_radius: number, eta1: number, eta2: number, gamma_dec: number, gamma_inc: number, min_radius: number, max_radius: number): number;

/**
 * Vector addition with scaling: result = x + alpha * y
 */
export function vector_add_scaled(x: Float64Array, y: Float64Array, alpha: number): Float64Array;

/**
 * Vector dot product: result = x · y
 */
export function vector_dot(x: Float64Array, y: Float64Array): number;

/**
 * Vector L2 norm: result = ||x||₂
 */
export function vector_norm(x: Float64Array): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_escapesearch_free: (a: number, b: number) => void;
    readonly __wbg_optimizerloop_free: (a: number, b: number) => void;
    readonly advance_ray_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly assemble_fd_jacobian: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly assemble_fd_jacobian_grouped: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly backtracking_line_search_armijo: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: any) => number;
    readonly batch_mat3_mul_vec3: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly bfgs_update: (a: number, b: number, c: any, d: number, e: number, f: number, g: number, h: number) => number;
    readonly build_normal_equations: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly calculate_surface_origins: (a: number, b: number) => [number, number, number];
    readonly cholesky_factorization: (a: number, b: number, c: number) => [number, number];
    readonly clear_trace_system_metadata_cache: () => void;
    readonly compute_lca_series_from_image_heights: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly compute_native_opd_grid_rms_waves_wasm_json: (a: number, b: number) => [number, number, number];
    readonly escapesearch_complete: (a: number, b: number, c: number, d: number) => number;
    readonly escapesearch_new: (a: number, b: number, c: number) => number;
    readonly escapesearch_next_budget: (a: number, b: number) => number;
    readonly escapesearch_penalty: (a: number, b: number, c: number) => number;
    readonly escapesearch_remember: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly fft_2d_forward: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly fft_2d_inverse: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly free: (a: number, b: number) => void;
    readonly generate_annular_offsets_flat: (a: number, b: number, c: number) => [number, number];
    readonly generate_centered_grid_offsets_flat: (a: number, b: number) => [number, number];
    readonly generate_fd_perturbation_points: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly generate_parallel_start_points_flat: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly intersect_aspheric_rt10: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly intersect_aspheric_rt10_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly intersect_qcon_surface: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly intersect_qcon_surface_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly malloc: (a: number) => number;
    readonly matrix_vector_multiply: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly normal_eq_matvec: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly optimize_one_iter_from_buffers: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => number;
    readonly optimize_system_in_wasm: (a: number, b: number) => [number, number, number, number];
    readonly optimizer_spots: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly optimizerloop_accept: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => number;
    readonly optimizerloop_al_due: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly optimizerloop_al_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly optimizerloop_augmented: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly optimizerloop_better: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_bounded_step: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_box_qp: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number) => [number, number];
    readonly optimizerloop_broyden: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly optimizerloop_cd_candidates: (a: number, b: number, c: number, d: number) => [number, number];
    readonly optimizerloop_cd_done: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly optimizerloop_cd_shrink: (a: number, b: number, c: number) => number;
    readonly optimizerloop_damping: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_difference_columns: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly optimizerloop_jacobian_mode: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly optimizerloop_lm_accept: (a: number, b: number) => number;
    readonly optimizerloop_lm_damping: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_lm_step: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly optimizerloop_merit: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly optimizerloop_new: (a: number) => number;
    readonly optimizerloop_next_alpha: (a: number, b: number, c: number) => number;
    readonly optimizerloop_next_iteration: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_predict: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly optimizerloop_prefer: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly optimizerloop_recovery_probe: (a: number, b: number, c: number, d: number) => [number, number];
    readonly optimizerloop_relinearize: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly optimizerloop_start_search: (a: number, b: number, c: number) => void;
    readonly optimizerloop_trial: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly qr_factorization: (a: number, b: number, c: number, d: number) => [number, number];
    readonly reflect_ray_batch: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly refract_ray_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly register_trace_system_metadata: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly register_trace_system_metadata_with_rows_json: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly requirement_basis: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_geometry: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly requirement_paraxial: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly requirement_statistics: (a: number, b: number, c: number) => [number, number];
    readonly run_native_chief_ray_angle_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_distortion_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_mtf_from_psf_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_mtf_malacara_from_opd_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_opd_map_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_opd_psf_mtf_batch_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_opd_psf_mtf_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_opd_rms_waves_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_paraxial_metrics_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_psf_from_opd_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_native_seidel_wasm_json: (a: number, b: number) => [number, number, number];
    readonly run_nonsequential_trace_wasm_json: (a: number, b: number) => [number, number, number];
    readonly solve_image_height_component_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly solve_image_height_pair_exact_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly solve_image_height_pair_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly solve_linear_system: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly solve_qp_subproblem_kkt_equality: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly solve_qp_subproblem_unconstrained: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly solve_ray_origins_to_stop_points_with_meta_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number) => [number, number];
    readonly solve_spd_linear_system: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly surface_normal_aspheric_rt10: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly surface_normal_aspheric_rt10_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly surface_normal_qcon_surface: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly surface_normal_qcon_surface_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly trace_image_height_finite_candidate_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_candidate_exact_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_candidate_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_chief_ray_exact_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_ray_batch_hit_point_cached: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly trace_ray_batch_hit_point_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly trace_ray_batch_hit_point_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly trace_ray_batch_spot_metrics_cached: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly trace_ray_batch_spot_metrics_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly trace_ray_batch_with_system_json: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly trace_sequential_group_path_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly trace_sequential_group_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly trace_single_ray_hit_point_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly trace_spot_metric_jobs_cached: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number) => [number, number];
    readonly transform_point_to_global_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly transform_ray_to_local_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly update_trust_region_radius: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly vector_add_scaled: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly vector_dot: (a: number, b: number, c: number, d: number) => number;
    readonly vector_norm: (a: number, b: number) => number;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
