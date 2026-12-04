import { uiText } from '../shared/ui-language';
import React, { useEffect, useState } from 'react';
import type { CoherentAssemblyDesign, CoherentSourceSpec } from '../../analysis/coherent-assembly.ts';
import { sourceSpectrum, parseSourceSpectrum, withSourceSpectrum, validateSpectralTable, validateSpectralTransfer } from '../../analysis/broadband-spectrum.ts';
import { broadbandSamplingReport } from '../../analysis/broadband-sampling.ts';
import { updateActiveCoherentDesign } from '../../data/coherent-config-store.ts';
import { validateGratingProfile, type ReflectiveGratingProfile } from '../../analysis/grating-response.ts';
import { GratingProfileEditor } from './GratingProfileEditor';
import { RcwaGratingEditor } from './RcwaGratingEditor';
import { defaultRcwaGrating, validateRcwa } from '../../analysis/rcwa-grating.ts';
import './BroadbandSettingsPanel.css';

function parseRows(text: string, columns: number): number[][] {
  if (!text.trim()) return [];
  return text.trim().split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).map((line, i) => {
    const values = line.trim().split(/[,;\s]+/).map(Number);
    if (values.length !== columns || values.some(value => !Number.isFinite(value))) throw new Error(`Table row ${i + 1}: enter ${columns} numeric columns. Headers may start with #.`);
    return values;
  });
}

