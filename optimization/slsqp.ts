import { cliKernel, cliSlsqp } from '../src/analysis/cli-engine';
import { preloadRustRayTracingWasm } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm';
import { currentExecution } from '../src/shared/execution';

type Sweep = {
    requirementScore: number;
    feasible: boolean;
    constraints: number[];
    residuals: number[];
    readings: Float64Array;
};

export type SlsqpRow = {
    index: number;  // Original row in the expanded table, including disabled rows.
    kind: 'objective' | 'equality' | 'band' | 'inequality';
};

type Sample = {
    x: number[];
    evaluation: Sweep;
    objective: number;
    values: Float64Array;
};

type Options = {
    x: number[];
    bounds: Array<{min?: number | null; max?: number | null} | undefined>;
    scales: number[];
    rows: SlsqpRow[];
    iterations: number;
    evaluate: (point: number[], trial: boolean) => Promise<Sweep | null>;
    publish: (sample: Sample, best: Sample | null, iteration: number) => Promise<void>;
    stopped: () => boolean;
};

// Preserve the sign of an exact equality. The editor has a comparison
// roundoff allowance on *both* faces, which cancels in the subtraction.
// The LSQ objective includes only soft residuals. The table total remains
// available in the original units for display and final verification.
export function slsqpSample(rows: SlsqpRow[], x: number[], e: Sweep | null): Sample | null {
    if (!e || !Number.isFinite(e.requirementScore) || !e.readings) return null;
    if (e.residuals.length !== rows.length) throw Error('SLSQP: incomplete operand sweep');
    const eq: number[] = [], ineq: number[] = [];
    let objective = 0, offset = 0;
    for (const [i, {index, kind}] of rows.entries()) {
        if (!Number.isFinite(e.readings[2 * index]) || !Number.isFinite(e.residuals[i])) return null;
        if (kind === 'objective') {
            objective += e.residuals[i] ** 2;
        } else if (kind === 'equality') {
            eq.push((e.constraints[offset] - e.constraints[offset + 1]) / 2);
            offset += 2;
        } else {
            ineq.push(-e.constraints[offset++]);
            if (kind === 'band') ineq.push(-e.constraints[offset++]);
        }
    }
    if (offset !== e.constraints.length) throw Error('SLSQP: constraint count mismatch');
    const values = new Float64Array(1 + eq.length + ineq.length);
    values[0] = objective;
    values.set(eq, 1);
    values.set(ineq, 1 + eq.length);
    return values.every(Number.isFinite) ? {x, objective, evaluation: e, values} : null;
}

const reasons: Record<number, string> = {
    0: 'converged', 2: 'too-many-equalities', 3: 'nnls-limit', 4: 'incompatible-constraints',
    5: 'singular-lsq', 6: 'singular-equalities', 7: 'rank-deficient', 8: 'no-descent',
    9: 'iteration-limit', 10: 'invalid-optical-sample', 11: 'invalid-problem', 12: 'stopped',
    13: 'boundary-unverified'
};

