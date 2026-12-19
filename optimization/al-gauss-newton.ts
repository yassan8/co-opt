// Minimize a damped Gauss–Newton model using augmented Lagrangian
// updates on its linearized limits. The nonlinear trial is checked separately.
// No KKT system is assembled: every solve is positive definite.
type Bound = { min?: number | null; max?: number | null };
type Solve = (matrix: number[][], rhs: number[]) => number[] | null;
export function boundedAlStep(
  x: number[], bounds: Bound[], hessian: number[][], gradient: number[], damping: number,
  normals: number[][], offsets: number[], equalities: ReadonlySet<number>, solve: Solve,
  kernel?:typeof import('../rust-wasm/pkg/surface_origins.js').OptimizerLoop.bounded_al,
): number[] | null {
  const n = x.length;
  if (kernel) {
    const dx=kernel(Float64Array.from(x),
      Float64Array.from(x.flatMap((_,i)=>[bounds[i]?.min ?? -Infinity,bounds[i]?.max ?? Infinity])),
      Float64Array.from(hessian.flat()),Float64Array.from(gradient),damping,
      Float64Array.from(normals.flat()),Float64Array.from(offsets),Uint32Array.from(equalities));
    return dx.length===n ? Array.from(dx) : null;
  }
  const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
  const diag = hessian.map((r, i) => Math.max(1e-15, r[i] + damping));
  // Scale each penalty by the sensitivity of the constraint in the
  // diagonal metric. This keeps e.g. mm and F-number on comparable terms.
  const limits = normals.flatMap((row, i) => {
    if (equalities.has(i - 1)) return [];
    const norm = row.reduce((s, v, j) => s + v * v / diag[j], 0);
    if (!(norm > 0)) return [];
    const exact = equalities.has(i);
    const offset = exact ? (offsets[i] - offsets[i + 1]) * 0.5 : offsets[i];
    return [{ row, offset, exact, mu: 10 / norm, dual: 0, active: exact || offset > 0 }];
  });
  let step = x.map(() => 0);
  for (let pass = 0; pass < 12; pass++) {
    const a = hessian.map((row, i) => row.map((v, j) => i === j ? v + damping : v));
    const b = gradient.map(v => -v);
    for (const { row, offset, mu, dual, active } of limits) {
      if (!active) continue;
      for (let i = 0; i < n; i++) {
        b[i] -= row[i] * (mu * offset + dual);
        for (let j = 0; j < n; j++) a[i][j] += mu * row[i] * row[j];
      }
    }
    // Fix the first intercepted box face and re-solve the remaining
    // variables. Simply clipping after solving can reverse the descent.
    const fixed = new Map<number, number>();
    for (;;) {
      const matrix = a.map((r, i) => r.map((v, j) => fixed.has(i) || fixed.has(j) ? Number(i === j) : v));
      const rhs = b.map((v, i) => {
        if (fixed.has(i)) return fixed.get(i)!;
        for (const [j, value] of fixed) v -= a[i][j] * value;
        return v;
      });
      const answer = solve(matrix, rhs);
      if (!answer || !answer.every(Number.isFinite)) return null;
      step = answer;
      let first = 1, index = -1, value = 0;
      for (let i = 0; i < n; i++) {
        if (fixed.has(i) || !step[i]) continue;
        const edge = step[i] < 0 ? bounds[i]?.min : bounds[i]?.max;
        if (edge == null) continue;
        const fraction = (edge - x[i]) / step[i];
        if (fraction >= 0 && fraction < first) {
          first = fraction;
          index = i;
          value = edge - x[i];
        }
      }
      if (index < 0) break;
      fixed.set(index, value);
    }
    let done = true;
    for (const limit of limits) {
      const c = limit.offset + dot(limit.row, step);
      const updated = limit.dual + limit.mu * c;
      limit.dual = limit.exact ? updated : Math.max(0, updated);
      const active = limit.exact || limit.dual > 0;
      if (active !== limit.active || (active && Math.abs(c) > 1e-8)) done = false;
      limit.active = active;
    }
    if (done) break;
  }
  return step;
}
