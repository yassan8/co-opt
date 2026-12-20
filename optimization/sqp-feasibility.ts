import type { ColumnBatch, Restoration } from './trial-series';
import { equalityTolerance } from '../data/requirement-comparison.ts';

// A numerical derivative of distortion feeds several successive aperture
// and edge projections. Different ray reductions can leave a nominally
// fixed component of a large SQP direction a few ulps off zero. Each new
// finite difference amplifies that drift. Align only the search direction
// in trust-region units before trying any step. Half of one interval is
// < 5% of the 1e-8 small-step threshold. Never round the stored geometry,
// the projected point, the residuals or the decision on a hard limit.
export function stabilizeProjectedDirection(dx: number[], scales: readonly number[]) {
  const interval = 2 ** -30;
  for (let i = 0; i < dx.length; i++) {
    const unit = scales[i] * interval;
    if (!(unit > 0) || !Number.isFinite(unit)) continue;
    const steps = dx[i] / unit;
    if (Math.abs(steps) < 2 ** 52) dx[i] = Math.round(steps) * unit || 0;
  }
}

// A feasibility probe only needs hard rows and earlier values that
// those rows read. Keep every expansion of a referenced row in the
// same scenario. A forward or missing reference must still fail.
export function constraintInputs<T extends {req:Record<string,any>; scenarioId?:string|null}>(
  items:T[], limit:(row:T['req'])=>boolean,
): T[] {
  const required:T[]=[];
  const sources=new Map<string,Set<string>>();
  for (let i=items.length-1;i>=0;i--) {
    const item=items[i], row=item.req;
    const scenario=String(item.scenarioId??'');
    let needed=sources.get(scenario);
    if (!limit(row) && !needed?.has(String(row.id??'').trim())) continue;
    required.push(item);
    if (row.operand!=='REQMATH') continue;
    if (!needed) sources.set(scenario,needed=new Set());
    for (const cell of [row.param1,row.param3]) {
      const key=String(cell??'').trim();
      if (key) needed.add(key);
    }
  }
  return required.reverse();
}

// A single equality in the editor has two signed limits, including any user tolerance.
// Its opposite normals must not enter the same active-set linear system.
export function requirementConstraintResiduals(op: string, current: number, target: number, tolerance: number): number[] {
    const delta = current - target;
    if (op === '<=') return [delta - tolerance];
    if (op === '>=') return [-delta - tolerance];
    const band = equalityTolerance(target, tolerance);
    return [delta - band, -delta - band];
}

type Bounds = { min?: number | null; max?: number | null } | undefined;

// Select an inward difference at a box face. The denominator must be the
// displacement actually evaluated, including for intervals narrower than h.
export function boundedDifferenceStep(value: number, h: number, bounds: Bounds): number {
    const forward = Math.max(0, (bounds?.max ?? Infinity) - value);
    const backward = Math.max(0, value - (bounds?.min ?? -Infinity));
    const step = forward >= h || forward >= backward ? Math.min(h, forward) : -Math.min(h, backward);
    return (value + step) - value;
}

// A derivative probe may leave the traceable set although its design
// variables remain within their bounds. Keep every optical condition,
// change the signed step and record the displacement actually evaluated.
// Never change the denominator for a column on a failed probe.
export async function probeDifference<T>(
    x: number[], columns: number[], steps: Record<number,number>, bounds: Bounds[],
    evaluate: (point: number[]) => Promise<T>, retryable: (error: unknown) => boolean,
): Promise<T> {
    let firstError: unknown;
    for (const factor of [1,-1,0.5,-0.5,0.25,-0.25,0.125,-0.125]) {
        const point=x.slice();
        for (const col of columns) point[col]=x[col]+factor*steps[col];
        if (columns.some(col => point[col]===x[col] || point[col]<(bounds[col]?.min??-Infinity)
            || point[col]>(bounds[col]?.max??Infinity))) continue;
        try {
            const result=await evaluate(point);
            for (const col of columns) steps[col]=point[col]-x[col];
            return result;
        } catch (error) {
            if (!retryable(error)) throw error;
            firstError??=error;
        }
    }
    throw firstError??new Error('No finite difference step within the supplied bounds.');
}

