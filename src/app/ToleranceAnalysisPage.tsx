import { primaryTraceRows } from '../../data/optical-subsystems.ts';
import { ParaxialEstimate, usesVertexPower } from '../ui/components/ParaxialEstimate';
import { AnalysisRunButton } from './AnalysisRunButton';
import { AnalysisOptions } from './AnalysisOptions';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, currentExecution } from '../shared/execution';
import { usePupilSampling } from './AnalysisGridSamplingField';
import { analysisProgress, toleranceLabel, metricText } from '../shared/analysis-language';
import { preloadRustRayTracingWasm } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText } from '../shared/ui-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultToleranceStudy,
  getToleranceVariableValue,
  listToleranceCandidates,
  normalizeToleranceStudy,
  resultSummary,
  runMonteCarloTolerance,
  runSensitivityAnalysis,
  sensitivityContributionFractions,
  setToleranceVariableValue,
  type MonteCarloToleranceResult,
  type SensitivityAnalysisResult,
  type ToleranceCompensatorSpec,
  type ToleranceParameterSpec,
  type ToleranceProgress,
  type ToleranceStudy,
} from '../../analysis/tolerance-study.ts';
import {
  evaluateRequirementsForToleranceCandidate,
  evaluateRequirementsForToleranceCandidates,
} from '../../analysis/tolerance-requirements-adapter.ts';
import { loadSystemConfigurations, saveSystemConfigurations, type SystemConfiguration } from '../../data/table-configuration.ts';
import { loadTableData as loadSystemRequirementsTableData } from '../../data/table-system-requirements.ts';
import type { ToleranceVariableDescriptor } from '../../optimization/design-variables.ts';
import { selectEngineeringRunRequirements } from '../../analysis/engineering-requirement-selection.ts';
import { getBestHost } from './PsfAnalysisPage.tsx';
import './ToleranceAnalysisPage.css';

type AnalysisResult = SensitivityAnalysisResult | MonteCarloToleranceResult;
export type EngineeringAnalysisMode = 'sensitivity' | 'tolerance';

const clone = <T,>(value: T): T => {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
};

const finite = (value: unknown, fallback = 0): number => Number.isFinite(Number(value)) ? Number(value) : fallback;
const percent = (value: number): string => `${(100 * value).toFixed(value >= 0.995 || value <= 0.005 ? 1 : 1)}%`;
const formatNumber = (value: unknown, digits = 5): string => {
  if (value === null || value === undefined || value === '') return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  if (numeric !== 0 && (Math.abs(numeric) < 1e-4 || Math.abs(numeric) >= 1e5)) return numeric.toExponential(3);
  return numeric.toFixed(digits).replace(/\.?0+$/, '');
};

function readSystemConfig(host: any): SystemConfiguration {
  let loaded: SystemConfiguration | null = null;
  try {
    const value = host?.ConfigurationManager?.loadSystemConfigurations?.();
    if (value?.configurations) loaded = clone(value);
  } catch (_) {}
  const snapshot = loaded ?? clone(loadSystemConfigurations());
  if (!Array.isArray(snapshot.systemRequirements) || snapshot.systemRequirements.length === 0) {
    let fallbackRequirements: any[] = [];
    try {
      const liveRows = host?.systemRequirementsEditor?.getData?.();
      if (Array.isArray(liveRows) && liveRows.length > 0) fallbackRequirements = liveRows;
    } catch (_) {}
    if (fallbackRequirements.length === 0) {
      try {
        const persistedRows = loadSystemRequirementsTableData();
        if (Array.isArray(persistedRows) && persistedRows.length > 0) fallbackRequirements = persistedRows;
      } catch (_) {}
    }
    if (fallbackRequirements.length > 0) snapshot.systemRequirements = clone(fallbackRequirements);
  }
  return snapshot;
}

function saveSystemConfig(host: any, value: SystemConfiguration): void {
  const snapshot = clone(value);
  try {
    if (host?.ConfigurationManager?.saveSystemConfigurations) host.ConfigurationManager.saveSystemConfigurations(snapshot);
    else saveSystemConfigurations(snapshot);
  } catch (_) {
    saveSystemConfigurations(snapshot);
  }
  try { host?.dispatchEvent?.(new CustomEvent('coopt:system-configurations-updated', { detail: { source: 'tolerance-analysis' } })); } catch (_) {}
}

