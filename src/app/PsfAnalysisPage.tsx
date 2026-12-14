import { AnalysisRunButton } from './AnalysisRunButton';
import { AnalysisOptions } from './AnalysisOptions';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed } from '../shared/execution';
import { analysisProgress } from '../shared/analysis-language';
import { getUiLanguage } from '../shared/ui-language';
import { recordAnalysisResult } from '../shared/analysis-result';

import { uiText, analysisChoice } from '../shared/ui-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PSFPlotter } from '../../evaluation/psf/psf-plot.ts';
import {
  getBestHost, getRows, buildObjectOptions, buildWavelengthOptions, getPrimaryWavelength,
  buildWavelengthEntries, createCancelToken, throwIfCancelled, type CancelToken, type SelectOption,
} from './psf-input';
import { computePsfSpectrum, describePsfSpectrum, mixPsfSpectrum } from './psf-spectrum-model';
export * from './psf-input';
import {
  ANALYSIS_PUPIL_SAMPLING_OPTIONS,
  usePupilSampling,
  AnalysisGridSamplingField,
} from './AnalysisGridSamplingField';


export function ProgressBar({ value, text }: { value: number; text: string }) {
  return (
    <div className="analysis-window-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <div className="analysis-window-progress__label"><span>{Math.round(value)}%</span><span>{analysisProgress(text)}</span></div>
      <div className="analysis-window-progress__track"><div className="analysis-window-progress__value" style={{ width: `${value}%` }} /></div>
    </div>
  );
}

