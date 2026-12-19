// A completed evaluation is output, not another change to the prescription.
// Keep a single input fingerprint per open optimizer and never poll the ray tracer.
import { displayRms, isRmsMinimum, requirementRole } from './sqp-spot-objective';

// Weighting by the reciprocal contribution downweights large misses and
// cannot handle a satisfied inequality. Use the assessed status directly.
export function priorityWeight(row: Record<string, any>): number | undefined {
  if (!row || row.rowType === 'memo' || !(row.enabled ?? true) || !String(row.operand ?? '').trim()
      || displayRms(row) || (row.status !== 'OK' && row.status !== 'NG')) return;
  const weight = String(row.weight ?? '').trim() ? Number(row.weight) : 1;
  if (!(weight > 0) || !Number.isFinite(weight) || !Number.isFinite(row._violation)
      || !Number.isFinite(row._contribution)) return;
  return row.status === 'NG' ? 1 : 0.1;
}

export function formatRequirementScore(value: number) {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  return magnitude >= 1e5 || (magnitude > 0 && magnitude < 1e-5)
    ? value.toExponential(4) : value.toFixed(6);
}

export function requirementTableScore(rows: any[], hardLimits = false): {
  score: number;
  reqCount: number;
  measuredRms?: true;
} {
  const active = (Array.isArray(rows) ? rows : []).filter(r => r && r.rowType !== 'memo' && (r.enabled ?? true)
    && String(r.operand ?? '').trim() && Number.isFinite(Number(r.weight ?? 1)) && Number(r.weight ?? 1) > 0);
  const reqCount = active.length;
  const unavailable = { score: Number.NaN, reqCount };
  if (!reqCount) return unavailable;
  let sum = 0;
  for (const r of active) {
    const raw = Object.prototype.hasOwnProperty.call(r, '_contribution') ? r._contribution : r.score;
    if (raw == null || String(raw).trim() === '' || !Number.isFinite(Number(raw))
        || /^(pending|fail|error)$/i.test(String(r.status ?? '').trim())) return unavailable;
    sum += Math.max(0, Number(raw));
  }
  if (hardLimits) {
    const soft = active.filter(r => !['=', '<=', '>='].includes(r.op) || requirementRole(r) !== 'constraint');
    // For a single RMS objective the requirements table already combines
    // the fields and wavelengths. Do not add focal length or F/# to microns.
    if (soft.length === 1 && isRmsMinimum(soft[0]) && soft[0].current != null
        && String(soft[0].current).trim() !== ''
        && Number.isFinite(Number(soft[0].current))) return { score: Number(soft[0].current), reqCount, measuredRms: true };
  }
  return { score: Number.isFinite(sum) ? sum : Number.NaN, reqCount };
}

const outputs = new Set(['current', 'status', 'score', '_contribution', '_violation', 'rationaleHeight', 'rationale']);
export function requirementInputs(project: any, rows: any[]) {
  // An editor can publish the same input repeatedly while updating its DOM.
  // Exclude result columns and save metadata, but retain lens revisions, shape
  // coefficients, all configurations, sources, objects and evaluation parameters.
  const requirements = rows.map(row => Object.fromEntries(
    Object.entries(row ?? {}).filter(([k]) => !outputs.has(k))));
  const { activeConfigId, source, configurations, optimizationRules, systemData, pupilRule } = project ?? {};
  return JSON.stringify({activeConfigId, source, systemData, pupilRule, optimizationRules, requirements,
    configurations: configurations?.map(({metadata, meritFunction, ...data}: any) => data)});
}

type Options = {
  host: any;
  readProject: () => any;
  finished: boolean;
  stopped: () => boolean;
  publish: (rows: any[], changed: boolean) => void;
};

export function observeRequirementScore({host, readProject, finished, stopped, publish}: Options) {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let revision = 0;
  let terminal = finished;
  const snapshot = () => {
    const project = readProject();
    const editor = host.systemRequirementsEditor;
    const data = editor?.getData?.() ?? project?.systemRequirements;
    const rows = Array.isArray(data) ? data : [];
    return {editor, rows, key: requirementInputs(project, rows)};
  };
  const initial = snapshot();
  let key = initial.key;
  const inactive = () => closed || stopped();
  const evaluate = async () => {
    timer = undefined;
    if (inactive() || busy) return;
    const current = snapshot();
    const id = revision;
    key = current.key;
    busy = true;
    try {
      let rows = current.rows;
      if (rows.length) {
        if (current.editor?.evaluateAndUpdateNow) {
          // Join an evaluation already in progress instead of queuing a
          // second sweep of the same fields and wavelengths.
          const previous = current.editor._evaluationPromise;
          if (previous) await previous;
          if (inactive() || id !== revision) return;
          if (!previous || current.editor.getData().some((row: any) => row.status==='Pending')) {
            await current.editor.evaluateAndUpdateNow({reason:'optimize-window-prerun', forceSilent:true, silent:true});
          }
          rows = current.editor.getData();
        } else if (host.__cooptDisplayRequirements) {
          rows = await host.__cooptDisplayRequirements(rows, current.key);
        } else if (host.__cooptEvaluateCommittedRequirements) {
          rows = await host.__cooptEvaluateCommittedRequirements(rows);
        }
      }
      if (inactive() || id !== revision) return;
      const latest = snapshot();
      if (latest.key !== key) { changed(); return; }
      if (!terminal) publish(rows, false);
    } catch (error) {
      if (!inactive()) console.warn('[Optimize] Unable to read the initial requirements', error);
    } finally {
      busy = false;
      if (!inactive() && id !== revision) schedule();
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!busy) timer = setTimeout(evaluate, 140);
  };
  const changed = () => {
    if (inactive()) return;
    const next = snapshot();
    if (next.key === key) return;
    key = next.key;
    revision++;
    terminal = false;
    publish([], true);
    schedule();
  };
  const completed = () => {
    if (inactive() || busy || terminal) return;
    const latest = snapshot();
    if (key !== latest.key) { changed(); return; }
    // This is a one-way notification. Only read results here.
    if (latest.editor && Number.isFinite(requirementTableScore(latest.rows).score)) {
      clearTimeout(timer);
      timer = undefined;
      publish(latest.rows, false);
    }
  };
  const events = ['coopt:system-configurations-updated', 'coopt:requirements-data-changed', 'coopt:project-replaced'];
  const dispose = () => {
    closed = true;
    clearTimeout(timer);
    for (const event of events) host.removeEventListener(event, changed);
    host.removeEventListener('coopt:requirements-updated', completed);
    window.removeEventListener('pagehide', dispose);
  };
  for (const event of events) host.addEventListener(event, changed);
  host.addEventListener('coopt:requirements-updated', completed);
  window.addEventListener('pagehide', dispose);
  if (!terminal) {
    // Only reuse measurements for which the live editor still has the
    // matching evaluation. A saved score may refer to an older prescription.
    const {rows, editor} = initial;
    const reusable = editor?.getConditionResult && Number.isFinite(requirementTableScore(rows).score)
      && rows.every((row: any) => !row?.operand || row.enabled === false || row.rowType === 'memo'
        || Number(row.weight ?? 1) <= 0 || editor.getConditionResult(row.id));
    if (reusable) publish(rows, false);
    if (!reusable || editor._evaluationPromise) schedule();
  }
  return dispose;
}
