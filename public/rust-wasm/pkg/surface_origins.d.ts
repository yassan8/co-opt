/* tslint:disable */
/* eslint-disable */

export class DetectorConvolution {
    free(): void;
    [Symbol.dispose](): void;
    finish(): Uint8Array;
    constructor(width: number, height: number, rgba: Uint8Array);
    /**
     * Kernels: tag 0 + (dx,dy,weight) or tag 1/2 + (start,end,weight).
     * Empty G and B share the R kernel. One call per tile, not per pixel.
     */
    tile(x0: number, y0: number, x1: number, y1: number, red: Float64Array, green: Float64Array, blue: Float64Array): void;
}

export class EscapeSearch {
    free(): void;
    [Symbol.dispose](): void;
    complete(used: number, score: number, aborted: boolean): boolean;
    /**
     * The gradient vanishes at the centre of a Gaussian. Probe opposite
     * sides in normalized coordinates, changing direction on each restart.
     * The host still has to restore nonlinear limits and trace the rays.
     */
    departure(x: Float64Array, bounds: Float64Array, trial: number): Float64Array;
    constructor(loops: number, inner: number, total: number);
    next_budget(stopped: boolean): number;
    penalty(x: Float64Array): number;
    remember(center: Float64Array, scales: Float64Array, width: number, score: number, factor: number, floor: number): boolean;
    /**
     * Each minimum contributes its own least-squares residual. Appending
     * sqrt(sum(penalties)) instead gives a different Gauss-Newton matrix.
     * Layout: total penalty, then one residual (or one gradient row) per well.
     */
    terms(x: Float64Array, gradient: boolean): Float64Array;
}

export class GhostAccumulator {
    free(): void;
    [Symbol.dispose](): void;
    advance(progress?: Function | null): void;
    advance_to(target: number, progress?: Function | null): void;
    constructor(json: string);
    partitioned(): boolean;
    snapshot(): any;
}

export class OptimizerLoop {
    free(): void;
    [Symbol.dispose](): void;
    static accept(cost0: number, score0: number, v0: number, cost: number, score: number, v: number, constrained: boolean, feasible: boolean, hard: boolean, limits_ok: boolean, allow_nonmonotone: boolean, ceiling: number): boolean;
    al_due(slow: boolean, severe: boolean, interval: number, rejects: number): boolean;
    static al_update(c: Float64Array, lambda: Float64Array, mu: number, violation: number, stagnation: number): Float64Array;
    static augmented(c: Float64Array, lambda: Float64Array, mu: number, violation: number): Float64Array;
    static better(score: number, v: number, candidate: number, violation: number): boolean;
    /**
     * Solve a damped Gauss-Newton model with multiplier updates and box
     * constraints. The optical host verifies the nonlinear point separately.
     */
    static bounded_al(x: Float64Array, bounds: Float64Array, h: Float64Array, g: Float64Array, damping: number, j: Float64Array, c: Float64Array, pairs: Uint32Array): Float64Array;
    static bounded_step(x: number, h: number, low: number, high: number): number;
    static box_qp(x: Float64Array, lo: Float64Array, hi: Float64Array, h: Float64Array, g: Float64Array, rows: Float64Array, values: Float64Array, limits: Float64Array, offsets: Float64Array, damping: number): Float64Array;
    static broyden(j: Float64Array, dx: Float64Array, dr: Float64Array): Float64Array;
    static cd_candidates(x: number, previous: number, fraction: number, minimum: number): Float64Array;
    static cd_done(steps: Float64Array, minimum: number, stall: number, limit: number): boolean;
    static cd_shrink(step: number, decay: number, minimum: number): number;
    static damping(current: number, scale: number, accepted: boolean, rho: number): number;
    static difference_columns(base: Float64Array, probe: Float64Array, step: number, support: Uint32Array): Float64Array;
    static glass_scores(packed: Float64Array, candidates: Float64Array, i: number, stop: number): Float64Array;
    /**
     * Rank *projected*, optically traced starts. Ignore solutions already
     * visited. Within 2% of the best measured score, prefer a start farther
     * from previous solutions. This preference never changes winner scoring.
     */
    static global_start_choice(scales: Float64Array, history: Float64Array, points: Float64Array, scores: Float64Array): Float64Array;
    /**
     * control = [one-based restart number, sequence seed]. The first
     * proposal explores the box where both limits are given. Half-bounded
     * and unbounded axes always use the selected span. Subsequent starts
     * alternate the incumbent and the original, with narrower windows to
     * keep points available on very small feasible islands.
     */
    static global_start_pool(origin: Float64Array, best: Float64Array, scales: Float64Array, bounds: Float64Array, span: number, control: Uint32Array): Float64Array;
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
    /**
     * Project onto linearized half-spaces in the scaled coordinates.
     * A signed pair for an equality contributes one hyperplane.
     */
    static project_limits(x: Float64Array, bounds: Float64Array, scales: Float64Array, j: Float64Array, c: Float64Array, inward: Float64Array, pairs: Uint32Array): Float64Array;
    static recovery_probe(best: number, plus: number, minus: number, h: number): Float64Array;
    static relinearize(base: Float64Array, jac: Float64Array, step: Float64Array, actual: Float64Array): boolean;
    /**
     * When the KKT direction fails the optical filter, use an augmented
     * Lagrangian solve on the same local model. Change the relative
     * regularization by one decade before requesting more optical probes.
     */
    static sqp_recovery(x: Float64Array, bounds: Float64Array, h: Float64Array, g: Float64Array, damping: number, j: Float64Array, c: Float64Array, pairs: Uint32Array, scales: Float64Array, radius: number): Float64Array;
    start_search(backtracks: number, ahead: boolean): void;
    static trial(x: Float64Array, dx: Float64Array, factor: number): Float64Array;
}