// Compare the predicted residual vector to the one actually evaluated. A
// norm error above 20% of the remaining residual invalidates the local model.
export function needsSqpRelinearization(base: number[], jacobian: number[][], step: number[], actual: number[]) {
    let error2 = 0;
    let norm2 = 0;
    for (let i = 0; i < actual.length; i++) {
        const predicted = jacobian[i].reduce((sum, slope, k) => sum + slope * step[k], base[i]);
        error2 += (actual[i] - predicted) ** 2;
        norm2 += actual[i] ** 2;
    }
    return error2 > 0.2 ** 2 * norm2;
}

// Add the violated box face encountered first on the way to the QP solution.
// Re-solving keeps the other coordinates free to satisfy the active equations.
// A dependent face leaves the last solvable direction for nonlinear restoration.
export function solveBoxSqpStep<T extends {dx: number[]}>(
    x: number[], bounds: Bounds[], activeRows: number[][], offsets: number[],
    limits: { row: number[]; offset: number }[],
    solve: (rows: number[][], offsets: number[]) => T | null,
): T | null {
    const rows = activeRows.slice();
    const values = offsets.slice();
    const fixed = new Set<number>();
    const remaining = new Set(limits);
    let solution = solve(rows, values);
    while (solution && rows.length < x.length) {
        let first = 1;
        let index = -1;
        let offset = 0;
        for (let i = 0; i < x.length; i++) {
            const step = solution.dx[i];
            if (fixed.has(i) || !step) continue;
            const edge = step < 0 ? bounds[i]?.min : bounds[i]?.max;
            if (edge == null || !Number.isFinite(edge)) continue;
            const fraction = (edge - x[i]) / step;
            if (fraction >= 0 && fraction < first) {
                first = fraction;
                index = i;
                offset = x[i] - edge;
            }
        }
        // A step can leave the feasible interval even with an interior start.
        let crossing: typeof limits[number] | undefined;
        const dx = solution.dx;
        for (const limit of remaining) {
            const slope = limit.row.reduce((s, a, i) => s + a * dx[i], 0);
            if (slope > 0 && -limit.offset / slope < first) {
                first = -limit.offset / slope;
                crossing = limit;
            }
        }
        if (crossing) {
            rows.push(crossing.row);
            values.push(crossing.offset);
            remaining.delete(crossing);
        } else {
            if (index < 0) break;
            const normal = new Array(x.length).fill(0);
            normal[index] = 1;
            rows.push(normal);
            values.push(offset);
            fixed.add(index);
        }
        const next = solve(rows, values);
        if (!next) break;
        solution = next;
    }
    return solution;
}

