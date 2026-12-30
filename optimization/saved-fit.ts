import { requirementTableScore } from './requirement-score';
import { requirementRole } from './sqp-spot-objective';

type Row = Record<string, any>;
export type SavedScore = {score:number; reqCount:number; failed:string[]; unmet:string[]};

function active(row:Row) {
  return row && row.rowType !== 'memo' && (row.enabled ?? true)
    && String(row.operand ?? '').trim() && Number(row.weight ?? 1) > 0;
}

// Missing, stale or incomplete rows must never turn into a zero penalty.
// Use the saved sampling and the table's own merit, without solver penalties.
export function checkSavedScore(requested:Row[], evaluated:Row[]):SavedScore {
  const expected = requested.filter(active);
  const actual = evaluated.filter(active);
  const failed:string[] = [], unmet:string[] = [];
  const {score,reqCount} = requirementTableScore(evaluated);
  expected.forEach((row,i) => {
    const r = actual[i];
    const label = [row.id,row.operand].filter(x=>x!=null).join(' ');
    if (!r || r.operand !== row.operand || String(r.id) !== String(row.id)
        || !['OK','NG'].includes(r.status) || !Number.isFinite(requirementTableScore([r]).score)) {
      failed.push(label);
    } else if (requirementRole(row)==='constraint' && r.status==='NG') {
      unmet.push(label);
    }
  });
  if (!failed.length && (expected.length!==reqCount || !Number.isFinite(score))) failed.push('Σ');
  return {score:failed.length ? NaN : score,reqCount,failed,unmet};
}

export function rejectFit(initial:SavedScore, candidate:SavedScore, hard:boolean, protectScore:boolean) {
  if (candidate.failed.length) return 'unverified';
  if (!Number.isFinite(initial.score)) return;
  if (hard && !initial.unmet.length && candidate.unmet.length) return 'limits';
  // An explicit preference for reaching feasibility can waive the score
  // guard only when this actually fixes all previously unmet hard limits.
  if (hard && !protectScore && initial.unmet.length && !candidate.unmet.length) return;
  const tolerance = 1e-10 * Math.max(1,Math.abs(initial.score));
  if (candidate.score > initial.score + tolerance) return 'worse';
}
