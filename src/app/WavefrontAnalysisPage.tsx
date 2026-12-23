import { PlaneInfo } from './ImageSpace';
import { OpdReferenceField, SphereInfo, type SphereMeta } from './OpdReference';
import { useLabel } from '../ui/components/SurfaceControls';
import type { AfocalPlane } from '../shared/contracts/optics';
import { PupilAnalysisMode, useSurfaceContext } from './SurfaceSession';
import { AnalysisRunButton } from './AnalysisRunButton';
import { AnalysisOptions } from './AnalysisOptions';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, currentExecution } from '../shared/execution';
import { analysisProgress } from '../shared/analysis-language';
import { primaryTraceRows } from '../../data/optical-subsystems';
import { uiText, analysisChoice } from '../shared/ui-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ANALYSIS_PUPIL_SAMPLING_OPTIONS,
  usePupilSampling,
  AnalysisGridSamplingField,
} from './AnalysisGridSamplingField';

type ObjectOption = { value: string; label: string };
type CancelToken = {
  readonly aborted: boolean;
  readonly reason: unknown;
  abort: (reason?: unknown) => void;
  onAbort: (listener: (reason?: unknown) => void) => void;
};

function safeCall<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch (_) { return fallback; }
}

function getWindowCandidates(): any[] {
  const out: any[] = [];
  try {
    const explicitHost = (window as any).__analysisHostWindow;
    if (explicitHost && !explicitHost.closed) out.push(explicitHost);
  } catch (_) {}
  try {
    const parent = (window as any).parent;
    if (parent && parent !== window) out.push(parent);
  } catch (_) {}
  try {
    const opener = (window as any).opener;
    if (opener && !opener.closed) out.push(opener);
  } catch (_) {}
  out.push(window as any);
  return out.filter((value, index, all) => value && all.indexOf(value) === index);
}

function findFunction(name: string): { host: any; fn: (...args: any[]) => any } | null {
  for (const host of getWindowCandidates()) {
    try {
      if (typeof host?.[name] === 'function') return { host, fn: host[name].bind(host) };
    } catch (_) {}
  }
  return null;
}

async function waitForFunction(name: string, timeoutMs = 12000): Promise<{ host: any; fn: (...args: any[]) => any }> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const match = findFunction(name);
    if (match) return match;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
  }
  throw new Error(`${name} is not available`);
}

function getRows(host: any, kind: 'object' | 'optical'): any[] {
  if (!host) return [];
  const functionName = kind === 'object' ? 'getObjectRows' : 'getOpticalSystemRows';
  const tableName = kind === 'object' ? 'tableObject' : 'tableOpticalSystem';
  let rows: any[] = [];
  if (typeof host[functionName] === 'function') {
    rows = safeCall(() => host[functionName](host[tableName]), [] as any[]);
    if (!Array.isArray(rows) || rows.length === 0) rows = safeCall(() => host[functionName](), [] as any[]);
  }
  if ((!Array.isArray(rows) || rows.length === 0) && host?.[tableName] && typeof host[tableName].getData === 'function') {
    rows = safeCall(() => host[tableName].getData(), [] as any[]);
  }

  try {
    let activeConfig: any = null;
    if (typeof host.getActiveConfiguration === 'function') activeConfig = safeCall(() => host.getActiveConfiguration(), null);
    if (!activeConfig && typeof host.loadSystemConfigurations === 'function') {
      const systemConfig = safeCall(() => host.loadSystemConfigurations(), null as any);
      const configs = Array.isArray(systemConfig?.configurations) ? systemConfig.configurations : [];
      activeConfig = configs.find((config: any) => String(config?.id) === String(systemConfig?.activeConfigId)) || configs[0] || null;
    }
    if (activeConfig) {
      let snapshot = kind === 'object'
        ? (Array.isArray(activeConfig.object) ? activeConfig.object : [])
        : (Array.isArray(activeConfig.opticalSystem) ? activeConfig.opticalSystem : []);
      if (kind === 'optical') snapshot = primaryTraceRows(activeConfig) ?? snapshot;
      if (snapshot.length > 0) rows = snapshot;
    }
  } catch (_) {}
  return Array.isArray(rows) ? rows : [];
}

function getBestHost(): any {
  let best = window as any;
  let bestScore = -1;
  for (const host of getWindowCandidates()) {
    const score = getRows(host, 'optical').length * 100 + getRows(host, 'object').length;
    if (score > bestScore) {
      best = host;
      bestScore = score;
    }
  }
  return best;
}

function createCancelToken(): CancelToken {
  let aborted = false;
  let reason: unknown = null;
  const listeners: Array<(reason?: unknown) => void> = [];
  return {
    get aborted() { return aborted; },
    get reason() { return reason; },
    abort(nextReason: unknown = 'User requested stop') {
      if (aborted) return;
      aborted = true;
      reason = nextReason;
      listeners.forEach((listener) => safeCall(() => listener(nextReason), undefined));
    },
    onAbort(listener) { if (typeof listener === 'function') listeners.push(listener); },
  };
}