// Restore the real constraints after clipping an SQP step to the variable bounds.
export async function restoreSqpFeasibility(
    trial: number[], jacobian: number[][] | null, scales: number[], bounds: Bounds[],
    evaluate: ((x: number[]) => Promise<number[]>) & {
        batch?: ColumnBatch;
        linearize?: (x:number[],steps:number[],signed:number[])=>Promise<number[][]|null>;
        restore?:(...args:Parameters<Restoration>)=>Promise<ReturnType<Restoration>>;
    },
    exactEqualityStarts: ReadonlySet<number> = new Set(),
    maxPasses = 12,
    project?:typeof import('../rust-wasm/pkg/surface_origins.js').OptimizerLoop.project_limits,
): Promise<number[] | null> {
    const clamp = (value: number, i: number) => Math.min(bounds[i]?.max ?? Infinity, Math.max(bounds[i]?.min ?? -Infinity, value));
    if (project && evaluate.restore) {
        const result = await evaluate.restore(trial,jacobian,scales,bounds,exactEqualityStarts,maxPasses);
        if (result) return result.point;
    }
    let point = trial.slice();
    let residuals = await evaluate(point);
    const limitCount = jacobian?.length ?? residuals.length;
    let slopes = jacobian ?? [];
    // Aim just inside a violated bound so roundoff cannot keep a converging step outside.
    const inward = residuals.map(v => Math.min(1e-8, Math.abs(v) * 1e-6));
    let box:Float64Array|undefined, scale:Float64Array, padding:Float64Array, pairs:Uint32Array;
    for (let pass = 0; pass < maxPasses; pass++) {
        if (!residuals.length || residuals.length !== limitCount || !residuals.every(Number.isFinite)) return null;
        if (residuals.every(value => value <= 0)) return point;
        // The step may be far from where SQP calculated its Jacobian. Re-linearize locally
        // using only hard requirements, including one-sided differences at variable bounds.
        if (pass === (jacobian ? 1 : 0) || (pass > 0 && pass % 4 === 0)) {
            const steps=point.map((v,col)=>boundedDifferenceStep(v,
                1e-5*Math.max(1e-8,Math.abs(v),scales[col]),bounds[col]));
            const local=evaluate.linearize ? await evaluate.linearize(point,steps,residuals) : null;
            if (local && local.length===residuals.length &&
                local.every(row=>row.length===point.length && row.every(Number.isFinite))) {
                slopes=local;
            } else {
                slopes = residuals.map(() => point.map(() => 0));
                // Skip fixed cells. A missing batch slot is recomputed alone
                // in the original order, with the original signed denominator.
                const columns=steps.flatMap((step,i)=>step?[i]:[]);
                const probes=columns.map(i=>{
                    const p=point.slice();
                    p[i]+=steps[i];
                    return p;
                });
                const batch=await evaluate.batch?.(probes);
                for (const [index,col] of columns.entries()) {
                    const step=steps[col];
                    const sample=batch?.[index] ?? await evaluate(probes[index]);
                    if (sample.length !== residuals.length || !sample.every(Number.isFinite)) return null;
                    for (let row = 0; row < slopes.length; row++) slopes[row][col] = (sample[row] - residuals[row]) / step;
                }
            }
        }

        // Project all linearized limits together, so correcting the focal length can
        // preserve a previously satisfied equality. Clip every correction to the box.
        let next:number[];
        if (project) {
            if (!box) {
                box = Float64Array.from(point.flatMap((_,i)=>[bounds[i]?.min ?? -Infinity,bounds[i]?.max ?? Infinity]));
                scale = Float64Array.from(scales);
                padding = Float64Array.from(inward);
                pairs = Uint32Array.from(exactEqualityStarts);
            }
            const coefficients = new Float64Array(slopes.length*point.length);
            for (let i=0;i<slopes.length;i++) {
                if (slopes[i].length!==point.length) return null;
                coefficients.set(slopes[i],i*point.length);
            }
            const candidate=project(Float64Array.from(point),box,scale!,coefficients,
                Float64Array.from(residuals),padding!,pairs!);
            if (candidate.length!==point.length) return null;
            next=Array.from(candidate);
        } else {
            const delta = point.map(() => 0);
            for (let sweep = 0; sweep < 96; sweep++) {
                let changed = false;
                for (let row = 0; row < residuals.length; row++) {
                    const exact = exactEqualityStarts.has(row);
                    if (exactEqualityStarts.has(row - 1)) continue;
                    const gradient = slopes[row];
                    const offset = exact ? (residuals[row] - residuals[row + 1]) / 2
                        : residuals[row] + (residuals[row] > 0 ? inward[row] : 0);
                    const error = gradient.reduce((sum, g, i) => sum + g * delta[i], offset);
                    if ((!exact && error <= 0) || error === 0) continue;
                    const normal = gradient.map((g, i) => {
                        const { min, max } = bounds[i] ?? {};
                        const x = point[i] + delta[i];
                        return (min != null && x <= min && error * g > 0) || (max != null && x >= max && error * g < 0)
                            ? 0 : g * scales[i] ** 2;
                    });
                    const norm = normal.reduce((sum, v, i) => sum + v * gradient[i], 0);
                    if (!(norm > 0) || !Number.isFinite(norm)) continue;
                    for (let i = 0; i < delta.length; i++) {
                        const next = clamp(point[i] + delta[i] - error * normal[i] / norm, i) - point[i];
                        if (next !== delta[i]) changed = true;
                        delta[i] = next;
                    }
                }
                if (!changed) break;
            }
            next = point.map((v, i) => v + delta[i]);
        }
        if (pass > 0 && next.every((v, i) => v === point[i])) return null;
        point = next;
        residuals = await evaluate(point);
    }
    return residuals.length === limitCount && residuals.every(v => Number.isFinite(v) && v <= 0) ? point : null;
}