/**
 * Reverse communication protocol shared by Web and native Desktop.
 * Feed [objective, equalities..., inequalities...] at the initial point,
 * then at each requested point. Modes −1 and 1 request a derivative sample
 * and a line search sample respectively. Empty input rejects an invalid
 * trial. Mode −2 publishes an accepted point, acknowledged by empty input.
 * Zero means convergence, other positive terminal modes are diagnostics.
 */
export class Slsqp {
    free(): void;
    [Symbol.dispose](): void;
    advance(values: Float64Array): Float64Array;
    constructor(x: Float64Array, bounds: Float64Array, scale: Float64Array, eq: number, limit: number, accuracy: number);
    /**
     * co-opt post-check. A converged point may be a few ulps outside
     * an editor interval. At the iteration limit a nonlinear equality
     * can also retain a small residual. Propose a local minimum-norm
     * correction using the last Jacobian. Keep the termination code and
     * require another unmodified optical evaluation before committing.
     */
    refine(point: Float64Array, values: Float64Array): Float64Array;
}

/**
 * Each group of columns is one wavelength/coherence mode, packed as
 * DC, signed fringe amplitude with pixel visibility, initial phase and step.
 * Integrate one column across all wavelengths in contiguous scratch memory.
 * Read/write the strided detector image only once per spectral block.
 */
export function accumulate_fringe_modes(columns: Float64Array, power: Float64Array, electrons: Float64Array, conversion: Float64Array): boolean;

export function advance_ray_batch(pos: Float64Array, dirs: Float64Array, thickness: number, count: number): Float64Array;

export function analysis_moments(values: Float64Array, sample: boolean): Float64Array;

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

export function candidate_generation_json(request: string): any;

/**
 * Cholesky factorization: A = L * L^T
 * Returns lower triangular matrix L in row-major flat format
 * Returns empty vector on failure (not positive definite)
 */
export function cholesky_factorization(a_flat: Float64Array, n: number): Float64Array;

/**
 * Lateral colour relative to the primary wavelength, without filling gaps.
 */
export function chromatic_offsets(heights: Float64Array, reference: Float64Array): Float64Array;

export function clear_trace_system_metadata_cache(): void;

export function compute_lca_series_from_image_heights(field_values: Float64Array, wavelengths: Float64Array, reference_wavelength: number, image_heights_flat: Float64Array): any;

export function compute_native_opd_grid_rms_waves_wasm_json(req_json: string): any;

/**
 * Absolute channel differences and their percentage of the full RGB range.
 */
export function detector_difference(original: Uint8Array, simulated: Uint8Array, output: Uint8Array, gain: number): number;

/**
 * Weighted local least-squares affine detector reference. Eliminate both
 * right hand sides with the same row operations and partial pivoting.
 */
export function distortion_affine(samples: Float64Array): Float64Array;

/**
 * Intercept from the closest chief ray, scale from the next five field heights.
 * Then return [reference height, distortion ratio] per field.
 */
export function distortion_series(ideal: Float64Array, real: Float64Array): Float64Array;

/**
 * The first hit is the chief ray. The minimum of the squared RMS is
 * also the minimum of the RMS. A flat fan has no unique finite focus.
 */
export function fan_best_focus(hits: Float64Array, reference: number, meridional: boolean): number;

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

