import { AnalysisRunButton } from './AnalysisRunButton';
import { computationFailed, currentExecution, type Evidence } from '../shared/execution';
import {syncGlassWorker} from '../../data/glass.ts';
import { recordAnalysisResult, trackAnalysisRun } from '../shared/analysis-result';
import { opticalSubsystems, prescriptionSubsystems, scanInputSignature } from '../../data/optical-subsystems';
import { connectedScanRequest } from '../../analysis/subsystem-interferometer';
import { useEffect, useRef, useState } from 'react';
import { packCameraScan, reconstructCameraScan, unpackCameraScan, type CameraScanBundle, type CameraScanResult } from '../../analysis/calibrated-camera-scan.ts';
import { acquireLineInterferogram } from '../../analysis/line-interferometer.ts';
import { readOptalixInterferometer } from '../../import-export/optalix-interferometer.ts';
import { loadSystemConfigurations, saveSystemConfigurations } from '../../data/table-configuration';
import { PrescriptionPhasePanel } from './PrescriptionPhasePanel';
import { uiText } from '../shared/ui-language';
import type { MeridionalScanRequest } from '../../analysis/meridional-camera-scan';

function LinePlot({ label, values, maximum, reference }: {
  label: string;
  values: ArrayLike<number | null>;
  maximum: number;
  reference?: number[];
}) {
  const path = (points: ArrayLike<number | null>) => Array.from(points, (value, i) =>
    value === null ? '' : `${i && points[i - 1] !== null ? 'L' : 'M'} ${(10 + 580 * i / Math.max(1, points.length - 1)).toFixed(2)} ${(125 - 110 * value / maximum).toFixed(2)}`
  ).join(' ');
  return <figure style={{ margin: 8 }}>
    <figcaption>{label}</figcaption>
    <svg role="img" aria-label={label} viewBox="0 0 600 135" style={{ width: '100%', maxHeight: 180 }}>
      <path d="M10 15V125H590" stroke="currentColor" opacity=".45" fill="none" />
      {reference && <path d={path(reference)} fill="none" stroke="currentColor" strokeDasharray="4 3" opacity=".6" />}
      <path d={path(values)} fill="none" stroke="#2684d6" strokeWidth="1.5" />
    </svg>
  </figure>;
}

function ScanImage({ frames, pixels, xUm, row, select }: {
  frames: Uint8Array; pixels: number; xUm: number[]; row: number; select: (row: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || frames.length !== pixels * xUm.length) return;
    const image = ctx.createImageData(pixels, xUm.length);
    for (let i = 0; i < frames.length; i++) {
      image.data[4*i] = image.data[4*i+1] = image.data[4*i+2] = frames[i];
      image.data[4*i+3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }, [frames, pixels, xUm]);
  return <figure className="scan-image">
    <figcaption><strong>{uiText('Integrated interference image')}</strong>
      <span>{uiText('Detector pixel')} 1–{pixels} · {uiText('Scan X (top to bottom)')} {xUm[0]} → {xUm[xUm.length-1]} µm · 0–255 DN</span>
    </figcaption>
    <div>
      <canvas ref={canvas} width={pixels} height={xUm.length} aria-label={uiText('Integrated interference image')}
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          select(Math.max(0, Math.min(xUm.length - 1, Math.floor((event.clientY - bounds.top) / bounds.height * xUm.length))));
        }} />
      <i style={{top: (100 * (row + 0.5) / xUm.length) + '%'}} />
    </div>
  </figure>;
}

