/* @ts-self-types="./surface_origins.d.ts" */

export class DetectorConvolution {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DetectorConvolutionFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_detectorconvolution_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    finish() {
        const ret = wasm.detectorconvolution_finish(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {Uint8Array} rgba
     */
    constructor(width, height, rgba) {
        const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.detectorconvolution_new(width, height, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0] >>> 0;
        DetectorConvolutionFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Kernels: tag 0 + (dx,dy,weight) or tag 1/2 + (start,end,weight).
     * Empty G and B share the R kernel. One call per tile, not per pixel.
     * @param {number} x0
     * @param {number} y0
     * @param {number} x1
     * @param {number} y1
     * @param {Float64Array} red
     * @param {Float64Array} green
     * @param {Float64Array} blue
     */
    tile(x0, y0, x1, y1, red, green, blue) {
        const ptr0 = passArrayF64ToWasm0(red, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(green, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(blue, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.detectorconvolution_tile(this.__wbg_ptr, x0, y0, x1, y1, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
}
if (Symbol.dispose) DetectorConvolution.prototype[Symbol.dispose] = DetectorConvolution.prototype.free;

export class EscapeSearch {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EscapeSearchFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_escapesearch_free(ptr, 0);
    }
    /**
     * @param {number} used
     * @param {number} score
     * @param {boolean} aborted
     * @returns {boolean}
     */
    complete(used, score, aborted) {
        const ret = wasm.escapesearch_complete(this.__wbg_ptr, used, score, aborted);
        return ret !== 0;
    }
    /**
     * The gradient vanishes at the centre of a Gaussian. Probe opposite
     * sides in normalized coordinates, changing direction on each restart.
     * The host still has to restore nonlinear limits and trace the rays.
     * @param {Float64Array} x
     * @param {Float64Array} bounds
     * @param {number} trial
     * @returns {Float64Array}
     */
    departure(x, bounds, trial) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.escapesearch_departure(this.__wbg_ptr, ptr0, len0, ptr1, len1, trial);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
    /**
     * @param {number} loops
     * @param {number} inner
     * @param {number} total
     */
    constructor(loops, inner, total) {
        const ret = wasm.escapesearch_new(loops, inner, total);
        this.__wbg_ptr = ret >>> 0;
        EscapeSearchFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {boolean} stopped
     * @returns {number}
     */
    next_budget(stopped) {
        const ret = wasm.escapesearch_next_budget(this.__wbg_ptr, stopped);
        return ret >>> 0;
    }
    /**
     * @param {Float64Array} x
     * @returns {number}
     */
    penalty(x) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.escapesearch_penalty(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * @param {Float64Array} center
     * @param {Float64Array} scales
     * @param {number} width
     * @param {number} score
     * @param {number} factor
     * @param {number} floor
     * @returns {boolean}
     */
    remember(center, scales, width, score, factor, floor) {
        const ptr0 = passArrayF64ToWasm0(center, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.escapesearch_remember(this.__wbg_ptr, ptr0, len0, ptr1, len1, width, score, factor, floor);
        return ret !== 0;
    }
    /**
     * Each minimum contributes its own least-squares residual. Appending
     * sqrt(sum(penalties)) instead gives a different Gauss-Newton matrix.
     * Layout: total penalty, then one residual (or one gradient row) per well.
     * @param {Float64Array} x
     * @param {boolean} gradient
     * @returns {Float64Array}
     */
    terms(x, gradient) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.escapesearch_terms(this.__wbg_ptr, ptr0, len0, gradient);
        var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v2;
    }
}
if (Symbol.dispose) EscapeSearch.prototype[Symbol.dispose] = EscapeSearch.prototype.free;

export class GhostAccumulator {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GhostAccumulatorFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_ghostaccumulator_free(ptr, 0);
    }
    /**
     * @param {Function | null} [progress]
     */
    advance(progress) {
        const ret = wasm.ghostaccumulator_advance(this.__wbg_ptr, isLikeNone(progress) ? 0 : addToExternrefTable0(progress));
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {number} target
     * @param {Function | null} [progress]
     */
    advance_to(target, progress) {
        const ret = wasm.ghostaccumulator_advance_to(this.__wbg_ptr, target, isLikeNone(progress) ? 0 : addToExternrefTable0(progress));
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {string} json
     */
    constructor(json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.ghostaccumulator_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0] >>> 0;
        GhostAccumulatorFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {boolean}
     */
    partitioned() {
        const ret = wasm.ghostaccumulator_partitioned(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {any}
     */
    snapshot() {
        const ret = wasm.ghostaccumulator_snapshot(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
}
if (Symbol.dispose) GhostAccumulator.prototype[Symbol.dispose] = GhostAccumulator.prototype.free;

export class OptimizerLoop {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OptimizerLoopFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_optimizerloop_free(ptr, 0);
    }
    /**
     * @param {number} cost0
     * @param {number} score0
     * @param {number} v0
     * @param {number} cost
     * @param {number} score
     * @param {number} v
     * @param {boolean} constrained
     * @param {boolean} feasible
     * @param {boolean} hard
     * @param {boolean} limits_ok
     * @param {boolean} allow_nonmonotone
     * @param {number} ceiling
     * @returns {boolean}
     */
    static accept(cost0, score0, v0, cost, score, v, constrained, feasible, hard, limits_ok, allow_nonmonotone, ceiling) {
        const ret = wasm.optimizerloop_accept(cost0, score0, v0, cost, score, v, constrained, feasible, hard, limits_ok, allow_nonmonotone, ceiling);
        return ret !== 0;
    }
    /**
     * @param {boolean} slow
     * @param {boolean} severe
     * @param {number} interval
     * @param {number} rejects
     * @returns {boolean}
     */
    al_due(slow, severe, interval, rejects) {
        const ret = wasm.optimizerloop_al_due(this.__wbg_ptr, slow, severe, interval, rejects);
        return ret !== 0;
    }
    /**
     * @param {Float64Array} c
     * @param {Float64Array} lambda
     * @param {number} mu
     * @param {number} violation
     * @param {number} stagnation
     * @returns {Float64Array}
     */
    static al_update(c, lambda, mu, violation, stagnation) {
        const ptr0 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(lambda, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_al_update(ptr0, len0, ptr1, len1, mu, violation, stagnation);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
    /**
     * @param {Float64Array} c
     * @param {Float64Array} lambda
     * @param {number} mu
     * @param {number} violation
     * @returns {Float64Array}
     */
    static augmented(c, lambda, mu, violation) {
        const ptr0 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(lambda, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_augmented(ptr0, len0, ptr1, len1, mu, violation);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
    /**
     * @param {number} score
     * @param {number} v
     * @param {number} candidate
     * @param {number} violation
     * @returns {boolean}
     */
    static better(score, v, candidate, violation) {
        const ret = wasm.optimizerloop_better(score, v, candidate, violation);
        return ret !== 0;
    }
    /**
     * Solve a damped Gauss-Newton model with multiplier updates and box
     * constraints. The optical host verifies the nonlinear point separately.
     * @param {Float64Array} x
     * @param {Float64Array} bounds
     * @param {Float64Array} h
     * @param {Float64Array} g
     * @param {number} damping
     * @param {Float64Array} j
     * @param {Float64Array} c
     * @param {Uint32Array} pairs
     * @returns {Float64Array}
     */
    static bounded_al(x, bounds, h, g, damping, j, c, pairs) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(j, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(pairs, wasm.__wbindgen_malloc);
        const len6 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_bounded_al(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, damping, ptr4, len4, ptr5, len5, ptr6, len6);
        var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v8;
    }
    /**
     * @param {number} x
     * @param {number} h
     * @param {number} low
     * @param {number} high
     * @returns {number}
     */
    static bounded_step(x, h, low, high) {
        const ret = wasm.optimizerloop_bounded_step(x, h, low, high);
        return ret;
    }
    /**
     * @param {Float64Array} x
     * @param {Float64Array} lo
     * @param {Float64Array} hi
     * @param {Float64Array} h
     * @param {Float64Array} g
     * @param {Float64Array} rows
     * @param {Float64Array} values
     * @param {Float64Array} limits
     * @param {Float64Array} offsets
     * @param {number} damping
     * @returns {Float64Array}
     */
    static box_qp(x, lo, hi, h, g, rows, values, limits, offsets, damping) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(lo, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(hi, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(limits, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_box_qp(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, damping);
        var v10 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v10;
    }
    /**
     * @param {Float64Array} j
     * @param {Float64Array} dx
     * @param {Float64Array} dr
     * @returns {Float64Array}
     */
    static broyden(j, dx, dr) {
        const ptr0 = passArrayF64ToWasm0(j, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(dx, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(dr, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_broyden(ptr0, len0, ptr1, len1, ptr2, len2);
        var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v4;
    }
    /**
     * @param {number} x
     * @param {number} previous
     * @param {number} fraction
     * @param {number} minimum
     * @returns {Float64Array}
     */
    static cd_candidates(x, previous, fraction, minimum) {
        const ret = wasm.optimizerloop_cd_candidates(x, previous, fraction, minimum);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @param {Float64Array} steps
     * @param {number} minimum
     * @param {number} stall
     * @param {number} limit
     * @returns {boolean}
     */
    static cd_done(steps, minimum, stall, limit) {
        const ptr0 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_cd_done(ptr0, len0, minimum, stall, limit);
        return ret !== 0;
    }
    /**
     * @param {number} step
     * @param {number} decay
     * @param {number} minimum
     * @returns {number}
     */
    static cd_shrink(step, decay, minimum) {
        const ret = wasm.optimizerloop_cd_shrink(step, decay, minimum);
        return ret;
    }
    /**
     * @param {number} current
     * @param {number} scale
     * @param {boolean} accepted
     * @param {number} rho
     * @returns {number}
     */
    static damping(current, scale, accepted, rho) {
        const ret = wasm.optimizerloop_damping(current, scale, accepted, rho);
        return ret;
    }
    /**
     * @param {Float64Array} base
     * @param {Float64Array} probe
     * @param {number} step
     * @param {Uint32Array} support
     * @returns {Float64Array}
     */
    static difference_columns(base, probe, step, support) {
        const ptr0 = passArrayF64ToWasm0(base, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(probe, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(support, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_difference_columns(ptr0, len0, ptr1, len1, step, ptr2, len2);
        var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v4;
    }
    /**
     * @param {Float64Array} packed
     * @param {Float64Array} candidates
     * @param {number} i
     * @param {number} stop
     * @returns {Float64Array}
     */
    static glass_scores(packed, candidates, i, stop) {
        const ptr0 = passArrayF64ToWasm0(packed, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(candidates, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_glass_scores(ptr0, len0, ptr1, len1, i, stop);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
    /**
     * Rank *projected*, optically traced starts. Ignore solutions already
     * visited. Within 2% of the best measured score, prefer a start farther
     * from previous solutions. This preference never changes winner scoring.
     * @param {Float64Array} scales
     * @param {Float64Array} history
     * @param {Float64Array} points
     * @param {Float64Array} scores
     * @returns {Float64Array}
     */
    static global_start_choice(scales, history, points, scores) {
        const ptr0 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(history, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(scores, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_global_start_choice(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v5;
    }
    /**
     * control = [one-based restart number, sequence seed]. The first
     * proposal explores the box where both limits are given. Half-bounded
     * and unbounded axes always use the selected span. Subsequent starts
     * alternate the incumbent and the original, with narrower windows to
     * keep points available on very small feasible islands.
     * @param {Float64Array} origin
     * @param {Float64Array} best
     * @param {Float64Array} scales
     * @param {Float64Array} bounds
     * @param {number} span
     * @param {Uint32Array} control
     * @returns {Float64Array}
     */
    static global_start_pool(origin, best, scales, bounds, span, control) {
        const ptr0 = passArrayF64ToWasm0(origin, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(best, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(control, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_global_start_pool(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, span, ptr4, len4);
        var v6 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v6;
    }
    /**
     * @param {boolean} reusable
     * @param {boolean} secant
     * @param {boolean} forced
     * @param {number} periodic
     * @param {number} full_period
     * @param {boolean} reuse_due
     * @param {number} rejects
     * @param {number} reject_period
     * @returns {number}
     */
    jacobian_mode(reusable, secant, forced, periodic, full_period, reuse_due, rejects, reject_period) {
        const ret = wasm.optimizerloop_jacobian_mode(this.__wbg_ptr, reusable, secant, forced, periodic, full_period, reuse_due, rejects, reject_period);
        return ret >>> 0;
    }
    /**
     * @param {number} cost
     * @param {number} trial
     * @returns {boolean}
     */
    static lm_accept(cost, trial) {
        const ret = wasm.optimizerloop_lm_accept(cost, trial);
        return ret !== 0;
    }
    /**
     * @param {number} lambda
     * @param {number} rho
     * @param {number} up
     * @param {number} down
     * @returns {number}
     */
    static lm_damping(lambda, rho, up, down) {
        const ret = wasm.optimizerloop_lm_damping(lambda, rho, up, down);
        return ret;
    }
    /**
     * @param {Float64Array} h
     * @param {Float64Array} rhs
     * @param {number} lambda
     * @param {Float64Array} scales
     * @param {number} radius
     * @returns {Float64Array}
     */
    static lm_step(h, rhs, lambda, scales, radius) {
        const ptr0 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(rhs, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_lm_step(ptr0, len0, ptr1, len1, lambda, ptr2, len2, radius);
        var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v4;
    }
    /**
     * @param {Float64Array} r
     * @param {Float64Array} c
     * @param {number} penalty
     * @returns {number}
     */
    static merit(r, c, penalty) {
        const ptr0 = passArrayF64ToWasm0(r, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_merit(ptr0, len0, ptr1, len1, penalty);
        return ret;
    }
    /**
     * @param {number} limit
     */
    constructor(limit) {
        const ret = wasm.optimizerloop_new(limit);
        this.__wbg_ptr = ret >>> 0;
        OptimizerLoopFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {boolean} accepted
     * @param {boolean} allow_ahead
     * @returns {number}
     */
    next_alpha(accepted, allow_ahead) {
        const ret = wasm.optimizerloop_next_alpha(this.__wbg_ptr, accepted, allow_ahead);
        return ret;
    }
    /**
     * @param {boolean} stopped
     * @param {number} elapsed
     * @param {number} deadline
     * @returns {number}
     */
    next_iteration(stopped, elapsed, deadline) {
        const ret = wasm.optimizerloop_next_iteration(this.__wbg_ptr, stopped, elapsed, deadline);
        return ret;
    }
    /**
     * @param {Float64Array} h
     * @param {Float64Array} g
     * @param {Float64Array} step
     * @returns {number}
     */
    static predict(h, g, step) {
        const ptr0 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(step, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_predict(ptr0, len0, ptr1, len1, ptr2, len2);
        return ret;
    }
    /**
     * @param {boolean} feasible
     * @param {number} violation
     * @param {number} score
     * @param {boolean} old_feasible
     * @param {number} old_violation
     * @param {number} old_score
     * @returns {boolean}
     */
    static prefer(feasible, violation, score, old_feasible, old_violation, old_score) {
        const ret = wasm.optimizerloop_prefer(feasible, violation, score, old_feasible, old_violation, old_score);
        return ret !== 0;
    }
    /**
     * Project onto linearized half-spaces in the scaled coordinates.
     * A signed pair for an equality contributes one hyperplane.
     * @param {Float64Array} x
     * @param {Float64Array} bounds
     * @param {Float64Array} scales
     * @param {Float64Array} j
     * @param {Float64Array} c
     * @param {Float64Array} inward
     * @param {Uint32Array} pairs
     * @returns {Float64Array}
     */
    static project_limits(x, bounds, scales, j, c, inward, pairs) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(j, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(inward, wasm.__wbindgen_malloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(pairs, wasm.__wbindgen_malloc);
        const len6 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_project_limits(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
        var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v8;
    }
    /**
     * @param {number} best
     * @param {number} plus
     * @param {number} minus
     * @param {number} h
     * @returns {Float64Array}
     */
    static recovery_probe(best, plus, minus, h) {
        const ret = wasm.optimizerloop_recovery_probe(best, plus, minus, h);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @param {Float64Array} base
     * @param {Float64Array} jac
     * @param {Float64Array} step
     * @param {Float64Array} actual
     * @returns {boolean}
     */
    static relinearize(base, jac, step, actual) {
        const ptr0 = passArrayF64ToWasm0(base, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(jac, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(step, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(actual, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_relinearize(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        return ret !== 0;
    }
    /**
     * When the KKT direction fails the optical filter, use an augmented
     * Lagrangian solve on the same local model. Change the relative
     * regularization by one decade before requesting more optical probes.
     * @param {Float64Array} x
     * @param {Float64Array} bounds
     * @param {Float64Array} h
     * @param {Float64Array} g
     * @param {number} damping
     * @param {Float64Array} j
     * @param {Float64Array} c
     * @param {Uint32Array} pairs
     * @param {Float64Array} scales
     * @param {number} radius
     * @returns {Float64Array}
     */
    static sqp_recovery(x, bounds, h, g, damping, j, c, pairs, scales, radius) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(j, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(pairs, wasm.__wbindgen_malloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_sqp_recovery(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, damping, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, radius);
        var v9 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v9;
    }
    /**
     * @param {number} backtracks
     * @param {boolean} ahead
     */
    start_search(backtracks, ahead) {
        wasm.optimizerloop_start_search(this.__wbg_ptr, backtracks, ahead);
    }
    /**
     * @param {Float64Array} x
     * @param {Float64Array} dx
     * @param {number} factor
     * @returns {Float64Array}
     */
    static trial(x, dx, factor) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(dx, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.optimizerloop_trial(ptr0, len0, ptr1, len1, factor);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
}
if (Symbol.dispose) OptimizerLoop.prototype[Symbol.dispose] = OptimizerLoop.prototype.free;

/**
 * Reverse communication protocol shared by Web and native Desktop.
 * Feed [objective, equalities..., inequalities...] at the initial point,
 * then at each requested point. Modes −1 and 1 request a derivative sample
 * and a line search sample respectively. Empty input rejects an invalid
 * trial. Mode −2 publishes an accepted point, acknowledged by empty input.
 * Zero means convergence, other positive terminal modes are diagnostics.
 */
export class Slsqp {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SlsqpFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_slsqp_free(ptr, 0);
    }
    /**
     * @param {Float64Array} values
     * @returns {Float64Array}
     */
    advance(values) {
        const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.slsqp_advance(this.__wbg_ptr, ptr0, len0);
        var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v2;
    }
    /**
     * @param {Float64Array} x
     * @param {Float64Array} bounds
     * @param {Float64Array} scale
     * @param {number} eq
     * @param {number} limit
     * @param {number} accuracy
     */
    constructor(x, bounds, scale, eq, limit, accuracy) {
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(scale, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.slsqp_new(ptr0, len0, ptr1, len1, ptr2, len2, eq, limit, accuracy);
        this.__wbg_ptr = ret >>> 0;
        SlsqpFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * co-opt post-check. A converged point may be a few ulps outside
     * an editor interval. At the iteration limit a nonlinear equality
     * can also retain a small residual. Propose a local minimum-norm
     * correction using the last Jacobian. Keep the termination code and
     * require another unmodified optical evaluation before committing.
     * @param {Float64Array} point
     * @param {Float64Array} values
     * @returns {Float64Array}
     */
    refine(point, values) {
        const ptr0 = passArrayF64ToWasm0(point, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.slsqp_refine(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
}
if (Symbol.dispose) Slsqp.prototype[Symbol.dispose] = Slsqp.prototype.free;

/**
 * Each group of columns is one wavelength/coherence mode, packed as
 * DC, signed fringe amplitude with pixel visibility, initial phase and step.
 * Integrate one column across all wavelengths in contiguous scratch memory.
 * Read/write the strided detector image only once per spectral block.
 * @param {Float64Array} columns
 * @param {Float64Array} power
 * @param {Float64Array} electrons
 * @param {Float64Array} conversion
 * @returns {boolean}
 */
export function accumulate_fringe_modes(columns, power, electrons, conversion) {
    const ptr0 = passArrayF64ToWasm0(columns, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    var ptr1 = passArrayF64ToWasm0(power, wasm.__wbindgen_malloc);
    var len1 = WASM_VECTOR_LEN;
    var ptr2 = passArrayF64ToWasm0(electrons, wasm.__wbindgen_malloc);
    var len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(conversion, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.accumulate_fringe_modes(ptr0, len0, ptr1, len1, power, ptr2, len2, electrons, ptr3, len3);
    return ret !== 0;
}

/**
 * @param {Float64Array} pos
 * @param {Float64Array} dirs
 * @param {number} thickness
 * @param {number} count
 * @returns {Float64Array}
 */
export function advance_ray_batch(pos, dirs, thickness, count) {
    const ptr0 = passArrayF64ToWasm0(pos, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(dirs, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.advance_ray_batch(ptr0, len0, ptr1, len1, thickness, count);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} values
 * @param {boolean} sample
 * @returns {Float64Array}
 */
export function analysis_moments(values, sample) {
    const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.analysis_moments(ptr0, len0, sample);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} r0
 * @param {Float64Array} r_batches
 * @param {number} m
 * @param {number} n
 * @param {Float64Array} steps
 * @returns {Float64Array}
 */
export function assemble_fd_jacobian(r0, r_batches, m, n, steps) {
    const ptr0 = passArrayF64ToWasm0(r0, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(r_batches, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.assemble_fd_jacobian(ptr0, len0, ptr1, len1, m, n, ptr2, len2);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {Float64Array} r0
 * @param {Float64Array} r_batches
 * @param {number} m
 * @param {number} n
 * @param {Uint32Array} col_indices
 * @param {Float64Array} steps
 * @returns {Float64Array}
 */
export function assemble_fd_jacobian_grouped(r0, r_batches, m, n, col_indices, steps) {
    const ptr0 = passArrayF64ToWasm0(r0, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(r_batches, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray32ToWasm0(col_indices, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.assemble_fd_jacobian_grouped(ptr0, len0, ptr1, len1, m, n, ptr2, len2, ptr3, len3);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * Phase 3: Armijo backtracking line search with JS merit callback
 *
 * Finds alpha in {alpha_init, alpha_init*rho, ...} satisfying:
 *   f(x + alpha * p) <= f0 + c1 * alpha * (grad0^T p)
 *
 * Returns accepted alpha, or 0.0 on failure.
 * @param {Float64Array} x
 * @param {Float64Array} p
 * @param {number} f0
 * @param {Float64Array} grad0
 * @param {number} alpha_init
 * @param {number} rho
 * @param {number} c1
 * @param {number} max_iter
 * @param {Function} merit_eval_callback
 * @returns {number}
 */
export function backtracking_line_search_armijo(x, p, f0, grad0, alpha_init, rho, c1, max_iter, merit_eval_callback) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(p, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(grad0, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.backtracking_line_search_armijo(ptr0, len0, ptr1, len1, f0, ptr2, len2, alpha_init, rho, c1, max_iter, merit_eval_callback);
    return ret;
}

/**
 * @param {Float64Array} mat
 * @param {Float64Array} vecs
 * @param {number} count
 * @returns {Float64Array}
 */
export function batch_mat3_mul_vec3(mat, vecs, count) {
    const ptr0 = passArrayF64ToWasm0(mat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(vecs, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.batch_mat3_mul_vec3(ptr0, len0, ptr1, len1, count);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * BFGS Hessian approximation update
 * Updates H in-place using: H_new = H + (y*y^T)/(y^T*s) - (H*s*(H*s)^T)/(s^T*H*s)
 * where s = step, y = gradient_difference
 * H is stored in row-major flat format
 * @param {Float64Array} h_flat
 * @param {Float64Array} s
 * @param {Float64Array} y
 * @param {number} n
 * @returns {boolean}
 */
export function bfgs_update(h_flat, s, y, n) {
    var ptr0 = passArrayF64ToWasm0(h_flat, wasm.__wbindgen_malloc);
    var len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(s, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.bfgs_update(ptr0, len0, h_flat, ptr1, len1, ptr2, len2, n);
    return ret !== 0;
}

/**
 * @param {Float64Array} j_flat
 * @param {number} m
 * @param {number} n
 * @param {Float64Array} r
 * @returns {Float64Array}
 */
export function build_normal_equations(j_flat, m, n, r) {
    const ptr0 = passArrayF64ToWasm0(j_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(r, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.build_normal_equations(ptr0, len0, m, n, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {any[]} optical_system_rows
 * @returns {any}
 */
export function calculate_surface_origins(optical_system_rows) {
    const ptr0 = passArrayJsValueToWasm0(optical_system_rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.calculate_surface_origins(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} request
 * @returns {any}
 */
export function candidate_generation_json(request) {
    const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.candidate_generation_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Cholesky factorization: A = L * L^T
 * Returns lower triangular matrix L in row-major flat format
 * Returns empty vector on failure (not positive definite)
 * @param {Float64Array} a_flat
 * @param {number} n
 * @returns {Float64Array}
 */
export function cholesky_factorization(a_flat, n) {
    const ptr0 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.cholesky_factorization(ptr0, len0, n);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Lateral colour relative to the primary wavelength, without filling gaps.
 * @param {Float64Array} heights
 * @param {Float64Array} reference
 * @returns {Float64Array}
 */
export function chromatic_offsets(heights, reference) {
    const ptr0 = passArrayF64ToWasm0(heights, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(reference, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.chromatic_offsets(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

export function clear_trace_system_metadata_cache() {
    wasm.clear_trace_system_metadata_cache();
}

/**
 * @param {Float64Array} field_values
 * @param {Float64Array} wavelengths
 * @param {number} reference_wavelength
 * @param {Float64Array} image_heights_flat
 * @returns {any}
 */
export function compute_lca_series_from_image_heights(field_values, wavelengths, reference_wavelength, image_heights_flat) {
    const ptr0 = passArrayF64ToWasm0(field_values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(wavelengths, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(image_heights_flat, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.compute_lca_series_from_image_heights(ptr0, len0, ptr1, len1, reference_wavelength, ptr2, len2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function compute_native_opd_grid_rms_waves_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.compute_native_opd_grid_rms_waves_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Absolute channel differences and their percentage of the full RGB range.
 * @param {Uint8Array} original
 * @param {Uint8Array} simulated
 * @param {Uint8Array} output
 * @param {number} gain
 * @returns {number}
 */
export function detector_difference(original, simulated, output, gain) {
    const ptr0 = passArray8ToWasm0(original, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(simulated, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    var ptr2 = passArray8ToWasm0(output, wasm.__wbindgen_malloc);
    var len2 = WASM_VECTOR_LEN;
    const ret = wasm.detector_difference(ptr0, len0, ptr1, len1, ptr2, len2, output, gain);
    return ret;
}

/**
 * Weighted local least-squares affine detector reference. Eliminate both
 * right hand sides with the same row operations and partial pivoting.
 * @param {Float64Array} samples
 * @returns {Float64Array}
 */
export function distortion_affine(samples) {
    const ptr0 = passArrayF64ToWasm0(samples, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.distortion_affine(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Intercept from the closest chief ray, scale from the next five field heights.
 * Then return [reference height, distortion ratio] per field.
 * @param {Float64Array} ideal
 * @param {Float64Array} real
 * @returns {Float64Array}
 */
export function distortion_series(ideal, real) {
    const ptr0 = passArrayF64ToWasm0(ideal, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(real, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.distortion_series(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * The first hit is the chief ray. The minimum of the squared RMS is
 * also the minimum of the RMS. A flat fan has no unique finite focus.
 * @param {Float64Array} hits
 * @param {number} reference
 * @param {boolean} meridional
 * @returns {number}
 */
export function fan_best_focus(hits, reference, meridional) {
    const ptr0 = passArrayF64ToWasm0(hits, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.fan_best_focus(ptr0, len0, reference, meridional);
    return ret;
}

/**
 *
 * * High-performance 2D FFT for PSF calculation
 * * Input: real[rows*cols], imag[rows*cols] (WASM memory pointers)
 * * Output: real_out[rows*cols], imag_out[rows*cols]
 * * Returns: metadata JSON with timing info
 *
 * @param {number} real_ptr
 * @param {number} imag_ptr
 * @param {number} rows
 * @param {number} cols
 * @param {number} real_out_ptr
 * @param {number} imag_out_ptr
 * @returns {any}
 */
export function fft_2d_forward(real_ptr, imag_ptr, rows, cols, real_out_ptr, imag_out_ptr) {
    const ret = wasm.fft_2d_forward(real_ptr, imag_ptr, rows, cols, real_out_ptr, imag_out_ptr);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 *
 * * 2D Inverse FFT (IFFT)
 *
 * @param {number} real_ptr
 * @param {number} imag_ptr
 * @param {number} rows
 * @param {number} cols
 * @param {number} real_out_ptr
 * @param {number} imag_out_ptr
 * @returns {any}
 */
export function fft_2d_inverse(real_ptr, imag_ptr, rows, cols, real_out_ptr, imag_out_ptr) {
    const ret = wasm.fft_2d_inverse(real_ptr, imag_ptr, rows, cols, real_out_ptr, imag_out_ptr);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {number} ptr
 * @param {number} size
 */
export function free(ptr, size) {
    wasm.free(ptr, size);
}

/**
 * @param {number} ray_count
 * @param {number} max_radius
 * @param {number} ring_count
 * @returns {Float64Array}
 */
export function generate_annular_offsets_flat(ray_count, max_radius, ring_count) {
    const ret = wasm.generate_annular_offsets_flat(ray_count, max_radius, ring_count);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {number} ray_count
 * @param {number} half_extent
 * @returns {Float64Array}
 */
export function generate_centered_grid_offsets_flat(ray_count, half_extent) {
    const ret = wasm.generate_centered_grid_offsets_flat(ray_count, half_extent);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {Float64Array} x
 * @param {Float64Array} steps
 * @param {number} n
 * @returns {Float64Array}
 */
export function generate_fd_perturbation_points(x, steps, n) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.generate_fd_perturbation_points(ptr0, len0, ptr1, len1, n);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} origin
 * @param {Float64Array} u_axis
 * @param {Float64Array} v_axis
 * @param {Float64Array} offsets
 * @param {number} count
 * @returns {Float64Array}
 */
export function generate_parallel_start_points_flat(origin, u_axis, v_axis, offsets, count) {
    const ptr0 = passArrayF64ToWasm0(origin, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(u_axis, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(v_axis, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.generate_parallel_start_points_flat(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, count);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * Mean irradiance over each rectangular pixel for a superposition of
 * scalar plane waves. Rows are [intensity, OPD µm, phase rad, l, m, group].
 * The spectrum carries [nm, normalized power] pairs. The field at the
 * detector centre is the phase origin, with positive y pointing upwards.
 * @param {Float64Array} paths
 * @param {Float64Array} spectrum
 * @param {number} width
 * @param {number} pitch_um
 * @param {Float64Array} image
 * @returns {boolean}
 */
export function integrate_plane_waves(paths, spectrum, width, pitch_um, image) {
    const ptr0 = passArrayF64ToWasm0(paths, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(spectrum, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    var ptr2 = passArrayF64ToWasm0(image, wasm.__wbindgen_malloc);
    var len2 = WASM_VECTOR_LEN;
    const ret = wasm.integrate_plane_waves(ptr0, len0, ptr1, len1, width, pitch_um, ptr2, len2, image);
    return ret !== 0;
}

/**
 * PSF (bottom-left origin) or detector (top-left origin) to a Canvas RGBA buffer.
 * For a PSF, center is the intensity centroid of samples above 30% of peak.
 * @param {Float64Array} values
 * @param {number} width
 * @param {boolean} psf
 * @param {boolean} log_scale
 * @param {Float64Array} center
 * @returns {Uint8Array}
 */
export function intensity_rgba(values, width, psf, log_scale, center) {
    const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    var ptr1 = passArrayF64ToWasm0(center, wasm.__wbindgen_malloc);
    var len1 = WASM_VECTOR_LEN;
    const ret = wasm.intensity_rgba(ptr0, len0, width, psf, log_scale, ptr1, len1, center);
    var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v3;
}

/**
 * @param {Float64Array} ray
 * @param {Float64Array} params
 * @param {number} mode_odd
 * @param {number} max_iter
 * @param {number} tol
 * @returns {number}
 */
export function intersect_aspheric_rt10(ray, params, mode_odd, max_iter, tol) {
    const ptr0 = passArrayF64ToWasm0(ray, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.intersect_aspheric_rt10(ptr0, len0, ptr1, len1, mode_odd, max_iter, tol);
    return ret;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {Float64Array} params
 * @param {number} mode_odd
 * @param {number} max_iter
 * @param {number} tol
 * @returns {Float64Array}
 */
export function intersect_aspheric_rt10_batch(rays, ray_count, params, mode_odd, max_iter, tol) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.intersect_aspheric_rt10_batch(ptr0, len0, ray_count, ptr1, len1, mode_odd, max_iter, tol);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} ray
 * @param {Float64Array} params
 * @param {number} _mode_odd
 * @param {number} max_iter
 * @param {number} tol
 * @returns {number}
 */
export function intersect_qcon_surface(ray, params, _mode_odd, max_iter, tol) {
    const ptr0 = passArrayF64ToWasm0(ray, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.intersect_qcon_surface(ptr0, len0, ptr1, len1, _mode_odd, max_iter, tol);
    return ret;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {Float64Array} params
 * @param {number} _mode_odd
 * @param {number} max_iter
 * @param {number} tol
 * @returns {Float64Array}
 */
export function intersect_qcon_surface_batch(rays, ray_count, params, _mode_odd, max_iter, tol) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.intersect_qcon_surface_batch(ptr0, len0, ray_count, ptr1, len1, _mode_odd, max_iter, tol);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * End of each ray, immediately previous point and last distinct axial point.
 * The latter two can differ for a zero-thickness image surface.
 * @param {Float64Array} paths
 * @param {number} surface_z
 * @param {number} plane_z
 * @returns {Float64Array}
 */
export function longitudinal_fan(paths, surface_z, plane_z) {
    const ptr0 = passArrayF64ToWasm0(paths, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.longitudinal_fan(ptr0, len0, surface_z, plane_z);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {number} size
 * @returns {number}
 */
export function malloc(size) {
    const ret = wasm.malloc(size);
    return ret >>> 0;
}

/**
 * Matrix-vector multiplication: result = A * x
 * A is stored in row-major order (flat array)
 * @param {Float64Array} a_flat
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @returns {Float64Array}
 */
export function matrix_vector_multiply(a_flat, x, rows, cols) {
    const ptr0 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.matrix_vector_multiply(ptr0, len0, ptr1, len1, rows, cols);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Uint8Array} layers
 * @param {Float64Array} weights
 * @returns {Uint8Array}
 */
export function mix_spectral_rgba(layers, weights) {
    const ptr0 = passArray8ToWasm0(layers, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.mix_spectral_rgba(ptr0, len0, ptr1, len1);
    var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v3;
}

/**
 * @param {Float64Array} j_flat
 * @param {number} m
 * @param {number} n
 * @param {Float64Array} v
 * @param {number} damping
 * @returns {Float64Array}
 */
export function normal_eq_matvec(j_flat, m, n, v, damping) {
    const ptr0 = passArrayF64ToWasm0(j_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(v, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.normal_eq_matvec(ptr0, len0, m, n, ptr1, len1, damping);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Physical entrance-pupil fan sections packed as [tangent count, (pupil, OPD)...].
 * NaN marks a break in the polyline, so no line is drawn through a vignetted zone.
 * @param {Float64Array} xyo
 * @param {number} n
 * @param {number} object_x
 * @param {number} object_y
 * @returns {Float64Array}
 */
export function opd_fan_sections(xyo, n, object_x, object_y) {
    const ptr0 = passArrayF64ToWasm0(xyo, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.opd_fan_sections(ptr0, len0, n, object_x, object_y);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {number} x_ptr
 * @param {number} steps_ptr
 * @param {number} r0_ptr
 * @param {number} r_batches_ptr
 * @param {number} var_scales_ptr
 * @param {number} out_dx_ptr
 * @param {number} out_x_next_ptr
 * @param {number} out_meta_ptr
 * @param {number} n
 * @param {number} m
 * @param {number} damping
 * @param {number} trust_radius
 * @returns {number}
 */
export function optimize_one_iter_from_buffers(x_ptr, steps_ptr, r0_ptr, r_batches_ptr, var_scales_ptr, out_dx_ptr, out_x_next_ptr, out_meta_ptr, n, m, damping, trust_radius) {
    const ret = wasm.optimize_one_iter_from_buffers(x_ptr, steps_ptr, r0_ptr, r_batches_ptr, var_scales_ptr, out_dx_ptr, out_x_next_ptr, out_meta_ptr, n, m, damping, trust_radius);
    return ret >>> 0;
}

/**
 * @param {string} payload_json
 * @returns {string}
 */
export function optimize_system_in_wasm(payload_json) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(payload_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.optimize_system_in_wasm(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {boolean} grid
 * @param {Float64Array} fields
 * @param {number} count
 * @param {number} rings
 * @param {number} stop
 * @param {boolean} stop_only
 * @param {number} wavelength
 * @param {Int32Array} meta
 * @param {Float64Array} params
 * @param {Float64Array} positions
 * @param {Float64Array} inv
 * @param {Float64Array} rotations
 * @returns {Float64Array}
 */
export function optimizer_spots(grid, fields, count, rings, stop, stop_only, wavelength, meta, params, positions, inv, rotations) {
    const ptr0 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(positions, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(inv, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(rotations, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.optimizer_spots(grid, ptr0, len0, count, rings, stop, stop_only, wavelength, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * Packed derivative keys are 3 * row + 0 (radius), + 1 (thickness),
 * + 2 (stop semi-diameter). Per-field output is [count, RMS µm, diameter
 * µm, d(RMS)/d(key 0), ..., EFL, d(EFL)/..., ENPD, d(ENPD)/..., FNO_IMG,
 * d(FNO_IMG)/..., off-target count]. A nonzero count requires finite
 * differences for the spot row. Empty output requires a full numeric retry.
 * @param {boolean} grid
 * @param {Float64Array} fields
 * @param {number} count
 * @param {number} rings
 * @param {number} stop
 * @param {boolean} stop_only
 * @param {number} wavelength
 * @param {Int32Array} meta
 * @param {Float64Array} params
 * @param {Float64Array} positions
 * @param {Float64Array} inv
 * @param {Float64Array} rotations
 * @param {Int32Array} keys
 * @returns {Float64Array}
 */
export function optimizer_spots_with_jacobian(grid, fields, count, rings, stop, stop_only, wavelength, meta, params, positions, inv, rotations, keys) {
    const ptr0 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(positions, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(inv, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(rotations, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArray32ToWasm0(keys, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ret = wasm.optimizer_spots_with_jacobian(grid, ptr0, len0, count, rings, stop, stop_only, wavelength, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

/**
 * Integrate a batch of complex slit fields on a common camera grid.
 * fields: [Re[n], Im[n]] per X position. Fourier: rows of [cos[n], sin[n]].
 * samples: [grid index, 4 interpolation weights, open Re, open Im,
 *           reference power, measurement power, Re cross, Im cross].
 * All power and cross terms already include spectral density, dλ, splitter
 * phase and sagittal quadrature. Preserve the sign of the imaginary term.
 * @param {number} n
 * @param {Float64Array} fields
 * @param {Float64Array} fourier
 * @param {Float64Array} samples
 * @param {Float64Array} weights
 * @param {number} min_open_power
 * @param {Float64Array} intensity
 * @param {Float64Array} fringe
 * @returns {boolean}
 */
export function project_scan_band(n, fields, fourier, samples, weights, min_open_power, intensity, fringe) {
    const ptr0 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(fourier, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(samples, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    var ptr4 = passArrayF64ToWasm0(intensity, wasm.__wbindgen_malloc);
    var len4 = WASM_VECTOR_LEN;
    var ptr5 = passArrayF64ToWasm0(fringe, wasm.__wbindgen_malloc);
    var len5 = WASM_VECTOR_LEN;
    const ret = wasm.project_scan_band(n, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, min_open_power, ptr4, len4, intensity, ptr5, len5, fringe);
    return ret !== 0;
}

/**
 * Detector points [x0, y0, x1, y1, ...] in µm. The frame, sampling, stop
 * solve, clipping and trace are shared with the spot diagram evaluator.
 * @param {Float64Array} field
 * @param {number} count
 * @param {number} stop
 * @param {boolean} stop_only
 * @param {number} wavelength
 * @param {Int32Array} meta
 * @param {Float64Array} params
 * @param {Float64Array} positions
 * @param {Float64Array} inv
 * @param {Float64Array} rotations
 * @returns {Float64Array}
 */
export function psf_detector_hits(field, count, stop, stop_only, wavelength, meta, params, positions, inv, rotations) {
    const ptr0 = passArrayF64ToWasm0(field, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(positions, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(inv, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(rotations, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.psf_detector_hits(ptr0, len0, count, stop, stop_only, wavelength, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * QR factorization using Householder reflections
 * Returns (Q, R) where Q is orthogonal and R is upper triangular
 * Both stored in row-major flat format
 * Returns empty vectors on failure
 * @param {Float64Array} a_flat
 * @param {number} rows
 * @param {number} cols
 * @returns {Float64Array}
 */
export function qr_factorization(a_flat, rows, cols) {
    const ptr0 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.qr_factorization(ptr0, len0, rows, cols);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Integrate PSF energy by cell overlap. Keep the FFT origin at floor(N/2)
 * and preserve the detector's Float32 accumulation order across backends.
 * @param {Float64Array} psf
 * @param {number} columns
 * @param {number} size
 * @param {number} pitch
 * @param {number} px
 * @param {number} py
 * @param {number} cos
 * @param {number} sin
 * @returns {Float32Array}
 */
export function rebin_psf(psf, columns, size, pitch, px, py, cos, sin) {
    const ptr0 = passArrayF64ToWasm0(psf, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.rebin_psf(ptr0, len0, columns, size, pitch, px, py, cos, sin);
    var v2 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v2;
}

/**
 * @param {Float64Array} dirs
 * @param {Float64Array} normals
 * @param {number} count
 * @returns {Float64Array}
 */
export function reflect_ray_batch(dirs, normals, count) {
    const ptr0 = passArrayF64ToWasm0(dirs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(normals, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.reflect_ray_batch(ptr0, len0, ptr1, len1, count);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} dirs
 * @param {Float64Array} normals
 * @param {Float64Array} n1
 * @param {Float64Array} n2
 * @param {number} count
 * @returns {Float64Array}
 */
export function refract_ray_batch(dirs, normals, n1, n2, count) {
    const ptr0 = passArrayF64ToWasm0(dirs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(normals, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(n1, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(n2, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.refract_ray_batch(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, count);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {number}
 */
export function register_trace_system_metadata(row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ret = wasm.register_trace_system_metadata(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, row_count);
    return ret >>> 0;
}

/**
 * @param {string} optical_rows_json
 * @param {number} wavelength_um
 * @param {number} target_surface_index
 * @returns {number}
 */
export function register_trace_system_metadata_with_rows_json(optical_rows_json, wavelength_um, target_surface_index) {
    const ptr0 = passStringToWasm0(optical_rows_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.register_trace_system_metadata_with_rows_json(ptr0, len0, wavelength_um, target_surface_index);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}

/**
 * @param {string} rows_json
 * @param {number} wavelength_um
 * @param {Float64Array} heights
 * @param {number} samples
 * @param {number} step
 * @returns {Float64Array}
 */
export function relative_illumination(rows_json, wavelength_um, heights, samples, step) {
    const ptr0 = passStringToWasm0(rows_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(heights, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.relative_illumination(ptr0, len0, wavelength_um, ptr1, len1, samples, step);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Four operations on evaluated rows. A missing reference or undefined
 * quotient stays invalid. The editor maps this to its standard FAIL sentinel.
 * @param {number} op
 * @param {number} left
 * @param {number} right
 * @returns {number}
 */
export function requirement_arithmetic(op, left, right) {
    const ret = wasm.requirement_arithmetic(op, left, right);
    return ret;
}

/**
 * @param {Float64Array} steps
 * @param {number} height
 * @param {number} alpha
 * @returns {Float64Array}
 */
export function requirement_basis(steps, height, alpha) {
    const ptr0 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_basis(ptr0, len0, height, alpha);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Return the selected conjugate focal value, EFL, front and back focal
 * distances and both principal points. A reversed isolated prescription
 * respects the actual boundary media when a group ends in glass.
 * @param {Float64Array} forward
 * @param {Float64Array} reverse
 * @param {number} object
 * @returns {Float64Array}
 */
export function requirement_cardinal(forward, reverse, object) {
    const ptr0 = passArrayF64ToWasm0(forward, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(reverse, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_cardinal(ptr0, len0, ptr1, len1, object);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {number} dx
 * @param {number} dy
 * @param {number} dz
 * @returns {number}
 */
export function requirement_chief_angle(dx, dy, dz) {
    const ret = wasm.requirement_chief_angle(dx, dy, dz);
    return ret;
}

/**
 * Worst cell and root mean square across the requested field/wavelength grid.
 * The first invalid cell takes precedence over every valid cell.
 * @param {Float64Array} pairs
 * @param {number} op
 * @returns {Float64Array}
 */
export function requirement_conditions(pairs, op) {
    const ptr0 = passArrayF64ToWasm0(pairs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_conditions(ptr0, len0, op);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} data
 * @returns {number}
 */
export function requirement_connected_length(data) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_connected_length(ptr0, len0);
    return ret;
}

/**
 * 0 spherical, 1 meridional field curvature, 2 sagittal field curvature,
 * 3 astigmatic separation, 4 distortion (%), 5 even part of the transverse
 * fan (coma including higher orders), 6 signed meridional ray fan.
 * The first value is the requested ordinate. Remaining pairs are the
 * underlying diagram in normalized coordinates, shared with the editor.
 * @param {Float64Array} samples
 * @param {number} mode
 * @param {number} coordinate
 * @returns {Float64Array}
 */
export function requirement_curve(samples, mode, coordinate) {
    const ptr0 = passArrayF64ToWasm0(samples, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_curve(ptr0, len0, mode, coordinate);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Intercept through the two smallest positive field coordinates. Repeat
 * on the shifted data to preserve the display convention at floating-point
 * precision. Input pairs are field and percent. Missing data stay missing.
 * Return [offset,residual,x1,y1,x2,y2,corrected values...].
 * @param {Float64Array} samples
 * @returns {Float64Array}
 */
export function requirement_distortion_shift(samples) {
    const ptr0 = passArrayF64ToWasm0(samples, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_distortion_shift(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} rows
 * @param {number} op
 * @param {number} start
 * @param {number} maximum
 * @param {number} height
 * @param {number} direction
 * @param {string} surfaces
 * @returns {number}
 */
export function requirement_edge_shapes(rows, op, start, maximum, height, direction, surfaces) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(surfaces, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_edge_shapes(ptr0, len0, op, start, maximum, height, direction, ptr1, len1);
    return ret;
}

/**
 * Field/pupil coordinate and value pairs. SA is the absolute marginal
 * minus paraxial difference in µm. DIST retains its signed percentage.
 * @param {Float64Array} data
 * @param {number} mode
 * @returns {Float64Array}
 */
export function requirement_endpoints(data, mode) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_endpoints(ptr0, len0, mode);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} frame
 * @param {number} total
 * @returns {number}
 */
export function requirement_fringe(frame, total) {
    const ptr0 = passArrayF64ToWasm0(frame, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_fringe(ptr0, len0, total);
    return ret;
}

/**
 * @param {Float64Array} rows
 * @param {number} op
 * @param {number} start
 * @param {number} end
 * @param {boolean} maximum
 * @param {number} height
 * @returns {number}
 */
export function requirement_geometry(rows, op, start, end, maximum, height) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_geometry(ptr0, len0, op, start, end, maximum, height);
    return ret;
}

/**
 * Largest object-space angle from the axis, in degrees. Each pair is a
 * pair of meridional field angles, not a vector of two rotations.
 * @param {Float64Array} angles
 * @returns {number}
 */
export function requirement_hfov(angles) {
    const ptr0 = passArrayF64ToWasm0(angles, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_hfov(ptr0, len0);
    return ret;
}

/**
 * @param {Float64Array} values
 * @param {number} op
 * @param {number} target
 * @param {number} tolerance
 * @param {number} weight
 * @returns {Float64Array}
 */
export function requirement_limits(values, op, target, tolerance, weight) {
    const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_limits(ptr0, len0, op, target, tolerance, weight);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {number} t
 * @param {number} s
 * @param {number} axis
 * @returns {number}
 */
export function requirement_mtf(t, s, axis) {
    const ret = wasm.requirement_mtf(t, s, axis);
    return ret;
}

/**
 * @param {Float64Array} steps
 * @param {number} stop
 * @param {number} diameter
 * @param {number} object
 * @param {number} image_gap
 * @returns {Float64Array}
 */
export function requirement_paraxial(steps, stop, diameter, object, image_gap) {
    const ptr0 = passArrayF64ToWasm0(steps, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_paraxial(ptr0, len0, stop, diameter, object, image_gap);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Process a whole SQP probe, sharing one packed prescription. Rows consist
 * of [dimension code or -1, maximum flag or measured value, comparison,
 * target, tolerance, effective weight, hard flag, start, end, height].
 * The first block of output
 * contains the scaled residual for each measurement. It is followed by the
 * signed feasibility rows in the same order as the full merit evaluator.
 * Empty output always means "retry with full evaluation", never feasible.
 * @param {Float64Array} rows
 * @param {Float64Array} items
 * @returns {Float64Array}
 */
export function requirement_probes(rows, items) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(items, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_probes(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * A calibration interval with an invalid endpoint cannot bridge a missing
 * measurement. Null heights use NaN on the numeric wire, never zero.
 * @param {Float64Array} calibration
 * @param {Float64Array} samples
 * @param {number} width
 * @param {number} height
 * @param {number} gap
 * @returns {Float64Array}
 */
export function requirement_profile(calibration, samples, width, height, gap) {
    const ptr0 = passArrayF64ToWasm0(calibration, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(samples, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_profile(ptr0, len0, ptr1, len1, width, height, gap);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * The caller verifies the mapping and the nominal constraints first.
 * Returns [feasible, projected steps, evaluated points, ...solution].
 * Empty means retry in the general evaluator, including on any lost ray.
 * A stalled step or exhausted pass budget has a distinct negative result.
 * @param {Float64Array} rows
 * @param {Float64Array} media
 * @param {Float64Array} fields
 * @param {Float64Array} items
 * @param {Uint32Array} mapping
 * @param {Float64Array} trial
 * @param {number} wavelength_um
 * @param {Float64Array} bounds
 * @param {Float64Array} scales
 * @param {Float64Array} initial
 * @param {Uint32Array} pairs
 * @param {number} passes
 * @returns {Float64Array}
 */
export function requirement_restore(rows, media, fields, items, mapping, trial, wavelength_um, bounds, scales, initial, pairs, passes) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(media, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(items, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArray32ToWasm0(mapping, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(trial, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ptr7 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
    const len7 = WASM_VECTOR_LEN;
    const ptr8 = passArrayF64ToWasm0(initial, wasm.__wbindgen_malloc);
    const len8 = WASM_VECTOR_LEN;
    const ptr9 = passArray32ToWasm0(pairs, wasm.__wbindgen_malloc);
    const len9 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_restore(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, wavelength_um, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, passes);
    var v11 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v11;
}

/**
 * @param {Float64Array} data
 * @param {number} frequency
 * @param {number} axis
 * @returns {Float64Array}
 */
export function requirement_route(data, frequency, axis) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_route(ptr0, len0, frequency, axis);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {number} opl_a
 * @param {number} opl_b
 * @param {number} a
 * @param {number} b
 * @returns {Float64Array}
 */
export function requirement_route_pair(opl_a, opl_b, a, b) {
    const ret = wasm.requirement_route_pair(opl_a, opl_b, a, b);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * One detector hit list, followed by (lp/mm, axis) pairs. The first eight
 * outputs are independent of spatial frequency and are computed once.
 * @param {Float64Array} data
 * @param {Float64Array} queries
 * @returns {Float64Array}
 */
export function requirement_route_series(data, queries) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(queries, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_route_series(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} values
 * @returns {number}
 */
export function requirement_seidel_sum(values) {
    const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_seidel_sum(ptr0, len0);
    return ret;
}

/**
 * @param {Float64Array} xy
 * @param {number} x
 * @param {number} y
 * @param {number} scale
 * @returns {Float64Array}
 */
export function requirement_spot(xy, x, y, scale) {
    const ptr0 = passArrayF64ToWasm0(xy, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_spot(ptr0, len0, x, y, scale);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} data
 * @param {number} mode
 * @returns {Float64Array}
 */
export function requirement_statistics(data, mode) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_statistics(ptr0, len0, mode);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Same packing as requirement_restore. Returns an empty vector if the
 * independent stop solve is inapplicable or any signed limit fails.
 * guard_mm is a search margin for violated element edges after a retrace.
 * @param {Float64Array} rows
 * @param {Float64Array} media
 * @param {Float64Array} fields
 * @param {Float64Array} items
 * @param {Uint32Array} mapping
 * @param {Float64Array} trial
 * @param {number} wavelength_um
 * @param {Float64Array} bounds
 * @param {Float64Array} scales
 * @param {number} guard_mm
 * @returns {Float64Array}
 */
export function requirement_stop_seed(rows, media, fields, items, mapping, trial, wavelength_um, bounds, scales, guard_mm) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(media, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(items, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArray32ToWasm0(mapping, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(trial, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ptr7 = passArrayF64ToWasm0(scales, wasm.__wbindgen_malloc);
    const len7 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_stop_seed(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, wavelength_um, ptr6, len6, ptr7, len7, guard_mm);
    var v9 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v9;
}

/**
 * Evaluate all measured operands of one optimizer point in a single call.
 * Layout per slot: current, comparison (0/1/2), target, tolerance, weight,
 * hard (0/1), condition group (0..N). Enumerate groups in encounter order.
 * Non-finite currents are failed trials. Invalid settings reject the request.
 * Output: squared cost, sum of worst linear contributions per condition,
 * N triples (amount, contribution, residual), then signed hard constraints.
 * @param {Float64Array} rows
 * @param {number} penalty
 * @returns {Float64Array}
 */
export function requirement_sweep(rows, penalty) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_sweep(ptr0, len0, penalty);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Last two columns: editor row index and pooled RMS weight (-1 for a sum).
 * Keep the solver's residuals and signed constraints unchanged. Only slot 1
 * ranks candidates, in the same units and with the same groups as the editor.
 * @param {Float64Array} rows
 * @param {number} penalty
 * @returns {Float64Array}
 */
export function requirement_table_sweep(rows, penalty) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_table_sweep(ptr0, len0, penalty);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Per line: weight, chief x/y, unit field direction x/y, followed by
 * (real, imaginary, diffraction limit) for every tangential then sagittal
 * frequency. Shift each OTF to the same origin before summing.
 * @param {Float64Array} data
 * @param {Float64Array} freq
 * @returns {Float64Array}
 */
export function requirement_transfer(data, freq) {
    const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(freq, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_transfer(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Rows use requirement_geometry's 16-element stride. Media are indexed
 * by row (including object and detector). Mapping is stop, focus flag,
 * then three possible columns per row: radius, gap, clear semidiameter.
 * One slot per input point. Non-finite slots are retried independently.
 * @param {Float64Array} rows
 * @param {Float64Array} media
 * @param {Float64Array} fields
 * @param {Float64Array} items
 * @param {Uint32Array} mapping
 * @param {Float64Array} points
 * @param {number} wavelength_um
 * @returns {Float64Array}
 */
export function requirement_trials(rows, media, fields, items, mapping, points, wavelength_um) {
    const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(media, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(fields, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(items, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArray32ToWasm0(mapping, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_trials(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, wavelength_um);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Float64Array} pairs
 * @returns {number}
 */
export function requirement_weighted_mean(pairs) {
    const ptr0 = passArrayF64ToWasm0(pairs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_weighted_mean(ptr0, len0);
    return ret;
}

/**
 * Options: coefficient number (0 = RSS, no piston/tilt), Noll flag,
 * MAD multiplier (zero disables), absolute floor in waves, minimum samples,
 * order safety factor and optional rotational symmetry. Outputs in λ, µm,
 * retained sample count and OSA coefficients in waves.
 * @param {Float64Array} grid
 * @param {number} size
 * @param {number} wl
 * @param {Float64Array} options
 * @returns {Float64Array}
 */
export function requirement_zernike(grid, size, wl, options) {
    const ptr0 = passArrayF64ToWasm0(grid, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(options, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.requirement_zernike(ptr0, len0, size, wl, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_chief_ray_angle_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_chief_ray_angle_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_distortion_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_distortion_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_mtf_from_psf_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_mtf_from_psf_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Compute MTF with Malacara/Hopkins-style pupil autocorrelation directly from OPD grid.
 * This is intended for strict Rust/WASM-only MTF in web runtime (no JS fallback).
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_mtf_malacara_from_opd_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_mtf_malacara_from_opd_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_opd_map_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_opd_map_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Batch multiple OPD+PSF+MTF jobs in a single JS→WASM call.
 *
 * Input JSON:
 * ```json
 * {
 *   "jobs": [ { ... run_native_opd_psf_mtf_wasm_json request ... } ]
 * }
 * ```
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_opd_psf_mtf_batch_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_opd_psf_mtf_batch_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_opd_psf_mtf_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_opd_psf_mtf_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_opd_rms_waves_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_opd_rms_waves_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_paraxial_metrics_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_paraxial_metrics_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_psf_from_opd_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_psf_from_opd_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} req_json
 * @returns {any}
 */
export function run_native_seidel_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_native_seidel_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {string} request_json
 * @returns {any}
 */
export function run_nonsequential_trace_wasm_json(request_json) {
    const ptr0 = passStringToWasm0(request_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_nonsequential_trace_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Only for callers that need RMS and reference metadata. A Web worker
 * processes one field at a time without allocating or exporting map grids.
 * @param {string} req_json
 * @returns {any}
 */
export function run_opd_scalar_wasm_json(req_json) {
    const ptr0 = passStringToWasm0(req_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.run_opd_scalar_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {Float64Array} spokes
 * @param {number} stop
 * @param {number} radius
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function scan_aperture_spokes_with_meta(spokes, stop, radius, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(spokes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.scan_aperture_spokes_with_meta(ptr0, len0, stop, radius, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Float64Array} impacts
 * @returns {Float64Array}
 */
export function sensitivity_rss(impacts) {
    const ptr0 = passArrayF64ToWasm0(impacts, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.sensitivity_rss(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} conjugate_mode
 * @param {number} component_index
 * @param {number} target_value
 * @param {number} initial_guess
 * @param {number} fixed_value
 * @param {number} initial_step
 * @param {number} max_step
 * @returns {Float64Array}
 */
export function solve_image_height_component_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, component_index, target_value, initial_guess, fixed_value, initial_step, max_step) {
    const ret = wasm.solve_image_height_component_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, component_index, target_value, initial_guess, fixed_value, initial_step, max_step);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * A row per requested detector height in mm. Return [launch_y, dy/dz,
 * actual_height]. A missing, singular or clipped solution is NaN so the
 * general two-axis solver can retry this one field without a warm start.
 * @param {Float64Array} heights
 * @param {number} stop
 * @param {number} launch_z
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function solve_image_height_fans_with_meta(heights, stop, launch_z, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(heights, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.solve_image_height_fans_with_meta(ptr0, len0, stop, launch_z, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} conjugate_mode
 * @param {number} target_x
 * @param {number} target_y
 * @param {number} initial_x
 * @param {number} initial_y
 * @returns {Float64Array}
 */
export function solve_image_height_pair_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, target_x, target_y, initial_x, initial_y) {
    const ret = wasm.solve_image_height_pair_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, target_x, target_y, initial_x, initial_y);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} conjugate_mode
 * @param {number} target_x
 * @param {number} target_y
 * @param {number} initial_x
 * @param {number} initial_y
 * @returns {Float64Array}
 */
export function solve_image_height_pair_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, target_x, target_y, initial_x, initial_y) {
    const ret = wasm.solve_image_height_pair_with_rows(optical_system_rows, image_surface_index, wavelength_um, conjugate_mode, target_x, target_y, initial_x, initial_y);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {Float64Array} a_flat
 * @param {number} n
 * @param {Float64Array} b
 * @returns {Float64Array}
 */
export function solve_linear_system(a_flat, n, b) {
    const ptr0 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(b, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.solve_linear_system(ptr0, len0, n, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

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
 * @param {Float64Array} h_flat
 * @param {number} n
 * @param {Float64Array} g
 * @param {Float64Array} a_flat
 * @param {number} m
 * @param {Float64Array} c
 * @param {number} damping
 * @returns {Float64Array}
 */
export function solve_qp_subproblem_kkt_equality(h_flat, n, g, a_flat, m, c, damping) {
    const ptr0 = passArrayF64ToWasm0(h_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(c, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.solve_qp_subproblem_kkt_equality(ptr0, len0, n, ptr1, len1, ptr2, len2, m, ptr3, len3, damping);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * Phase 2: Solve unconstrained QP subproblem for SQP
 *   min 0.5 * dx^T * H * dx + g^T * dx
 * by solving linear system:
 *   H * dx = -g
 *
 * Returns packed vector of length (n + 1):
 *   [dx_0, ..., dx_{n-1}, predicted_reduction]
 * On failure returns [NaN; n + 1].
 * @param {Float64Array} h_flat
 * @param {number} n
 * @param {Float64Array} g
 * @param {number} damping
 * @returns {Float64Array}
 */
export function solve_qp_subproblem_unconstrained(h_flat, n, g, damping) {
    const ptr0 = passArrayF64ToWasm0(h_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(g, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.solve_qp_subproblem_unconstrained(ptr0, len0, n, ptr1, len1, damping);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} initial_origins
 * @param {Float64Array} dirs
 * @param {Float64Array} stop_targets
 * @param {number} ray_count
 * @param {number} stop_surface_index
 * @param {number} wavelength_um
 * @param {number} n_start
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @param {number} max_iter
 * @param {number} tol_mm
 * @param {number} eps
 * @param {number} max_step
 * @returns {Float64Array}
 */
export function solve_ray_origins_to_stop_points_with_meta_batch(initial_origins, dirs, stop_targets, ray_count, stop_surface_index, wavelength_um, n_start, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count, max_iter, tol_mm, eps, max_step) {
    const ptr0 = passArrayF64ToWasm0(initial_origins, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(dirs, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(stop_targets, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ptr7 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len7 = WASM_VECTOR_LEN;
    const ret = wasm.solve_ray_origins_to_stop_points_with_meta_batch(ptr0, len0, ptr1, len1, ptr2, len2, ray_count, stop_surface_index, wavelength_um, n_start, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, row_count, max_iter, tol_mm, eps, max_step);
    var v9 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v9;
}

/**
 * @param {Float64Array} a_flat
 * @param {number} n
 * @param {Float64Array} b
 * @returns {Float64Array}
 */
export function solve_spd_linear_system(a_flat, n, b) {
    const ptr0 = passArrayF64ToWasm0(a_flat, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(b, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.solve_spd_linear_system(ptr0, len0, n, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * X and Y centroid, centroid-referenced spot RMS and largest radius.
 * @param {Float64Array} xy
 * @returns {Float64Array}
 */
export function spot_statistics(xy) {
    const ptr0 = passArrayF64ToWasm0(xy, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.spot_statistics(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} pt
 * @param {Float64Array} params
 * @param {number} mode_odd
 * @returns {Float64Array}
 */
export function surface_normal_aspheric_rt10(pt, params, mode_odd) {
    const ptr0 = passArrayF64ToWasm0(pt, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.surface_normal_aspheric_rt10(ptr0, len0, ptr1, len1, mode_odd);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} points
 * @param {number} count
 * @param {Float64Array} params
 * @param {number} mode_odd
 * @returns {Float64Array}
 */
export function surface_normal_aspheric_rt10_batch(points, count, params, mode_odd) {
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.surface_normal_aspheric_rt10_batch(ptr0, len0, count, ptr1, len1, mode_odd);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} pt
 * @param {Float64Array} params
 * @param {number} _mode_odd
 * @returns {Float64Array}
 */
export function surface_normal_qcon_surface(pt, params, _mode_odd) {
    const ptr0 = passArrayF64ToWasm0(pt, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.surface_normal_qcon_surface(ptr0, len0, ptr1, len1, _mode_odd);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Float64Array} points
 * @param {number} count
 * @param {Float64Array} params
 * @param {number} _mode_odd
 * @returns {Float64Array}
 */
export function surface_normal_qcon_surface_batch(points, count, params, _mode_odd) {
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(params, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.surface_normal_qcon_surface_batch(ptr0, len0, count, ptr1, len1, _mode_odd);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {string} request_json
 * @returns {any}
 */
export function surface_v1_wasm_json(request_json) {
    const ptr0 = passStringToWasm0(request_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.surface_v1_wasm_json(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Mulberry32 + Box-Muller, matching the original ordered stream.
 * Each descriptor contains lower and upper widths, then 0 for uniform or
 * the normal distribution's sigma divisor. A batch starts at an explicit state.
 * @param {Float64Array} spec
 * @param {number} seed
 * @param {number} count
 * @returns {Float64Array}
 */
export function tolerance_deltas(spec, seed, count) {
    const ptr0 = passArrayF64ToWasm0(spec, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.tolerance_deltas(ptr0, len0, seed, count);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Each launch is [x,y,z,dx,dy,dz] after stop aiming. Pupil triples are
 * [u,v,axis] with axis 0 for sagittal and 1 for meridional. Output per
 * field is [chief_x,chief_y,chief_z,M,S], relative to the detector vertex.
 * A non-finite result asks the caller to use the full-path calculation.
 * @param {Float64Array} launches
 * @param {Float64Array} pupil
 * @param {number} radius
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_astigmatism_fans_with_meta(launches, pupil, radius, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(launches, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(pupil, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ret = wasm.trace_astigmatism_fans_with_meta(ptr0, len0, ptr1, len1, radius, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, row_count);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

/**
 * Launch contains origin, direction, radius, stop centre and up to four
 * 3D axes. Use stop == row_count to sample directly in the entrance plane.
 * Otherwise re-aim at the stop for each longitudinal sample. The image is
 * always the last row. Optical metadata is the same as for hit batches.
 * @param {Float64Array} launch
 * @param {number} stop
 * @param {number} iterations
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_fan_bounds_with_meta(launch, stop, iterations, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(launch, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.trace_fan_bounds_with_meta(ptr0, len0, stop, iterations, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {string} json
 * @param {Function | null} [progress]
 * @returns {any}
 */
export function trace_ghosts(json, progress) {
    const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ghosts(ptr0, len0, isLikeNone(progress) ? 0 : addToExternrefTable0(progress));
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} object_x
 * @param {number} object_y
 * @returns {Float64Array}
 */
export function trace_image_height_finite_candidate_with_rows(optical_system_rows, image_surface_index, wavelength_um, object_x, object_y) {
    const ret = wasm.trace_image_height_finite_candidate_with_rows(optical_system_rows, image_surface_index, wavelength_um, object_x, object_y);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} angle_x_deg
 * @param {number} angle_y_deg
 * @returns {Float64Array}
 */
export function trace_image_height_infinite_candidate_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg) {
    const ret = wasm.trace_image_height_infinite_candidate_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} angle_x_deg
 * @param {number} angle_y_deg
 * @returns {Float64Array}
 */
export function trace_image_height_infinite_candidate_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg) {
    const ret = wasm.trace_image_height_infinite_candidate_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {any} optical_system_rows
 * @param {number} image_surface_index
 * @param {number} wavelength_um
 * @param {number} angle_x_deg
 * @param {number} angle_y_deg
 * @returns {Float64Array}
 */
export function trace_image_height_infinite_chief_ray_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg) {
    const ret = wasm.trace_image_height_infinite_chief_ray_exact_with_rows(optical_system_rows, image_surface_index, wavelength_um, angle_x_deg, angle_y_deg);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {number} metadata_handle
 * @returns {Float64Array}
 */
export function trace_ray_batch_hit_point_cached(rays, ray_count, target_surface_index, n_start, metadata_handle) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_hit_point_cached(ptr0, len0, ray_count, target_surface_index, n_start, metadata_handle);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_ray_batch_hit_point_with_meta(rays, ray_count, target_surface_index, n_start, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_hit_point_with_meta(ptr0, len0, ray_count, target_surface_index, n_start, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {string} optical_rows_json
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} wavelength_um
 * @param {number} n_start
 * @returns {Float64Array}
 */
export function trace_ray_batch_hit_point_with_rows_json(optical_rows_json, rays, ray_count, target_surface_index, wavelength_um, n_start) {
    const ptr0 = passStringToWasm0(optical_rows_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_hit_point_with_rows_json(ptr0, len0, ptr1, len1, ray_count, target_surface_index, wavelength_um, n_start);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Return xyz at every row for each ray, keeping input order. Only paths
 * that reached the requested image are usable. A blocked ray's row is NaN.
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_ray_batch_paths_with_meta(rays, ray_count, target_surface_index, n_start, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_paths_with_meta(ptr0, len0, ray_count, target_surface_index, n_start, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {number} reference_x
 * @param {number} reference_y
 * @param {number} metadata_handle
 * @returns {Float64Array}
 */
export function trace_ray_batch_spot_metrics_cached(rays, ray_count, target_surface_index, n_start, reference_x, reference_y, metadata_handle) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_spot_metrics_cached(ptr0, len0, ray_count, target_surface_index, n_start, reference_x, reference_y, metadata_handle);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {number} reference_x
 * @param {number} reference_y
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_ray_batch_spot_metrics_with_meta(rays, ray_count, target_surface_index, n_start, reference_x, reference_y, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_spot_metrics_with_meta(ptr0, len0, ray_count, target_surface_index, n_start, reference_x, reference_y, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * Phase 3: High-performance batch tracing with system metadata embedded in JSON
 * Full ray-tracing loop implemented in Rust with direct WASM memory access
 * Input: rayArrayPtr (pointer to rays in WASM heap), systemMetaJSON (metadata as JSON), rowCount, nStart
 * Output: JsValue containing result metadata with traced ray count
 * @param {number} ray_array_ptr
 * @param {string} system_meta_json
 * @param {number} row_count
 * @param {number} n_start
 * @returns {any}
 */
export function trace_ray_batch_with_system_json(ray_array_ptr, system_meta_json, row_count, n_start) {
    const ptr0 = passStringToWasm0(system_meta_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.trace_ray_batch_with_system_json(ray_array_ptr, ptr0, len0, row_count, n_start);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Surface-by-surface companion for Render. Results are stored in traversal
 * order as `[status, opl_um, x, y, z, dx, dy, dz]` for every ray and every
 * saved row. The tracing physics is exactly the same as the final-state API.
 * @param {string} optical_rows_json
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} wavelength_um
 * @param {number} n_start
 * @param {string} entry_port
 * @param {number} front_medium_index
 * @returns {Float64Array}
 */
export function trace_sequential_group_path_with_rows_json(optical_rows_json, rays, ray_count, wavelength_um, n_start, entry_port, front_medium_index) {
    const ptr0 = passStringToWasm0(optical_rows_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(entry_port, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.trace_sequential_group_path_with_rows_json(ptr0, len0, ptr1, len1, ray_count, wavelength_um, n_start, ptr2, len2, front_medium_index);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * Exact Sequential Group tracing for the Hybrid Port router.
 *
 * `entry_port` is `front` or `back`.  Back entry traverses the same packed
 * physical surfaces in descending order; radii, conics and polynomial/Qcon/
 * Toric coefficients are never sign-rewritten.
 * @param {string} optical_rows_json
 * @param {Float64Array} rays
 * @param {number} ray_count
 * @param {number} wavelength_um
 * @param {number} n_start
 * @param {string} entry_port
 * @param {number} front_medium_index
 * @returns {Float64Array}
 */
export function trace_sequential_group_with_rows_json(optical_rows_json, rays, ray_count, wavelength_um, n_start, entry_port, front_medium_index) {
    const ptr0 = passStringToWasm0(optical_rows_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(entry_port, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.trace_sequential_group_with_rows_json(ptr0, len0, ptr1, len1, ray_count, wavelength_um, n_start, ptr2, len2, front_medium_index);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {Float64Array} ray
 * @param {number} target_surface_index
 * @param {number} n_start
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function trace_single_ray_hit_point_with_meta(ray, target_surface_index, n_start, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(ray, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.trace_single_ray_hit_point_with_meta(ptr0, len0, target_surface_index, n_start, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Float64Array} rays
 * @param {Uint32Array} ray_offsets
 * @param {Uint32Array} ray_counts
 * @param {Uint32Array} target_surface_indices
 * @param {Float64Array} n_starts
 * @param {Float64Array} reference_xs
 * @param {Float64Array} reference_ys
 * @param {Uint32Array} metadata_handles
 * @param {number} job_count
 * @returns {Float64Array}
 */
export function trace_spot_metric_jobs_cached(rays, ray_offsets, ray_counts, target_surface_indices, n_starts, reference_xs, reference_ys, metadata_handles, job_count) {
    const ptr0 = passArrayF64ToWasm0(rays, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(ray_offsets, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArray32ToWasm0(ray_counts, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArray32ToWasm0(target_surface_indices, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(n_starts, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(reference_xs, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ptr6 = passArrayF64ToWasm0(reference_ys, wasm.__wbindgen_malloc);
    const len6 = WASM_VECTOR_LEN;
    const ptr7 = passArray32ToWasm0(metadata_handles, wasm.__wbindgen_malloc);
    const len7 = WASM_VECTOR_LEN;
    const ret = wasm.trace_spot_metric_jobs_cached(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, job_count);
    var v9 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v9;
}

/**
 * @param {Float64Array} points
 * @param {Float64Array} origin
 * @param {Float64Array} rot_mat
 * @param {number} count
 * @returns {Float64Array}
 */
export function transform_point_to_global_batch(points, origin, rot_mat, count) {
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(origin, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(rot_mat, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.transform_point_to_global_batch(ptr0, len0, ptr1, len1, ptr2, len2, count);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {Float64Array} pos
 * @param {Float64Array} dir
 * @param {Float64Array} origin
 * @param {Float64Array} inv_mat
 * @param {number} count
 * @returns {Float64Array}
 */
export function transform_ray_to_local_batch(pos, dir, origin, inv_mat, count) {
    const ptr0 = passArrayF64ToWasm0(pos, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(dir, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(origin, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(inv_mat, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.transform_ray_to_local_batch(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, count);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * @param {Float64Array} heights
 * @param {number} stop
 * @param {number} launch_z
 * @param {number} radius
 * @param {number} ray_count
 * @param {number} edge_steps
 * @param {Int32Array} row_meta
 * @param {Float64Array} row_params
 * @param {Float64Array} row_origins
 * @param {Float64Array} row_inv_rots
 * @param {Float64Array} row_rots
 * @param {number} row_count
 * @returns {Float64Array}
 */
export function transverse_rms_fans_with_meta(heights, stop, launch_z, radius, ray_count, edge_steps, row_meta, row_params, row_origins, row_inv_rots, row_rots, row_count) {
    const ptr0 = passArrayF64ToWasm0(heights, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray32ToWasm0(row_meta, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(row_params, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(row_origins, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passArrayF64ToWasm0(row_inv_rots, wasm.__wbindgen_malloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passArrayF64ToWasm0(row_rots, wasm.__wbindgen_malloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.transverse_rms_fans_with_meta(ptr0, len0, stop, launch_z, radius, ray_count, edge_steps, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, row_count);
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Float64Array} pairs
 * @returns {number}
 */
export function transverse_zero(pairs) {
    const ptr0 = passArrayF64ToWasm0(pairs, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.transverse_zero(ptr0, len0);
    return ret;
}

/**
 * Phase 3: Trust-region radius update helper
 *
 * ratio = actual_reduction / predicted_reduction
 * - ratio < eta1: shrink radius by gamma_dec
 * - ratio > eta2: expand radius by gamma_inc
 * - otherwise keep radius
 * @param {number} predicted_reduction
 * @param {number} actual_reduction
 * @param {number} current_radius
 * @param {number} eta1
 * @param {number} eta2
 * @param {number} gamma_dec
 * @param {number} gamma_inc
 * @param {number} min_radius
 * @param {number} max_radius
 * @returns {number}
 */
export function update_trust_region_radius(predicted_reduction, actual_reduction, current_radius, eta1, eta2, gamma_dec, gamma_inc, min_radius, max_radius) {
    const ret = wasm.update_trust_region_radius(predicted_reduction, actual_reduction, current_radius, eta1, eta2, gamma_dec, gamma_inc, min_radius, max_radius);
    return ret;
}

/**
 * Vector addition with scaling: result = x + alpha * y
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} alpha
 * @returns {Float64Array}
 */
export function vector_add_scaled(x, y, alpha) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.vector_add_scaled(ptr0, len0, ptr1, len1, alpha);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Vector dot product: result = x · y
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @returns {number}
 */
export function vector_dot(x, y) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.vector_dot(ptr0, len0, ptr1, len1);
    return ret;
}

/**
 * Vector L2 norm: result = ||x||₂
 * @param {Float64Array} x
 * @returns {number}
 */
export function vector_norm(x) {
    const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.vector_norm(ptr0, len0);
    return ret;
}

/**
 * Invert the measured displacement field at every detector pixel. Bounds are
 * grid (left,bottom,width,height), raster (left,top,width,height) in mm.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @param {number} grid
 * @param {Float64Array} dx
 * @param {Float64Array} dy
 * @param {Float64Array} bounds
 * @returns {Uint8Array}
 */
export function warp_detector(width, height, rgba, grid, dx, dy, bounds) {
    const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(dx, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passArrayF64ToWasm0(dy, wasm.__wbindgen_malloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_malloc);
    const len3 = WASM_VECTOR_LEN;
    const ret = wasm.warp_detector(width, height, ptr0, len0, grid, ptr1, len1, ptr2, len2, ptr3, len3);
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * @param {number} successes
 * @param {number} samples
 * @returns {Float64Array}
 */
export function wilson_interval(successes, samples) {
    const ret = wasm.wilson_interval(successes, samples);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_8c4e43fe74559d73: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_String_eecc4a11987127d6: function(arg0, arg1) {
            const ret = String(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_bigint_get_as_i64_8fcf4ce7f1ca72a2: function(arg0, arg1) {
            const v = arg1;
            const ret = typeof(v) === 'bigint' ? v : undefined;
            getDataViewMemory0().setBigInt64(arg0 + 8 * 1, isLikeNone(ret) ? BigInt(0) : ret, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_boolean_get_bbbb1c18aa2f5e25: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_copy_to_typed_array_fc0809a4dec43528: function(arg0, arg1, arg2) {
            new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_debug_string_0bc8482c6e3508ae: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_in_47fa6863be6f2f25: function(arg0, arg1) {
            const ret = arg0 in arg1;
            return ret;
        },
        __wbg___wbindgen_is_bigint_31b12575b56f32fc: function(arg0) {
            const ret = typeof(arg0) === 'bigint';
            return ret;
        },
        __wbg___wbindgen_is_function_0095a73b8b156f76: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_null_ac34f5003991759a: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_object_5ae8e5880f2c1fbd: function(arg0) {
            const val = arg0;
            const ret = typeof(val) === 'object' && val !== null;
            return ret;
        },
        __wbg___wbindgen_is_string_cd444516edc5b180: function(arg0) {
            const ret = typeof(arg0) === 'string';
            return ret;
        },
        __wbg___wbindgen_is_undefined_9e4d92534c42d778: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_jsval_eq_11888390b0186270: function(arg0, arg1) {
            const ret = arg0 === arg1;
            return ret;
        },
        __wbg___wbindgen_jsval_loose_eq_9dd77d8cd6671811: function(arg0, arg1) {
            const ret = arg0 == arg1;
            return ret;
        },
        __wbg___wbindgen_number_get_8ff4255516ccad3e: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64(arg0 + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_72fb696202c56729: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_be289d5034ed271b: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_call_389efe28435a9388: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_call_41bedb84c3e5c0c9: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5) {
            const ret = arg0.call(arg1, arg2, arg3, arg4, arg5);
            return ret;
        }, arguments); },
        __wbg_call_4708e0c13bdc8e95: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_call_e8c868596c950cf6: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4) {
            const ret = arg0.call(arg1, arg2, arg3, arg4);
            return ret;
        }, arguments); },
        __wbg_done_57b39ecd9addfe81: function(arg0) {
            const ret = arg0.done;
            return ret;
        },
        __wbg_entries_58c7934c745daac7: function(arg0) {
            const ret = Object.entries(arg0);
            return ret;
        },
        __wbg_get_9b94d73e6221f75c: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_b3ed3ad4be2bc8ac: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_with_ref_key_6550b2c093d2eb18: function(arg0, arg1) {
            const ret = arg0[arg1];
            return ret;
        },
        __wbg_instanceof_ArrayBuffer_c367199e2fa2aa04: function(arg0) {
            let result;
            try {
                result = arg0 instanceof ArrayBuffer;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Float32Array_c882a172bf41d92a: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Float32Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8Array_9b9075935c74707c: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isArray_d314bb98fcf08331: function(arg0) {
            const ret = Array.isArray(arg0);
            return ret;
        },
        __wbg_isSafeInteger_bfbc7332a9768d2a: function(arg0) {
            const ret = Number.isSafeInteger(arg0);
            return ret;
        },
        __wbg_iterator_6ff6560ca1568e55: function() {
            const ret = Symbol.iterator;
            return ret;
        },
        __wbg_length_32ed9a279acd054c: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_35a7bace40f36eac: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_9a7876c9728a0979: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_new_361308b2356cecd0: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_3eb36ae241fe6f44: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_dca287b076112a51: function() {
            const ret = new Map();
            return ret;
        },
        __wbg_new_dd2b680c8bf6ae29: function(arg0) {
            const ret = new Uint8Array(arg0);
            return ret;
        },
        __wbg_new_from_slice_132ef6dc5072cf68: function(arg0, arg1) {
            const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_from_slice_38c66b2d6c31f4b7: function(arg0, arg1) {
            const ret = new Float64Array(getArrayF64FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_no_args_1c7c842f08d00ebb: function(arg0, arg1) {
            const ret = new Function(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_next_3482f54c49e8af19: function() { return handleError(function (arg0) {
            const ret = arg0.next();
            return ret;
        }, arguments); },
        __wbg_next_418f80d8f5303233: function(arg0) {
            const ret = arg0.next;
            return ret;
        },
        __wbg_now_a3af9a2f4bbaa4d1: function() {
            const ret = Date.now();
            return ret;
        },
        __wbg_prototypesetcall_bdcdcc5842e4d77d: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_prototypesetcall_c7e6a26aeade796d: function(arg0, arg1, arg2) {
            Float32Array.prototype.set.call(getArrayF32FromWasm0(arg0, arg1), arg2);
        },
        __wbg_set_1eb0999cf5d27fc8: function(arg0, arg1, arg2) {
            const ret = arg0.set(arg1, arg2);
            return ret;
        },
        __wbg_set_3807d5f0bfc24aa7: function(arg0, arg1, arg2) {
            arg0[arg1] = arg2;
        },
        __wbg_set_6cb8631f80447a67: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = Reflect.set(arg0, arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_set_f43e577aea94465b: function(arg0, arg1, arg2) {
            arg0[arg1 >>> 0] = arg2;
        },
        __wbg_static_accessor_GLOBAL_12837167ad935116: function() {
            const ret = typeof global === 'undefined' ? null : global;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_GLOBAL_THIS_e628e89ab3b1c95f: function() {
            const ret = typeof globalThis === 'undefined' ? null : globalThis;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_SELF_a621d3dfbb60d0ce: function() {
            const ret = typeof self === 'undefined' ? null : self;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_WINDOW_f8727f0cf888e0bd: function() {
            const ret = typeof window === 'undefined' ? null : window;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_value_0546255b415e96c1: function(arg0) {
            const ret = arg0.value;
            return ret;
        },
        __wbindgen_cast_0000000000000001: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_cast_0000000000000002: function(arg0) {
            // Cast intrinsic for `I64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_cast_0000000000000003: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_cast_0000000000000004: function(arg0) {
            // Cast intrinsic for `U64 -> Externref`.
            const ret = BigInt.asUintN(64, arg0);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./surface_origins_bg.js": import0,
    };
}

const DetectorConvolutionFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_detectorconvolution_free(ptr >>> 0, 1));
const EscapeSearchFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_escapesearch_free(ptr >>> 0, 1));
const GhostAccumulatorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_ghostaccumulator_free(ptr >>> 0, 1));
const OptimizerLoopFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_optimizerloop_free(ptr >>> 0, 1));
const SlsqpFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_slsqp_free(ptr >>> 0, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function debugString(val) {
    // primitive types
    const type = typeof val;
    if (type == 'number' || type == 'boolean' || val == null) {
        return  `${val}`;
    }
    if (type == 'string') {
        return `"${val}"`;
    }
    if (type == 'symbol') {
        const description = val.description;
        if (description == null) {
            return 'Symbol';
        } else {
            return `Symbol(${description})`;
        }
    }
    if (type == 'function') {
        const name = val.name;
        if (typeof name == 'string' && name.length > 0) {
            return `Function(${name})`;
        } else {
            return 'Function';
        }
    }
    // objects
    if (Array.isArray(val)) {
        const length = val.length;
        let debug = '[';
        if (length > 0) {
            debug += debugString(val[0]);
        }
        for(let i = 1; i < length; i++) {
            debug += ', ' + debugString(val[i]);
        }
        debug += ']';
        return debug;
    }
    // Test for built-in
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
        className = builtInMatches[1];
    } else {
        // Failed to match the standard '[object ClassName]'
        return toString.call(val);
    }
    if (className == 'Object') {
        // we're a user defined class or Object
        // JSON.stringify avoids problems with cycles, and is generally much
        // easier than looping through ownProperties of `val`.
        try {
            return 'Object(' + JSON.stringify(val) + ')';
        } catch (_) {
            return 'Object';
        }
    }
    // errors
    if (val instanceof Error) {
        return `${val.name}: ${val.message}\n${val.stack}`;
    }
    // TODO we could test for more things here, like `Set`s and `Map`s.
    return className;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(ptr, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasm;
function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = module.ok && expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('surface_origins_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