function buildObjectOptions(host: any): ObjectOption[] {
  const rows = getRows(host, 'object');
  if (!rows.length) return [{ value: '0', label: '1' }];
  return rows.map((object, index) => {
    const type = String(object?.position ?? object?.object ?? object?.Object ?? object?.objectType ?? 'Point');
    const x = object?.x ?? object?.xHeightAngle ?? 0;
    const y = object?.y ?? object?.yHeightAngle ?? 0;
    return { value: String(index), label: `${index + 1}: ${type} (${x}, ${y})` };
  });
}

function ProgressBar({ value, text }: { value: number; text: string }) {
  return (
    <div className="analysis-window-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <div className="analysis-window-progress__label"><span>{Math.round(value)}%</span><span>{analysisProgress(text)}</span></div>
      <div className="analysis-window-progress__track"><div className="analysis-window-progress__value" style={{ width: `${value}%` }} /></div>
    </div>
  );
}

export function WavefrontAnalysisPage() {
  const t=useLabel();
  const {context}=useSurfaceContext();
  const system=context?.config.systemData;
  const afocal=system?.imageSpace==='afocal' ? system.afocalReferencePlane ?? 'exit-pupil' : undefined;
  const diameter=Number(system?.entrancePupilDiameterMm);
  const [planes,setPlanes]=useState<AfocalPlane[]>([]);
  const [spheres,setSpheres]=useState<SphereMeta[]>([]);
  const mode=afocal?undefined:system?.opdReferenceMode;
  const sources=(context?.config.source??[]).flatMap((row,index)=>{
    const um=Number(row?.wavelength);
    const primary=row?.isPrimary===true||row?.primary===true||/primary/i.test(String(row?.primary??''));
    return Number.isFinite(um)&&um>0?[{index,um,primary}]:[];
  });
  const [source,setSource]=useState('');
  const selectedSource=sources.find(s=>String(s.index)===source)??sources.find(s=>s.primary)??sources[0];
  const wavelength=selectedSource?.um;
  const chartRef = useRef<HTMLDivElement | null>(null);
  const cancelTokenRef = useRef<CancelToken | null>(null);
  const [objects, setObjects] = useState<ObjectOption[]>([{ value: '0', label: '1' }]);
  const [objectIndex, setObjectIndex] = useState('0');
  const [plotType, setPlotType] = useState<'surface' | 'heatmap' | 'multifield'>('surface');
  const [gridSize, setGridSize] = usePupilSampling(32);
  const [removePtd, setRemovePtd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState('');

  useEffect(()=>{
    cancelTokenRef.current?.abort('OPD settings changed');
    setPlanes([]);
    setSpheres([]);
    setError('');
    chartRef.current?.replaceChildren();
    document.getElementById('analysis-opd-chart-stats')?.replaceChildren();
    setProgressText('');
  },[afocal,mode,context?.revision,objectIndex,wavelength,gridSize,plotType,removePtd]);

  const refreshObjects = useCallback(() => {
    const host = getBestHost();
    const next = buildObjectOptions(host);
    setObjects(next);
    setObjectIndex((current) => next.some((option) => option.value === current) ? current : (next[0]?.value || '0'));
  }, []);

  useEffect(() => {
    refreshObjects();
    const refresh = () => refreshObjects();
    window.addEventListener('focus', refresh);
    window.addEventListener('coopt:main-ready', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('coopt:main-ready', refresh);
    };
  }, [refreshObjects,context?.revision]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      try { (window as any).OpticsChart?.resize?.(chart); } catch (_) {}
    });
    observer.observe(chart);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    const token = cancelTokenRef.current;
    if (token && !token.aborted) token.abort('Analysis window closed');
  }, []);

  const updateProgress = useCallback((event: any) => {
    const next = Number(event?.percent);
    if (Number.isFinite(next)) setProgress(Math.max(0, Math.min(100, next)));
    const message = String(event?.message || event?.phase || 'Working...').trim();
    if (message) setProgressText(message);
  }, []);

  const run = useCallback(async () => {
    if (busy || !chartRef.current) return;
    setBusy(true);
    setError('');
    setProgress(0);
    setProgressText('Starting...');
    setPlanes([]);
    setSpheres([]);
    chartRef.current.innerHTML = '';
    const stats = document.getElementById('analysis-opd-chart-stats');
    if (stats) stats.innerHTML = '';
    const token = createCancelToken();
    cancelTokenRef.current = token;

    try {
      const renderer = await waitForFunction('showWavefrontDiagram');
      const selectedObjectIndex = Number.isFinite(Number(objectIndex)) ? Math.max(0, Math.floor(Number(objectIndex))) : 0;
      const selectedGridSize = ANALYSIS_PUPIL_SAMPLING_OPTIONS.includes(gridSize as (typeof ANALYSIS_PUPIL_SAMPLING_OPTIONS)[number])
        ? gridSize
        : 32;
      const opdDisplayMode = removePtd ? 'pistonTiltDefocusRemoved' : 'pistonTiltRemoved';
      const result = await Promise.resolve(renderer.fn(plotType, 'opd', selectedGridSize, selectedObjectIndex, {
        containerElement: chartRef.current,
        afocalReferencePlane:afocal, pupilRadiusMm:diameter>0?diameter/2:undefined,
        opdReferenceMode:mode, wavelength,
        cancelToken: token,
        onProgress: updateProgress,
        opdDisplayMode,
        throwOnError: true,
        showAlert: false,
      }));
      if (token.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (result?.error) throw new Error(String(result.error?.message || result.error || 'Wavefront plot failed'));
      const fields=(result?.fields ?? [result?.nativeMeta]).filter(Boolean);
      const execution = currentExecution();
      for (const field of fields) execution?.response('Wavefront (OPD)', field);
      setPlanes(fields.flatMap(m=>m.afocalPlane?[m.afocalPlane]:[]));
      setSpheres(mode?fields.filter(m=>m.exitPupil && Number.isFinite(m.referenceSphereRadiusMm)):[]);
      setProgress(100);
      setProgressText('Done');
    } catch (caught: any) {
      computationFailed(caught);
      const message = String(caught?.message || caught || 'OPD analysis failed');
      if (token.aborted || message.toLowerCase().includes('cancel')) {
        setProgress(100);
        setProgressText('Cancelled');
      } else {
        setProgress(100);
        setProgressText('Failed');
        setError(message);
      }
    } finally {
      cancelTokenRef.current = null;
      setBusy(false);
      window.setTimeout(() => setProgressText((current) => current === 'Done' ? '' : current), 350);
    }
  }, [busy, gridSize, objectIndex, plotType, removePtd, updateProgress, afocal, diameter, mode, wavelength]);

  return (
    <div className="analysis-window-page" data-analysis-kind="opd">
      <div className="analysis-window-commandbar">
        <PupilAnalysisMode/>
        <label className="analysis-window-field"><span>{uiText("Object")}</span><select disabled={busy||plotType==='multifield'} value={objectIndex} onChange={(event) => setObjectIndex(event.target.value)}>{objects.map((option) => <option key={option.value} value={option.value}>{analysisChoice(option.label)}</option>)}</select></label>
        {sources.length>0 && <label className="analysis-window-field"><span>{t('波長','Wavelength')}</span>
          <select aria-label={t('波長','Wavelength')} disabled={busy} value={String(selectedSource.index)}
            onChange={e=>setSource(e.target.value)}>
            {sources.map(s=><option key={s.index} value={s.index}>{+(s.um*1000).toFixed(6)} nm{s.primary?' *':''}</option>)}
          </select>
        </label>}
        {!afocal && context && <OpdReferenceField config={context.config} busy={busy} onError={setError}/>}
        <label className="analysis-window-field"><span>{uiText("Plot type")}</span><select disabled={busy} value={plotType} onChange={(event) => setPlotType(event.target.value as any)}><option value="surface">{uiText("3D Surface")}</option><option value="heatmap">{uiText("Heatmap")}</option><option value="multifield">{uiText("Multi-field Comparison")}</option></select></label>
        <AnalysisOptions>
          <AnalysisGridSamplingField value={gridSize} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS} onValueChange={(value) => setGridSize(Number(value))} />
          <label className="analysis-window-toggle"><input type="checkbox" disabled={busy} checked={removePtd} onChange={(event) => setRemovePtd(event.target.checked)} />{uiText("Remove P/T/D")}</label>
        </AnalysisOptions>
        <AnalysisRunButton busy={busy} run={run} title={uiText("Show wavefront diagram")}
          stop={() => cancelTokenRef.current?.abort('Cancelled by user')} />
      </div>
      <ExecutionPanel />
      {afocal && <PlaneInfo location={afocal} planes={planes}/> }
      {!afocal && <SphereInfo fields={spheres} removeDefocus={removePtd}/>}
      {(busy || !!progressText) ? <ProgressBar value={progress} text={progressText || 'Working...'} /> : null}
      {error ? <div className="analysis-window-error">{uiText(error)}</div> : null}
      <div className="analysis-window-opd-content">
        <div id="analysis-opd-chart-stats" className="analysis-window-opd-stats" />
        <div id="analysis-opd-chart" className="analysis-window-chart analysis-window-opd-chart" ref={chartRef} />
      </div>
    </div>
  );
}