export function BroadbandSettingsPanel({ design, disabled }: { design: CoherentAssemblyDesign; disabled: boolean }) {
  const sources = (design.sources?.length ? design.sources : [design.source]).filter(s => s.kind !== 'frequency-comb');
  const detectors = (design.detectors?.length ? design.detectors : [design.detector]).filter(d => d.kind !== 'time');
  const parts = design.components.filter(c => ['reflection-grating', 'mirror', 'attenuator'].includes(c.kind));
  const [sourceId, setSourceId] = useState('');
  const [detectorId, setDetectorId] = useState('');
  const [partId, setPartId] = useState('');
  const source = sources.find(s => (s.componentId ?? s.id) === sourceId) ?? sources[0];
  const detector = detectors.find(d => (d.componentId ?? d.id) === detectorId) ?? detectors[0];
  const part = parts.find(p => p.id === partId) ?? parts[0];
  const [draft, setDraft] = useState(source);
  const [camera, setCamera] = useState(detector);
  const [spectrumText, setSpectrumText] = useState('');
  const [qeText, setQeText] = useState('');
  const [transferText, setTransferText] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [gratingModel, setGratingModel] = useState('');
  const [grooveDensity, setGrooveDensity] = useState(600);
  const [tableOrder, setTableOrder] = useState(1);
  const [gratingResponse, setGratingResponse] = useState('legacy');
  const [rcwa, setRcwa] = useState(defaultRcwaGrating);
  const [grooveProfile, setGrooveProfile] = useState<ReflectiveGratingProfile>({ kind: 'rectangular', dutyCycle: 0.5, depthUm: 0.1625, blazeAngleDeg: 12, reflectivity: 1 });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setDraft(source); setCamera(detector); setError('');
    setSpectrumText(source?.spectrumCsv?.map(p => `${p.wavelengthNm}, ${p.powerWPerNm}`).join('\n') ?? '');
    setQeText(detector?.quantumEfficiency && detector.quantumEfficiency.length > 1 ? detector.quantumEfficiency.map(p => `${p.wavelengthNm}, ${p.value}`).join('\n') : '');
    setTransferText(part?.spectralTransfer?.points.map(p => `${p.wavelengthNm}, ${p.efficiency}, ${p.phaseDeg}`).join('\n') ?? '');
    setTransferNote(part?.spectralTransfer?.provenance ?? '');
    setGratingModel(String(part?.metadata?.gratingModelName ?? ''));
    setGrooveDensity(Number(part?.metadata?.grooveDensityLinesPerMm ?? design.grating.grooveDensityLinesPerMm));
    setTableOrder(part?.spectralTransfer?.diffractionOrder ?? Number(part?.metadata?.order ?? design.grating.order));
    setGratingResponse(part?.rcwaGrating ? 'rcwa' : part?.gratingProfile ? 'scalar-profile' : part?.spectralTransfer ? 'table' : 'legacy');
    setRcwa(part?.rcwaGrating ?? defaultRcwaGrating());
    setGrooveProfile(part?.gratingProfile ?? { kind: 'rectangular', dutyCycle: 0.5, depthUm: source?.centerWavelengthNm * 1e-3 / 4 || 0.1625, blazeAngleDeg: 12, reflectivity: 1 });
  }, [source, detector, part]);
  if (!source || !draft || !detector || !camera) return null;
  const label = (id?: string) => design.components.find(c => c.id === id)?.label ?? id ?? 'Source';
  const edit = <K extends keyof CoherentSourceSpec>(key: K, value: CoherentSourceSpec[K]) => { setDraft({ ...draft, [key]: value }); setSaved(false); };
  const withTables = () => {
    const spectrumCsv = draft.spectralShape === 'csv' ? parseRows(spectrumText, 2).map(([wavelengthNm, powerWPerNm]) => ({ wavelengthNm, powerWPerNm })) : undefined;
    return { ...draft, spectrumCsv };
  };
  let report: ReturnType<typeof broadbandSamplingReport> | null = null;
  let samplingError = '';
  const angle = design.grating.incidenceAngleDeg * Math.PI / 180;
  const hasMeasurementTarget = design.components.some(c => c.kind === 'target');
  const reportDensity = part?.kind === 'reflection-grating' && part.id === design.grating.componentId ? grooveDensity : design.grating.grooveDensityLinesPerMm;
  const slope = (design.grating.order * draft.centerWavelengthNm * 1e-6 * reportDensity - Math.sin(angle)) / Math.max(1e-12, Math.abs(design.grating.detectorMagnification));
  try { report = broadbandSamplingReport(withTables(), camera, slope); } catch (caught) { samplingError = String((caught as Error).message); }
  const apply = () => {
    try {
      const nextSource = withTables(); sourceSpectrum(nextSource);
      if (!(nextSource.totalPowerW > 0)) throw new Error('Total power must be positive. Enter the measured power within the selected band.');
      if (![camera.measurementHeightRangeMm ?? 1, camera.targetHeightResolutionUm ?? 6].every(v => Number.isFinite(v) && v > 0)) throw new Error('Height range and resolution must be positive.');
      const qe = parseRows(qeText, 2).map(([wavelengthNm, value]) => ({ wavelengthNm, value }));
      if (qe.length) {
        validateSpectralTable(qe, p => [p.value]);
        if (qe.some(p => p.value < 0 || p.value > 1)) throw new Error('QE must be 0–1. Relative sensitivity is NOT absolute QE.');
      }
      if (part?.kind === 'reflection-grating' && !(Number.isFinite(grooveDensity) && grooveDensity > 0)) throw new Error('Grating groove density must be positive.');
      const usingTable = part?.kind !== 'reflection-grating' || gratingResponse === 'table';
      if (part?.kind === 'reflection-grating' && gratingResponse === 'table' && !transferText.trim()) throw new Error('Enter the grating spectral table or select Fixed efficiency.');
      if (part?.kind === 'reflection-grating' && gratingResponse === 'scalar-profile') validateGratingProfile(grooveProfile);
      if (part?.kind === 'reflection-grating' && gratingResponse === 'rcwa') validateRcwa(rcwa);
      const transfer = usingTable && transferText.trim() ? { points: parseRows(transferText, 3).map(([wavelengthNm, efficiency, phaseDeg]) => ({ wavelengthNm, efficiency, phaseDeg })), provenance: transferNote,
        ...(part?.kind === 'reflection-grating' ? { diffractionOrder: tableOrder } : {}) } : undefined;
      if (transfer) transfer.points = validateSpectralTransfer(transfer);
      const next = structuredClone(design);
      next.sources = (next.sources?.length ? next.sources : [next.source]).map(s => (s.componentId ?? s.id) === (source.componentId ?? source.id) ? nextSource : s);
      if ((next.source.componentId ?? next.source.id) === (source.componentId ?? source.id)) next.source = nextSource;
      const nextCamera = { ...camera, quantumEfficiency: qe.length ? qe.sort((a, b) => a.wavelengthNm - b.wavelengthNm) : detector.quantumEfficiency?.slice(0, 1), quantumEfficiencyOutside: 'zero' as const };
      next.detectors = (next.detectors?.length ? next.detectors : [next.detector]).map(d => (d.componentId ?? d.id) === (detector.componentId ?? detector.id) ? nextCamera : d);
      if ((next.detector.componentId ?? next.detector.id) === (detector.componentId ?? detector.id)) next.detector = nextCamera;
      if (part) next.components = next.components.map(c => c.id === part.id ? { ...c, spectralTransfer: transfer,
        gratingProfile: part.kind === 'reflection-grating' && gratingResponse === 'scalar-profile' ? { ...grooveProfile } : undefined,
        rcwaGrating: part.kind === 'reflection-grating' && gratingResponse === 'rcwa' ? structuredClone(rcwa) : undefined,
        metadata: part.kind === 'reflection-grating' ? { ...c.metadata, gratingModelName: gratingModel, grooveDensityLinesPerMm: grooveDensity } : c.metadata } : c);
      if (part?.kind === 'reflection-grating' && part.id === next.grating.componentId) next.grating.grooveDensityLinesPerMm = grooveDensity;
      updateActiveCoherentDesign(next, 'broadband-settings'); setSaved(true); setError('');
    } catch (caught) { setError((caught as Error).message); }
  };
  return <details className="broadband-settings">
    <summary>{uiText("Broadband model & sampling")} <small>{uiText("Source → spectral transfer → Camera → height")}</small></summary>
    <fieldset disabled={disabled} onChange={() => setSaved(false)}>
      <div className="broadband-settings__grid">
        <section><h3>{uiText("1 · Source spectrum")}</h3>
          <label>{uiText("Source")}<select value={source.componentId ?? source.id} onChange={e => setSourceId(e.target.value)}>{sources.map(s => <option key={s.componentId ?? s.id} value={s.componentId ?? s.id}>{label(s.componentId ?? s.id)}</option>)}</select></label>
          <label>{uiText('Import spectrum (CSV / TSV)')} <input type="file" accept=".csv,.tsv,.txt" onChange={async event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            try {
              const points = parseSourceSpectrum(await file.text());
              setDraft(current => current ? withSourceSpectrum(current, points) : current);
              setSpectrumText(points.map(p => `${p.wavelengthNm}, ${p.powerWPerNm}`).join('\n'));
              setError('');
            } catch (cause) { setError((cause as Error).message); }
          }} /></label>
          <div className="broadband-settings__pair">
            <label>{uiText("Minimum (nm)")}<input type="number" min="1" value={draft.minWavelengthNm ?? draft.centerWavelengthNm} onChange={e => edit('minWavelengthNm', Number(e.target.value))} /></label>
            <label>{uiText("Maximum (nm)")}<input type="number" min="1" value={draft.maxWavelengthNm ?? draft.centerWavelengthNm} onChange={e => edit('maxWavelengthNm', Number(e.target.value))} /></label>
          </div>
          <label>{uiText("Reference wavelength (nm)")}<input type="number" min="1" value={draft.centerWavelengthNm} onChange={e => edit('centerWavelengthNm', Number(e.target.value))} /></label>
          <label>{uiText("Power in selected band (W)")}<input type="number" min="0" step="any" value={draft.totalPowerW} onChange={e => edit('totalPowerW', Number(e.target.value))} /></label>
          <label>{uiText("Density per nm")}<select value={draft.spectralShape ?? 'gaussian'} onChange={e => edit('spectralShape', e.target.value as CoherentSourceSpec['spectralShape'])}><option value="gaussian">{uiText("Gaussian (assumption)")}</option><option value="flat">{uiText("Flat per nm (assumption)")}</option><option value="csv">{uiText("Measured / supplied table")}</option></select></label>
          {(draft.spectralShape ?? 'gaussian') === 'gaussian' ? <label>{uiText("Gaussian FWHM (nm)")}<input type="number" min="0" step="any" value={draft.bandwidthFwhmNm} onChange={e => edit('bandwidthFwhmNm', Number(e.target.value))} /></label> : null}
          {draft.spectralShape === 'csv' ? <label>{uiText("nm, relative density / nm")}<textarea aria-label={uiText("Source spectrum table")} rows={4} value={spectrumText} onChange={e => setSpectrumText(e.target.value)} placeholder={'450, 0.2\n550, 1\n1000, 0.3'} /></label> : null}
          <label>{uiText("Integration")}<select value={draft.spectralIntegration ?? 'legacy'} onChange={e => edit('spectralIntegration', e.target.value as CoherentSourceSpec['spectralIntegration'])}><option value="legacy">{uiText("Legacy (existing files)")}</option><option value="wavenumber">{uiText("Uniform 1/λ · weighted trapezoid")}</option><option value="wavelength">{uiText("Uniform λ · weighted trapezoid")}</option></select></label>
          <div className="broadband-settings__pair"><label>{uiText("Spectral samples")}<input type="number" min="1" max="4097" value={draft.spectralSamples} onChange={e => edit('spectralSamples', Number(e.target.value))} /></label><button type="button" disabled={(draft.spectralIntegration ?? 'legacy') === 'legacy' || draft.spectralSamples >= 4097} onClick={() => edit('spectralSamples', Math.min(4097, Math.max(3, 2 * draft.spectralSamples - 1)))}>{uiText("Refine N → 2N−1")}</button></div>
          <label>{uiText("Source data / assumptions")}<input value={draft.spectrumProvenance ?? ''} onChange={e => edit('spectrumProvenance', e.target.value)} /></label>
          <p>{uiText("Tables are normalized to the entered total power.")}</p>
        </section>
        <section><h3>{uiText("2 · Spectral transfer")}</h3>
          {part ? <><label>{uiText("Component")}<select value={part.id} onChange={e => setPartId(e.target.value)}>{parts.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
            {part.kind === 'reflection-grating' ? <>
              <label>{uiText("Grating manufacturer / model")}<input value={gratingModel} onChange={e => setGratingModel(e.target.value)} placeholder={uiText("Custom / vendor part number")} /></label>
              <div className="broadband-settings__pair"><label>{uiText("Grooves (lines/mm)")}<input type="number" min="0" step="any" value={grooveDensity} onChange={e => setGrooveDensity(Number(e.target.value))} /></label><label>{uiText("Table / template order")}<input type="number" step="1" value={tableOrder} onChange={e => setTableOrder(Number(e.target.value))} /></label></div>
              <p>{uiText("Groove density changes the physical grating. Diffraction order is selected by the exit port in Optical Paths; a table/order mismatch stops the calculation. This panel does not silently rewire saved paths.")}</p>
              <label>{uiText("Grating efficiency model")}<select value={gratingResponse} onChange={e => setGratingResponse(e.target.value)}><option value="legacy">{uiText("Fixed efficiency · existing value")}</option><option value="table">{uiText("Measured / supplied spectral table")}</option><option value="scalar-profile">{uiText("Groove profile · scalar approximation")}</option><option value="rcwa">{uiText("RCWA · TE/TM · dispersive metal film")}</option></select></label>
              {gratingResponse === 'scalar-profile' ? <GratingProfileEditor profile={grooveProfile} onChange={setGrooveProfile} density={grooveDensity} wavelength={draft.centerWavelengthNm} minWavelength={draft.minWavelengthNm ?? draft.centerWavelengthNm} maxWavelength={draft.maxWavelengthNm ?? draft.centerWavelengthNm} order={tableOrder} /> : null}
            </> : null}
            {part.kind !== 'reflection-grating' || gratingResponse === 'table' ? <>
            <label>{uiText("nm, power efficiency (0–1), unwrapped phase (deg)")}<textarea aria-label={uiText("Component spectral transfer table")} rows={5} value={transferText} onChange={e => setTransferText(e.target.value)} placeholder={'450, 0.5, 0\n650, 0.8, 0'} /></label>
            <label>{uiText("Data source / angle / order / polarization")}<input value={transferNote} onChange={e => setTransferNote(e.target.value)} /></label></> : null}</> : <p>{uiText("Add a grating, mirror or ND filter in Optical System to enter its spectral response.")}</p>}
          <p>{uiText("Blank uses the existing scalar efficiency. A table replaces it; amplitude = √efficiency. Outside the table: zero throughput. Phase is additional coating phase, not geometric OPL. Enter 0 only as an explicit assumption.")}</p>
          <p>{uiText("Tables must match actual incidence, order and polarization. BS R/T remain the configured scalar values. Fixed, table and groove-profile responses are alternatives, never multiplied together.")}</p>
        </section>
        <section><h3>{uiText("3 · Camera & measurement goal")}</h3>
          <label>{uiText("Camera")}<select value={detector.componentId ?? detector.id} onChange={e => setDetectorId(e.target.value)}>{detectors.map(d => <option key={d.componentId ?? d.id} value={d.componentId ?? d.id}>{label(d.componentId ?? d.id)}</option>)}</select></label>
          <p>{camera.detectorModel ?? 'Custom Camera'} · {camera.pixelCountX} × {camera.pixelCountY} · {camera.pixelPitchUm} µm · {camera.bitDepth} bit</p>
          <label>{uiText("nm, absolute QE (0–1)")}<textarea aria-label={uiText("Camera QE table")} rows={4} value={qeText} onChange={e => setQeText(e.target.value)} placeholder={'450, 0.5\n550, 0.6\n1000, 0.03'} /></label>
          <label>{uiText("QE provenance")}<input value={camera.quantumEfficiencyProvenance ?? ''} onChange={e => setCamera({ ...camera, quantumEfficiencyProvenance: e.target.value })} /></label>
          <p>{uiText("Outside the table: zero QE. Blank retains the scalar QE assumption. Published relative sensitivity is not absolute QE. UC-1.1 preset does not invent QE, full well or noise.")}</p>
          <div className="broadband-settings__pair"><label>{uiText("Full height span (mm)")}<input type="number" min="0" step="any" value={camera.measurementHeightRangeMm ?? 1} onChange={e => setCamera({ ...camera, measurementHeightRangeMm: Number(e.target.value) })} /></label><label>{uiText("Resolution goal (µm)")}<input type="number" min="0" step="any" value={camera.targetHeightResolutionUm ?? 6} onChange={e => setCamera({ ...camera, targetHeightResolutionUm: Number(e.target.value) })} /></label></div>
          <p>{uiText("Height span is centred on zero (1 mm = ±0.5 mm). Resolution is not an accuracy tolerance. These goals do not change the optics or the reconstruction search range.")}</p>
        </section>
      </div>
      {part?.kind === 'reflection-grating' && gratingResponse === 'rcwa' ? <RcwaGratingEditor key={part.id} value={rcwa} onChange={setRcwa} density={grooveDensity} minNm={draft.minWavelengthNm ?? draft.centerWavelengthNm} maxNm={draft.maxWavelengthNm ?? draft.centerWavelengthNm} centerNm={draft.centerWavelengthNm} order={tableOrder}/> : null}
      {report && hasMeasurementTarget ? <div className="broadband-settings__checks" aria-label={uiText("Broadband sampling checks")}>
        <p><b>{report.spectralPass ? 'Sampling condition met' : 'Spectral undersampling'}</b> {uiText("· centred height span ≤")} {report.unaliasedHeightSpanMm.toFixed(4)} {uiText("mm; at least")} {report.minimumUniformKSamples ?? '—'} {uiText("uniform-1/λ samples for the goal. This excludes additional unbalanced arm OPD.")}</p>
        {design.grating.componentId ? <p><b>{uiText("Linear-delay relay estimate")}</b> {uiText("· height step")} {report.heightPitchUm.toFixed(3)} {uiText("µm/px · encoded span")} {report.encodedHeightSpanMm.toFixed(3)} {uiText("mm · carrier")} {report.carrierCyclesPerPixel.toFixed(3)} {uiText("cycles/px (≤0.5).")} {report.rangePass && report.resolutionSamplingPass && report.carrierPass ? 'Necessary Camera sampling conditions met.' : 'Camera range / depth sampling / carrier conditions are not all met; change the optical encoding before claiming the measurement goal.'}</p> : null}
        <p>{uiText("Apply → Run → Refine samples → Apply → Run compares actual Camera columns and valid recovered heights. No automatic run. Convergence alone is not experimental accuracy. Broadband mode uses QE-weighted electron images for reconstruction.")}</p>
      </div> : <p role="status">{samplingError || 'No physical Target in this configuration: Camera power / dispersion only. Height-range sampling checks are not applicable. Refine spectral samples to check throughput convergence.'}</p>}
      {error ? <p role="alert">{error}</p> : null}
      <button type="button" className="analysis-window-primary-action" onClick={apply}>{uiText("Apply broadband settings")}</button>{saved ? <span role="status"> {uiText("Saved · press Run")}</span> : null}
    </fieldset>
  </details>;
}
