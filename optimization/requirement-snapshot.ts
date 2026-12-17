import { conditionResult, getScopeParamKey, type ConditionValue } from '../ui/editors/requirement-scope.ts';
import { displayRms } from './sqp-spot-objective.ts';

type Row = Record<string, any>;
type Reading = ConditionValue & {scenarioWeight?: number};
type Item = {req: Row; scenarioWeight?: number};

// Current is the representative measurement, while Score must account for
// every limit. A zero-target RMS objective is one pooled measurement.
export function summarizeRequirement(row: Row, cells: Reading[], weight: number) {
  const result = conditionResult(cells, row.op, displayRms(row));
  const {worst} = result;
  const ok = cells.every(c => c.violation != null && Number.isFinite(c.violation));
  const pooled = ok && result.rms && cells.length > 1;
  const current = pooled
    ? result.rmsValue ?? Math.sqrt(cells.reduce((sum, c) => sum + Number(c.current) ** 2, 0) / cells.length)
    : worst.current;
  const amount = !ok ? null : pooled ? Number(current) : worst.violation;
  const contribution = !ok ? null : pooled ? weight * Number(current)
    : cells.reduce((sum, c) => sum + weight * (c.scenarioWeight ?? 1) * Math.max(0, c.violation!), 0);
  return {id: row.id, operand: row.operand, configId: row.configId, ok, current, amount, contribution, result};
}

export type RequirementSnapshot = ReturnType<typeof summarizeRequirement>;

// Keep the two unrounded scalars already evaluated for each residual. The
// optimizer's residual alone loses the sign and all passing measurements.
// Build the table and matrix only when publishing a design.
export function requirementProgress(items: Item[], readings?: Float64Array) {
  if (!readings || readings.length !== 2 * items.length) return {};
  const groups = new Map<string, {row: Row; cells: Map<number, Reading>}>();
  for (let i = 0; i < items.length; i++) {
    const {req, scenarioWeight = 1} = items[i];
    const id = String(req.id ?? '');
    if (!id || !req.enabled || !req.operand || !(req.weight > 0) || !(scenarioWeight > 0)) continue;
    const group = groups.get(id) ?? {row: req, cells: new Map<number, Reading>()};
    const index = req.conditionIndex ?? 0;
    const value = readings[2*i], amount = readings[2*i+1];
    const valid = Number.isFinite(value) && Number.isFinite(amount);
    // Each condition contributes once, using its most restrictive scenario.
    const previous = group.cells.get(index);
    if (previous && (previous.violation == null ||
        (valid && previous.violation * (previous.scenarioWeight ?? 1) >= amount * scenarioWeight))) continue;
    const field = getScopeParamKey(req.operand, 'field');
    const wave = getScopeParamKey(req.operand, 'wavelength');
    group.cells.set(index, {
      field: field ? String(req[field] || '1') : '',
      wave: wave ? String(req[wave] || 'PRIMARY') : '',
      current: valid ? value : 'FAIL', violation: valid ? amount : null, scenarioWeight,
    });
    groups.set(id, group);
  }
  const requirementSnapshots = Array.from(groups.values(), ({row, cells}) =>
    summarizeRequirement(row, Array.from(cells.values()), row.weight));
  if (!requirementSnapshots.length) return {};
  const requirementScore = requirementSnapshots.reduce((sum, s) => sum + (s.contribution ?? NaN), 0);
  return {requirementSnapshots, requirementScore};
}
