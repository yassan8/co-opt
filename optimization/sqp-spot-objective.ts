export function isRmsMinimum(req: any): boolean {
  const rmsSpot = ['SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT'].includes(req.operand)
    && ['rms', ''].includes(String(req.param3 ?? '').trim().toLowerCase());
  return (rmsSpot || req.operand === 'TA_RMS_UM') && ['<=', '='].includes(req.op)
    && Number(req.target ?? 0) === 0 && Number(req.tol ?? 0) === 0;
}

// An unsigned RMS with zero target/tolerance normally means "minimize".
// Restore feasibility only for actual limits, including explicit zero limits.
export function requirementRole(req: any): 'objective' | 'constraint' {
  if (req.sqpRole === 'constraint' || req.sqpRole === 'objective') return req.sqpRole;
  return req.op === '=' || isRmsMinimum(req) ? 'objective' : 'constraint';
}

export function displayRms(req: any): boolean {
  return isRmsMinimum(req) && requirementRole(req) === 'objective';
}

// If all soft objectives minimize RMS spot radii, the least-squares
// model and the acceptance test should rank designs in the same order.
// One expanded field/wavelength/scenario is one weighted observation.
export function spotRmsWeight(items: any[], isLimit: (row: any) => boolean): number {
  let total = 0;
  for (const { req, scenarioWeight } of items) {
    if (!req?.enabled || isLimit(req)) continue;
    const weight = Math.max(0, Number(req.weight ?? 1)) * Math.max(0, Number(scenarioWeight ?? 1));
    if (!weight) continue;
    if (!isRmsMinimum(req)) return 0;
    total += weight;
  }
  return total;
}

type Bounds = { min: number | null; max: number | null };

// A design started outside several bounds can collapse onto a corner
// when projected. Try one interior start as well, only for such designs.
export function interiorStart(x: number[], bounds: Bounds[], minOutside = 2): number[] | null {
  let outside = 0;
  const center = x.map((v, i) => {
    const { min, max } = bounds[i];
    if (min == null || max == null || !Number.isFinite(min) || !Number.isFinite(max) || min >= max) return v;
    if (v < min || v > max) outside++;
    return min * 0.5 + max * 0.5;
  });
  return outside >= minOutside ? center : null;
}