/**
 * Mean irradiance over each rectangular pixel for a superposition of
 * scalar plane waves. Rows are [intensity, OPD µm, phase rad, l, m, group].
 * The spectrum carries [nm, normalized power] pairs. The field at the
 * detector centre is the phase origin, with positive y pointing upwards.
 */
export function integrate_plane_waves(paths: Float64Array, spectrum: Float64Array, width: number, pitch_um: number, image: Float64Array): boolean;

/**
 * PSF (bottom-left origin) or detector (top-left origin) to a Canvas RGBA buffer.
 * For a PSF, center is the intensity centroid of samples above 30% of peak.
 */
export function intensity_rgba(values: Float64Array, width: number, psf: boolean, log_scale: boolean, center: Float64Array): Uint8Array;

export function intersect_aspheric_rt10(ray: Float64Array, params: Float64Array, mode_odd: number, max_iter: number, tol: number): number;

export function intersect_aspheric_rt10_batch(rays: Float64Array, ray_count: number, params: Float64Array, mode_odd: number, max_iter: number, tol: number): Float64Array;

export function intersect_qcon_surface(ray: Float64Array, params: Float64Array, _mode_odd: number, max_iter: number, tol: number): number;

export function intersect_qcon_surface_batch(rays: Float64Array, ray_count: number, params: Float64Array, _mode_odd: number, max_iter: number, tol: number): Float64Array;

/**
 * End of each ray, immediately previous point and last distinct axial point.
 * The latter two can differ for a zero-thickness image surface.
 */
export function longitudinal_fan(paths: Float64Array, surface_z: number, plane_z: number): Float64Array;

export function malloc(size: number): number;

/**
 * Matrix-vector multiplication: result = A * x
 * A is stored in row-major order (flat array)
 */
export function matrix_vector_multiply(a_flat: Float64Array, x: Float64Array, rows: number, cols: number): Float64Array;

export function mix_spectral_rgba(layers: Uint8Array, weights: Float64Array): Uint8Array;

export function normal_eq_matvec(j_flat: Float64Array, m: number, n: number, v: Float64Array, damping: number): Float64Array;

/**
 * Physical entrance-pupil fan sections packed as [tangent count, (pupil, OPD)...].
 * NaN marks a break in the polyline, so no line is drawn through a vignetted zone.
 */
export function opd_fan_sections(xyo: Float64Array, n: number, object_x: number, object_y: number): Float64Array;

export function optimize_one_iter_from_buffers(x_ptr: number, steps_ptr: number, r0_ptr: number, r_batches_ptr: number, var_scales_ptr: number, out_dx_ptr: number, out_x_next_ptr: number, out_meta_ptr: number, n: number, m: number, damping: number, trust_radius: number): number;

export function optimize_system_in_wasm(payload_json: string): string;

export function optimizer_spots(grid: boolean, fields: Float64Array, count: number, rings: number, stop: number, stop_only: boolean, wavelength: number, meta: Int32Array, params: Float64Array, positions: Float64Array, inv: Float64Array, rotations: Float64Array): Float64Array;

/**
 * Packed derivative keys are 3 * row + 0 (radius), + 1 (thickness),
 * + 2 (stop semi-diameter). Per-field output is [count, RMS µm, diameter
 * µm, d(RMS)/d(key 0), ..., EFL, d(EFL)/..., ENPD, d(ENPD)/..., FNO_IMG,
 * d(FNO_IMG)/..., off-target count]. A nonzero count requires finite
 * differences for the spot row. Empty output requires a full numeric retry.
 */
export function optimizer_spots_with_jacobian(grid: boolean, fields: Float64Array, count: number, rings: number, stop: number, stop_only: boolean, wavelength: number, meta: Int32Array, params: Float64Array, positions: Float64Array, inv: Float64Array, rotations: Float64Array, keys: Int32Array): Float64Array;

/**
 * Integrate a batch of complex slit fields on a common camera grid.
 * fields: [Re[n], Im[n]] per X position. Fourier: rows of [cos[n], sin[n]].
 * samples: [grid index, 4 interpolation weights, open Re, open Im,
 *           reference power, measurement power, Re cross, Im cross].
 * All power and cross terms already include spectral density, dλ, splitter
 * phase and sagittal quadrature. Preserve the sign of the imaginary term.
 */
export function project_scan_band(n: number, fields: Float64Array, fourier: Float64Array, samples: Float64Array, weights: Float64Array, min_open_power: number, intensity: Float64Array, fringe: Float64Array): boolean;

/**
 * Detector points [x0, y0, x1, y1, ...] in µm. The frame, sampling, stop
 * solve, clipping and trace are shared with the spot diagram evaluator.
 */