export function CalibratedCameraScanPanel({ configId, primary = false }: { configId: string; primary?: boolean }) {
  const [scan, setScan] = useState<{ bundle: CameraScanBundle; results: CameraScanResult[] }>();
  const [selected, setSelected] = useState(0);
  const [selectedRun, setSelectedRun] = useState('');
  const [loadedRun, setLoadedRun] = useState('');
  const [row, setRow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const worker = useRef<Worker | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  const [error, setError] = useState('');
  const [linePower, setLinePower] = useState<Float64Array>();
  const config = loadSystemConfigurations().configurations.find(config => String(config.id) === configId);
  const prescription = config?.interferometerPrescription;
  const study = config?.cameraScanStudy;
  const runKey = selectedRun || study?.primary || '';
  const savedScan = runKey && study?.runs[runKey]?.cameraScan || config?.meridionalScan;

  const [prescriptionRevision, setPrescriptionRevision] = useState(0);
  const [routeIndex, setRouteIndex] = useState(0);
  useEffect(() => {
    const current = () => scanInputSignature(loadSystemConfigurations().configurations.find(c => String(c.id) === configId));
    let last = current();
    const refresh = (event: Event) => {
      if (event instanceof StorageEvent && event.key && event.key !== 'systemConfigurations') return;
      const next = current();
      if (next === last) return;
      last = next;
      cancel.current?.();
      setBusy(false); setProgress(''); setScan(undefined); setSelectedRun(''); setLoadedRun(''); setError('');
      setRouteIndex(0); setPrescriptionRevision(r => r+1);
    };
    window.addEventListener('storage',refresh);
    window.addEventListener('coopt:system-configurations-updated',refresh);
    return () => {
      window.removeEventListener('storage',refresh);
      window.removeEventListener('coopt:system-configurations-updated',refresh);
    };
  }, [configId]);
  const result = scan?.results[selected];
  const bundle = scan?.bundle;
  const decode = async (payload: CameraScanBundle) => {
    const results = await reconstructCameraScan(payload);
    if (!results.length) throw new Error('No camera scans in this file.');
    setSelected(0);
    setRow(Math.floor(payload.xUm.length / 2));
    setScan({ bundle: payload, results });
  };
  const fail = (cause: unknown) => setError(uiText(cause instanceof Error ? cause.message : String(cause)));
  const loadFile = async (file: File) => {
    setLoadedRun('external');
    setScan(undefined);
    setLinePower(undefined);
    setError('');
    setBusy(true);
    try {
      const payload = file.name.toLowerCase().endsWith('.gz')
        ? await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).json()
        : JSON.parse(await file.text());
      if (payload.kind === 'coopt-line-interferometer-v1') {
        setLinePower(await acquireLineInterferogram(payload.samples, payload.pitchMm));
        return;
      }
      await decode(payload);
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };
  const runPrescription = async () => {
    if (!config || worker.current) return;
    setLoadedRun('');
    let request: MeridionalScanRequest;
    try { request=connectedScanRequest(config); } catch(cause) { computationFailed(cause); fail(cause); return; }
    const signature=scanInputSignature(config);
    setScan(undefined);
    setLinePower(undefined);
    setError('');
    setBusy(true);
    setProgress('0/' + request.diffractionWavelengthSamples);
    let task: Worker;
    try {
      task = new Worker(new URL('./meridional-camera-scan-worker.ts', import.meta.url), { type: 'module' });
      worker.current = task;
      const data = await new Promise<{ result: CameraScanBundle; engine: string; steps: Evidence[] } | null>((resolve, reject) => {
        cancel.current = () => {
          task.terminate();
          worker.current = null;
          cancel.current = null;
          setBusy(false);
          setProgress('');
          resolve(null);
        };
        task.onerror = event => reject(new Error(event.message));
        task.onmessage = ({ data }) => {
          if (data.type === 'progress') setProgress(`${data.done}/${data.total}`);
          else if (data.type === 'result') resolve(data);
          else reject(new Error(data.message));
        };
        syncGlassWorker(task); task.postMessage(request);
      });
      if (!data || worker.current !== task) { currentExecution()?.mark('cancelled'); return; }
      for (const step of data.steps) currentExecution()?.add({ ...step, webWorkersObserved: 1 });
      currentExecution()?.add({stage:'Camera scan',engine:'javascript',webWorkersObserved:1});
      setProgress('');
      const [results, packed] = await Promise.all([reconstructCameraScan(data.result), packCameraScan(data.result)]);
      if (worker.current !== task) return;
      if (!results.length) throw new Error('No camera scans in this file.');
      setSelected(0);
      setRow(Math.floor(data.result.xUm.length / 2));
      setScan({ bundle: data.result, results });
      recordAnalysisResult('coherent-signal', {
        engine: data.engine, scan: data.result,
        sampling: {
          diffractionWavelengthSamples: request.diffractionWavelengthSamples,
          carrierWavelengthStepNm: request.carrierWavelengthStepNm,
          pixelQuadrature: request.pixelQuadrature ?? '8x4',
        },
        profiles: results.map(({ frames, ...profile }) => profile),
      });
      const prior = config.meridionalScan;
      const reproducesStudy = (config.cameraScanStudy || config.connectedScanComparison) && prior &&
        JSON.stringify(await unpackCameraScan(prior)) === JSON.stringify(data.result);
      if (worker.current !== task) return;
      const system = loadSystemConfigurations();
      const savedConfig = system.configurations.find(item => String(item.id) === configId);
      if (savedConfig && scanInputSignature(savedConfig)===signature) {
        const matchesStudy = reproducesStudy && JSON.stringify(savedConfig.meridionalScan) === JSON.stringify(prior);
        if (!matchesStudy) delete savedConfig.connectedScanComparison;
        savedConfig.meridionalScan = packed;
        if (matchesStudy && savedConfig.cameraScanStudy) {
          setSelectedRun(savedConfig.cameraScanStudy.primary);
          setLoadedRun(savedConfig.cameraScanStudy.primary);
        } else {
          delete savedConfig.meridionalScanComparison;
          delete savedConfig.cameraScanStudy;
          setSelectedRun('');
        }
        saveSystemConfigurations(system);
      }
    } catch (cause) {
      computationFailed(cause);
      if (!task || worker.current === task) fail(cause);
    } finally {
      if (task && worker.current === task) cancel.current?.();
      if (!task) { setBusy(false); setProgress(''); }
    }
  };
  const metric = (value: number | null) => value?.toFixed(6) ?? '—';
  const settings = config?.meridionalScanSettings;
  const spectrum = config?.importedSourceSpectrum;
  return <details className="coherent-signal-note calibrated-scan" open>
    <summary>{uiText('Calibrated broadband X scan')}</summary>
    {primary && settings && <div className="scan-bar">
      {spectrum?.length ? <span>{spectrum[0].wavelengthNm}–{spectrum[spectrum.length - 1].wavelengthNm} nm · Δλ {settings.carrierWavelengthStepNm} nm</span> : null}
      <span>{settings.pixels} px × {settings.xUm.length} X · {settings.pixelMm * 1000} µm/px</span>
      <span>{uiText('Valley width')} {settings.gapsUm.join(' / ')} µm</span>
      <AnalysisRunButton busy={busy} run={runPrescription} stop={worker.current ? () => cancel.current?.() : undefined} />
    </div>}
    {!primary && <>
    <label>{uiText('OpTaliX interferometer prescription')} <input type="file" accept=".otx" onChange={async event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) return;
      setError('');
      try {
        const design = readOptalixInterferometer(await file.text());
        const system = loadSystemConfigurations();
        const config = system.configurations.find(config => String(config.id) === configId);
        if (config) {
          config.interferometerPrescription = { name: file.name, design };
          delete config.meridionalScan;
          delete config.meridionalScanComparison;
          delete config.cameraScanStudy;
          delete config.connectedScanComparison;
          // Bound route ranges belong to the old prescription. Keep independent subsystems.
          if (config.opticalSubsystems) {
            const independent = config.opticalSubsystems.filter(g => g.source === 'rows');
            const ids = new Set(independent.map(g => g.id));
            config.opticalSubsystems = [...prescriptionSubsystems(design), ...independent];
            config.subsystemConnections = config.subsystemConnections?.filter(e => ids.has(e.from) && ids.has(e.to));
            delete config.subsystemRouting;
          }
          saveSystemConfigurations(system);
        }
        setPrescriptionRevision(revision => revision + 1);
        setRouteIndex(0);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }} /></label>
    </>}
    {prescription && !primary && <PrescriptionPhasePanel key={`${prescription.name}:${prescriptionRevision}`} prescription={prescription} />}
    {config && opticalSubsystems(config).length>0 && <div>
      {!primary && <button type="button" disabled={busy} onClick={() => trackAnalysisRun(() => runPrescription())}
        title={uiText('Calculate broadband X scan from connected systems')}>{uiText(busy ? 'Calculating…' : 'Show')}</button>}
      {!primary && busy && worker.current && <button type="button" onClick={() => cancel.current?.()}>{uiText('Stop')}</button>}
      {study && <label>{uiText('Saved calculation')} <select value={runKey} disabled={busy}
        onChange={event => { setSelectedRun(event.target.value); setScan(undefined); }}>
        {Object.keys(study.runs).filter(k => k === study.primary || study.runs[k].cameraScan).map(k =>
          <option key={k} value={k}>{uiText(study.labels[k])}</option>)}
      </select></label>}
      {savedScan && <button type="button" disabled={busy} onClick={() => {
        setError('');
        setLinePower(undefined);
        setBusy(true);
        setLoadedRun(runKey);
        void unpackCameraScan(savedScan).then(decode).catch(fail).finally(() => setBusy(false));
      }}>{uiText('Show saved X scan')}</button>}
      {!primary && <p>{uiText('Scalar slit diffraction normalized to the open slit, with pixel area integration.')}</p>}
    </div>}
    {!primary && <>
    {prescription && <details>
      <summary>{prescription.name} · INT2P · S{prescription.design.detectorSurface}</summary>
      <label>{uiText('Optical route')} <select value={routeIndex} onChange={event => setRouteIndex(Number(event.target.value))}>
        {prescription.design.routes.map((route, i) => <option key={route.setting} value={i}>Z{route.setting}</option>)}
      </select></label>
      <table><tbody>{prescription.design.routes[routeIndex].surfaces.map(surface => <tr key={surface.id}>
        <th scope="row">S{surface.id}</th><td>{surface.label}</td><td>{surface.overrides.join(' · ')}</td>
      </tr>)}</tbody></table>
    </details>}
    <p>{uiText('Load detector power terms and known-height calibration frames (.json or .json.gz).')}</p>
    <label>{uiText('Camera scan file')} <input type="file" accept=".json,.gz" disabled={busy} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void loadFile(file);
    }} /></label>
    </>}
    {busy && <p role="status">{uiText(progress ? 'Calculating broadband interference…' : 'Reconstructing scan…')} {progress}</p>}
    {error && <p role="alert">{error}</p>}
    {linePower && <LinePlot label={uiText('Simulated line interference power')} values={linePower}
      maximum={linePower.reduce((peak, value) => Math.max(peak, value), Number.EPSILON)} />}
    {scan && bundle && result && <>
      <p role="status">{bundle.model} · {bundle.bandNm.join('–')} nm · {bundle.pixels} px
        {bundle.method === 'meridional-center-normalized' && ` · ${uiText('Meridional scalar calculation, normalized at the central pixel.')}`}
        {bundle.method === 'open-normalized-pixel-integrated' && ` · ${uiText('Scalar slit diffraction normalized to the open slit, with pixel area integration.')}`}</p>
      <ScanImage frames={result.frames} pixels={bundle.pixels} xUm={bundle.xUm} row={row} select={setRow} />
      <table>
        <thead><tr><th>{uiText('Mode')}</th><th>{uiText('Valley width')} (µm)</th><th>{uiText('Valid samples')}</th>
          <th>{uiText('Separated phases')}</th><th>{uiText('Valley minimum')} (µm)</th><th>{uiText('Height RMSE')} (µm)</th></tr></thead>
        <tbody>{scan.results.map((item, i) => <tr key={i}>
          <td><button type="button" aria-pressed={i === selected} onClick={() => setSelected(i)}>{item.mode} · {item.gapUm} µm</button></td>
          <td>{item.gapUm}</td><td>{item.validCount}/{bundle.xUm.length}</td><td>{item.separatedPhases}/2</td>
          <td>{metric(item.valleyMinUm)}</td><td>{metric(item.rmsHeightUm)}</td>
        </tr>)}</tbody>
      </table>
      {(!study ? loadedRun !== 'external' : loadedRun === study.primary) && bundle.method === 'open-normalized-pixel-integrated' && config?.meridionalScanComparison?.length && <table>
        <caption>{uiText('RMS difference from the Python reference')}</caption>
        <thead><tr><th>{uiText('Valley width')} (µm)</th><th>{uiText('Camera signal')} (DN)</th>
          <th>{uiText('Reconstructed height')} (µm)</th></tr></thead>
        <tbody>{config.meridionalScanComparison.map(item => <tr key={item.gapUm}>
          <td>{item.gapUm}</td><td>{item.previousSignalRmsDn.toFixed(3)} → {item.signalRmsDn.toFixed(3)}</td>
          <td>{item.previousProfileRmsUm.toFixed(3)} → {item.profileRmsUm.toFixed(3)}</td>
        </tr>)}</tbody>
      </table>}
      {config?.connectedScanComparison && loadedRun !== 'external' && (!study || loadedRun===study.primary) && <table>
        <caption>{uiText('Comparison with the saved model')} · {config.connectedScanComparison.referenceFile}</caption>
        <thead><tr><th>{uiText('Valley width')} (µm)</th><th>{uiText('Different camera samples')}</th><th>{uiText('Maximum signal difference')} (DN)</th><th>{uiText('Maximum height difference')} (µm)</th></tr></thead>
        <tbody>{config.connectedScanComparison.rows.map(r=><tr key={r.gapUm}><td>{r.gapUm}</td><td>{r.unequalPixels}/{r.pixels}</td><td>{r.maxSignalDn}</td><td>{r.maxHeightUm}</td></tr>)}</tbody>
      </table>}
      {config?.cameraScanStudy && <details><summary>{uiText('Sampling and pupil comparison')}</summary>
        <table><thead><tr><th>{uiText('Calculation')}</th><th>{uiText('Valley width')} (µm)</th><th>{uiText('Camera signal')} RMS (DN)</th><th>{uiText('Reconstructed height')} RMS (µm)</th></tr></thead>
          <tbody>{config.cameraScanStudy.rows.flatMap(row => Object.entries(row.vsPython).map(([key, values]) =>
            <tr key={row.gapUm + key}><td>{uiText(config.cameraScanStudy!.labels[key] ?? key)}</td><td>{row.gapUm}</td><td>{values.signalRmsDn.toFixed(3)}</td><td>{values.profileRmsUm.toFixed(4)}</td></tr>))}</tbody></table>
      </details>}
      <p>{result.mode} · {uiText('Valley width')} {result.gapUm} µm</p>
      <LinePlot label={uiText('Reconstructed height (µm), X scan')} values={result.heightUm} maximum={bundle.barHeightUm * 1.2}
        reference={bundle.xUm.map(x => Math.abs(Math.abs(x) - (bundle.barWidthUm + result.gapUm) / 2) < bundle.barWidthUm / 2 ? bundle.barHeightUm : 0)} />
      <label>{uiText('Sample position')} X = {bundle.xUm[row]} µm <input type="range" min={0} max={bundle.xUm.length - 1}
        value={row} onChange={event => setRow(Number(event.currentTarget.value))} /></label>
      <LinePlot label={uiText('Camera interference signal (DN), detector pixel')} maximum={255}
        values={result.frames.subarray(row * bundle.pixels, (row + 1) * bundle.pixels)} />
    </>}
  </details>;
}