// Rust owns the work arrays, finite differences and line search. The host
// supplies one full-resolution optical measurement per requested point.
// A derivative probe must never become the accepted prescription.
export async function runSlsqp(options: Options) {
    const {x, bounds, scales, rows, iterations, evaluate, publish, stopped} = options;
    const api = await preloadRustRayTracingWasm();
    const Kernel = api?.Slsqp;
    if (!Kernel) throw Error('Rust SLSQP unavailable. co-opt を最新版に更新して再読み込みしてください。');
    if (!rows.length) throw Error('SLSQP: 有効な評価・制約がありません。 / No active operands.');
    const owner = currentExecution();
    const host = cliKernel();
    const engine = host || api?.native ? 'native-rust' : 'rust-wasm';
    const eq = rows.filter(r => r.kind === 'equality').length;
    const box = Float64Array.from(bounds.flatMap(b => [b?.min ?? -Infinity, b?.max ?? Infinity]));
    const limit = Math.min(iterations, 0x7fffffff);
    const state = host ? await cliSlsqp(host,x,box,scales,eq,limit,1e-11) :
        new Kernel(Float64Array.from(x), box, Float64Array.from(scales),eq,limit,1e-11);
    let mode = 11, iteration = 0, accepted = 0, evaluations = 0, backtracks = 0, restorations = 0, invalid = 0;
    let first: Sample | null = null, best: Sample | null = null, trial: Sample | null = null;
    const empty = new Float64Array(0);
    let last: Sample | null = null, refinements = 0;
    let refined = false;
    const accept = async (sample: Sample) => {
        if (sample.evaluation.feasible && (!best || sample.objective < best.objective)) best = sample;
        await publish(sample, best, iteration);
    };
    try {
        first = slsqpSample(rows, x, await evaluate(x, false));
        if (first) await accept(first);
        last = first;
        // An overall multiplier keeps a change of residual units from
        // producing a huge first step. Row weights remain relative.
        const normalization = first && first.objective > 0 ? first.objective : 1;
        const encode = (sample: Sample | null) => {
            if (!sample) return empty;
            const values = sample.values.slice();
            values[0] /= normalization;
            return values;
        };
        let input = encode(first);
        while (true) {
            if (stopped()) { mode = 12; break; }
            const reply = await state.advance(input);
            [mode, iteration, accepted, evaluations, backtracks, restorations, invalid] = reply;
            if (evaluations === 1) owner?.add({stage: 'Solver', engine});
            if (mode >= 0 && mode !== 1) break;
            const point = Array.from(reply.subarray(7));
            if (point.length !== x.length || !point.every(Number.isFinite)) throw Error('Invalid SLSQP point');
            if (mode === -2) {
                if (!trial || !point.every((v, i) => v === trial!.x[i])) throw Error('Invalid SLSQP acceptance');
                await accept(trial);
                last = trial;
                trial = null;
                input = empty;
            } else if (mode === -1 || mode === 1) {
                const sample = slsqpSample(rows, point, await evaluate(point, true));
                if (mode === 1) trial = sample;
                input = encode(sample);
            } else throw Error('Invalid SLSQP mode');
        }
        // SLSQP has a numerical tolerance. The editor tests the actual
        // limits. Never relabel a near miss as a feasible solution.
        if ((mode === 0 || mode === 9) && last && !last.evaluation.feasible) {
            let point: Sample = last;
            const violation = (p: Sample) => p.evaluation.constraints.reduce((v,c) => v + Math.max(0,c),0);
            for (let i = 0; i < (mode === 9 ? 8 : 3) && !stopped(); i++) {
                const candidate = Array.from(await state.refine(Float64Array.from(point.x), encode(point)));
                if (!candidate.length || candidate.every((v,j) => v === point.x[j])) break;
                refinements++;
                const sample = slsqpSample(rows, candidate, await evaluate(candidate, true));
                if (!sample) break;
                if (sample.evaluation.feasible) {
                    refined = true;
                    await accept(sample);
                    last = sample;
                    break;
                }
                if (violation(sample) >= violation(point)) break;
                point = sample;
            }
            if (!last.evaluation.feasible && mode === 0) mode = stopped() ? 12 : 13;
        }
    } catch (error) {
        if (!(error as {__cooptStop?: boolean})?.__cooptStop) throw error;
        mode = 12;
    } finally {
        await state.free();
    }
    return {
        first, best: best as Sample | null,
        stats: {mode, reason: reasons[mode] ?? 'unknown', engine, iteration, accepted, evaluations, refinements, refined,
            backtracks, restorations, invalid, equalities: eq,
            inequalities: rows.reduce((n, r) => n + (r.kind === 'band' ? 2 : Number(r.kind === 'inequality')), 0)}
    };
}

export function slsqpMessage(reason: string, feasible: boolean, ja = true): string {
    const messages: Record<string, [string, string]> = {
        'boundary-unverified': ['制約の境界を確認できませんでした。', 'Strict boundary check failed.'],
        'final-check-failed': ['最終検証で必須制約を満たしません。', 'Final feasibility check failed.'],
        'too-many-equalities': ['等式の数が変数の数を超えています。', 'More equalities than variables.'],
        'nnls-limit': ['非負最小二乗法の反復上限です。', 'NNLS iteration limit.'],
        'incompatible-constraints': ['線形化した制約を同時に満たせません。', 'Incompatible linearized constraints.'],
        'singular-lsq': ['最小二乗問題の行列が特異です。', 'Singular least-squares problem.'],
        'singular-equalities': ['等式制約が独立していません。', 'Singular equality constraints.'],
        'rank-deficient': ['制約の行列がランク落ちしています。', 'Rank-deficient constraint matrix.'],
        'no-descent': ['改善方向が見つかりません。', 'No descent direction.'],
        'iteration-limit': ['最大反復数に達しました。', 'Iteration limit reached.'],
        'invalid-optical-sample': ['評価できない光学条件があります。', 'Invalid optical evaluation.'],
        'invalid-problem': ['変数の範囲または問題サイズを確認してください。', 'Check variable bounds and problem size.'],
        'stopped': ['停止しました。', 'Stopped.']
    };
    const detail = messages[reason]?.[ja ? 0 : 1] ?? '';
    const tail = feasible ? (ja ? '適合した最良点を反映しました。' : 'Kept the best feasible point.')
        : (ja ? '適合する設計が得られず、開始時の設計を保持しました。' : 'No feasible point. Original design retained.');
    return 'SLSQP · ' + (detail + (ja ? '' : ' ') + tail).trim();
}