export function psf_detector_hits(field: Float64Array, count: number, stop: number, stop_only: boolean, wavelength: number, meta: Int32Array, params: Float64Array, positions: Float64Array, inv: Float64Array, rotations: Float64Array): Float64Array;

/**
 * QR factorization using Householder reflections
 * Returns (Q, R) where Q is orthogonal and R is upper triangular
 * Both stored in row-major flat format
 * Returns empty vectors on failure
 */
export function qr_factorization(a_flat: Float64Array, rows: number, cols: number): Float64Array;

/**
 * Integrate PSF energy by cell overlap. Keep the FFT origin at floor(N/2)
 * and preserve the detector's Float32 accumulation order across backends.
 */
export function rebin_psf(psf: Float64Array, columns: number, size: number, pitch: number, px: number, py: number, cos: number, sin: number): Float32Array;

export function reflect_ray_batch(dirs: Float64Array, normals: Float64Array, count: number): Float64Array;

export function refract_ray_batch(dirs: Float64Array, normals: Float64Array, n1: Float64Array, n2: Float64Array, count: number): Float64Array;

export function register_trace_system_metadata(row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): number;

export function register_trace_system_metadata_with_rows_json(optical_rows_json: string, wavelength_um: number, target_surface_index: number): number;

export function relative_illumination(rows_json: string, wavelength_um: number, heights: Float64Array, samples: number, step: number): Float64Array;

/**
 * Four operations on evaluated rows. A missing reference or undefined
 * quotient stays invalid. The editor maps this to its standard FAIL sentinel.
 */
export function requirement_arithmetic(op: number, left: number, right: number): number;

export function requirement_basis(steps: Float64Array, height: number, alpha: number): Float64Array;

/**
 * Return the selected conjugate focal value, EFL, front and back focal
 * distances and both principal points. A reversed isolated prescription
 * respects the actual boundary media when a group ends in glass.
 */
export function requirement_cardinal(forward: Float64Array, reverse: Float64Array, object: number): Float64Array;

export function requirement_chief_angle(dx: number, dy: number, dz: number): number;

/**
 * Worst cell and root mean square across the requested field/wavelength grid.
 * The first invalid cell takes precedence over every valid cell.
 */
export function requirement_conditions(pairs: Float64Array, op: number): Float64Array;

export function requirement_connected_length(data: Float64Array): number;

/**
 * 0 spherical, 1 meridional field curvature, 2 sagittal field curvature,
 * 3 astigmatic separation, 4 distortion (%), 5 even part of the transverse
 * fan (coma including higher orders), 6 signed meridional ray fan.
 * The first value is the requested ordinate. Remaining pairs are the
 * underlying diagram in normalized coordinates, shared with the editor.
 */
export function requirement_curve(samples: Float64Array, mode: number, coordinate: number): Float64Array;

/**
 * Intercept through the two smallest positive field coordinates. Repeat
 * on the shifted data to preserve the display convention at floating-point
 * precision. Input pairs are field and percent. Missing data stay missing.
 * Return [offset,residual,x1,y1,x2,y2,corrected values...].
 */
export function requirement_distortion_shift(samples: Float64Array): Float64Array;

export function requirement_edge_shapes(rows: Float64Array, op: number, start: number, maximum: number, height: number, direction: number, surfaces: string): number;

/**
 * Field/pupil coordinate and value pairs. SA is the absolute marginal
 * minus paraxial difference in µm. DIST retains its signed percentage.
 */
export function requirement_endpoints(data: Float64Array, mode: number): Float64Array;

export function requirement_fringe(frame: Float64Array, total: number): number;

export function requirement_geometry(rows: Float64Array, op: number, start: number, end: number, maximum: boolean, height: number): number;

/**
 * Largest object-space angle from the axis, in degrees. Each pair is a
 * pair of meridional field angles, not a vector of two rotations.
 */
export function requirement_hfov(angles: Float64Array): number;

export function requirement_limits(values: Float64Array, op: number, target: number, tolerance: number, weight: number): Float64Array;

export function requirement_mtf(t: number, s: number, axis: number): number;

export function requirement_paraxial(steps: Float64Array, stop: number, diameter: number, object: number, image_gap: number): Float64Array;

/**
 * Process a whole SQP probe, sharing one packed prescription. Rows consist
 * of [dimension code or -1, maximum flag or measured value, comparison,
 * target, tolerance, effective weight, hard flag, start, end, height].
 * The first block of output
 * contains the scaled residual for each measurement. It is followed by the
 * signed feasibility rows in the same order as the full merit evaluator.
 * Empty output always means "retry with full evaluation", never feasible.
 */
export function requirement_probes(rows: Float64Array, items: Float64Array): Float64Array;

