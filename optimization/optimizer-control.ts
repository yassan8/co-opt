import type { OptimizerLoop } from '../rust-wasm/pkg/surface_origins.js';
import { buildSqpLineSearchAlphas } from './sqp-step-lookahead.ts';

type Kernel = typeof OptimizerLoop | undefined;

// Each invocation owns a separate state, including nested Global searches.
// A break, cancellation or rejected optical evaluation also frees WASM storage.
export function* iterations(core: Kernel, limit: number, stopped = () => false,
    elapsed = () => 0, deadline = Infinity) {
  const run = core ? new core(Math.min(limit, 0x7fffffff)) : undefined;
  try {
    for (let index = 0; ; index++) {
      const i = run ? run.next_iteration(stopped(), elapsed(), deadline)
        : index < limit && !stopped() && elapsed() < deadline ? index : -1;
      if (i < 0) return;
      yield { index: i, run };
    }
  } finally {
    run?.free();
  }
}

export function* factors(run: OptimizerLoop | undefined, count: number, ahead: boolean,
    accepted: () => boolean, allowAhead: () => boolean) {
  if (!run) {
    yield* buildSqpLineSearchAlphas(count, ahead);
    return;
  }
  run.start_search(count, ahead);
  for (;;) {
    const a = run.next_alpha(accepted(), allowAhead());
    if (!(a > 0)) return;
    yield a;
  }
}

export function updateColumns(core: Kernel, matrix: number[][], base: number[], probe: number[],
    steps: Record<number, number>, cols: number[], supports?: number[][] | null) {
  const r0 = Float64Array.from(base);
  const r1 = Float64Array.from(probe);
  for (const col of cols) {
    const h = steps[col];
    if (!h || !Number.isFinite(h)) continue;
    const support = supports?.[col] ?? [];
    const slopes = core?.difference_columns(r0, r1, h, Uint32Array.from(support));
    const count = support.length || Math.min(r0.length, r1.length);
    for (let i = 0; i < count; i++) {
      const row = support.length ? support[i] : i;
      if (row < 0 || row >= r1.length || row >= matrix.length) continue;
      const value = slopes ? slopes[i] : (probe[row] - base[row]) / h;
      matrix[row][col] = Number.isFinite(value) ? Math.max(-1e12, Math.min(1e12, value)) : 0;
    }
  }
}

export function rustBoxStep(core: Kernel, x: number[], bounds: {min?: number; max?:number}[],
    h: number[][], g: number[], a: number[][], c: number[], limits: {row:number[]; offset:number}[], damping: number) {
  if (!core) return null;
  const vector = (values: number[]) => Float64Array.from(values);
  const packed = core.box_qp(vector(x), vector(x.map((_,i)=>bounds[i]?.min ?? -Infinity)),
    vector(x.map((_,i)=>bounds[i]?.max ?? Infinity)), vector(h.flat()), vector(g),
    vector(a.flat()), vector(c), vector(limits.flatMap(l=>l.row)), vector(limits.map(l=>l.offset)), damping);
  return packed.length === x.length + 1
    ? { dx: Array.from(packed.subarray(0,x.length)), predictedReduction: packed[x.length] }
    : null;
}
