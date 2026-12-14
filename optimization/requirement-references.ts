import { conditionResult, type ConditionValue } from '../ui/editors/requirement-scope.ts';
import { displayRms } from './sqp-spot-objective.ts';

type Row = Record<string, any>;

// One journal per candidate. Row IDs are global within a design, but the same
// row can be sampled in several scenarios. Never reuse a previous candidate,
// a different scenario, an unevaluated row or a single cell of a scoped row.
export function referencePass(rows: Row[]) {
  const dependencies = new Set<string>();
  for (const { operand, param1, param3 } of rows) {
    if (operand !== 'REQMATH') continue;
    dependencies.add(String(param1 ?? '').trim());
    dependencies.add(String(param3 ?? '').trim());
  }
  dependencies.delete('');
  if (!dependencies.size) return null;
  const scenarios = new Map<string, Map<string, { row: Row; cells: ConditionValue[] }>>();
  function value(id: string, scenario: string) {
    const data = scenarios.get(scenario)?.get(id);
    if (!data || !data.cells.length || data.cells.some(c => c.violation === null)) return;
    const { cells, row } = data;
    const result = conditionResult(cells, row.op, displayRms(row));
    if (result.rms && cells.length > 1) {
      return result.rmsValue ?? Math.sqrt(cells.reduce((s,c) => s + Number(c.current)**2, 0) / cells.length);
    }
    return Number(result.worst.current);
  }
  return {
    bind(row: Row, operand: Row, scenario?: string | null) {
      if (row.operand !== 'REQMATH') return;
      const currentById = new Map<string, number>();
      for (const p of [row.param1, row.param3]) {
        const id = String(p ?? '').trim();
        const v = value(id, String(scenario ?? ''));
        if (v !== undefined && Number.isFinite(v)) currentById.set(id, v);
      }
      operand.__reqRowId = row.id;
      operand.__reqEvaluationState = { currentById };
    },
    record(row: Row, scenario: string | null, current: number, violation: number | null) {
      const id = String(row.id ?? '').trim();
      if (!dependencies.has(id)) return;
      const sid = String(scenario ?? '');
      let state = scenarios.get(sid);
      if (!state) scenarios.set(sid, state = new Map());
      let entry = state.get(id);
      if (!entry) state.set(id, entry = {row, cells: []});
      entry.cells.push({field:'', wave:'', current, violation});
    }
  };
}