/**
 * A calibration interval with an invalid endpoint cannot bridge a missing
 * measurement. Null heights use NaN on the numeric wire, never zero.
 */
export function requirement_profile(calibration: Float64Array, samples: Float64Array, width: number, height: number, gap: number): Float64Array;

/**
 * The caller verifies the mapping and the nominal constraints first.
 * Returns [feasible, projected steps, evaluated points, ...solution].
 * Empty means retry in the general evaluator, including on any lost ray.
 * A stalled step or exhausted pass budget has a distinct negative result.
 */
export function requirement_restore(rows: Float64Array, media: Float64Array, fields: Float64Array, items: Float64Array, mapping: Uint32Array, trial: Float64Array, wavelength_um: number, bounds: Float64Array, scales: Float64Array, initial: Float64Array, pairs: Uint32Array, passes: number): Float64Array;

export function requirement_route(data: Float64Array, frequency: number, axis: number): Float64Array;

export function requirement_route_pair(opl_a: number, opl_b: number, a: number, b: number): Float64Array;

/**
 * One detector hit list, followed by (lp/mm, axis) pairs. The first eight
 * outputs are independent of spatial frequency and are computed once.
 */
export function requirement_route_series(data: Float64Array, queries: Float64Array): Float64Array;

export function requirement_seidel_sum(values: Float64Array): number;

export function requirement_spot(xy: Float64Array, x: number, y: number, scale: number): Float64Array;

export function requirement_statistics(data: Float64Array, mode: number): Float64Array;

/**
 * Same packing as requirement_restore. Returns an empty vector if the
 * independent stop solve is inapplicable or any signed limit fails.
 * guard_mm is a search margin for violated element edges after a retrace.
 */
export function requirement_stop_seed(rows: Float64Array, media: Float64Array, fields: Float64Array, items: Float64Array, mapping: Uint32Array, trial: Float64Array, wavelength_um: number, bounds: Float64Array, scales: Float64Array, guard_mm: number): Float64Array;

/**
 * Evaluate all measured operands of one optimizer point in a single call.
 * Layout per slot: current, comparison (0/1/2), target, tolerance, weight,
 * hard (0/1), condition group (0..N). Enumerate groups in encounter order.
 * Non-finite currents are failed trials. Invalid settings reject the request.
 * Output: squared cost, sum of worst linear contributions per condition,
 * N triples (amount, contribution, residual), then signed hard constraints.
 */
export function requirement_sweep(rows: Float64Array, penalty: number): Float64Array;

/**
 * Last two columns: editor row index and pooled RMS weight (-1 for a sum).
 * Keep the solver's residuals and signed constraints unchanged. Only slot 1
 * ranks candidates, in the same units and with the same groups as the editor.
 */
export function requirement_table_sweep(rows: Float64Array, penalty: number): Float64Array;

/**
 * Per line: weight, chief x/y, unit field direction x/y, followed by
 * (real, imaginary, diffraction limit) for every tangential then sagittal
 * frequency. Shift each OTF to the same origin before summing.
 */
export function requirement_transfer(data: Float64Array, freq: Float64Array): Float64Array;

/**
 * Rows use requirement_geometry's 16-element stride. Media are indexed
 * by row (including object and detector). Mapping is stop, focus flag,
 * then three possible columns per row: radius, gap, clear semidiameter.
 * One slot per input point. Non-finite slots are retried independently.
 */
export function requirement_trials(rows: Float64Array, media: Float64Array, fields: Float64Array, items: Float64Array, mapping: Uint32Array, points: Float64Array, wavelength_um: number): Float64Array;

export function requirement_weighted_mean(pairs: Float64Array): number;

/**
 * Options: coefficient number (0 = RSS, no piston/tilt), Noll flag,
 * MAD multiplier (zero disables), absolute floor in waves, minimum samples,
 * order safety factor and optional rotational symmetry. Outputs in λ, µm,
 * retained sample count and OSA coefficients in waves.
 */
export function requirement_zernike(grid: Float64Array, size: number, wl: number, options: Float64Array): Float64Array;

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

/**
 * Only for callers that need RMS and reference metadata. A Web worker
 * processes one field at a time without allocating or exporting map grids.
 */
export function run_opd_scalar_wasm_json(req_json: string): any;

export function scan_aperture_spokes_with_meta(spokes: Float64Array, stop: number, radius: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function sensitivity_rss(impacts: Float64Array): Float64Array;

export function solve_image_height_component_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, conjugate_mode: number, component_index: number, target_value: number, initial_guess: number, fixed_value: number, initial_step: number, max_step: number): Float64Array;

