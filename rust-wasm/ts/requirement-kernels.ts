import { getRustRayTracingWasmSync } from './raytracing/rust-raytracing-wasm.ts';

export const primaryMetricKeys = [
  'FL', 'EFL', 'BFL', 'IMD', 'OBJD', 'TSL', 'BEXP', 'EXPD', 'EXPP', 'ENPD', 'ENPP', 'ENPM',
  'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK', 'NA_OBJ', 'NA_IMG',
] as const;

export const dimensionOperations = {
  CTCT: 0, RADI: 1, SDIST: 2, EDGE: 3, EDGE_AIR: 4, GMIN: 5, GMAX: 5, GAP: 5,
  THIC: 6, RADI_ALL: 7, ALL_EDGE_ELEMENT: 8, ALL_EDGE_AIR: 9,
} as const;

export function requirementWasm() {
  if ((globalThis as any).__cooptDisableRequirementRustFirst) return null;
  return getRustRayTracingWasmSync();
}

// Optional per-operand diagnostics for regression tests. No model data is retained.
export function usedRequirementKernel(key: string) {
  const counters = (globalThis as any).__cooptRequirementKernels;
  if (counters) counters[key] = (counters[key] || 0) + 1;
}

export function transverseStatistics(series: any[]) {
  let length = 0;
  for (const item of series) if (Array.isArray(item?.points)) length += item.points.length;
  return rustStatistics('TA_RMS_UM', 'scalar', length, values => {
    let i = 0;
    for (const item of series) if (Array.isArray(item?.points)) {
      for (const point of item.points) values[i++] = Number(point?.transverseAberration);
    }
  });
}

export function rustStatistics(key: string, mode: 'scalar' | 'longitudinal' | 'spot',
    length: number, fill: (values: Float64Array) => void) {
  const run = requirementWasm()?.requirement_statistics;
  if (!run || !length) return null;
  try {
    const values = new Float64Array(length);
    fill(values);
    const result = run(values, mode === 'scalar' ? 0 : mode === 'longitudinal' ? 1 : 2);
    if (result.length !== 5 || !Number.isFinite(result[0]) || !result[0]) return null;
    usedRequirementKernel(key);
    return { count: result[0], sumSq: result[1], rms: result[2], deviation: result[3], diameter: result[4] };
  } catch { return null; }
}
