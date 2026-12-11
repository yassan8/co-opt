import { equalityTolerance } from '../data/requirement-comparison.ts';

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

// Restore the real constraints after clipping an SQP step to the variable bounds.
export async function restoreSqpFeasibility(
    trial: number[], jacobian: number[][], scales: number[], bounds: Bounds[],
    evaluate: (x: number[]) => Promise<number[]>, exactEqualityStarts: ReadonlySet<number> = new Set(),
): Promise<number[] | null> {
    const clamp = (value: number, i: number) => Math.min(bounds[i]?.max ?? Infinity, Math.max(bounds[i]?.min ?? -Infinity, value));
    let point = trial.slice();
    let slopes = jacobian;
    let residuals = await evaluate(point);
    // Aim just inside a violated bound so roundoff cannot keep a converging step outside.
    const inward = residuals.map(v => Math.min(1e-8, Math.abs(v) * 1e-6));
    for (let pass = 0; pass < 12; pass++) {
        if (!residuals.length || residuals.length !== slopes.length || !residuals.every(Number.isFinite)) return null;
        if (residuals.every(value => value <= 0)) return point;
        // The step may be far from where SQP calculated its Jacobian. Re-linearize locally
        // using only hard requirements, including one-sided differences at variable bounds.
        if (pass === 1 || pass === 4 || pass === 8) {
            slopes = residuals.map(() => point.map(() => 0));
            for (let col = 0; col < point.length; col++) {
                const h = 1e-5 * Math.max(1e-8, Math.abs(point[col]), scales[col]);
                const probe = point.slice();
                probe[col] = clamp(point[col] + h, col);
                if (probe[col] === point[col]) probe[col] = clamp(point[col] - h, col);
                const step = probe[col] - point[col];
                if (!step) continue;
                const sample = await evaluate(probe);
                if (sample.length !== residuals.length || !sample.every(Number.isFinite)) return null;
                for (let row = 0; row < slopes.length; row++) slopes[row][col] = (sample[row] - residuals[row]) / step;
            }
        }

        // Project all linearized limits together, so correcting the focal length can
        // preserve a previously satisfied equality. Clip every correction to the box.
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
        const next = point.map((v, i) => v + delta[i]);
        if (pass > 0 && next.every((v, i) => v === point[i])) return null;
        point = next;
        residuals = await evaluate(point);
    }
    return residuals.length === jacobian.length && residuals.every(v => Number.isFinite(v) && v <= 0) ? point : null;
}