/**
 * A row per requested detector height in mm. Return [launch_y, dy/dz,
 * actual_height]. A missing, singular or clipped solution is NaN so the
 * general two-axis solver can retry this one field without a warm start.
 */
export function solve_image_height_fans_with_meta(heights: Float64Array, stop: number, launch_z: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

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

/**
 * X and Y centroid, centroid-referenced spot RMS and largest radius.
 */
export function spot_statistics(xy: Float64Array): Float64Array;

export function surface_normal_aspheric_rt10(pt: Float64Array, params: Float64Array, mode_odd: number): Float64Array;

export function surface_normal_aspheric_rt10_batch(points: Float64Array, count: number, params: Float64Array, mode_odd: number): Float64Array;

export function surface_normal_qcon_surface(pt: Float64Array, params: Float64Array, _mode_odd: number): Float64Array;

export function surface_normal_qcon_surface_batch(points: Float64Array, count: number, params: Float64Array, _mode_odd: number): Float64Array;

export function surface_v1_wasm_json(request_json: string): any;

/**
 * Mulberry32 + Box-Muller, matching the original ordered stream.
 * Each descriptor contains lower and upper widths, then 0 for uniform or
 * the normal distribution's sigma divisor. A batch starts at an explicit state.
 */
export function tolerance_deltas(spec: Float64Array, seed: number, count: number): Float64Array;

/**
 * Each launch is [x,y,z,dx,dy,dz] after stop aiming. Pupil triples are
 * [u,v,axis] with axis 0 for sagittal and 1 for meridional. Output per
 * field is [chief_x,chief_y,chief_z,M,S], relative to the detector vertex.
 * A non-finite result asks the caller to use the full-path calculation.
 */
export function trace_astigmatism_fans_with_meta(launches: Float64Array, pupil: Float64Array, radius: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

/**
 * Launch contains origin, direction, radius, stop centre and up to four
 * 3D axes. Use stop == row_count to sample directly in the entrance plane.
 * Otherwise re-aim at the stop for each longitudinal sample. The image is
 * always the last row. Optical metadata is the same as for hit batches.
 */
export function trace_fan_bounds_with_meta(launch: Float64Array, stop: number, iterations: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function trace_ghosts(json: string, progress?: Function | null): any;

export function trace_image_height_finite_candidate_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, object_x: number, object_y: number): Float64Array;

export function trace_image_height_infinite_candidate_exact_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_image_height_infinite_candidate_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_image_height_infinite_chief_ray_exact_with_rows(optical_system_rows: any, image_surface_index: number, wavelength_um: number, angle_x_deg: number, angle_y_deg: number): Float64Array;

export function trace_ray_batch_hit_point_cached(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, metadata_handle: number): Float64Array;

export function trace_ray_batch_hit_point_with_meta(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function trace_ray_batch_hit_point_with_rows_json(optical_rows_json: string, rays: Float64Array, ray_count: number, target_surface_index: number, wavelength_um: number, n_start: number): Float64Array;

/**
 * Return xyz at every row for each ray, keeping input order. Only paths
 * that reached the requested image are usable. A blocked ray's row is NaN.
 */
export function trace_ray_batch_paths_with_meta(rays: Float64Array, ray_count: number, target_surface_index: number, n_start: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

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

export function transverse_rms_fans_with_meta(heights: Float64Array, stop: number, launch_z: number, radius: number, ray_count: number, edge_steps: number, row_meta: Int32Array, row_params: Float64Array, row_origins: Float64Array, row_inv_rots: Float64Array, row_rots: Float64Array, row_count: number): Float64Array;

export function transverse_zero(pairs: Float64Array): number;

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

/**
 * Invert the measured displacement field at every detector pixel. Bounds are
 * grid (left,bottom,width,height), raster (left,top,width,height) in mm.
 */
export function warp_detector(width: number, height: number, rgba: Uint8Array, grid: number, dx: Float64Array, dy: Float64Array, bounds: Float64Array): Uint8Array;

export function wilson_interval(successes: number, samples: number): Float64Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_detectorconvolution_free: (a: number, b: number) => void;
    readonly __wbg_escapesearch_free: (a: number, b: number) => void;
    readonly __wbg_ghostaccumulator_free: (a: number, b: number) => void;
    readonly __wbg_optimizerloop_free: (a: number, b: number) => void;
    readonly __wbg_slsqp_free: (a: number, b: number) => void;
    readonly accumulate_fringe_modes: (a: number, b: number, c: number, d: number, e: any, f: number, g: number, h: any, i: number, j: number) => number;
    readonly advance_ray_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly analysis_moments: (a: number, b: number, c: number) => [number, number];
    readonly assemble_fd_jacobian: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly assemble_fd_jacobian_grouped: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly backtracking_line_search_armijo: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: any) => number;
    readonly batch_mat3_mul_vec3: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly bfgs_update: (a: number, b: number, c: any, d: number, e: number, f: number, g: number, h: number) => number;
    readonly build_normal_equations: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly calculate_surface_origins: (a: number, b: number) => [number, number, number];
    readonly candidate_generation_json: (a: number, b: number) => [number, number, number];
    readonly cholesky_factorization: (a: number, b: number, c: number) => [number, number];
    readonly chromatic_offsets: (a: number, b: number, c: number, d: number) => [number, number];
    readonly clear_trace_system_metadata_cache: () => void;
    readonly compute_lca_series_from_image_heights: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly compute_native_opd_grid_rms_waves_wasm_json: (a: number, b: number) => [number, number, number];
    readonly detector_difference: (a: number, b: number, c: number, d: number, e: number, f: number, g: any, h: number) => number;
    readonly detectorconvolution_finish: (a: number) => [number, number];
    readonly detectorconvolution_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly detectorconvolution_tile: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly distortion_affine: (a: number, b: number) => [number, number];
    readonly distortion_series: (a: number, b: number, c: number, d: number) => [number, number];
    readonly escapesearch_complete: (a: number, b: number, c: number, d: number) => number;
    readonly escapesearch_departure: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly escapesearch_new: (a: number, b: number, c: number) => number;
    readonly escapesearch_next_budget: (a: number, b: number) => number;
    readonly escapesearch_penalty: (a: number, b: number, c: number) => number;
    readonly escapesearch_remember: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly escapesearch_terms: (a: number, b: number, c: number, d: number) => [number, number];
    readonly fan_best_focus: (a: number, b: number, c: number, d: number) => number;
    readonly fft_2d_forward: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly fft_2d_inverse: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly generate_annular_offsets_flat: (a: number, b: number, c: number) => [number, number];
    readonly generate_centered_grid_offsets_flat: (a: number, b: number) => [number, number];
    readonly generate_fd_perturbation_points: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly generate_parallel_start_points_flat: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly ghostaccumulator_advance: (a: number, b: number) => [number, number];
    readonly ghostaccumulator_advance_to: (a: number, b: number, c: number) => [number, number];
    readonly ghostaccumulator_new: (a: number, b: number) => [number, number, number];
    readonly ghostaccumulator_partitioned: (a: number) => number;
    readonly ghostaccumulator_snapshot: (a: number) => [number, number, number];
    readonly integrate_plane_waves: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: any) => number;
    readonly intensity_rgba: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: any) => [number, number];
    readonly intersect_aspheric_rt10: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly intersect_aspheric_rt10_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly intersect_qcon_surface: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly intersect_qcon_surface_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly longitudinal_fan: (a: number, b: number, c: number, d: number) => [number, number];
    readonly matrix_vector_multiply: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly mix_spectral_rgba: (a: number, b: number, c: number, d: number) => [number, number];
    readonly normal_eq_matvec: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly opd_fan_sections: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly optimize_one_iter_from_buffers: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => number;
    readonly optimize_system_in_wasm: (a: number, b: number) => [number, number, number, number];
    readonly optimizer_spots: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly optimizer_spots_with_jacobian: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number) => [number, number];
    readonly optimizerloop_accept: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => number;
    readonly optimizerloop_al_due: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly optimizerloop_al_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly optimizerloop_augmented: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly optimizerloop_better: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_bounded_al: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly optimizerloop_bounded_step: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_box_qp: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number) => [number, number];
    readonly optimizerloop_broyden: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly optimizerloop_cd_candidates: (a: number, b: number, c: number, d: number) => [number, number];
    readonly optimizerloop_cd_done: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly optimizerloop_cd_shrink: (a: number, b: number, c: number) => number;
    readonly optimizerloop_damping: (a: number, b: number, c: number, d: number) => number;
    readonly optimizerloop_difference_columns: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly optimizerloop_glass_scores: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly optimizerloop_global_start_choice: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly optimizerloop_global_start_pool: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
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
    readonly optimizerloop_project_limits: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => [number, number];
    readonly optimizerloop_recovery_probe: (a: number, b: number, c: number, d: number) => [number, number];
    readonly optimizerloop_relinearize: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly optimizerloop_sqp_recovery: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly optimizerloop_start_search: (a: number, b: number, c: number) => void;
    readonly optimizerloop_trial: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly project_scan_band: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: any, n: number, o: number, p: any) => number;
    readonly psf_detector_hits: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly qr_factorization: (a: number, b: number, c: number, d: number) => [number, number];
    readonly rebin_psf: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly reflect_ray_batch: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly refract_ray_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly register_trace_system_metadata: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly register_trace_system_metadata_with_rows_json: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly relative_illumination: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly requirement_arithmetic: (a: number, b: number, c: number) => number;
    readonly requirement_basis: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_cardinal: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly requirement_chief_angle: (a: number, b: number, c: number) => number;
    readonly requirement_conditions: (a: number, b: number, c: number) => [number, number];
    readonly requirement_connected_length: (a: number, b: number) => number;
    readonly requirement_curve: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_distortion_shift: (a: number, b: number) => [number, number];
    readonly requirement_edge_shapes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly requirement_endpoints: (a: number, b: number, c: number) => [number, number];
    readonly requirement_fringe: (a: number, b: number, c: number) => number;
    readonly requirement_geometry: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly requirement_hfov: (a: number, b: number) => number;
    readonly requirement_limits: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly requirement_mtf: (a: number, b: number, c: number) => number;
    readonly requirement_paraxial: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly requirement_probes: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_profile: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly requirement_restore: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number) => [number, number];
    readonly requirement_route: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_route_pair: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_route_series: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_seidel_sum: (a: number, b: number) => number;
    readonly requirement_spot: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly requirement_statistics: (a: number, b: number, c: number) => [number, number];
    readonly requirement_stop_seed: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly requirement_sweep: (a: number, b: number, c: number) => [number, number];
    readonly requirement_table_sweep: (a: number, b: number, c: number) => [number, number];
    readonly requirement_transfer: (a: number, b: number, c: number, d: number) => [number, number];
    readonly requirement_trials: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => [number, number];
    readonly requirement_weighted_mean: (a: number, b: number) => number;
    readonly requirement_zernike: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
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
    readonly run_opd_scalar_wasm_json: (a: number, b: number) => [number, number, number];
    readonly scan_aperture_spokes_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly sensitivity_rss: (a: number, b: number) => [number, number];
    readonly slsqp_advance: (a: number, b: number, c: number) => [number, number];
    readonly slsqp_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly slsqp_refine: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly solve_image_height_component_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly solve_image_height_fans_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly solve_image_height_pair_exact_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly solve_image_height_pair_with_rows: (a: any, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly solve_linear_system: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly solve_qp_subproblem_kkt_equality: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly solve_qp_subproblem_unconstrained: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly solve_ray_origins_to_stop_points_with_meta_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number) => [number, number];
    readonly solve_spd_linear_system: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly spot_statistics: (a: number, b: number) => [number, number];
    readonly surface_normal_aspheric_rt10: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly surface_normal_aspheric_rt10_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly surface_normal_qcon_surface: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly surface_normal_qcon_surface_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly surface_v1_wasm_json: (a: number, b: number) => [number, number, number];
    readonly tolerance_deltas: (a: number, b: number, c: number, d: number) => [number, number];
    readonly trace_astigmatism_fans_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly trace_fan_bounds_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly trace_ghosts: (a: number, b: number, c: number) => [number, number, number];
    readonly trace_image_height_finite_candidate_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_candidate_exact_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_candidate_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_image_height_infinite_chief_ray_exact_with_rows: (a: any, b: number, c: number, d: number, e: number) => [number, number];
    readonly trace_ray_batch_hit_point_cached: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly trace_ray_batch_hit_point_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly trace_ray_batch_hit_point_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly trace_ray_batch_paths_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly trace_ray_batch_spot_metrics_cached: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly trace_ray_batch_spot_metrics_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly trace_ray_batch_with_system_json: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly trace_sequential_group_path_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly trace_sequential_group_with_rows_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly trace_single_ray_hit_point_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly trace_spot_metric_jobs_cached: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number) => [number, number];
    readonly transform_point_to_global_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly transform_ray_to_local_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly transverse_rms_fans_with_meta: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number) => [number, number];
    readonly transverse_zero: (a: number, b: number) => number;
    readonly update_trust_region_radius: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly vector_add_scaled: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly vector_dot: (a: number, b: number, c: number, d: number) => number;
    readonly vector_norm: (a: number, b: number) => number;
    readonly warp_detector: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly wilson_interval: (a: number, b: number) => [number, number];
    readonly free: (a: number, b: number) => void;
    readonly malloc: (a: number) => number;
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