export function PsfAnalysisPage() {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const statsRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<CancelToken | null>(null);
  const [objectOptions, setObjectOptions] = useState<SelectOption[]>([{ value: '0', label: '1' }]);
  const [wavelengthOptions, setWavelengthOptions] = useState<SelectOption[]>([{ value: 'all', label: 'All' }]);
  const [objectIndex, setObjectIndex] = useState('0');
  const [wavelength, setWavelength] = useState('all');
  const [zeroPad, setZeroPad] = useState<'auto' | 'none' | '512' | '1024' | '2048' | '4096'>('auto');
  const [samplingSize, setSamplingSize] = usePupilSampling(32);
  const [logScale, setLogScale] = useState(false);
  const [colorMode, setColorMode] = useState<'pseudo' | 'true' | 'false'>('true');
  const [opdMode, setOpdMode] = useState<'raw' | 'pistonTiltRemoved' | 'pistonTiltDefocusRemoved'>('raw');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [analysisNote, setAnalysisNote] = useState('');
  const [error, setError] = useState('');

  const refreshOptions = useCallback(() => {
    const host = getBestHost();
    const objects = buildObjectOptions(getRows(host, 'object'));
    const wavelengths = buildWavelengthOptions(host, getRows(host, 'source'));
    setObjectOptions(objects);
    setWavelengthOptions(wavelengths);
    setObjectIndex((current) => objects.some((option) => option.value === current) ? current : (objects[0]?.value || '0'));
    setWavelength((current) => wavelengths.some((option) => option.value === current) ? current : 'all');
  }, []);

  useEffect(() => {
    refreshOptions();
    window.addEventListener('focus', refreshOptions);
    window.addEventListener('coopt:main-ready', refreshOptions);
    return () => {
      window.removeEventListener('focus', refreshOptions);
      window.removeEventListener('coopt:main-ready', refreshOptions);
    };
  }, [refreshOptions]);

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
    const token = cancelRef.current;
    if (token && !token.aborted) token.abort('Analysis window closed');
  }, []);

  const run = useCallback(async () => {
    if (busy || !chartRef.current) return;
    const token = createCancelToken();
    cancelRef.current = token;
    setBusy(true);
    setProgress(0);
    setProgressText('Starting...');
    setAnalysisNote('');
    setError('');
    chartRef.current.innerHTML = '';
    if (statsRef.current) statsRef.current.innerHTML = '';

    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      const host = getBestHost();
      const opticalRows = getRows(host, 'optical');
      const objectRows = getRows(host, 'object');
      const sourceRows = getRows(host, 'source');
      if (!opticalRows.length) throw new Error('No optical system data.');
      if (!objectRows.length) throw new Error('No object data.');
      const primary = getPrimaryWavelength(host, sourceRows);
      const wavelengthEntries = buildWavelengthEntries(wavelength, sourceRows, primary);
      const selectedObjectIndex = Math.max(0, Math.min(objectRows.length - 1, Math.floor(Number(objectIndex) || 0)));
      const selectedSamplingSize = Math.max(32, Math.min(4096, Math.floor(Number(samplingSize) || 32)));
      const requestedZeroPad = zeroPad === 'none'
        ? selectedSamplingSize
        : zeroPad === 'auto'
          ? 0
          : Number(zeroPad);
      const autoFftSize = Math.min(4096, Math.max(selectedSamplingSize, selectedSamplingSize * 4));
      const fftSize = !requestedZeroPad ? autoFftSize : Math.max(selectedSamplingSize, requestedZeroPad);
      const results = await computePsfSpectrum({
        opticalRows, fieldObjectRow:objectRows[selectedObjectIndex], wavelengthEntries,
        selectedSamplingSize, fftSize, opdMode, token,
        onProgress:(percent,message)=>{ setProgress(4+percent*0.9); setProgressText(message); },
      });
      throwIfCancelled(token);
      const { first, trueColor, targetPitch, accumulator, trueColorAccumulator, metrics } =
        mixPsfSpectrum(results,colorMode);
      const hybridResult = results.find((result:any) => result?.method === 'hybrid-geometric');
      const psfResult: any = {
        psfData: accumulator,
        trueColorData: trueColorAccumulator || undefined,
        metrics,
        samplingSize: selectedSamplingSize,
        wavelength: Number.isFinite(primary) && primary > 0 ? primary : first.wavelength,
        options: {
          pupilDiameter: first.scale.pupilDiameterMm,
          focalLength: first.scale.focalLengthMm,
          pixelSize: targetPitch,
        },
        metadata: {
          method: hybridResult ? 'hybrid-geometric-diffraction' : 'coherent-fft',
          backend: first.backend,
          samplingSize: selectedSamplingSize,
          fftSize: first.fftSize || fftSize,
          wavelengthMode: wavelength === 'all' ? 'all' : 'single',
          wavelengths: wavelengthEntries.map((entry) => entry.wavelength),
          weights: wavelengthEntries.map((entry) => entry.weight),
          opdDisplayMode: opdMode,
          pixelSize: targetPitch,
        },
        implementationUsed: first.backend ?? 'unknown',
      };

      setProgress(94);
      setProgressText('Rendering PSF...');
      const plotter = new PSFPlotter(chartRef.current);
      await plotter.plot2DPSF(psfResult, {
        logScale,
        trueColor,
        spectralColorMode: colorMode,
        title: '',
        recenterToCentroid: false,
        showMetrics: false,
      });
      if (statsRef.current) plotter.displayStatistics(psfResult, statsRef.current);
      recordAnalysisResult('psf', {
        objectIndex: selectedObjectIndex, metadata: psfResult.metadata, pixelSizeUm: targetPitch,
        metrics: psfResult.metrics, psf: accumulator,
        spectrum: describePsfSpectrum(results),
      });
      if (hybridResult) {
        const spanX = Number(hybridResult?.geometricSpanUm?.x);
        const spanY = Number(hybridResult?.geometricSpanUm?.y);
        const required = Number(hybridResult?.phaseSampling?.requiredPupilSampling);
        const spanText = Number.isFinite(spanX) && Number.isFinite(spanY)
          ? `Geometric span ${(spanX / 1000).toFixed(3)} × ${(spanY / 1000).toFixed(3)} mm.`
          : '';
        const samplingText = Number.isFinite(required)
          ? ` A coherent FFT would require about ${Math.ceil(required).toLocaleString()} pupil samples.`
          : '';
        const detectorRays = Number(hybridResult?.geometricSampling?.rayCount);
        const detectorSpacing = Number(hybridResult?.geometricSampling?.effectiveSpacingUm);
        const detectorText = Number.isFinite(detectorRays) && Number.isFinite(detectorSpacing)
          ? ` Detector density reconstructed from ${Math.round(detectorRays).toLocaleString()} rays at ${detectorSpacing.toFixed(2)} µm measured spacing.`
          : '';
        setAnalysisNote(getUiLanguage()==='ja' ? [
          '幾何光学と回折を組み合わせたPSF。',
          spanText && '幾何光学的な広がり '+(spanX/1000).toFixed(3)+' × '+(spanY/1000).toFixed(3)+' mm。',
          detectorText && detectorRays.toLocaleString()+' 本の光線から検出面の密度を再構成（実測間隔 '+detectorSpacing.toFixed(2)+' µm）。',
          samplingText && 'コヒーレントFFTに必要な瞳サンプル数は約 '+Math.ceil(required).toLocaleString()+'。'
        ].filter(Boolean).join(' ') : `Hybrid geometric + diffraction PSF. ${spanText}${detectorText}${samplingText}`.trim());
      } else {
        const required = Number(first?.phaseSampling?.requiredPupilSampling);
        setAnalysisNote(Number.isFinite(required)
          ? getUiLanguage()==='ja' ? 'コヒーレントFFTによるPSF。位相サンプリングを確認済み（必要数は約 '+Math.ceil(required).toLocaleString()+'）。' : `Coherent FFT PSF · phase sampling verified (required ≈ ${Math.ceil(required).toLocaleString()}).`
          : 'Coherent FFT PSF.');
      }
      setProgress(100);
      setProgressText('Done');
    } catch (caught: any) {
      computationFailed(caught);
      const message = String(caught?.message || caught || 'PSF analysis failed');
      if (token.aborted || caught?.code === 'CANCELLED' || message.toLowerCase().includes('cancel')) {
        setProgress(100);
        setProgressText('Cancelled');
      } else {
        setProgress(100);
        setProgressText('Failed');
        setError(message);
      }
    } finally {
      cancelRef.current = null;
      setBusy(false);
      window.setTimeout(() => setProgressText((current) => current === 'Done' ? '' : current), 350);
    }
  }, [busy, colorMode, logScale, objectIndex, opdMode, samplingSize, wavelength, zeroPad]);

  return (
    <div className="analysis-window-page" data-analysis-kind="psf">
      <div className="analysis-window-commandbar">
        <label className="analysis-window-field"><span>{uiText("Wavelength")}</span><select value={wavelength} onChange={(event) => setWavelength(event.target.value)}>{wavelengthOptions.map((option) => <option key={option.value} value={option.value}>{analysisChoice(option.label)}</option>)}</select></label>
        <label className="analysis-window-field"><span>{uiText("Object")}</span><select value={objectIndex} onChange={(event) => setObjectIndex(event.target.value)}>{objectOptions.map((option) => <option key={option.value} value={option.value}>{analysisChoice(option.label)}</option>)}</select></label>
        <AnalysisOptions>
          <AnalysisGridSamplingField value={samplingSize} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS} onValueChange={(value) => setSamplingSize(Number(value))} title={uiText("Ray-traced OPD grid size across the pupil")} />
          <label className="analysis-window-field"><span>{uiText("Zero pad")}</span><select value={zeroPad} onChange={(event) => setZeroPad(event.target.value as any)} title={uiText("Auto 4x: FFT size = OPD grid x4. None: no padding.")}><option value="auto">{uiText("Auto 4x")}</option><option value="none">{uiText("None")}</option><option value="512">512</option><option value="1024">1024</option><option value="2048">2048</option><option value="4096">4096</option></select></label>
          <label className="analysis-window-toggle"><input type="checkbox" checked={logScale} onChange={(event) => setLogScale(event.target.checked)} />{uiText("Log scale")}</label>
          <label className="analysis-window-field"><span>{uiText("Color")}</span><select value={colorMode} onChange={(event) => setColorMode(event.target.value as any)} title={uiText("True color renders wavelengths outside the modeled human visual response black. False color gives UV/IR symbolic analysis colours.")}><option value="pseudo">{uiText("Pseudo color")}</option><option value="true">{uiText("True color")}</option><option value="false">{uiText("False color (UV/IR)")}</option></select></label>
          <label className="analysis-window-field"><span>{uiText("Wavefront")}</span><select value={opdMode} onChange={(event) => setOpdMode(event.target.value as any)} title={uiText("Raw preserves wavefront tilt and wavelength-dependent image displacement.")}><option value="raw">{uiText("Preserve P/T (Raw)")}</option><option value="pistonTiltRemoved">{uiText("Remove P/T")}</option><option value="pistonTiltDefocusRemoved">{uiText("Remove P/T/D")}</option></select></label>
        </AnalysisOptions>
        <AnalysisRunButton busy={busy} run={run} title={uiText("Show PSF")}
          stop={() => cancelRef.current?.abort('Cancelled by user')} />
      </div>
      <ExecutionPanel />
      {(busy || !!progressText) ? <ProgressBar value={progress} text={progressText || 'Working...'} /> : null}
      {error ? <div className="analysis-window-error">{uiText(error)}</div> : null}
      {analysisNote ? <div className="analysis-window-psf-diagnostic">{analysisNote}</div> : null}
      <div className="analysis-window-psf-content">
        <div id="analysis-psf-chart-stats" className="analysis-window-psf-stats" ref={statsRef} />
        <div id="analysis-psf-chart" className="analysis-window-chart analysis-window-psf-chart" ref={chartRef} />
      </div>
    </div>
  );
}
