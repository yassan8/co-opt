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

export const limitCode = (op: unknown) => op === '<=' ? 1 : op === '>=' ? 2 : 0;

// One IPC call for every field/wavelength of one requirement. A missing cell
// takes precedence. Consumers must never feed a failed trace to Number(null).
export function rustLimits(current: Float64Array, operator: unknown, target: number, tolerance: number, weight = 1) {
  const evaluate = requirementWasm()?.requirement_limits;
  if (!evaluate || !current.length) return null;
  const mode = limitCode(operator);
  const result = evaluate(current, mode, target, tolerance, weight);
  if (result.length !== current.length * 6) return null;
  usedRequirementKernel('limits');
  return {
    violationAt: (i: number) => result[6*i],
    scoreAt(i: number) {
      const p = i * 6;
      return {
        amount: result[p], margin: result[p + 1], contribution: result[p + 2], residual: result[p + 3],
        constraints: mode ? [result[p + 4]] : [result[p + 4], result[p + 5]],
      };
    },
  };
}

export function rustScore(current: number, op: unknown, target: number, tol: number, weight = 1) {
  if (!Number.isFinite(current)) return null;
  return rustLimits(Float64Array.of(current), op, target, tol, weight)?.scoreAt(0);
}

export function rustChiefAngle(dx: number, dy: number, dz: number) {
  const run = requirementWasm()?.requirement_chief_angle;
  if (!run) return null;
  const angle = run(dx, dy, dz);
  if (!Number.isFinite(angle)) return null;
  usedRequirementKernel('CRA_DEG');
  return angle;
}

export function rustSpotMetric(points: any[], chiefX: number, chiefY: number, kind: string, units: 'mm'|'um') {
  const run = requirementWasm()?.requirement_spot;
  if (!run || !points?.length) return null;
  const xy = new Float64Array(points.length * 2);
  for (let i=0; i<points.length; i++) {
    xy[2*i] = Number((units === 'mm' ? points[i]?.x : points[i]?.xUm) ?? NaN);
    xy[2*i+1] = Number((units === 'mm' ? points[i]?.y : points[i]?.yUm) ?? NaN);
  }
  const result = run(xy, chiefX, chiefY, units === 'mm' ? 1000 : 1);
  if (result.length !== 2) return null;
  usedRequirementKernel('SPOT_SIZE');
  return kind === 'diameter' || kind === 'dia' ? result[1] : result[0];
}

export function rustSpherical(points: Array<{pupilCoordinate:number; longitudinalAberration:number}>) {
  const run = requirementWasm()?.requirement_endpoints;
  if (!run) return null;
  const samples = new Float64Array(points.length * 2);
  for (const [i,p] of points.entries()) {
    samples[2*i] = p.pupilCoordinate;
    samples[2*i+1] = p.longitudinalAberration;
  }
  const result = run(samples,0);
  if (result.length !== 2) return NaN;
  usedRequirementKernel('SA');
  return result[1];
}

export function rustMtf(key:string, t:number, s:number) {
  const run = requirementWasm()?.requirement_mtf;
  if (!run) return null;
  const value = run(t,s,key === 'MTFT' ? 1 : key === 'MTFS' ? 2 : 0);
  if (Number.isFinite(value)) usedRequirementKernel(key);
  return value;
}

export function rustSeidelSum(key:string, values:number[]) {
  const run = requirementWasm()?.requirement_seidel_sum;
  if (!run) return values.length ? values.reduce((sum, v) => sum + v, 0) : NaN;
  const total = run(Float64Array.from(values));
  if (Number.isFinite(total)) usedRequirementKernel(key);
  return total;
}

function runZernikeGrid(grid:Array<Array<number|null>>, size:number, wavelength:number, input:unknown, compare:boolean):Float64Array|null {
  const run = requirementWasm()?.requirement_zernike;
  if (!run) return null;
  const selector = String(input ?? '').trim().toUpperCase() || '0';
  if (!/^N?\d+$/.test(selector) || !Number.isInteger(size) || size < 4 || size > 4096) return new Float64Array();
  const noll = selector.startsWith('N');
  const index = Number(noll ? selector.slice(1) : selector);
  const values = new Float64Array(size * size);
  for (let iy = 0; iy < size; iy++) {
    for (let ix = 0; ix < size; ix++) {
      values[iy * size + ix] = Number(grid[iy]?.[ix] ?? NaN);
    }
  }
  const g = globalThis as any;
  const options = Float64Array.of(index, Number(noll),
    g.__ZERNIKE_REMOVE_OUTLIERS === false ? 0 : g.__ZERNIKE_OUTLIER_SIGMA ?? 6,
    g.__ZERNIKE_OUTLIER_MIN_ABS ?? 0, g.__ZERNIKE_OUTLIER_MIN_POINTS ?? 20,
    g.__ZERNIKE_ORDER_FACTOR ?? 3, Number(g.__REMOVE_ASYMMETRIC_ZERNIKE_FOR_ONAXIS === true),...(compare?[1]:[]));
  const result = run(values, size, wavelength, options);
  if (result.length < 3 || !Number.isFinite(result[0])) return new Float64Array();
  return result;
}

// The eighth flag opts in to the comparison payload. Ordinary merit function
// evaluations retain the coefficient-only format and allocation cost.
export function compareZernikeGrid(grid:Array<Array<number|null>>, size:number, wave:number, field:number) {
  const data=runZernikeGrid(grid,size,wave,'0',true);
  if(!data) return null;
  const statsStart=data.length-size*size-10;
  const terms=statsStart-3;
  if(terms<6 || terms>45 || !data.subarray(0,statsStart+10).every(Number.isFinite)) return null;
  const measured=data[statsStart], used=data[2];
  if(measured<used || !Number.isInteger(measured) || measured>size*size) return null;
  const stats=[0,1,2].map(i=>{
    const k=statsStart+1+3*i;
    return {rms:data[k],pv:data[k+1],peak:data[k+2]};
  });
  return {rms:data[0],used,coefficients:Array.from(data.subarray(3,statsStart)),wave,field,
    size,grid,measured,stats,fitted:data.subarray(statsStart+10)};
}
export type ZernikeComparison=NonNullable<ReturnType<typeof compareZernikeGrid>>;

export function fitZernikeGrid(grid:Array<Array<number|null>>, size:number, wavelength:number, input:unknown='0') {
  return runZernikeGrid(grid,size,wavelength,input,false);
}

export function rustZernike(grid:Array<Array<number|null>>, size:number, wavelength:number, input:unknown, unit:string) {
  const result=fitZernikeGrid(grid,size,wavelength,input);
  if (!result) return null;
  if (!result.length) return NaN;
  usedRequirementKernel('ZERN_COEFF');
  return result[unit === 'um' ? 1 : 0];
}
