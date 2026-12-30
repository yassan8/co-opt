import type { OpdExitPupil, OpdReferenceMode } from '../../src/shared/contracts/optics';
import { limitCode, requirementWasm, usedRequirementKernel } from '../../rust-wasm/ts/requirement-kernels.ts';
import { OPERAND_DEFINITIONS } from './merit-function-inspector.ts';
import {isPhysicalMetric} from '../../data/physical-operands';

type Dimension = 'field' | 'wavelength';
type Row = Record<string, any>;

export function getScopeParamKey(operand: unknown, scope: Dimension): string | null {
  // Physical optics uses an explicit wavelength in nm or its saved source
  // spectrum. A wavelength row number must not overwrite this value.
  if(isPhysicalMetric(operand))return null;
  const params = OPERAND_DEFINITIONS[String(operand ?? '').trim()]?.parameters ?? [];
  for (const p of params) {
    const label = String(p.label ?? '').toLowerCase();
    const description = String(p.description ?? '').toLowerCase();
    if (scope === 'field'
      ? label.includes('field idx') || label.includes('object idx') || description.includes('object row')
      : label.includes('λ') || description.includes('source row')) return p.key;
  }
  return null;
}

// These operands already use ALL for one polychromatic measurement. EACH
// explicitly requests a separate evaluation at every wavelength.
const polychromatic = new Set([
  'FL', 'EFL', 'EFFL', 'PP1', 'PP2', 'BFL', 'IMD', 'BEXP', 'EXPD', 'EXPP',
  'ENPD', 'ENPP', 'ENPM', 'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK',
  'NA_OBJ', 'NA_IMG', 'MTFT', 'MTFS', 'MTFA',
]);
export const allWaves = (operand: string) => polychromatic.has(operand) ? 'EACH' : 'ALL';

function indices(scope: unknown, count: number, key: string | null, weighted = false) {
  const value = String(scope ?? '').trim().toUpperCase();
  if (!key || !value || value === 'DEFAULT') return [null];
  if (value === 'PRIMARY') return [''];
  if (weighted && value === 'ALL') return ['ALL_WEIGHTED'];
  if (value !== 'ALL' && value !== 'EACH') return [value];
  if (!count) throw new Error('No conditions to evaluate for ' + key);
  return Array.from({ length: count }, (_, i) => String(i + 1));
}

export function expandConditions(row: Row, base: Row, fieldCount: number, waveCount: number): Row[] {
  const f = getScopeParamKey(row.operand, 'field');
  const w = getScopeParamKey(row.operand, 'wavelength');
  const fields = indices(row.fieldScope, fieldCount, f);
  const waves = indices(row.wavelengthScope, waveCount, w, polychromatic.has(row.operand));
  const result: Row[] = [];
  for (const field of fields) for (const wave of waves) {
    const item = { ...base };
    if (f && field !== null) item[f] = field;
    if (w && wave !== null) item[w] = wave;
    result.push(item);
  }
  return result;
}

export type OpdCondition = { exitPupil: OpdExitPupil; radiusMm: number; referenceMode?: OpdReferenceMode };
export type ConditionValue = {
  field: string; wave: string; current: number | string; violation: number | null;
  blockedAt?: string; opd?: OpdCondition; failure?: string;
};
export type ConditionResult = { cells: ConditionValue[]; rms: boolean; worst: ConditionValue; rmsValue?: number };

export function conditionResult(cells: ConditionValue[], op: string, rms: boolean): ConditionResult {
  const evaluate = requirementWasm()?.requirement_conditions;
  if (evaluate && cells.length > 1) {
    const pairs = new Float64Array(2*cells.length);
    cells.forEach((cell,i) => {
      pairs[2*i] = Number(cell.current);
      pairs[2*i+1] = cell.violation ?? NaN;
    });
    const [worst,value] = evaluate(pairs, limitCode(op));
    if (Number.isInteger(worst) && cells[worst]) {
      usedRequirementKernel('conditions');
      return { cells, rms, worst: cells[worst], rmsValue:value };
    }
  }
  // A failed trace always wins. For passing inequalities show the closest limit.
  const worst = cells.reduce((a, b) => {
    if (a.violation == null) return a;
    if (b.violation == null) return b;
    if (b.violation !== a.violation) return b.violation > a.violation ? b : a;
    if (op === '>=') return b.current < a.current ? b : a;
    return b.current > a.current ? b : a;
  });
  return { cells, rms, worst };
}

// Only merge an exact Cartesian product. Keep the other parameters, weights,
// comparisons and constraint roles intact. Never silently retarget a formula.
export function canCombine(rows: Row[], selection: number[], fields: number, waves: number): boolean {
  if (selection.length < 2 || selection.length !== fields * waves) return false;
  const first = rows[selection[0]];
  const f = getScopeParamKey(first.operand, 'field');
  const w = getScopeParamKey(first.operand, 'wavelength');
  if (!f || !w) return false;
  const same = ['operand','enabled','configId','sqpRole','op','target','tol','weight',
    'param1','param2','param3','param4','param5'].filter(k => k !== f && k !== w);
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const i of selection) {
    const row = rows[i];
    if (same.some(k => String(first[k] ?? '') !== String(row[k] ?? ''))) return false;
    const field = Number(row.fieldScope);
    const wave = Number(row.wavelengthScope);
    if (!Number.isInteger(field) || field < 1 || field > fields ||
        !Number.isInteger(wave) || wave < 1 || wave > waves) return false;
    seen.add(field + '/' + wave);
    ids.add(String(row.id));
  }
  return seen.size === selection.length && !rows.some(row => row.operand === 'REQMATH' &&
    (ids.has(String(row.param1)) || ids.has(String(row.param3))));
}