function suggestedTolerance(variable: ToleranceVariableDescriptor): number {
  const magnitude = Math.abs(variable.value);
  if (variable.category === 'radius') return Math.max(0.001, magnitude * 0.001);
  if (variable.category === 'thickness') return 0.02;
  if (variable.category === 'material') return /abbe/i.test(variable.key) ? 0.5 : 0.0005;
  if (variable.category === 'asphere') return Math.max(1e-10, magnitude * 0.01);
  if (variable.category === 'decenter' || variable.category === 'position') return 0.01;
  if (variable.category === 'tilt') return 0.05;
  if (variable.category === 'aperture') return 0.02;
  return Math.max(0.001, magnitude * 0.001);
}

function parameterFromCandidate(variable: ToleranceVariableDescriptor): ToleranceParameterSpec {
  const tolerance = suggestedTolerance(variable);
  return {
    id: `tol-param-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    enabled: true,
    configId: String(variable.configId ?? ''),
    variableRef: variable.id,
    label: variable.label,
    unit: variable.unit,
    minusTolerance: tolerance,
    plusTolerance: tolerance,
    distribution: 'normal',
    sigmaMode: 'three-sigma',
  };
}

function isSuggestedLensDefault(variable: ToleranceVariableDescriptor): boolean {
  if (variable.category === 'radius' || variable.category === 'thickness') return true;
  if (variable.category === 'material') return Number.isFinite(variable.value) && variable.value > 0;
  // Do not turn every unused conic/asphere coefficient into a study variable.
  // A non-zero prescription is included; a zero coefficient can still be
  // added explicitly when its manufacturing tolerance is intentional.
  // Never auto-select a complete NURBS control net or fixed shape terms.
  if (variable.key.startsWith('shape/')) return false;
  if (variable.category === 'asphere') return Math.abs(variable.value) > 0;
  return variable.category === 'decenter' || variable.category === 'tilt';
}

function automaticEngineeringMonitor(systemConfig: SystemConfiguration, sampling:number): any {
  return {
    id: '__engineering-auto-mtfa',
    enabled: true,
    analysisMonitor: true,
    operand: 'MTFA',
    rationale: 'Automatic engineering monitor used when no Requirements are configured.',
    configId: String(systemConfig.activeConfigId ?? systemConfig.configurations?.[0]?.id ?? ''),
    param1: '1',
    param2: '1',
    param3: '',
    param4: '10',
    param5: String(sampling),
    fieldScope: '1',
    wavelengthScope: 'PRIMARY',
    op: '>=',
    target: 1,
    tol: 0,
    weight: 1,
  };
}

function ProgressBar({ progress }: { progress: ToleranceProgress | null }) {
  if (!progress) return null;
  const display = progress.phase === 'done' ? 100 : Math.min(99, progress.percent);
  return <div className="tolerance-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(display)}>
    <div><span>{Math.round(display)}%</span><span>{analysisProgress(progress.message)}</span></div>
    <div className="tolerance-progress__track"><div style={{ width: `${display}%` }} /></div>
  </div>;
}

function MetricCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="tolerance-metric"><span>{label}</span><strong>{metricText(value)}</strong>{note ? <small>{metricText(note)}</small> : null}</div>;
}

export default function ToleranceAnalysisPage({ mode }: { mode: EngineeringAnalysisMode }) {
  const [monitorSampling] = usePupilSampling(32);
  const host = useMemo(() => getBestHost(), []);
  const [systemConfig, setSystemConfig] = useState<SystemConfiguration>(() => readSystemConfig(host));
  const initialStudies = useMemo(() => {
    const stored = Array.isArray(systemConfig.toleranceStudies) ? systemConfig.toleranceStudies.map(normalizeToleranceStudy) : [];
    return stored.length > 0 ? stored : [createDefaultToleranceStudy(uiText('Engineering Study')+' 1')];
  }, []);
  const [studies, setStudies] = useState<ToleranceStudy[]>(initialStudies);
  const [selectedStudyId, setSelectedStudyId] = useState(initialStudies[0].id);
  const [candidateId, setCandidateId] = useState('');
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [progress, setProgress] = useState<ToleranceProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const runMethod = mode === 'sensitivity' ? 'sensitivity' : 'monte-carlo';
  const analysisTitle = mode === 'sensitivity' ? 'Sensitivity Analysis' : 'Tolerance Analysis';

  const study = studies.find((entry) => entry.id === selectedStudyId) ?? studies[0];
  const requirements = useMemo(() => (Array.isArray(systemConfig.systemRequirements) ? systemConfig.systemRequirements : []).filter((row: any) => row && row.rowType !== 'memo' && row.enabled !== false && row.operand), [systemConfig]);
  const referencedConfigIds = useMemo(() => {
    if (study?.configScope === 'all') return (systemConfig.configurations || []).map((entry: any) => String(entry.id));
    if (study?.configScope === 'active') return [String(systemConfig.activeConfigId)];
    const ids = new Set(requirements.map((row: any) => String(row.configId || systemConfig.activeConfigId)));
    return Array.from(ids);
  }, [study?.configScope, systemConfig, requirements]);
  const candidates = useMemo(() => listToleranceCandidates(systemConfig, referencedConfigIds), [systemConfig, referencedConfigIds.join('|')]);
  const candidateById = useMemo(() => new Map(candidates.map((entry) => [`${entry.configId}|${entry.id}`, entry])), [candidates]);
  const parameterKeys = useMemo(() => new Set((study?.parameters || []).map((entry) => `${entry.configId}|${entry.variableRef}`)), [study?.parameters]);
  const availableCandidates = candidates.filter((entry) => !parameterKeys.has(`${entry.configId}|${entry.id}`));

  useEffect(() => {
    document.title = uiText(analysisTitle);
    return () => abortRef.current?.abort('Window closed');
  }, [analysisTitle]);

  useEffect(() => {
    if (candidateId && availableCandidates.some((entry) => `${entry.configId}|${entry.id}` === candidateId)) return;
    setCandidateId(availableCandidates[0] ? `${availableCandidates[0].configId}|${availableCandidates[0].id}` : '');
  }, [availableCandidates.map((entry) => `${entry.configId}|${entry.id}`).join('|')]);

  const persistStudies = (nextStudies: ToleranceStudy[], nextSelectedId = selectedStudyId) => {
    const normalized = nextStudies.map(normalizeToleranceStudy);
    // This window may have been open while another editor changed the design.
    const nextSystem = readSystemConfig(host);
    nextSystem.toleranceStudies = normalized;
    setStudies(normalized);
    setSelectedStudyId(nextSelectedId);
    setSystemConfig(nextSystem);
    saveSystemConfig(host, nextSystem);
  };

  const patchStudy = (patch: Partial<ToleranceStudy>) => {
    if (!study) return;
    setResult(null);
    setProgress(null);
    persistStudies(studies.map((entry) => entry.id === study.id ? normalizeToleranceStudy({ ...entry, ...patch }) : entry));
  };

  const createStudy = () => {
    const created = createDefaultToleranceStudy(uiText('Engineering Study')+' '+(studies.length+1));
    persistStudies([...studies, created], created.id);
    setResult(null);
    setProgress(null);
  };

  const deleteStudy = () => {
    if (!study || studies.length <= 1) return;
    if (!host?.confirm?.(`Delete \"${study.name}\"?`)) return;
    const next = studies.filter((entry) => entry.id !== study.id);
    persistStudies(next, next[0].id);
    setResult(null);
    setProgress(null);
  };

  const patchParameter = (id: string, patch: Partial<ToleranceParameterSpec>) => {
    if (!study) return;
    patchStudy({ parameters: study.parameters.map((entry) => entry.id === id ? { ...entry, ...patch } : entry) });
  };

  const addSelectedParameter = () => {
    if (!study || !candidateId) return;
    const candidate = candidateById.get(candidateId);
    if (!candidate) return;
    patchStudy({ parameters: [...study.parameters, parameterFromCandidate(candidate)] });
  };

  const addLensTolerances = () => {
    if (!study) return;
    const additions = availableCandidates.filter(isSuggestedLensDefault).map(parameterFromCandidate);
    patchStudy({ parameters: [...study.parameters, ...additions] });
  };

  const addCompensator = () => {
    if (!study) return;
    const preferred = candidates.find((entry) => entry.suggestedCompensator)
      ?? candidates.find((entry) => entry.blockType === 'AreaDetector' && /positionz/i.test(entry.key))
      ?? candidates.find((entry) => entry.category === 'thickness');
    if (!preferred) return;
    if (study.compensators.some((entry) => entry.configId === String(preferred.configId ?? '') && entry.variableRef === preferred.id)) return;
    const nominal = preferred.value;
    const compensator: ToleranceCompensatorSpec = {
      id: `tol-comp-${Date.now().toString(36)}`,
      enabled: true,
      configId: String(preferred.configId ?? ''),
      variableRef: preferred.id,
      label: preferred.label,
      minimum: nominal - 1,
      maximum: nominal + 1,
      samples: 9,
    };
    patchStudy({ compensators: [...study.compensators, compensator] });
  };

  const selectedRequirements = useMemo(() => {
    const selected = new Set(study?.requirementIds || []);
    const matched = requirements.filter((row: any) => selected.size === 0 || selected.has(String(row.id)));
    // Requirement rows can be replaced or regenerated after a Study is saved.
    // Treat an entirely stale explicit selection as "all enabled" so the Run
    // action does not become silently disabled by IDs that no longer exist.
    return matched.length > 0 || requirements.length === 0 ? matched : requirements;
  }, [requirements, study?.requirementIds]);
  const selectedRequirementIds = useMemo(
    () => new Set(selectedRequirements.map((row: any) => String(row.id))),
    [selectedRequirements],
  );
  const usesAutomaticRequirementMonitor = selectedRequirements.length === 0;

  const run = async () => {
    if (!study || busy) return;
    setError('');
    if (study.parameters.length === 0) {
      computationFailed();
      setError(`Add at least one ${mode === 'sensitivity' ? 'sensitivity' : 'tolerance'} parameter before running.`);
      return;
    }
    // A sensitivity result can contain hundreds of rows. Keeping that tree
    // mounted while candidate-preparation progress updates arrive causes React
    // to reconcile both the parameter table and the previous result on every
    // update, which can make a repeat run appear frozen.
    setResult(null);
    setBusy(true);
    setProgress({ phase: 'nominal', completed: 0, total: 1, percent: 0, message: 'Preparing study' });
    const controller = new AbortController();
    abortRef.current = controller;
    const snapshot = readSystemConfig(host);
    const runRequirements = selectEngineeringRunRequirements(snapshot, study.requirementIds, () => automaticEngineeringMonitor(snapshot, monitorSampling));
    setSystemConfig(snapshot);
    let lastEvaluationProgressAt = 0;
    const publishEvaluationProgress = (completed: number, total: number, message: string) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      // Candidate compilation can report dozens of times per second. The
      // outer study progress still updates every batch; this message throttle
      // keeps the controls responsive without hiding meaningful milestones.
      if (completed > 0 && completed < total && now - lastEvaluationProgressAt < 120) return;
      lastEvaluationProgressAt = now;
      setProgress((current) => current ? { ...current, message } : current);
    };
    const candidateBatchSize = Math.max(
      2,
      Math.min(24, Math.floor(48 / Math.max(1, runRequirements.rows.length))),
    );
    try {
      await preloadRustRayTracingWasm();
      const runStudy = {
        ...study,
        requirementIds: runRequirements.automatic ? [] : study.requirementIds,
        runSettings: mode === 'sensitivity'
          ? { ...study.runSettings, compensate: false }
          : study.runSettings,
      };
      const context = {
        systemConfig: snapshot,
        study: runStudy,
        requirementRows: runRequirements.rows,
        evaluateCandidate: (candidate: any, rows: any[]) => evaluateRequirementsForToleranceCandidate(host, candidate, rows, controller.signal),
        evaluateCandidates: (candidates: any[], rows: any[]) => evaluateRequirementsForToleranceCandidates(
          host,
          candidates,
          rows,
          controller.signal,
          publishEvaluationProgress,
        ),
        candidateBatchSize,
        onProgress: setProgress,
        signal: controller.signal,
      };
      const next = runMethod === 'sensitivity' ? await runSensitivityAnalysis(context) : await runMonteCarloTolerance(context);
      currentExecution()?.add({ stage: 'Candidate aggregation', engine: 'javascript' });
      recordAnalysisResult(mode, next);
      setResult(next);
      const nextStudies = studies.map((entry) => entry.id === study.id ? { ...entry, lastResultSummary: resultSummary(next) } : entry);
      persistStudies(nextStudies);
    } catch (nextError) {
      computationFailed(nextError);
      if ((nextError as any)?.name === 'AbortError') {
        setProgress((current) => current ? { ...current, phase: 'cancelled', message: 'Cancelled' } : current);
      } else {
        setError(nextError instanceof Error ? nextError.message : String(nextError));
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const createWorstConfig = () => {
    if (!study || result?.method !== 'monte-carlo' || !result.worstTrial) return;
    const nextSystem = clone(readSystemConfig(host));
    const activeId = String(nextSystem.activeConfigId);
    const source = nextSystem.configurations.find((entry: any) => String(entry.id) === activeId);
    if (!source) return;
    const workingSystem: any = { ...nextSystem, configurations: [clone(source)] };
    for (const parameter of study.parameters) {
      if (String(parameter.configId) !== activeId) continue;
      const delta = result.worstTrial.appliedDeltas[parameter.id];
      if (!Number.isFinite(delta)) continue;
      const nominal = getToleranceVariableValue(workingSystem, activeId, parameter.variableRef);
      if (nominal !== null) setToleranceVariableValue(workingSystem, activeId, parameter.variableRef, nominal + delta);
    }
    const existingNumeric = nextSystem.configurations.map((entry: any) => Number(entry.id)).filter(Number.isFinite);
    const newId: any = existingNumeric.length === nextSystem.configurations.length ? Math.max(0, ...existingNumeric) + 1 : `tol-${Date.now().toString(36)}`;
    const created = workingSystem.configurations[0];
    created.id = newId;
    created.name = `${source.name} · Worst trial ${result.worstTrial.index}`;
    created.metadata = { ...(created.metadata || {}), created: new Date().toISOString(), modified: new Date().toISOString(), toleranceSourceStudyId: study.id };
    nextSystem.configurations.push(created);
    nextSystem.activeConfigId = newId;
    saveSystemConfig(host, nextSystem);
    setSystemConfig(nextSystem);
  };

  if (!study) return <div className="analysis-window-error">{uiText("Tolerance Study could not be created.")}</div>;

  const activeResult = result && result.method === runMethod ? result : null;
  return <div className="analysis-window-page tolerance-page" data-analysis-kind={mode === 'sensitivity' ? 'sensitivity-analysis' : 'tolerance-analysis'}>
    <div className="analysis-window-commandbar tolerance-commandbar">
      <label className="analysis-window-field"><span>{uiText("Study")}</span><select value={study.id} onChange={(event) => setSelectedStudyId(event.target.value)}>{studies.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
      <button type="button" onClick={createStudy}>{uiText("New")}</button>
      <button className="is-danger" type="button" disabled={studies.length <= 1 || busy} onClick={deleteStudy}>{uiText("Delete")}</button>
      <label className="analysis-window-field"><span>{uiText("Config")}</span><select value={study.configScope} onChange={(event) => patchStudy({ configScope: event.target.value as any })}><option value="requirements">{uiText("Referenced by Requirements")}</option><option value="active">{uiText("Active Config")}</option><option value="all">{uiText("All Configs")}</option></select></label>
      {mode === 'tolerance' ? <label className="analysis-window-field"><span>{uiText("Trials")}</span><select value={study.runSettings.trials} onChange={(event) => patchStudy({ runSettings: { ...study.runSettings, trials: Number(event.target.value) } })}><option value={100}>{uiText("Draft · 100")}</option><option value={500}>{uiText("Standard · 500")}</option><option value={2000}>{uiText("Final · 2000")}</option></select></label> : null}
      <AnalysisOptions panelClassName="tolerance-options">
        <label className="analysis-window-field"><span>{uiText("Study name")}</span><input value={study.name} onChange={(event) => patchStudy({ name: event.target.value })} /></label>
        {mode === 'tolerance' ? <label className="analysis-window-field"><span>{uiText("Seed")}</span><input type="number" value={study.runSettings.seed} onChange={(event) => patchStudy({ runSettings: { ...study.runSettings, seed: Number(event.target.value) } })} /></label> : null}
        {mode === 'sensitivity' ? <label className="analysis-window-field"><span>{uiText("Difference step")}</span><select value={study.runSettings.sensitivityStepFraction} onChange={(event) => patchStudy({ runSettings: { ...study.runSettings, sensitivityStepFraction: Number(event.target.value) } })}><option value={0.1}>{uiText("10% of specified step")}</option><option value={0.25}>{uiText("25% of specified step")}</option><option value={0.5}>{uiText("50% of specified step")}</option><option value={1}>{uiText("Full specified step")}</option></select></label> : null}
        {mode === 'tolerance' ? <label className="analysis-window-toggle"><input type="checkbox" checked={study.runSettings.compensate} onChange={(event) => patchStudy({ runSettings: { ...study.runSettings, compensate: event.target.checked } })} />{uiText("Use compensators")}</label> : null}
        <div className="tolerance-requirements"><strong>{uiText("Requirements")}</strong><span>{usesAutomaticRequirementMonitor ? uiText('Automatic MTF monitor') : selectedRequirements.length+' '+uiText('enabled')}</span>{usesAutomaticRequirementMonitor ? <small>{uiText("Field 1 MTFA · 10 lp/mm · primary wavelength · {grid} × {grid} pupil").replace(/\{grid\}/g,String(monitorSampling))}{mode === 'tolerance' ? uiText(' · distribution only (no pass/fail)') : ''}</small> : null}{requirements.map((row: any) => <label key={String(row.id)}><input type="checkbox" checked={selectedRequirementIds.has(String(row.id))} onChange={(event) => {
          const currentlyAll = selectedRequirements.length === requirements.length;
          const base = currentlyAll ? requirements.map((entry: any) => String(entry.id)) : [...study.requirementIds];
          const next = event.target.checked ? Array.from(new Set([...base, String(row.id)])) : base.filter((id) => id !== String(row.id));
          patchStudy({ requirementIds: next.length === requirements.length ? [] : next });
        }} />{row.operand} {uiText("· Config")} {row.configId || systemConfig.activeConfigId}</label>)}</div>
      </AnalysisOptions>
      <AnalysisRunButton busy={busy} run={run} stop={() => abortRef.current?.abort('Stopped')} />
    </div>
    <ExecutionPanel />

    <ProgressBar progress={progress} />
    {error ? <div className="analysis-window-error">{uiText(error)}</div> : null}

    <section className="tolerance-setup">
      <div className="tolerance-section-heading"><div><strong>{uiText(mode === 'sensitivity' ? 'Sensitivity parameters' : 'Tolerance parameters')}</strong></div><div className="tolerance-add-controls"><select value={candidateId} onChange={(event) => setCandidateId(event.target.value)}><option value="">{uiText("Select parameter")}</option>{availableCandidates.map((entry) => <option key={`${entry.configId}|${entry.id}`} value={`${entry.configId}|${entry.id}`}>{toleranceLabel(entry.label)} {uiText("· Config")} {entry.configId}</option>)}</select><button type="button" onClick={addSelectedParameter} disabled={!candidateId}>{uiText("Add")}</button><button type="button" onClick={addLensTolerances} disabled={availableCandidates.length === 0}>{uiText("Add lens defaults")}</button></div></div>
      {busy ? <div className="tolerance-running-setup" aria-live="polite">
        <strong>{study.parameters.filter((entry) => entry.enabled).length} {uiText("configured parameters")}</strong>
      </div> : <div className="tolerance-table-wrap"><table className="tolerance-table"><thead><tr><th>{uiText("On")}</th><th>{uiText("Parameter")}</th><th>{uiText("Nominal")}</th><th>{uiText(mode === 'sensitivity' ? '−Step' : '−Tol')}</th><th>{uiText(mode === 'sensitivity' ? '+Step' : '+Tol')}</th>{mode === 'tolerance' ? <th>{uiText("Distribution")}</th> : null}<th /></tr></thead><tbody>
        {study.parameters.length === 0 ? <tr><td colSpan={mode === 'tolerance' ? 7 : 6} className="tolerance-empty">{uiText("Add manufacturing or alignment parameters to begin.")}</td></tr> : null}
        {study.parameters.map((parameter) => {
          const candidate = candidateById.get(`${parameter.configId}|${parameter.variableRef}`);
          const nominal = getToleranceVariableValue(systemConfig, parameter.configId, parameter.variableRef);
          return <tr key={parameter.id}><td><input type="checkbox" checked={parameter.enabled} onChange={(event) => patchParameter(parameter.id, { enabled: event.target.checked })} /></td><td><strong>{toleranceLabel(parameter.label || candidate?.label || parameter.variableRef)}</strong><small>{uiText("Config")} {parameter.configId} · {parameter.unit || candidate?.unit || uiText('unitless')}</small></td><td>{formatNumber(nominal)}</td><td><input type="number" min={0} step="any" value={parameter.minusTolerance} onChange={(event) => patchParameter(parameter.id, { minusTolerance: Math.max(0, finite(event.target.value)) })} /></td><td><input type="number" min={0} step="any" value={parameter.plusTolerance} onChange={(event) => patchParameter(parameter.id, { plusTolerance: Math.max(0, finite(event.target.value)) })} /></td>{mode === 'tolerance' ? <td><select value={`${parameter.distribution}|${parameter.sigmaMode}`} onChange={(event) => { const [distribution, sigmaMode] = event.target.value.split('|'); patchParameter(parameter.id, { distribution: distribution as any, sigmaMode: sigmaMode as any }); }}><option value="normal|three-sigma">{uiText("Normal · limits = 3σ")}</option><option value="normal|one-sigma">{uiText("Normal · limits = 1σ")}</option><option value="uniform|full-width">{uiText("Uniform · full limits")}</option></select></td> : null}<td><button className="is-danger" type="button" onClick={() => patchStudy({ parameters: study.parameters.filter((entry) => entry.id !== parameter.id) })}>{uiText("Remove")}</button></td></tr>;
        })}
      </tbody></table></div>}
      {mode === 'tolerance' ? <details className="tolerance-compensators"><summary><strong>{uiText("Compensation")}</strong><span>{study.compensators.filter((entry) => entry.enabled).length || 0} {uiText("active compensator")}</span></summary><div><button type="button" onClick={addCompensator}>{uiText("Add auto-focus compensator")}</button>{study.compensators.map((compensator) => <div className="tolerance-compensator-row" key={compensator.id}><label><input type="checkbox" checked={compensator.enabled} onChange={(event) => patchStudy({ compensators: study.compensators.map((entry) => entry.id === compensator.id ? { ...entry, enabled: event.target.checked } : entry) })} />{toleranceLabel(compensator.label || compensator.variableRef)}</label><label>{uiText("Min")}<input type="number" step="any" value={compensator.minimum} onChange={(event) => patchStudy({ compensators: study.compensators.map((entry) => entry.id === compensator.id ? { ...entry, minimum: finite(event.target.value) } : entry) })} /></label><label>{uiText("Max")}<input type="number" step="any" value={compensator.maximum} onChange={(event) => patchStudy({ compensators: study.compensators.map((entry) => entry.id === compensator.id ? { ...entry, maximum: finite(event.target.value) } : entry) })} /></label><button className="is-danger" type="button" onClick={() => patchStudy({ compensators: study.compensators.filter((entry) => entry.id !== compensator.id) })}>{uiText("Remove")}</button></div>)}</div></details> : null}
    </section>

    {activeResult && <section className="tolerance-results">
      <div className="tolerance-result-heading"><strong>{uiText(analysisTitle)} {uiText("results")}</strong></div>
      {selectedRequirements.some(row => usesVertexPower(row.operand)) && (
        <ParaxialEstimate rows={systemConfig.configurations.filter(c => referencedConfigIds.includes(String(c.id)))
          .flatMap(c => primaryTraceRows(c) ?? c.opticalSystem ?? [])} />
      )}
      {activeResult?.method === 'sensitivity' ? <SensitivityResultView result={activeResult} onDisableLowImpact={() => {
        const contributions = sensitivityContributionFractions(activeResult.parameters);
        const low = new Set(activeResult.parameters.filter((entry) => (contributions[entry.parameterId] ?? 0) < 0.01).map((entry) => entry.parameterId));
        patchStudy({ parameters: study.parameters.map((entry) => low.has(entry.id) ? { ...entry, enabled: false } : entry) });
      }} /> : null}
      {activeResult?.method === 'monte-carlo' ? <ToleranceResultView result={activeResult} onCreateWorst={createWorstConfig} /> : null}
    </section>}
  </div>;
}

function SensitivityResultView({ result, onDisableLowImpact }: { result: SensitivityAnalysisResult; onDisableLowImpact: () => void }) {
  const monitorOnly = result.nominal.requirements.length > 0 && result.nominal.requirements.every((entry) => entry.monitorOnly);
  const monitorNames = Array.from(new Set(result.nominal.requirements.map((entry) => entry.operand))).join(', ');
  const contributions = sensitivityContributionFractions(result.parameters);
  const hasContribution = Object.values(contributions).some((value) => value > 0);
  return <div className="tolerance-result-content"><div className="tolerance-metrics"><MetricCard label={uiText("Nominal")} value={monitorOnly ? uiText('Monitor') : result.nominal.passed ? 'Pass' : 'Fail'} note={monitorOnly ? `${monitorNames} relative change` : undefined} /><MetricCard label={uiText("Parameters")} value={String(result.parameters.length)} /><MetricCard label={uiText("Contribution")} value={hasContribution ? '100% total' : '—'} note="Squared effect (RSS)" /><MetricCard label={uiText("Elapsed")} value={`${(result.elapsedMs / 1000).toFixed(1)} s`} /><MetricCard label={uiText("Evaluation")} value={result.execution?.backend === 'candidate-batch' ? 'Batched' : 'Fallback'} note={result.execution ? `${result.execution.candidateEvaluations} candidates · ${result.execution.candidateBatches} batches${result.execution.engines?.length ? ` · ${result.execution.engines.join(', ')}` : ''}` : undefined} /><button type="button" onClick={onDisableLowImpact} disabled={!hasContribution}>{uiText("Disable contribution &lt; 1%")}</button></div><div className="tolerance-sensitivity-list">{result.parameters.map((entry) => {
    const contribution = contributions[entry.parameterId] ?? 0;
    const width = Number.isFinite(entry.impact) ? 100 * contribution : 100;
    return <div className="tolerance-sensitivity-row" key={entry.parameterId}><div><strong>{toleranceLabel(entry.label)}</strong><span>{Number.isFinite(entry.impact) ? `${(entry.impact * 100).toFixed(2)}% ${uiText(monitorOnly ? 'relative MTFA change' : 'of Requirement margin')}` : uiText('Invalid perturbed state')}</span></div><div className="tolerance-contribution"><span>{uiText("Contribution")} <strong>{Number.isFinite(entry.impact) ? percent(contribution) : '—'}</strong></span><div className="tolerance-impact-track"><div className={Number.isFinite(entry.impact) ? '' : 'is-invalid'} style={{ width: `${width}%` }} /></div></div><small>{uiText("Asymmetry")} {Number.isFinite(entry.nonlinearAsymmetry) ? percent(entry.nonlinearAsymmetry) : '—'}</small></div>;
  })}</div></div>;
}

function ToleranceResultView({ result, onCreateWorst }: { result: MonteCarloToleranceResult; onCreateWorst: () => void }) {
  const monitorOnly = result.monitorOnly === true || (result.nominal.requirements.length > 0 && result.nominal.requirements.every((entry) => entry.monitorOnly));
  const unavailable = result.validTrials === 0;
  const unavailableReason = result.nominal.reason
    || result.nominal.requirements.find((entry) => !entry.valid)?.reason
    || 'No trial returned a finite monitor value.';
  const monitorSaturated = monitorOnly && result.requirements.length > 0 && result.requirements.every((entry) => (
    entry.validSamples > 0
    && [entry.mean, entry.standardDeviation, entry.p05, entry.p50, entry.p95].every((value) => Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 1e-12)
  ));
  return <div className="tolerance-result-content"><div className="tolerance-metrics">{unavailable ? <MetricCard label={uiText("Result status")} value="Unavailable" note={unavailableReason} /> : monitorOnly ? <MetricCard label={uiText("Mode")} value="Monitor" note="No pass/fail Requirement" /> : <MetricCard label={uiText("Overall yield")} value={percent(result.yield)} note={`95% CI ${percent(result.yieldConfidence95.low)}–${percent(result.yieldConfidence95.high)}`} />}{monitorSaturated && !unavailable ? <MetricCard label={uiText("Monitor status")} value="At lower limit" note="MTFA is 0 for every trial; use a lower frequency or add a Requirement." /> : null}<MetricCard label={uiText("Valid trials")} value={`${result.validTrials}/${result.trialsCompleted}`} />{!monitorOnly && !unavailable ? <MetricCard label={uiText("Passed")} value={String(result.passedTrials)} /> : null}<MetricCard label={uiText("Elapsed")} value={`${(result.elapsedMs / 1000).toFixed(1)} s`} /><MetricCard label={uiText("Evaluation")} value={result.execution?.backend === 'candidate-batch' ? 'Batched' : 'Fallback'} note={result.execution ? `${result.execution.candidateEvaluations} candidates · ${result.execution.candidateBatches} batches${result.execution.engines?.length ? ` · ${result.execution.engines.join(', ')}` : ''}` : undefined} /><MetricCard label={uiText("Seed")} value={String(result.seed)} />{!monitorOnly && !unavailable ? <button type="button" onClick={onCreateWorst} disabled={!result.worstTrial}>{uiText("Create Config from worst trial")}</button> : null}</div><div className="tolerance-table-wrap"><table className="tolerance-table"><thead><tr><th>{monitorOnly ? uiText('Monitor') : uiText("Requirement")}</th><th>{monitorOnly ? uiText("Mode") : uiText('Yield')}</th><th>{uiText("Mean")}</th><th>{uiText("Std dev")}</th><th>P05</th><th>{uiText("Median")}</th><th>P95</th></tr></thead><tbody>{result.requirements.map((entry) => <tr key={entry.requirementId}><td>{monitorOnly ? uiText('Field 1 MTFA · 10 lp/mm') : entry.requirementId}</td><td>{unavailable ? uiText('Unavailable') : monitorOnly ? monitorSaturated ? uiText('Lower limit') : uiText('Monitor') : percent(entry.yield)}</td><td>{formatNumber(entry.mean)}</td><td>{formatNumber(entry.standardDeviation)}</td><td>{formatNumber(entry.p05)}</td><td>{formatNumber(entry.p50)}</td><td>{formatNumber(entry.p95)}</td></tr>)}</tbody></table></div></div>;
}
