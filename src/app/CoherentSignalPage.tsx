import { AnalysisRunButton } from './AnalysisRunButton';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, executionSnapshot, resetExecution, subscribeExecution } from '../shared/execution';
import { ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import { analysisProgress } from '../shared/analysis-language';
import { getUiLanguage } from '../shared/ui-language';
import { getRustRayTracingWasmSync, preloadRustRayTracingWasm } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { recordAnalysisResult } from '../shared/analysis-result';
import { readDarkMode, subscribeAppearance } from '../shared/appearance';
import { PlaneSignalPanel } from './PlaneSignalPanel';
import { CalibratedCameraScanPanel } from './CalibratedCameraScanPanel';
import { uiText } from '../shared/ui-language';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import {
  buildDetectorDisplayRaster,
  calculateImagingDetectorSignal,
  calculateDetectorSignalFromPowerMap,
  convolveDetectorPowerWithPsf,
  reconstructSampledDetectorIrradiance,
  synthesizeDetectorLinearOpdCameraRaster,
  type ImagingDetectorSignal,
} from '../../analysis/detector-signal.ts';
import { convolveDetectorFieldsInWorker } from './coherent-detector-worker-client.ts';
import {
  reconstructSurfaceFromDetectorSignal,
  type CoherentDetectorSpec,
  type CoherentSurfaceSimulationResult,
  type TargetProfileSpec,
} from '../../analysis/coherent-assembly.ts';
import {
  reconstructDualCombSurfaceFromCamera,
  type DualCombCameraReconstructionResult,
} from '../../analysis/dual-comb-camera-reconstruction.ts';
import {
  getHybridDetectorPlaneOffset,
  getHybridDetectorSequentialGroups,
} from '../../analysis/hybrid-detector-plane.ts';
import {
  runNonSequentialTrace,
  type NonSequentialDetectorResult,
  type NonSequentialTraceResult,
} from '../../analysis/nonsequential-trace.ts';
import {
  readActiveConfiguration,
  readActiveCoherentDesign,
  subscribeActiveCoherentDesign,
  type ActiveCoherentDesignSnapshot,
} from '../../data/coherent-config-store.ts';
import { runPortRoutedTrace, type PortRouteMetrics, type PortRoutedTraceResult } from '../../analysis/port-routed-trace.ts';
import { compileOpticalSystem } from '../../analysis/optical-system-compiler.ts';
import { computeFieldPsf, type FieldPsfComputeResult } from './MultiFieldPsfPage.tsx';
import { createCancelToken, getBestHost, getRows, type CancelToken } from './PsfAnalysisPage.tsx';
import './CoherentSignalPage.css';
import { BroadbandSettingsPanel } from './BroadbandSettingsPanel.tsx';
import { compareBroadbandRuns, type BroadbandRunFingerprint } from '../../analysis/broadband-sampling.ts';

const finite = (value: unknown, fallback = 0): number => Number.isFinite(Number(value)) ? Number(value) : fallback;
const format = (value: unknown, digits = 3): string => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—';

type DisplayQuantity = 'adu' | 'electrons' | 'power';
type AreaResult = {
  signal: ImagingDetectorSignal;
  propagation: 'port-routed-exact' | 'routed-coherent' | 'coherent-field' | 'intensity-fallback';
  spectralModeCount: number;
  interferingModeCount: number;
  complexKernelCount: number;
  warning: string;
};

type SurfaceReconstruction = {
  measurementQuantity?: 'electrons' | 'power';
  result: CoherentSurfaceSimulationResult;
  baseOpdMm: number;
  calibrationMinUm: number;
  calibrationMaxUm: number;
  usable: boolean;
  sampledTargetSpanMm: number;
  targetCoverageFraction: number;
  blockingReasons: string[];
};

type DualCombSurfaceReconstruction = {
  result: DualCombCameraReconstructionResult;
  measurementRouteLabel: string;
  referenceRouteLabel: string;
  localOscillatorRouteLabel: string;
};

function broadbandCoherenceLengthMm(source: any): number | null {
  if (source?.kind !== 'supercontinuum') return null;
  const centerNm = finite(source.centerWavelengthNm);
  const bandwidthNm = finite(source.bandwidthFwhmNm, finite(source.maxWavelengthNm) - finite(source.minWavelengthNm));
  if (!(centerNm > 0 && bandwidthNm > 0)) return null;
  return 0.44 * centerNm * centerNm / bandwidthNm * 1e-6;
}

function targetProfileSummary(design: ActiveCoherentDesignSnapshot['design']): string {
  const component = design.components.find((entry) => entry.kind === 'target');
  const parameters = (component as any)?.parameters ?? {};
  const label = component?.label || 'Target';
  const kind = String(parameters.profile ?? design.target.kind ?? 'flat').toLowerCase();
  const widthMm = Math.max(1e-9, finite(parameters.widthMm, design.target.spanMm));
  const offsetUm = finite(parameters.offsetUm, design.target.offsetUm);
  const amplitudeUm = finite(parameters.amplitudeUm, design.target.amplitudeUm);
  const periodMm = Math.max(1e-9, finite(parameters.periodMm, design.target.periodMm));
  const stepPositionMm = finite(parameters.stepPositionMm, design.target.stepPositionMm);
  if (kind === 'tilt') {
    return `${label} · Tilt ${format(offsetUm - amplitudeUm, 3)} → ${format(offsetUm + amplitudeUm, 3)} µm across local X ${format(widthMm, 3)} mm`;
  }
  if (kind === 'sine') {
    return `${label} · Sine ${format(offsetUm, 3)} ± ${format(Math.abs(amplitudeUm), 3)} µm · period ${format(periodMm, 3)} mm along local X`;
  }
  if (kind === 'step') {
    return `${label} · Step ${format(offsetUm, 3)} → ${format(offsetUm + amplitudeUm, 3)} µm at local X ${format(stepPositionMm, 3)} mm`;
  }
  if (kind === 'csv') return `${label} · CSV height profile along local X`;
  return `${label} · Flat ${format(offsetUm, 3)} µm`;
}

function detectorCalibrationRange(
  detector: CoherentDetectorSpec,
): { minimumUm: number; maximumUm: number } {
  const detectorMinimumUm = Number(detector.calibrationMinUm);
  const detectorMaximumUm = Number(detector.calibrationMaxUm);
  return {
    minimumUm: Number.isFinite(detectorMinimumUm) ? detectorMinimumUm : -80,
    maximumUm: Number.isFinite(detectorMaximumUm) ? detectorMaximumUm : 80,
  };
}

function profilePeakToValley(values: ArrayLike<number>): number {
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    const value = Number(values[index]);
    if (!Number.isFinite(value)) continue;
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  return Number.isFinite(minimum) && Number.isFinite(maximum) ? maximum - minimum : 0;
}

function recoveredStepHeightUm(result: CoherentSurfaceSimulationResult, target: TargetProfileSpec): number | null {
  if (target.kind !== 'step') return null;
  const left: number[] = [];
  const right: number[] = [];
  const guardMm = Math.max(0, finite(target.spanMm) * 0.01);
  result.xMm.forEach((xMm, index) => {
    if (xMm < finite(target.stepPositionMm) - guardMm) left.push(result.recoveredHeightUm[index]);
    if (xMm > finite(target.stepPositionMm) + guardMm) right.push(result.recoveredHeightUm[index]);
  });
  if (!left.length || !right.length) return null;
  const leftMean = left.reduce((sum, value) => sum + value, 0) / left.length;
  const rightMean = right.reduce((sum, value) => sum + value, 0) / right.length;
  return rightMean - leftMean;
}

function adaptPortRoutedResult(result: PortRoutedTraceResult, design: ActiveCoherentDesignSnapshot['design'], quality: 'preview' | 'full'): NonSequentialTraceResult {
  const detectorById = new Map((design.detectors ?? [design.detector]).map((detector, index) => [detectorId(detector, index), detector]));
  return {
    segments: result.segments.map((segment) => ({
      rayId: segment.rayId,
      parentRayId: null,
      startMm: segment.fromMm,
      endMm: segment.toMm,
      wavelengthNm: segment.wavelengthNm,
      powerW: segment.powerW,
      surfaceId: `${segment.routeId}:${segment.kind}`,
      history: `${segment.routeId}:${segment.direction}:${segment.sequence + 1}`,
    })),
    detectors: result.detectors.map((detector) => {
      const spec = detectorById.get(detector.detectorId);
      return {
        detectorId: detector.detectorId,
        kind: spec?.kind ?? 'area',
        width: detector.width,
        height: detector.height,
        intensityWPerPixel: detector.intensityW,
        integratedPowerW: detector.totalPowerW,
        maximumWPerPixel: detector.intensityW.reduce((maximum, value) => Math.max(maximum, value), 0),
        hitCount: detector.hitCount,
        spectralFields: detector.spectralFields,
        timeSeconds: Array.from(detector.timeSeconds ?? []),
        timeSignalW: Array.from(detector.timeSignalW ?? []),
        rfBeats: detector.rfBeats ?? [],
      };
    }),
    spectrumLines: [], ghostPaths: [],
    energy: {
      emittedPowerW: result.energy.launchedPowerW,
      detectedRayPowerW: result.energy.detectedPowerW,
      escapedPowerW: result.energy.lostPowerW,
      absorbedPowerW: 0,
      truncatedPowerW: 0,
    },
    generatedRayCount: result.routeMetrics.reduce((sum, route) => sum + route.launchedRays, 0),
    terminatedRayCount: result.routeMetrics.reduce((sum, route) => sum + route.reachedRays, 0),
    warnings: result.warnings,
    revision: result.revision,
    quality,
  };
}

function detectorId(detector: CoherentDetectorSpec, index: number): string {
  return String(detector.id ?? detector.componentId ?? `detector-${index + 1}`);
}

interface AxisTick {
  value: number;
  positionPercent: number;
  label: string;
}

function formatAxisTick(value: number, step = 0): string {
  const zeroTolerance = step > 0 ? step * 1e-8 : 1e-12;
  if (Math.abs(value) <= zeroTolerance) return '0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e6 || magnitude < 1e-4) return value.toExponential(1);
  if (step > 0 && Number.isFinite(step)) {
    const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(step))));
    return value.toFixed(decimals).replace(/(\.\d*?[1-9])0+$|\.0+$/u, '$1');
  }
  if (magnitude >= 100) return value.toFixed(0);
  if (magnitude >= 10) return value.toFixed(1).replace(/\.0$/u, '');
  return value.toFixed(2).replace(/(\.\d*?[1-9])0+$|\.0+$/u, '$1');
}

function niceAxisStep(minimum: number, maximum: number, targetIntervals = 6): number {
  const rawStep = Math.abs(maximum - minimum) / Math.max(1, targetIntervals);
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exponent = 10 ** Math.floor(Math.log10(rawStep));
  const fraction = rawStep / exponent;
  const niceFraction = fraction <= 1.5 ? 1 : fraction <= 3 ? 2 : fraction <= 7 ? 5 : 10;
  return niceFraction * exponent;
}

function buildAxisTicks(minimum: number, maximum: number, targetIntervals = 6): AxisTick[] {
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return [];
  const lower = Math.min(minimum, maximum);
  const upper = Math.max(minimum, maximum);
  if (Math.abs(upper - lower) <= 1e-15) {
    return [{ value: lower, positionPercent: 50, label: formatAxisTick(lower) }];
  }
  const step = niceAxisStep(lower, upper, targetIntervals);
  const epsilon = step * 1e-8;
  const first = Math.ceil((lower - epsilon) / step) * step;
  const last = Math.floor((upper + epsilon) / step) * step;
  const values: number[] = [];
  for (let value = first; value <= last + epsilon && values.length < 24; value += step) {
    values.push(Math.abs(value) <= epsilon ? 0 : Number(value.toPrecision(12)));
  }
  if (lower < 0 && upper > 0 && !values.some((value) => value === 0)) values.push(0);
  if (values.length < 2) values.push(lower, upper);
  return [...new Set(values)]
    .sort((a, b) => a - b)
    .map((value) => ({
      value,
      positionPercent: (value - minimum) / (maximum - minimum) * 100,
      label: formatAxisTick(value, step),
    }));
}

function PlotAxes({
  xMinimum,
  xMaximum,
  yMinimum,
  yMaximum,
  xLabel,
  yLabel,
  children,
  className = '',
  imageAspectRatio,
}: {
  xMinimum: number;
  xMaximum: number;
  yMinimum: number;
  yMaximum: number;
  xLabel: string;
  yLabel: string;
  children: ReactNode;
  className?: string;
  imageAspectRatio?: number;
}) {
  const xTicks = buildAxisTicks(xMinimum, xMaximum);
  const yTicks = buildAxisTicks(yMinimum, yMaximum);
  return <div className={`coherent-signal-axis-frame ${className}`.trim()}
    style={imageAspectRatio ? { '--detector-aspect-ratio': imageAspectRatio } as CSSProperties : undefined}>
    <div className="coherent-signal-axis-title coherent-signal-axis-title--y">{yLabel}</div>
    <div className="coherent-signal-axis-ticks coherent-signal-axis-ticks--y">
      {yTicks.map((tick) => <span
        key={`y-${tick.value}`}
        className={tick.value === 0 ? 'is-zero' : ''}
        style={{ top: `${tick.positionPercent}%` }}
      >{tick.label}</span>)}
    </div>
    <div className="coherent-signal-axis-body">{children}</div>
    <div className="coherent-signal-axis-ticks coherent-signal-axis-ticks--x">
      {xTicks.map((tick) => <span
        key={`x-${tick.value}`}
        className={tick.value === 0 ? 'is-zero' : ''}
        style={{ left: `${tick.positionPercent}%` }}
      >{tick.label}</span>)}
    </div>
    <div className="coherent-signal-axis-title coherent-signal-axis-title--x">{xLabel}</div>
  </div>;
}

function ImagingSignalCanvas({ signal, quantity, logScale, pixelPitchUm }: { signal: ImagingDetectorSignal; quantity: DisplayQuantity; logScale: boolean; pixelPitchUm: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const values = quantity === 'adu' ? signal.aduPerPixel : quantity === 'electrons' ? signal.electronsPerPixel : signal.powerWPerPixel;
    const display = buildDetectorDisplayRaster(values, signal.width, signal.height);
    canvas.width = display.width;
    canvas.height = display.height;
    const context = canvas.getContext('2d');
    if (!context) return;
    const image = context.createImageData(display.width, display.height);
    const raster = getRustRayTracingWasmSync()?.intensity_rgba;
    if (raster) {
      image.data.set(raster(display.values, display.width, false, logScale, new Float64Array(2)));
      context.putImageData(image, 0, 0);
      return;
    }
    const maximum = Math.max(display.maximum, 1e-30);
    for (let index = 0; index < display.values.length; index += 1) {
      const linear = display.values[index] / maximum;
      const value = logScale ? Math.log10(1 + linear * 999) / 3 : linear;
      const offset = index * 4;
      image.data[offset] = Math.round(255 * Math.min(1, value * 2.3));
      image.data[offset + 1] = Math.round(255 * Math.max(0, Math.min(1, (value - 0.12) * 1.55)));
      image.data[offset + 2] = Math.round(255 * Math.max(0, Math.min(1, (value - 0.56) * 2.5)));
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }, [logScale, quantity, signal]);
  const halfWidthMm = signal.width * Math.max(1e-9, finite(pixelPitchUm, 1)) * 0.0005;
  const halfHeightMm = signal.height * Math.max(1e-9, finite(pixelPitchUm, 1)) * 0.0005;
  return <PlotAxes
    xMinimum={-halfWidthMm}
    xMaximum={halfWidthMm}
    yMinimum={-halfHeightMm}
    yMaximum={halfHeightMm}
    xLabel="Detector X (mm)"
    yLabel="Detector Y (mm)"
    className="coherent-signal-axis-frame--detector"
    imageAspectRatio={signal.width / signal.height}
  >
    <div className="coherent-signal-detector-stage" aria-label={uiText("Area Detector pixel boundary")} style={{ aspectRatio: `${signal.width} / ${signal.height}` }}>
      <canvas ref={ref} className="coherent-signal-heatmap" aria-label={`${quantity} detector signal`} />
    </div>
  </PlotAxes>;
}

function CoherenceEnvelopeCanvas({ result }: { result: CoherentSurfaceSimulationResult }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = result.width;
    canvas.height = result.height;
    const context = canvas.getContext('2d');
    if (!context) return;
    const image = context.createImageData(result.width, result.height);
    let maximum = 0;
    result.coherenceEnvelope.forEach((value) => { maximum = Math.max(maximum, finite(value)); });
    const scale = Math.max(1e-30, maximum);
    for (let index = 0; index < result.coherenceEnvelope.length; index += 1) {
      const normalized = Math.max(0, Math.min(1, finite(result.coherenceEnvelope[index]) / scale));
      // Suppress spectral side lobes in the diagnostic view so the calibrated
      // coherence ridge remains visually dominant without changing the peak
      // values used by reconstruction.
      const display = Math.pow(normalized, 1.8);
      const offset = index * 4;
      image.data[offset] = Math.round(255 * display);
      image.data[offset + 1] = Math.round(196 * Math.pow(display, 1.35));
      image.data[offset + 2] = Math.round(58 * Math.pow(display, 2));
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    context.strokeStyle = '#5ee7ff';
    context.lineWidth = Math.max(2, result.height / 180);
    context.beginPath();
    for (let x = 0; x < result.width; x += 1) {
      const peakY = finite(result.detectedRidgeY?.[x]);
      if (x === 0 || result.ridgeBreakBefore?.[x]) context.moveTo(x, peakY);
      else context.lineTo(x, peakY);
    }
    context.stroke();
  }, [result]);
  const xMinimum = result.xMm[0] ?? 0;
  const xMaximum = result.xMm[result.xMm.length - 1] ?? result.width - 1;
  const yMinimum = result.yMm[0] ?? 0;
  const yMaximum = result.yMm[result.yMm.length - 1] ?? result.height - 1;
  return <PlotAxes
    xMinimum={xMinimum}
    xMaximum={xMaximum}
    yMinimum={yMinimum}
    yMaximum={yMaximum}
    xLabel="Target X (mm)"
    yLabel="Detector Y (mm)"
    className="coherent-signal-axis-frame--reconstruction"
  >
    <div className="coherent-signal-reconstruction-image-stage">
      <canvas ref={ref} className="coherent-signal-reconstruction-image" aria-label={uiText("Coherence envelope and detected depth ridge")} />
    </div>
  </PlotAxes>;
}

function HeightProfileCanvas({ result }: { result: Pick<CoherentSurfaceSimulationResult, 'xMm' | 'targetHeightUm' | 'recoveredHeightUm'> }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const dark = useSyncExternalStore(subscribeAppearance, readDarkMode);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const width = 900;
    const height = 320;
    const inset = { left: 54, right: 18, top: 20, bottom: 38 };
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    const label = dark ? '#bbc8d7' : '#66758a';
    const originLabel = dark ? '#dbe6f1' : '#35465d';
    const grid = dark ? '#344256' : '#e1e7ef';
    const originGrid = dark ? '#586a80' : '#b8c3d2';
    context.clearRect(0, 0, width, height);
    context.fillStyle = dark ? '#192331' : '#ffffff';
    context.fillRect(0, 0, width, height);
    const xMinimum = Math.min(...result.xMm);
    const xMaximum = Math.max(...result.xMm);
    const allHeights = [...result.targetHeightUm, ...result.recoveredHeightUm].filter(Number.isFinite);
    let zMinimum = allHeights.length ? Math.min(...allHeights) : -1;
    let zMaximum = allHeights.length ? Math.max(...allHeights) : 1;
    const zMargin = Math.max(1, (zMaximum - zMinimum) * 0.12);
    zMinimum -= zMargin;
    zMaximum += zMargin;
    const plotWidth = width - inset.left - inset.right;
    const plotHeight = height - inset.top - inset.bottom;
    const px = (value: number) => inset.left + (value - xMinimum) / Math.max(1e-12, xMaximum - xMinimum) * plotWidth;
    const py = (value: number) => inset.top + (zMaximum - value) / Math.max(1e-12, zMaximum - zMinimum) * plotHeight;
    context.lineWidth = 1;
    context.fillStyle = label;
    context.font = '12px system-ui, sans-serif';
    context.textAlign = 'right';
    for (const tick of buildAxisTicks(zMinimum, zMaximum)) {
      const y = py(tick.value);
      context.strokeStyle = tick.value === 0 ? originGrid : grid;
      context.beginPath(); context.moveTo(inset.left, y); context.lineTo(width - inset.right, y); context.stroke();
      context.fillStyle = tick.value === 0 ? originLabel : label;
      context.font = tick.value === 0 ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif';
      context.fillText(tick.label, inset.left - 8, y + 4);
    }
    context.textAlign = 'center';
    for (const tick of buildAxisTicks(xMinimum, xMaximum)) {
      const x = px(tick.value);
      context.strokeStyle = tick.value === 0 ? originGrid : grid;
      context.beginPath(); context.moveTo(x, inset.top); context.lineTo(x, height - inset.bottom); context.stroke();
      context.fillStyle = tick.value === 0 ? originLabel : label;
      context.font = tick.value === 0 ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif';
      context.fillText(tick.label, x, height - inset.bottom + 17);
    }
    context.textAlign = 'left';
    context.font = '12px system-ui, sans-serif';
    context.strokeStyle = '#7a8799';
    context.strokeRect(inset.left, inset.top, plotWidth, plotHeight);
    const draw = (values: number[], color: string, lineWidth: number) => {
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.beginPath();
      values.forEach((value, index) => {
        const x = px(result.xMm[index]);
        const y = py(value);
        if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
      });
      context.stroke();
    };
    draw(result.targetHeightUm, label, 3);
    draw(result.recoveredHeightUm, '#e07a16', 2);
    context.fillStyle = label;
    context.fillText('X on Target (mm)', width / 2 - 45, height - 10);
    context.save();
    context.translate(15, height / 2 + 34);
    context.rotate(-Math.PI / 2);
    context.fillText('Height (µm)', 0, 0);
    context.restore();
  }, [result, dark]);
  return <canvas ref={ref} className="coherent-signal-profile-plot" aria-label={uiText("Input and reconstructed Target height profile")} />;
}

function TimeSignalCanvas({ result }: { result: NonSequentialDetectorResult }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const width = 900;
    const height = 300;
    const inset = { left: 76, right: 18, top: 18, bottom: 42 };
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, width, height);
    context.fillStyle = '#07101e';
    context.fillRect(0, 0, width, height);
    const values = result.timeSignalW ?? [];
    if (values.length < 2) return;
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const value of values) {
      minimum = Math.min(minimum, finite(value));
      maximum = Math.max(maximum, finite(value));
    }
    const span = Math.max(1e-30, maximum - minimum);
    const times = result.timeSeconds ?? [];
    const minimumTime = times.length ? finite(times[0]) : 0;
    const maximumTime = times.length ? finite(times[times.length - 1], values.length - 1) : values.length - 1;
    const plotWidth = width - inset.left - inset.right;
    const plotHeight = height - inset.top - inset.bottom;
    const timeScale = Math.abs(maximumTime) < 1e-6 ? 1e9 : Math.abs(maximumTime) < 1e-3 ? 1e6 : Math.abs(maximumTime) < 1 ? 1e3 : 1;
    const timeUnit = timeScale === 1e9 ? 'ns' : timeScale === 1e6 ? 'µs' : timeScale === 1e3 ? 'ms' : 's';
    context.lineWidth = 1;
    context.fillStyle = '#9fb1c9';
    context.font = '12px system-ui, sans-serif';
    for (const tick of buildAxisTicks(minimum, maximum, 5)) {
      const y = inset.top + (maximum - tick.value) / span * plotHeight;
      context.strokeStyle = tick.value === 0 ? 'rgba(184, 204, 232, 0.45)' : 'rgba(142, 164, 194, 0.22)';
      context.beginPath(); context.moveTo(inset.left, y); context.lineTo(width - inset.right, y); context.stroke();
      context.textAlign = 'right';
      context.fillStyle = tick.value === 0 ? '#dbe7f8' : '#9fb1c9';
      context.fillText(tick.label, inset.left - 8, y + 4);
    }
    const scaledMinimumTime = minimumTime * timeScale;
    const scaledMaximumTime = maximumTime * timeScale;
    for (const tick of buildAxisTicks(scaledMinimumTime, scaledMaximumTime, 5)) {
      const x = inset.left + (tick.value - scaledMinimumTime) / Math.max(1e-30, scaledMaximumTime - scaledMinimumTime) * plotWidth;
      context.strokeStyle = tick.value === 0 ? 'rgba(184, 204, 232, 0.45)' : 'rgba(142, 164, 194, 0.22)';
      context.beginPath(); context.moveTo(x, inset.top); context.lineTo(x, height - inset.bottom); context.stroke();
      context.textAlign = 'center';
      context.fillStyle = tick.value === 0 ? '#dbe7f8' : '#9fb1c9';
      context.fillText(tick.label, x, height - inset.bottom + 18);
    }
    context.strokeStyle = '#7a8799';
    context.strokeRect(inset.left, inset.top, plotWidth, plotHeight);
    context.strokeStyle = '#65a8ff';
    context.lineWidth = 1.5;
    context.beginPath();
    values.forEach((raw, index) => {
      const x = inset.left + index / Math.max(1, values.length - 1) * plotWidth;
      const y = inset.top + (maximum - finite(raw)) / span * plotHeight;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.stroke();
    context.fillStyle = '#9fb1c9';
    context.textAlign = 'center';
    context.fillText(`Time (${timeUnit})`, inset.left + plotWidth / 2, height - 8);
    context.save();
    context.translate(16, inset.top + plotHeight / 2);
    context.rotate(-Math.PI / 2);
    context.fillText('Power (W)', 0, 0);
    context.restore();
  }, [result]);
  return <canvas ref={ref} className="coherent-signal-timeplot" aria-label={uiText("Time detector signal")} />;
}

export function CoherentSignalPage() {
  const [view, setView] = useState<'waves' | 'detectors' | 'scan'>('waves');
  const running = useSyncExternalStore(subscribeExecution, executionSnapshot).status === 'running';
  const selectView = (next: typeof view) => {
    if (view !== next && !running) { resetExecution(); setView(next); }
  };
  const [snapshot, setSnapshot] = useState<ActiveCoherentDesignSnapshot>(() => readActiveCoherentDesign());
  const [objectIndex, setObjectIndex] = useState(0);
  const [samplingSize, setSamplingSize] = usePupilSampling(64);
  const [quantity, setQuantity] = useState<DisplayQuantity>('adu');
  const [logScale, setLogScale] = useState(false);
  const [selectedDetectorId, setSelectedDetectorId] = useState('');
  const [psfByDetector, setPsfByDetector] = useState<Record<string, FieldPsfComputeResult>>({});
  const [referenceSignals, setReferenceSignals] = useState<Record<string, ImagingDetectorSignal>>({});
  const [branchResult, setBranchResult] = useState<NonSequentialTraceResult | null>(null);
  const [routeMetrics, setRouteMetrics] = useState<PortRouteMetrics[]>([]);
  const [areaResults, setAreaResults] = useState<Record<string, AreaResult>>({});
  const [surfaceReconstructions, setSurfaceReconstructions] = useState<Record<string, SurfaceReconstruction>>({});
  const [dualCombReconstructions, setDualCombReconstructions] = useState<Record<string, DualCombSurfaceReconstruction>>({});
  const [status, setStatus] = useState(uiText('Ready'));
  const [progress, setProgress] = useState({ percent: 0, message: '', running: false, visible: false });
  const [error, setError] = useState('');
  const runToken = useRef(0);
  const cancelRef = useRef<CancelToken | null>(null);
  const previousBroadbandRuns = useRef<Record<string, BroadbandRunFingerprint>>({});
  const [broadbandComparisons, setBroadbandComparisons] = useState<Record<string, ReturnType<typeof compareBroadbandRuns>>>({});
  const design = snapshot.design;
  const automaticSceneRouting = design.routingMode === 'automatic-scene';
  const compiledSystem = useMemo(() => {
    const configuration = readActiveConfiguration();
    return configuration ? compileOpticalSystem(configuration, { pupilSampling: samplingSize }) : null;
  }, [snapshot.configId, design, samplingSize]);
  const detectors = useMemo(
    () => design.detectors?.length ? design.detectors : [design.detector],
    [design.detector, design.detectors],
  );
  const detectorEntries = useMemo(() => detectors.map((detector, index) => {
    const id = detectorId(detector, index);
    const component = design.components.find((entry) => entry.id === (detector.componentId ?? id));
    return { id, detector, label: component?.label || (detector.kind === 'time' ? `Time Detector ${index + 1}` : `Area Detector ${index + 1}`) };
  }), [design.components, detectors]);

  useEffect(() => {
    if (!detectorEntries.length) {
      setSelectedDetectorId('');
      return;
    }
    if (!detectorEntries.some((entry) => entry.id === selectedDetectorId)) setSelectedDetectorId(detectorEntries[0].id);
  }, [detectorEntries, selectedDetectorId]);

  const connectedComponentIds = useMemo(() => new Set(
    (compiledSystem?.paths ?? []).flatMap((path) => path.componentIds),
  ), [compiledSystem]);
  const hasPhysicalSignalPath = (compiledSystem?.paths.length ?? 0) > 0;
  const hasConnectedSplitter = design.components.some((component) => (
    component.kind === 'beam-splitter' && connectedComponentIds.has(component.id)
  ));
  const physicalDetectorCount = design.components.filter((component) => (
    component.kind === 'detector' || component.kind === 'time-detector'
  )).length;
  const selectedTargetSummary = useMemo(() => targetProfileSummary(design), [design]);
  const collapseSequentialPupilSamples = design.components.some((component) => component.kind === 'sequential-group')
    && !design.components.some((component) => ![
      'source', 'detector', 'time-detector', 'sequential-group',
    ].includes(component.kind));
  const calculationInputKey = useMemo(() => {
    const { revision: _revision, ...designContent } = design;
    const host = getBestHost();
    return JSON.stringify({
      design: designContent,
      opticalRows: getRows(host, 'optical'),
      objectRows: getRows(host, 'object'),
      sourceRows: getRows(host, 'source'),
      objectIndex,
      samplingSize,
    });
  }, [design, objectIndex, samplingSize]);

  const clearComputedResults = useCallback(() => {
    setPsfByDetector({});
    setReferenceSignals({});
    setBranchResult(null);
    setRouteMetrics([]);
    setAreaResults({});
    setSurfaceReconstructions({});
    setDualCombReconstructions({});
    setBroadbandComparisons({});
  }, []);

  useEffect(() => subscribeActiveCoherentDesign((next) => {
    runToken.current += 1;
    cancelRef.current?.abort('Config changed');
    setSnapshot(next);
    // Results belong to the exact Configuration revision that produced them.
    // Keeping the previous reconstruction visible after switching Config or
    // editing the Target made a stale, flat profile look like a new result.
    clearComputedResults();
    setError('');
    setStatus(uiText('Ready'));
    setProgress({ percent: 0, message: '', running: false, visible: false });
  }), [clearComputedResults]);

  const run = useCallback(async (quality: 'preview' | 'full') => {
    const tokenId = ++runToken.current;
    cancelRef.current?.abort('Superseded');
    const cancel = createCancelToken();
    cancelRef.current = cancel;
    setError('');
    setStatus(quality === 'preview' ? 'Previewing exact lens…' : 'Tracing assembly and exact lens…');
    setBroadbandComparisons({});
    setProgress({ percent: 1, message: 'Preparing Detector calculation', running: true, visible: true });
    try {
      await preloadRustRayTracingWasm();
      const activeConfiguration = readActiveConfiguration();
      if (!activeConfiguration) throw new Error('Active configuration was not found.');
      const runSystem = compileOpticalSystem(activeConfiguration, { pupilSampling: samplingSize });
      if (!runSystem.canRun) {
        const blockers = runSystem.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issue.title)
          .slice(0, 3)
          .join('; ');
        throw new Error(`System Check failed: ${blockers || 'the optical system is incomplete'}.`);
      }
      const host = getBestHost();
      const fallbackOpticalRows = getRows(host, 'optical');
      const objectRows = getRows(host, 'object');
      const sourceRows = getRows(host, 'source');
      const sequenceRows = new Map(design.surfaceSequences.map(sequence => [sequence.id, sequence.rows]));
      if (!fallbackOpticalRows.length && !Array.from(sequenceRows.values()).some((rows) => rows.length > 0)) {
        throw new Error('No exact sequential optical surfaces are available.');
      }
      if (!objectRows.length) throw new Error('No field/object definition is available.');
      const activeObjectIndex = Math.max(0, Math.min(objectRows.length - 1, objectIndex));

      let nextBranch: NonSequentialTraceResult | null = null;
      let routedResult: PortRoutedTraceResult | null = null;
      let traceConfiguration: any = runSystem.configuration;
      if (hasPhysicalSignalPath) {
        const savedRoutes = design.portRoutes ?? [];
        const automaticScene = traceConfiguration?.assemblyRoutingMode === 'automatic-scene';
        if (traceConfiguration && (automaticScene || savedRoutes.some((route) => route.enabled !== false))) {
          routedResult = await runPortRoutedTrace(traceConfiguration, {
            isCancelled: () => tokenId !== runToken.current || cancel.aborted,
            samplePurpose: quality === 'preview' ? 'render' : 'detector',
            spectralSamples: quality === 'preview' ? 3 : undefined,
            fieldObjectRow: { ...objectRows[activeObjectIndex] },
            renderRayLimit: design.traceSettings?.renderSegmentLimit ?? 25000,
            denseComplexFields: false,
            // Coherent Signal consumes the sparse complex hit list directly.
            // Holding another full-resolution Camera irradiance plane during
            // exact-PSF calculation adds tens of megabytes for no new physics.
            spectralFieldsOnly: true,
            onProgress: (traceProgress) => {
              if (tokenId !== runToken.current || cancel.aborted) return;
              const percent = Math.min(34, 2 + traceProgress.percent * 0.32);
              setProgress({ percent, message: traceProgress.message, running: true, visible: true });
              setStatus(`Tracing Detector rays · ${traceProgress.message} · ${Math.round(percent)}%`);
            },
          });
          nextBranch = adaptPortRoutedResult(routedResult, design, quality);
          setRouteMetrics(routedResult.routeMetrics);
        } else {
          setProgress({ percent: 5, message: 'Tracing Detector rays', running: true, visible: true });
          nextBranch = await runNonSequentialTrace(design, quality);
          setRouteMetrics([]);
        }
        if (tokenId !== runToken.current || cancel.aborted) return;
        setBranchResult(nextBranch);
        setProgress({ percent: 35, message: 'Detector rays traced', running: true, visible: true });
      } else {
        setBranchResult(null);
        setRouteMetrics([]);
      }

      const areaEntries = detectorEntries.filter((entry) => entry.detector.kind !== 'time');
      const detectorPlaneOffsets = new Map(areaEntries.map((entry) => [
        entry.id,
        getHybridDetectorPlaneOffset(design, entry.detector.componentId ?? entry.id),
      ]));
      const jobs = new Map<string, { defocusMm: number; detectorIds: string[]; sequenceId: string; opticalRows: any[]; sequenceLabel: string }>();
      for (const entry of areaEntries) {
        const plane = detectorPlaneOffsets.get(entry.id);
        const defocusMm = plane?.supported ? plane.defocusMm : 0;
        const sequenceId = String(plane?.sequenceId ?? design.surfaceSequences[0]?.id ?? '');
        const sequence = design.surfaceSequences.find((candidate) => candidate.id === sequenceId);
        const opticalRows = sequenceRows.get(sequenceId) ?? fallbackOpticalRows;
        const key = `${sequenceId || 'active'}|${defocusMm.toFixed(9)}`;
        const existing = jobs.get(key);
        if (existing) existing.detectorIds.push(entry.id);
        else jobs.set(key, {
          defocusMm,
          detectorIds: [entry.id],
          sequenceId,
          opticalRows,
          sequenceLabel: sequence?.label ?? 'Active exact optics',
        });
      }
      if (!jobs.size) jobs.set('active|0.000000000', {
        defocusMm: 0,
        detectorIds: [],
        sequenceId: design.surfaceSequences[0]?.id ?? '',
        opticalRows: sequenceRows.get(design.surfaceSequences[0]?.id ?? '') ?? fallbackOpticalRows,
        sequenceLabel: design.surfaceSequences[0]?.label ?? 'Active exact optics',
      });

      const nextPsfByDetector: Record<string, FieldPsfComputeResult> = {};
      let firstPsf: FieldPsfComputeResult | null = null;
      const exactPsfWarnings: string[] = [];
      // A point-source PSF of the nearest standalone lens has a different
      // conjugate/pupil from the complete routed interferometer. Routed fields
      // already carry all physical lens OPL to the Camera; do not filter them
      // through that standalone PSF again. Sequential PSF analysis is unchanged.
      const psfJobs = routedResult ? [] : Array.from(jobs.values());
      for (let jobIndex = 0; jobIndex < psfJobs.length; jobIndex += 1) {
        const job = psfJobs[jobIndex];
        if (!job.opticalRows.length) throw new Error(`${job.sequenceLabel} has no exact sequential optical surfaces.`);
        let computed: FieldPsfComputeResult;
        try {
          computed = await computeFieldPsf({
            host,
            opticalRows: job.opticalRows,
            sourceRows,
            fieldObjectRow: { ...objectRows[activeObjectIndex] },
            wavelengthValue: 'all',
            samplingSize: quality === 'preview' ? Math.min(32, samplingSize) : samplingSize,
            zeroPad: quality === 'preview' ? 'none' : 'auto',
            colorMode: 'true',
            opdMode: 'raw',
            logScale: false,
            includeComplexField: true,
            defocusMm: job.defocusMm,
            token: cancel,
            onProgress: (percent, message) => {
              if (tokenId !== runToken.current) return;
              const totalPercent = (jobIndex + Math.max(0, Math.min(100, percent)) / 100) / psfJobs.length * 100;
              const overallPercent = Math.min(89, 35 + totalPercent * 0.54);
              setProgress({ percent: overallPercent, message: `${message} · ${job.sequenceLabel}`, running: true, visible: true });
              setStatus(`${message} · ${job.sequenceLabel} · detector ΔZ ${format(job.defocusMm, 3)} mm · ${Math.round(overallPercent)}%`);
            },
          });
        } catch (psfError) {
          if (!routedResult) throw psfError;
          const reason = psfError instanceof Error ? psfError.message : String(psfError);
          exactPsfWarnings.push(`${job.sequenceLabel}: ${reason}`);
          continue;
        }
        if (tokenId !== runToken.current || cancel.aborted) return;
        firstPsf ??= computed;
        for (const id of job.detectorIds) nextPsfByDetector[id] = computed;
      }
      if (tokenId !== runToken.current || cancel.aborted) return;
      if (!firstPsf && !routedResult) throw new Error('Exact sequential PSF returned no detector-plane result.');

      const totalSourcePowerW = (design.sources?.length ? design.sources : [design.source])
        .reduce((sum, source) => sum + Math.max(0, finite(source.totalPowerW)), 0);
      const nextReferenceSignals: Record<string, ImagingDetectorSignal> = {};
      // A routed physical result already owns one detector-sized power,
      // electron and ADU raster. Do not allocate a second 3072 x 1024 set for
      // the diagnostic single-group PSF; its scalar PSF metrics remain below.
      if (!routedResult) {
        for (const entry of detectorEntries) {
          if (entry.detector.kind === 'time') continue;
          const detectorPsf = nextPsfByDetector[entry.id] ?? firstPsf;
          if (!detectorPsf) continue;
          nextReferenceSignals[entry.id] = calculateImagingDetectorSignal({
            spectralPsf: detectorPsf.spectralComponents,
            detector: entry.detector,
            totalPowerW: totalSourcePowerW,
            opticalThroughput: 1,
          });
        }
      }

      const nextAreaResults: Record<string, AreaResult> = {};
      const branchDetectors = nextBranch?.detectors ?? [];
      for (let detectorIndex = 0; detectorIndex < branchDetectors.length; detectorIndex += 1) {
        const detectorResult = branchDetectors[detectorIndex];
        setProgress({
          percent: Math.min(99, 90 + detectorIndex / Math.max(1, branchDetectors.length) * 9),
          message: `Converting Detector ${detectorIndex + 1}/${branchDetectors.length}`,
          running: true,
          visible: true,
        });
        if (detectorResult.kind === 'time') continue;
        const detectorEntry = detectorEntries.find((entry) => entry.id === detectorResult.detectorId);
        const spec = detectorEntry?.detector;
        if (!spec || !detectorEntry) continue;
        const detectorPsf = nextPsfByDetector[detectorEntry.id] ?? firstPsf;
        const routedDetector = routedResult?.detectors.find((entry) => entry.detectorId === detectorResult.detectorId);
        if (routedDetector) {
          const detectorRoutes = routedResult.routeMetrics.filter((route) => route.valid && route.detectorId === detectorResult.detectorId);
          const routeOplValues = detectorRoutes.map((route) => route.oplMm).filter(Number.isFinite);
          const physicalOpdMm = routeOplValues.length > 1 ? Math.max(...routeOplValues) - Math.min(...routeOplValues) : 0;
          const detectorRouteSet = (traceConfiguration?.routeSets ?? design.routeSets)?.find((set: any) => (
            set.detectorId === detectorResult.detectorId
          ));
          const measurementRoute = detectorRoutes.find((route) => route.routeId === detectorRouteSet?.measurementRouteId);
          const referenceRoute = detectorRoutes.find((route) => route.routeId === detectorRouteSet?.referenceRouteId);
          const opdCalibrationMm = finite(detectorRouteSet?.opdCalibrationMm);
          const calibratedOpdMm = measurementRoute && referenceRoute
            ? measurementRoute.oplMm - referenceRoute.oplMm + opdCalibrationMm
            : physicalOpdMm;
          const coherenceLengthMm = broadbandCoherenceLengthMm(design.source);
          const pathWarning = coherenceLengthMm && Math.abs(calibratedOpdMm) > coherenceLengthMm
            ? `Calibrated OPD ${calibratedOpdMm.toFixed(6)} mm exceeds the estimated broadband coherence length ${coherenceLengthMm.toExponential(3)} mm. Match the physical arm lengths or update the explicit Route Set calibration.`
            : '';
          const calibrationNote = opdCalibrationMm !== 0
            ? `OPD calibration ${opdCalibrationMm.toFixed(6)} mm is applied as an equivalent delay; Physical OPD remains ${physicalOpdMm.toFixed(6)} mm.`
            : '';
          const coherent = await convolveDetectorFieldsInWorker({
            spectralFields: routedDetector.spectralFields,
            width: routedDetector.width,
            height: routedDetector.height,
            detector: spec,
            spectralPsf: [],
            inputPlane: 'detector',
          }, cancel, (completedModes, totalModes) => {
            if (tokenId !== runToken.current || cancel.aborted) return;
            const fraction = completedModes / Math.max(1, totalModes);
            const percent = Math.min(97, 90 + fraction * 7);
            setProgress({ percent, message: `Converting Detector ${detectorIndex + 1}/${branchDetectors.length} · ${completedModes}/${totalModes} modes`, running: true, visible: true });
            setStatus(`Converting Camera modes · ${completedModes}/${totalModes} · ${Math.round(percent)}%`);
          });
          if (coherent) {
            nextAreaResults[detectorResult.detectorId] = {
              signal: coherent.signal,
              propagation: 'routed-coherent',
              spectralModeCount: coherent.spectralModeCount,
              interferingModeCount: coherent.interferingModeCount,
              complexKernelCount: coherent.complexKernelCount,
              warning: [coherent.warning, calibrationNote, pathWarning].filter(Boolean).join(' '),
            };
          } else {
            const sparsePower = routedDetector.intensityW.length
              ? routedDetector.intensityW
              : (() => {
                const values = new Float64Array(routedDetector.width * routedDetector.height);
                for (const sample of routedDetector.spectralFields) {
                  const x = Math.round(finite(sample.pixelX, -1));
                  const y = Math.round(finite(sample.pixelY, -1));
                  if (x < 0 || x >= routedDetector.width || y < 0 || y >= routedDetector.height) continue;
                  values[y * routedDetector.width + x] += sample.fieldRe ** 2 + sample.fieldIm ** 2;
                }
                return values;
              })();
            const sampledIrradiance = reconstructSampledDetectorIrradiance({
              powerWPerPixel: sparsePower,
              width: routedDetector.width,
              height: routedDetector.height,
              sampleCount: routedDetector.hitCount,
            });
            nextAreaResults[detectorResult.detectorId] = {
              signal: calculateDetectorSignalFromPowerMap({
                powerWPerPixel: sampledIrradiance,
                width: routedDetector.width,
                height: routedDetector.height,
                detector: spec,
                wavelengthNm: design.source.centerWavelengthNm,
              }),
              propagation: 'port-routed-exact',
              spectralModeCount: routedDetector.spectralModeCount,
              interferingModeCount: routedDetector.coherentModeCount,
              complexKernelCount: 0,
              warning: [
                exactPsfWarnings.length
                  ? `Standalone diffraction PSF is not applicable to these routed Lens designs (${exactPsfWarnings.join('; ')}). Showing a power-conserving irradiance estimate from the physical Camera ray samples.`
                  : 'Exact-lens complex fields were unavailable; showing a power-conserving irradiance estimate from the physical Camera ray samples.',
                calibrationNote,
                pathWarning,
              ].filter(Boolean).join(' '),
            };
          }
          continue;
        }
        if (!detectorPsf) throw new Error('Exact sequential PSF returned no detector-plane result.');
        if (collapseSequentialPupilSamples) {
          // In a source -> exact sequential group -> detector path, the
          // non-sequential hits are pupil samples. The exact-lens spectral PSF
          // already contains their diffraction/aberration. Rebin that PSF by
          // detector-pixel area and scale it by the physical received power;
          // sparse ray-grid pixels must never become separate image points.
          nextAreaResults[detectorResult.detectorId] = {
            signal: calculateImagingDetectorSignal({
              spectralPsf: detectorPsf.spectralComponents,
              detector: spec,
              totalPowerW: detectorResult.integratedPowerW,
              opticalThroughput: 1,
            }),
            propagation: 'intensity-fallback',
            spectralModeCount: 0,
            interferingModeCount: 0,
            complexKernelCount: 0,
            warning: '',
          };
          continue;
        }
        const coherent = await convolveDetectorFieldsInWorker({
          spectralFields: detectorResult.spectralFields ?? [],
          width: detectorResult.width,
          height: detectorResult.height,
          detector: spec,
          spectralPsf: detectorPsf.spectralComponents,
        }, cancel, (completedModes, totalModes) => {
          if (tokenId !== runToken.current || cancel.aborted) return;
          const fraction = completedModes / Math.max(1, totalModes);
          const percent = Math.min(97, 90 + fraction * 7);
          setProgress({ percent, message: `Converting Detector ${detectorIndex + 1}/${branchDetectors.length} · ${completedModes}/${totalModes} modes`, running: true, visible: true });
          setStatus(`Converting Camera modes · ${completedModes}/${totalModes} · ${Math.round(percent)}%`);
        });
        if (coherent) {
          nextAreaResults[detectorResult.detectorId] = {
            signal: coherent.signal,
            propagation: 'coherent-field',
            spectralModeCount: coherent.spectralModeCount,
            interferingModeCount: coherent.interferingModeCount,
            complexKernelCount: coherent.complexKernelCount,
            warning: coherent.warning,
          };
          continue;
        }
        const wavelengthNm = detectorResult.spectralFields?.[0]?.wavelengthNm ?? design.source.centerWavelengthNm;
        nextAreaResults[detectorResult.detectorId] = {
          signal: convolveDetectorPowerWithPsf({
            powerWPerPixel: detectorResult.intensityWPerPixel,
            width: detectorResult.width,
            height: detectorResult.height,
            detector: spec,
            psfData: detectorPsf.psfData,
            psfPixelSizeUm: detectorPsf.pixelSizeUm,
            wavelengthNm,
          }),
          propagation: 'intensity-fallback',
          spectralModeCount: 0,
          interferingModeCount: 0,
          complexKernelCount: 0,
          warning: 'This field uses an intensity PSF fallback because the exact-lens complex field was unavailable.',
        };
      }

      const nextSurfaceReconstructions: Record<string, SurfaceReconstruction> = {};
      const supportsSurfaceReconstruction = Boolean(routedResult)
        // A passive grating layout has no sample surface to reconstruct.
        // The generic fallback Target specification is not a physical Target.
        && design.components.some((component) => component.kind === 'target')
        && design.source.kind !== 'frequency-comb'
        && design.target.interaction !== 'lambertian'
        && design.target.interaction !== 'abg'
        && design.target.interaction !== 'harvey-shack'
        && design.target.interaction !== 'bsdf-csv'
        && design.components.some((component) => component.kind === 'reflection-grating');
      if (supportsSurfaceReconstruction && routedResult) {
        const persistedRouteSets = traceConfiguration?.routeSets?.length
          ? traceConfiguration.routeSets
          : design.routeSets?.length
            ? design.routeSets
          : (readActiveConfiguration()?.routeSets ?? []);
        let flatReferenceRoutedResult: PortRoutedTraceResult | null = null;
        if (traceConfiguration) {
          const flatReferenceConfiguration = structuredClone(traceConfiguration);
          const targetSurface = (flatReferenceConfiguration.opticalSurfaces ?? []).find((block: any) => block.type === 'Target');
          if (targetSurface?.parameters) {
            targetSurface.parameters.profile = 'flat';
            targetSurface.parameters.offsetUm = 0;
            targetSurface.parameters.amplitudeUm = 0;
            setProgress({ percent: 98, message: 'Acquiring flat Camera reference', running: true, visible: true });
            flatReferenceRoutedResult = await runPortRoutedTrace(flatReferenceConfiguration, {
              isCancelled: () => tokenId !== runToken.current || cancel.aborted,
              samplePurpose: quality === 'preview' ? 'render' : 'detector',
              spectralSamples: quality === 'preview' ? 3 : undefined,
              fieldObjectRow: { ...objectRows[activeObjectIndex] },
              renderRayLimit: 0,
              spectralFieldsOnly: true,
            });
            if (tokenId !== runToken.current || cancel.aborted) return;
          }
        }
        setProgress({ percent: 99, message: 'Extracting coherence ridge and surface height', running: true, visible: true });
        for (const detectorEntry of areaEntries) {
          const detectorComponentId = detectorEntry.detector.componentId ?? detectorEntry.id;
          const routeSet = persistedRouteSets.find((set: any) => (
            set.detectorId === detectorEntry.id || set.detectorId === detectorComponentId
          ));
          if (!routeSet?.measurementRouteId || !routeSet.referenceRouteId) continue;
          const measurement = routedResult.routeMetrics.find((route) => (
            route.valid && route.detectorId === detectorEntry.id && route.routeId === routeSet.measurementRouteId
          ));
          const reference = routedResult.routeMetrics.find((route) => (
            route.valid && route.detectorId === detectorEntry.id && route.routeId === routeSet.referenceRouteId
          ));
          if (!measurement || !reference) continue;
          const cameraSignal = nextAreaResults[detectorEntry.id];
          if (!cameraSignal) continue;
          const cameraDetectorTrace = routedResult.detectors.find((entry) => entry.detectorId === detectorEntry.id);
          const measurementSamples = (cameraDetectorTrace?.spectralFields ?? []).filter((sample) => (
            sample.routeId === routeSet.measurementRouteId
            && Number.isFinite(sample.pixelX)
            && Number.isFinite(sample.targetXmm)
          ));
          const cameraXValues = measurementSamples.map((sample) => sample.pixelX);
          const targetXValues = measurementSamples.map((sample) => Number(sample.targetXmm));
          const cameraXMin = cameraXValues.length ? Math.floor(Math.min(...cameraXValues)) : 0;
          const cameraXMax = cameraXValues.length
            ? Math.ceil(Math.max(...cameraXValues))
            : Math.max(0, (cameraDetectorTrace?.width ?? cameraSignal.signal.width) - 1);
          let targetXMinMm = targetXValues.length ? Math.min(...targetXValues) : -design.target.spanMm * 0.5;
          let targetXMaxMm = targetXValues.length ? Math.max(...targetXValues) : design.target.spanMm * 0.5;
          if (measurementSamples.length >= 2) {
            const meanCameraX = cameraXValues.reduce((sum, value) => sum + value, 0) / cameraXValues.length;
            const meanTargetX = targetXValues.reduce((sum, value) => sum + value, 0) / targetXValues.length;
            const covariance = measurementSamples.reduce((sum, sample) => (
              sum + (sample.pixelX - meanCameraX) * (Number(sample.targetXmm) - meanTargetX)
            ), 0);
            if (covariance < 0) [targetXMinMm, targetXMaxMm] = [targetXMaxMm, targetXMinMm];
          }
          const flatReferenceDetectorTrace = flatReferenceRoutedResult?.detectors
            .find((entry) => entry.detectorId === detectorEntry.id);
          const detectorPsf = nextPsfByDetector[detectorEntry.id] ?? firstPsf;
          const flatReferenceSignal = flatReferenceDetectorTrace
            ? (await convolveDetectorFieldsInWorker({
              spectralFields: flatReferenceDetectorTrace.spectralFields,
              width: flatReferenceDetectorTrace.width,
              height: flatReferenceDetectorTrace.height,
              detector: detectorEntry.detector,
              spectralPsf: [],
              inputPlane: 'detector',
            }, cancel))?.signal
            : null;
          const routedMetrologyCamera = cameraDetectorTrace
            ? synthesizeDetectorLinearOpdCameraRaster({
              spectralFields: cameraDetectorTrace.spectralFields,
              measurementRouteId: routeSet.measurementRouteId,
              referenceRouteId: routeSet.referenceRouteId,
              opdCalibrationMm: finite(routeSet.opdCalibrationMm),
              detector: detectorEntry.detector,
              cameraXMin,
              cameraXMax,
              maximumWidth: 512,
              maximumHeight: 2048,
              integratePixelResponse: cameraDetectorTrace.spectralFields.some(sample => sample.broadbandQuadrature) || (detectorEntry.detector.quantumEfficiency?.length ?? 0) > 1,
            })
            : null;
          const flatRoutedMetrologyCamera = flatReferenceDetectorTrace
            ? synthesizeDetectorLinearOpdCameraRaster({
              spectralFields: flatReferenceDetectorTrace.spectralFields,
              measurementRouteId: routeSet.measurementRouteId,
              referenceRouteId: routeSet.referenceRouteId,
              opdCalibrationMm: finite(routeSet.opdCalibrationMm),
              detector: detectorEntry.detector,
              cameraXMin,
              cameraXMax,
              maximumWidth: 512,
              maximumHeight: 2048,
              integratePixelResponse: flatReferenceDetectorTrace.spectralFields.some(sample => sample.broadbandQuadrature) || (detectorEntry.detector.quantumEfficiency?.length ?? 0) > 1,
            })
            : null;
          const calibration = detectorCalibrationRange(detectorEntry.detector);
          const calibratedCurrentOpdMm = measurement.oplMm - reference.oplMm + finite(routeSet.opdCalibrationMm);
          // The physical Route OPD is retained as instrument metadata. Surface
          // extraction itself uses only Camera-column translation; it never
          // subtracts the configured Target mean or amplitude.
          const baseOpdMm = calibratedCurrentOpdMm;
          const simulationDesign = {
            ...design,
            detector: { ...detectorEntry.detector },
            detectors: [{ ...detectorEntry.detector }],
          };
          const reconstructionResult = reconstructSurfaceFromDetectorSignal({
              powerWPerPixel: routedMetrologyCamera?.electronsPerPixel ?? routedMetrologyCamera?.powerWPerPixel ?? cameraSignal.signal.powerWPerPixel,
              flatReferencePowerWPerPixel: flatRoutedMetrologyCamera?.electronsPerPixel ?? flatRoutedMetrologyCamera?.powerWPerPixel ?? flatReferenceSignal?.powerWPerPixel,
              width: routedMetrologyCamera?.width ?? cameraSignal.signal.width,
              height: routedMetrologyCamera?.height ?? cameraSignal.signal.height,
              detector: simulationDesign.detector,
              grating: simulationDesign.grating,
              sourceCenterWavelengthNm: simulationDesign.source.centerWavelengthNm,
              sourceBandwidthFwhmNm: routedMetrologyCamera?.electronsPerPixel ? undefined : simulationDesign.source.bandwidthFwhmNm,
              spectralEnvelopeFwhmUm: routedMetrologyCamera?.transformLimitedHeightFwhmUm,
              baseOpdMm,
              targetSpanMm: simulationDesign.target.spanMm,
              maximumDetectorPixelsX: 512,
              maximumDetectorPixelsY: 2048,
              calibrationMinUm: calibration.minimumUm,
              calibrationMaxUm: calibration.maximumUm,
              spectralSampleCount: routedMetrologyCamera?.spectralModeCount ?? cameraSignal.spectralModeCount,
              measurementSampleCount: cameraDetectorTrace?.hitCount,
              referenceHeightUm: 0,
              cameraXMin: routedMetrologyCamera ? 0 : cameraXMin,
              cameraXMax: routedMetrologyCamera ? routedMetrologyCamera.width - 1 : cameraXMax,
              targetXMinMm,
              targetXMaxMm,
              comparisonTarget: simulationDesign.target,
            });
          const sampledTargetSpanMm = Math.abs(targetXMaxMm - targetXMinMm);
          const targetCoverageFraction = sampledTargetSpanMm / Math.max(1e-9, Math.abs(simulationDesign.target.spanMm));
          const blockingReasons: string[] = [];
          if (targetCoverageFraction < 0.8) {
            blockingReasons.push(`The physical measurement rays cover only ${sampledTargetSpanMm.toFixed(3)} mm (${(targetCoverageFraction * 100).toFixed(1)}%) of the configured ${Math.abs(simulationDesign.target.spanMm).toFixed(3)} mm Target span.`);
          }
          if (reconstructionResult.signalCoverageFraction < 0.8) {
            blockingReasons.push(`Measurable Camera signal exists in only ${(reconstructionResult.signalCoverageFraction * 100).toFixed(1)}% of the reconstructed columns.`);
          }
          if (reconstructionResult.meanRidgeConfidence < 0.2) {
            blockingReasons.push(`The flat-referenced white-light correlation confidence is only ${(reconstructionResult.meanRidgeConfidence * 100).toFixed(1)}%; one differential delay peak is required along Camera Y.`);
          }
          if (Number.isFinite(reconstructionResult.envelopeSamplesPerFwhm)
            && Number(reconstructionResult.envelopeSamplesPerFwhm) < 2) {
            blockingReasons.push(`The white-light correlation envelope has only ${Number(reconstructionResult.envelopeSamplesPerFwhm).toFixed(2)} Camera pixels/FWHM; at least 2 are required.`);
          }
          const interferingSpectralFraction = cameraSignal.spectralModeCount > 0
            ? cameraSignal.interferingModeCount / cameraSignal.spectralModeCount
            : 0;
          if (interferingSpectralFraction < 0.5) {
            blockingReasons.push(`Only ${cameraSignal.interferingModeCount} of ${cameraSignal.spectralModeCount} spectral modes overlap coherently on the Camera; at least half of the propagated bandwidth is required.`);
          }
          nextSurfaceReconstructions[detectorEntry.id] = {
            measurementQuantity: routedMetrologyCamera?.electronsPerPixel ? 'electrons' : 'power',
            result: reconstructionResult,
            baseOpdMm,
            calibrationMinUm: calibration.minimumUm,
            calibrationMaxUm: calibration.maximumUm,
            usable: blockingReasons.length === 0,
            sampledTargetSpanMm,
            targetCoverageFraction,
            blockingReasons,
          };
        }
      }

      const nextDualCombReconstructions: Record<string, DualCombSurfaceReconstruction> = {};
      const frequencyCombSources = (design.sources?.length ? design.sources : [design.source])
        .filter((source) => source.kind === 'frequency-comb');
      if (routedResult && frequencyCombSources.length >= 2) {
        let flatReferenceRoutedResult: PortRoutedTraceResult | null = null;
        const slopeCalibrationRoutedResults: Array<{ gradient: number; offsetUm: number; result: PortRoutedTraceResult }> = [];
        const heightCalibrationRoutedResults: Array<{ offsetUm: number; result: PortRoutedTraceResult }> = [];
        const slopeCalibrationGradients = quality === 'preview'
          ? [-0.08, 0.08]
          : [-0.08, -0.06, -0.04, -0.02, -0.01, 0.01, 0.02, 0.04, 0.06, 0.08];
        const heightCalibrationAmplitudeUm = Math.max(
          20,
          Math.min(500, Math.abs(finite(design.target.amplitudeUm)) * 1.25),
        );
        const heightCalibrationOffsetsUm = [-heightCalibrationAmplitudeUm, heightCalibrationAmplitudeUm];
        const slopeCalibrationCases = slopeCalibrationGradients.flatMap((gradient) => (
          heightCalibrationOffsetsUm.map((offsetUm) => ({ gradient, offsetUm }))
        ));
        if (traceConfiguration) {
          const flatReferenceConfiguration = structuredClone(traceConfiguration);
          const targetSurface = (flatReferenceConfiguration.opticalSurfaces ?? []).find((block: any) => block.type === 'Target');
          if (targetSurface?.parameters) {
            targetSurface.parameters.profile = 'flat';
            targetSurface.parameters.offsetUm = 0;
            targetSurface.parameters.amplitudeUm = 0;
            const calibrationMeasurementRouteId = (flatReferenceConfiguration.routeSets ?? [])
              .find((set: any) => set?.measurementRouteId)?.measurementRouteId;
            setProgress({ percent: 96, message: 'Acquiring flat Camera reference', running: true, visible: true });
            const referenceTraceOptions: Parameters<typeof runPortRoutedTrace>[1] = {
              isCancelled: () => tokenId !== runToken.current || cancel.aborted,
              samplePurpose: quality === 'preview' ? 'render' : 'detector',
              spectralSamples: quality === 'preview' ? 3 : undefined,
              fieldObjectRow: { ...objectRows[activeObjectIndex] },
              renderRayLimit: 0,
              spectralFieldsOnly: true,
              routeIds: calibrationMeasurementRouteId ? [String(calibrationMeasurementRouteId)] : undefined,
            };
            flatReferenceRoutedResult = await runPortRoutedTrace(flatReferenceConfiguration, referenceTraceOptions);
            for (let calibrationIndex = 0; calibrationIndex < heightCalibrationOffsetsUm.length; calibrationIndex += 1) {
              const offsetUm = heightCalibrationOffsetsUm[calibrationIndex];
              const heightReferenceConfiguration = structuredClone(flatReferenceConfiguration);
              const heightTargetSurface = (heightReferenceConfiguration.opticalSurfaces ?? []).find((block: any) => block.type === 'Target');
              if (!heightTargetSurface?.parameters) continue;
              heightTargetSurface.parameters.profile = 'flat';
              heightTargetSurface.parameters.offsetUm = offsetUm;
              heightTargetSurface.parameters.amplitudeUm = 0;
              setProgress({
                percent: 96 + (calibrationIndex + 1) / heightCalibrationOffsetsUm.length,
                message: `Acquiring height calibration ${calibrationIndex + 1}/${heightCalibrationOffsetsUm.length}`,
                running: true,
                visible: true,
              });
              const result = await runPortRoutedTrace(heightReferenceConfiguration, referenceTraceOptions);
              heightCalibrationRoutedResults.push({ offsetUm, result });
              if (tokenId !== runToken.current || cancel.aborted) return;
            }
            for (let calibrationIndex = 0; calibrationIndex < slopeCalibrationCases.length; calibrationIndex += 1) {
              const { gradient, offsetUm } = slopeCalibrationCases[calibrationIndex];
              const slopeReferenceConfiguration = structuredClone(flatReferenceConfiguration);
              const slopeTargetSurface = (slopeReferenceConfiguration.opticalSurfaces ?? []).find((block: any) => block.type === 'Target');
              if (!slopeTargetSurface?.parameters) continue;
              slopeTargetSurface.parameters.profile = 'tilt';
              slopeTargetSurface.parameters.offsetUm = offsetUm;
              slopeTargetSurface.parameters.amplitudeUm = gradient
                * Math.max(1e-9, finite(slopeTargetSurface.parameters.widthMm, design.target.spanMm)) * 0.5 * 1000;
              setProgress({
                percent: 97 + (calibrationIndex + 1) / slopeCalibrationCases.length * 2,
                message: `Acquiring surface calibration ${calibrationIndex + 1}/${slopeCalibrationCases.length}`,
                running: true,
                visible: true,
              });
              const result = await runPortRoutedTrace(slopeReferenceConfiguration, referenceTraceOptions);
              slopeCalibrationRoutedResults.push({ gradient, offsetUm, result });
              if (tokenId !== runToken.current || cancel.aborted) return;
            }
            if (tokenId !== runToken.current || cancel.aborted) return;
          }
        }
        setProgress({ percent: 99, message: 'Demodulating dual-comb Camera phase', running: true, visible: true });
        const activeConfiguration = readActiveConfiguration();
        const persistedRoutes = traceConfiguration?.portRoutes?.length
          ? traceConfiguration.portRoutes
          : design.portRoutes?.length
            ? design.portRoutes
          : (activeConfiguration?.portRoutes ?? []);
        const persistedRouteSets = traceConfiguration?.routeSets?.length
          ? traceConfiguration.routeSets
          : design.routeSets?.length
            ? design.routeSets
          : (activeConfiguration?.routeSets ?? []);
        for (const detectorEntry of areaEntries) {
          const detectorComponentId = detectorEntry.detector.componentId ?? detectorEntry.id;
          const routeSet = persistedRouteSets.find((set: any) => (
            set.detectorId === detectorEntry.id || set.detectorId === detectorComponentId
          ));
          if (!routeSet?.measurementRouteId || !routeSet.referenceRouteId) continue;
          const cameraDetectorTrace = routedResult.detectors.find((entry) => entry.detectorId === detectorEntry.id);
          if (!cameraDetectorTrace?.spectralFields?.length) continue;

          const routeIds = Array.isArray(routeSet.routeIds) ? routeSet.routeIds.map(String) : [];
          const measurementRoute = persistedRoutes.find((route: any) => route.id === routeSet.measurementRouteId);
          const referenceRoute = persistedRoutes.find((route: any) => route.id === routeSet.referenceRouteId);
          const measurementSourceIds = new Set(cameraDetectorTrace.spectralFields
            .filter((sample) => sample.routeId === routeSet.measurementRouteId && sample.sourceId)
            .map((sample) => String(sample.sourceId)));
          const localOscillatorRoute = persistedRoutes.find((route: any) => (
            routeIds.includes(String(route.id))
            && route.id !== routeSet.measurementRouteId
            && route.id !== routeSet.referenceRouteId
            && (
              /(^|[^a-z])(lo|local[\s-]*oscillator)([^a-z]|$)/i.test(`${route.id} ${route.label ?? ''}`)
              || (route.sourceId && measurementRoute?.sourceId && route.sourceId !== measurementRoute.sourceId)
              || cameraDetectorTrace.spectralFields.some((sample) => (
                sample.routeId === route.id
                && sample.sourceId
                && !measurementSourceIds.has(String(sample.sourceId))
              ))
            )
          )) ?? persistedRoutes.find((route: any) => (
            routeIds.includes(String(route.id))
            && route.id !== routeSet.measurementRouteId
            && route.id !== routeSet.referenceRouteId
          ));
          if (!localOscillatorRoute) continue;

          const result = reconstructDualCombSurfaceFromCamera({
            spectralFields: cameraDetectorTrace.spectralFields,
            flatReferenceSpectralFields: flatReferenceRoutedResult?.detectors
              .find((entry) => entry.detectorId === detectorEntry.id)?.spectralFields,
            slopeCalibrationReferences: slopeCalibrationRoutedResults.map((calibration) => ({
              gradient: calibration.gradient,
              offsetUm: calibration.offsetUm,
              spectralFields: calibration.result.detectors
                .find((entry) => entry.detectorId === detectorEntry.id)?.spectralFields ?? [],
            })),
            heightCalibrationReferences: heightCalibrationRoutedResults.map((calibration) => ({
              offsetUm: calibration.offsetUm,
              spectralFields: calibration.result.detectors
                .find((entry) => entry.detectorId === detectorEntry.id)?.spectralFields ?? [],
            })),
            detectorWidth: cameraDetectorTrace.width,
            detectorHeight: cameraDetectorTrace.height,
            targetSpanMm: design.target.spanMm,
            measurementRouteId: routeSet.measurementRouteId,
            referenceRouteId: routeSet.referenceRouteId,
            localOscillatorRouteId: localOscillatorRoute.id,
            maximumProfilePoints: 512,
            exposureTimeS: detectorEntry.detector.exposureTimeS,
            comparisonTarget: design.target,
          });
          nextDualCombReconstructions[detectorEntry.id] = {
            result,
            measurementRouteLabel: measurementRoute?.label ?? routeSet.measurementRouteId,
            referenceRouteLabel: referenceRoute?.label ?? routeSet.referenceRouteId,
            localOscillatorRouteLabel: localOscillatorRoute.label ?? localOscillatorRoute.id,
          };
        }
      }

      if (quality === 'full' && (design.sources ?? [design.source]).some(s => (s.spectralSamples ?? 1) > 1)) {
        const comparisons: Record<string, ReturnType<typeof compareBroadbandRuns>> = {};
        // Only spectral sample counts may change between the two runs. All optics, Target,
        // Field, detector, spectrum and spatial samples must be identical.
        const key = JSON.stringify(JSON.parse(calculationInputKey), (name, value) => name === 'spectralSamples' ? undefined : value);
        for (const entry of detectorEntries) {
          const area = nextAreaResults[entry.id];
          if (!area || area.propagation === 'intensity-fallback') continue;
          const { signal } = area;
          const columns = [0.25, 0.5, 0.75].map(f => Math.min(signal.width - 1, Math.floor(signal.width * f)));
          const waveform = columns.flatMap(x => Array.from({ length: signal.height }, (_, y) => signal.electronsPerPixel[y * signal.width + x]));
          const surface = nextSurfaceReconstructions[entry.id];
          const current: BroadbandRunFingerprint = { key, samples: (design.sources ?? [design.source]).map(s => s.spectralSamples), waveform,
            xMm: surface?.usable ? surface.result.xMm : [], heightUm: surface?.usable ? surface.result.recoveredHeightUm : [] };
          const previous = previousBroadbandRuns.current[entry.id];
          comparisons[entry.id] = previous ? compareBroadbandRuns(previous, current) : null;
          previousBroadbandRuns.current[entry.id] = current;
        }
        setBroadbandComparisons(comparisons);
      }
      recordAnalysisResult('coherent-signal', { detectorAreas:nextAreaResults, referenceSignals:nextReferenceSignals, surfaceReconstructions:nextSurfaceReconstructions, dualCombReconstructions:nextDualCombReconstructions, routeMetrics:routedResult?.routeMetrics });
      setPsfByDetector(nextPsfByDetector);
      setReferenceSignals(nextReferenceSignals);
      setAreaResults(nextAreaResults);
      setSurfaceReconstructions(nextSurfaceReconstructions);
      setDualCombReconstructions(nextDualCombReconstructions);
      const detectorHits = (nextBranch?.detectors ?? []).reduce((sum, entry) => sum + entry.hitCount, 0);
      const launchedRays = routedResult?.routeMetrics.reduce((sum, route) => sum + route.launchedRays, 0) ?? 0;
      const lensSummary = firstPsf
        ? `${firstPsf.wavelengthCount} exact-lens wavelength${firstPsf.wavelengthCount === 1 ? '' : 's'}`
        : 'physical routed Camera fields';
      setStatus(`${quality === 'preview' ? 'Preview' : 'Done'} · ${routedResult ? `${routedResult.routeMetrics.filter((route) => route.valid).length} routed path${routedResult.routeMetrics.filter((route) => route.valid).length === 1 ? '' : 's'} · ${launchedRays.toLocaleString()} launched · ` : ''}${detectorEntries.length} detector${detectorEntries.length === 1 ? '' : 's'} · ${detectorHits.toLocaleString()} hits · ${lensSummary}`);
      setProgress({ percent: 100, message: 'Detector signal ready', running: false, visible: true });
    } catch (caught: any) {
      computationFailed(caught);
      if (cancel.aborted || caught?.code === 'CANCELLED') return;
      if (tokenId !== runToken.current) return;
      // A failed/unconverged optical model must not leave a previous Camera
      // image or height profile looking like the result of this run.
      setBranchResult(null);
      setRouteMetrics([]);
      setAreaResults({});
      setSurfaceReconstructions({});
      setDualCombReconstructions({});
      setPsfByDetector({});
      setReferenceSignals({});
      setError(caught instanceof Error ? caught.message : String(caught));
      setStatus('Calculation failed');
      setProgress({ percent: 0, message: 'Calculation failed', running: false, visible: true });
    }
  }, [calculationInputKey]);

  useEffect(() => () => cancelRef.current?.abort('Window closed'), []);

  const host = getBestHost();
  const objectRows = getRows(host, 'object');
  const selectedEntry = detectorEntries.find((entry) => entry.id === selectedDetectorId) ?? detectorEntries[0];
  const selectedRawResult = branchResult?.detectors.find((entry) => entry.detectorId === selectedEntry?.id);
  const selectedAreaResult = selectedEntry ? areaResults[selectedEntry.id] : undefined;
  const broadbandComparison = selectedEntry ? broadbandComparisons[selectedEntry.id] : null;
  const selectedSurfaceReconstruction = selectedEntry ? surfaceReconstructions[selectedEntry.id] : undefined;
  const selectedUsableSurfaceReconstruction = selectedSurfaceReconstruction?.usable
    ? selectedSurfaceReconstruction
    : undefined;
  const selectedDualCombReconstruction = selectedEntry ? dualCombReconstructions[selectedEntry.id] : undefined;
  const selectedReference = selectedEntry ? referenceSignals[selectedEntry.id] : undefined;
  const selectedPsf = selectedEntry ? psfByDetector[selectedEntry.id] : undefined;
  const selectedPlaneOffset = selectedEntry
    ? getHybridDetectorPlaneOffset(design, selectedEntry.detector.componentId ?? selectedEntry.id)
    : null;
  const selectedSequentialGroups = selectedEntry
    ? getHybridDetectorSequentialGroups(design, selectedEntry.detector.componentId ?? selectedEntry.id)
    : [];
  const selectedSequenceId = String(
    selectedPlaneOffset?.sequenceId
    ?? selectedSequentialGroups[0]?.metadata?.sequenceId
    ?? '',
  );
  const selectedSequenceLabel = design.surfaceSequences.find((sequence) => sequence.id === selectedSequenceId)?.label
    ?? selectedSequentialGroups[0]?.label
    ?? 'Active exact optics';
  const physicalDetectorConnected = selectedEntry
    ? (compiledSystem?.detectors.find((detector) => (
      detector.id === selectedEntry.id
      || detector.componentId === (selectedEntry.detector.componentId ?? selectedEntry.id)
    ))?.routeIds.length ?? 0) > 0
    : false;
  const selectedDetectorRouteMetrics = selectedEntry
    ? routeMetrics.filter((route) => route.detectorId === selectedEntry.id)
    : [];
  const selectedRouteMetrics = selectedDetectorRouteMetrics
    .filter((route) => route.valid);
  const selectedLaunchedRays = selectedDetectorRouteMetrics.reduce((sum, route) => sum + route.launchedRays, 0);
  const selectedReachedRays = selectedDetectorRouteMetrics.reduce((sum, route) => sum + route.reachedRays, 0);
  const selectedRouteOpl = selectedRouteMetrics.map((route) => route.oplMm).filter(Number.isFinite);
  const selectedPhysicalOpdMm = selectedRouteOpl.length > 1
    ? Math.max(...selectedRouteOpl) - Math.min(...selectedRouteOpl)
    : 0;
  const persistedRouteSets = compiledSystem?.routeSets?.length
    ? compiledSystem.routeSets
    : design.routeSets?.length
      ? design.routeSets
    : (readActiveConfiguration()?.routeSets ?? []);
  const selectedRouteSet = selectedEntry
    ? persistedRouteSets.find((set: any) => (
      set.detectorId === selectedEntry.id
      || set.detectorId === (selectedEntry.detector.componentId ?? selectedEntry.id)
    ))
    : undefined;
  const selectedMeasurementRoute = selectedRouteMetrics.find((route) => route.routeId === selectedRouteSet?.measurementRouteId);
  const selectedReferenceRoute = selectedRouteMetrics.find((route) => route.routeId === selectedRouteSet?.referenceRouteId);
  const selectedCalibratedOpdMm = selectedMeasurementRoute && selectedReferenceRoute
    ? selectedMeasurementRoute.oplMm - selectedReferenceRoute.oplMm + finite(selectedRouteSet?.opdCalibrationMm)
    : selectedPhysicalOpdMm;
  const selectedBeamOffsetMm = selectedRouteMetrics.length > 1
    ? Math.hypot(
      selectedRouteMetrics[1].centroidXmm - selectedRouteMetrics[0].centroidXmm,
      selectedRouteMetrics[1].centroidYmm - selectedRouteMetrics[0].centroidYmm,
    )
    : 0;
  const accountedEnergy = branchResult
    ? (branchResult.energy.detectedRayPowerW + branchResult.energy.escapedPowerW + branchResult.energy.absorbedPowerW + branchResult.energy.truncatedPowerW)
      / Math.max(branchResult.energy.emittedPowerW, 1e-30) * 100
    : 0;
  const selectedRecoveredStepUm = selectedSurfaceReconstruction
    ? recoveredStepHeightUm(selectedSurfaceReconstruction.result, design.target)
    : null;
  const surfaceReconstructionBlockingSummary = selectedSurfaceReconstruction?.blockingReasons[0]
    ?? 'The Camera signal does not satisfy the physical sampling conditions required for a quantitative surface profile.';
  const isDualCombDesign = (design.sources?.length ? design.sources : [design.source])
    .filter((source) => source.kind === 'frequency-comb').length >= 2;
  const compileErrors = compiledSystem?.issues.filter((issue) => issue.severity === 'error') ?? [];
  const compileWarnings = compiledSystem?.issues.filter((issue) => issue.severity === 'warning') ?? [];
  const compiledMemory = compiledSystem
    ? compiledSystem.estimatedWorkingBytes >= 1024 ** 3
      ? `${(compiledSystem.estimatedWorkingBytes / 1024 ** 3).toFixed(2)} GiB`
      : `${Math.max(1, Math.round(compiledSystem.estimatedWorkingBytes / 1024 ** 2))} MiB`
    : '—';

  const [sourceRevision, setSourceRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setSourceRevision(n => n + 1);
    window.addEventListener('storage', refresh);
    window.addEventListener('coopt:system-configurations-updated', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('coopt:system-configurations-updated', refresh);
    };
  }, []);
  const active = useMemo(() => readActiveConfiguration(), [snapshot, sourceRevision]);
  const hasScan = !!active?.meridionalScanSettings;
  const selector = <nav className="scan-bar scan-view" aria-label={uiText('Coherent Signal')}>
    <strong>{snapshot.configName}</strong>
    <button type="button" aria-pressed={view === 'waves'} disabled={running} onClick={() => selectView('waves')}>{uiText('Plane wave synthesis')}</button>
    <button type="button" aria-pressed={view === 'detectors'} disabled={running} onClick={() => selectView('detectors')}>{uiText('Optical system detectors')}</button>
    <button type="button" aria-pressed={view === 'scan'} disabled={running} onClick={() => selectView('scan')}>{uiText('Calibrated scan')}</button>
  </nav>;
  const waves = <PlaneSignalPanel key={snapshot.configId} config={active} active={view === 'waves'} />;
  if (view !== 'detectors') return <div className="analysis-window-page coherent-signal-page" data-analysis-kind="coherent-interferometer">
    {selector}
    <ExecutionPanel />
    {waves}
    {view === 'scan' && <CalibratedCameraScanPanel key={'scan-' + snapshot.configId} configId={snapshot.configId} primary={hasScan} />}
  </div>;
  return <div className="analysis-window-page coherent-signal-page" data-analysis-kind="coherent-interferometer">
    {selector}
    {waves}
    <header className="analysis-window-commandbar coherent-signal-commandbar">
      <div className="coherent-signal-identity">
        <div className="coherent-signal-title"><strong>{uiText("Coherent Signal")}</strong><span>{snapshot.configName}</span></div>
      </div>
      <div className="coherent-signal-controls" role="group" aria-label={uiText("Signal display controls")}>
        <label className="window-inline-field coherent-signal-control coherent-signal-control--field">
          <span>{uiText("Field")}</span>
          <select value={objectIndex} onChange={(event) => {
            setObjectIndex(Number(event.target.value));
            clearComputedResults();
            setStatus(uiText('Ready'));
          }}>
            {objectRows.map((row, index) => <option key={index} value={index}>{index + 1}: X {row.xHeightAngle ?? row.x ?? 0}, Y {row.yHeightAngle ?? row.y ?? 0}</option>)}
          </select>
        </label>
        <label className="window-inline-field coherent-signal-control coherent-signal-control--detector">
          <span>{uiText("Detector")}</span>
          <select value={selectedEntry?.id ?? ''} onChange={(event) => setSelectedDetectorId(event.target.value)}>
            {detectorEntries.map((entry) => <option key={entry.id} value={entry.id}>{uiText(entry.label)}</option>)}
          </select>
        </label>
        <label className="window-inline-field coherent-signal-control" title={uiText("Standalone Sequential PSF only. Routed Camera sampling is set on the physical source.")}>
          <span>{uiText("PSF pupil sampling")}</span>
          <select value={samplingSize} disabled={hasPhysicalSignalPath && (automaticSceneRouting || design.portRoutes?.some(route => route.enabled !== false))} onChange={(event) => {
            setSamplingSize(Number(event.target.value));
            clearComputedResults();
            setStatus(uiText('Ready'));
          }}>
            {ANALYSIS_PUPIL_SAMPLING_OPTIONS.map(n=><option key={n} value={n}>{n} × {n}</option>)}
          </select>
        </label>
        {selectedEntry?.detector.kind !== 'time' ? <>
          <label className="window-inline-field coherent-signal-control">
            <span>{uiText("Display")}</span>
            <select value={quantity} onChange={(event) => setQuantity(event.target.value as DisplayQuantity)}>
              <option value="adu">ADU</option><option value="electrons">{uiText("Electrons")}</option><option value="power">{uiText('W/pixel')}</option>
            </select>
          </label>
          <label className="window-inline-field coherent-signal-control">
            <span>{uiText("Scale")}</span>
            <select value={logScale ? 'log' : 'linear'} onChange={(event) => setLogScale(event.target.value === 'log')}>
              <option value="linear">{uiText("Linear")}</option><option value="log">{uiText("Log")}</option>
            </select>
          </label>
        </> : null}
        <AnalysisRunButton busy={progress.running} run={() => run('full')} disabled={!compiledSystem?.canRun}
          title={!compiledSystem?.canRun ? uiText('Resolve the System Check errors before running.') : undefined} />
      </div>
    </header>
    <ExecutionPanel />

    <BroadbandSettingsPanel design={design} disabled={progress.running} />
    {broadbandComparison ? <section className="coherent-signal-result-card coherent-spectral-comparison" aria-label={uiText("Spectral refinement comparison")}>
      <h3>{uiText("Spectral refinement ·")} {broadbandComparison.previousSamples.join('/')} → {broadbandComparison.currentSamples.join('/')} {uiText("samples")}</h3>
      <p>{uiText("Camera electron waveform change (columns at 25%, 50%, 75% X):")} {broadbandComparison.waveformRelativeRms === null ? uiText('Unavailable — dark columns') : `${(100 * broadbandComparison.waveformRelativeRms).toFixed(3)}% relative RMS`}.</p>
      <p>{uiText("Valid recovered-height change:")} {broadbandComparison.heightRmsUm === null ? uiText('Unavailable — both runs need a valid reconstruction') : `RMS ${broadbandComparison.heightRmsUm.toFixed(4)} µm · maximum ${broadbandComparison.heightMaxUm?.toFixed(4)} µm · ${broadbandComparison.comparedHeightPoints} overlapping points`}.</p>
      <p>{uiText("Only spectral sample count changed. This checks numerical sensitivity, not experimental accuracy or every Camera column. No Target heights were used in this comparison.")}</p>
    </section> : null}
    <section className="coherent-signal-overview" aria-label={uiText("Current signal model")}>
      <div><span>{uiText("Selected detector")}</span><strong>{uiText(selectedEntry?.label ?? 'None')}</strong></div>
      <div><span>{uiText("Detector type")}</span><strong>{selectedEntry?.detector.kind === 'time' ? uiText('Time signal') : `${selectedEntry?.detector.pixelCountX ?? 0} × ${selectedEntry?.detector.pixelCountY ?? 0} · ${format(selectedEntry?.detector.pixelPitchUm, 3)} µm`}</strong></div>
      <div><span>{uiText("Receivers")}</span><strong>{detectorEntries.length} {uiText("configured ·")} {physicalDetectorCount} {uiText("physical")}</strong></div>
      <div><span>{uiText("Assembly")}</span><strong>{automaticSceneRouting
        ? getUiLanguage()==='ja' ? '光路 '+(compiledSystem?.paths.length ?? 0)+' 本'+(hasConnectedSplitter?'・分岐あり':'') : `${compiledSystem?.paths.length ?? 0} compiled path${(compiledSystem?.paths.length ?? 0) === 1 ? '' : 's'}${hasConnectedSplitter ? ' · split' : ''}`
        : (design.connections.length > 0 ? getUiLanguage()==='ja' ? '接続 '+design.connections.length+' 件'+(hasConnectedSplitter?'・分岐あり':'') : `${design.connections.length} connections${hasConnectedSplitter ? ' · split paths' : ''}` : uiText('Not connected'))}</strong></div>
      <div><span>{uiText("Exact optics")}</span><strong>{selectedSequentialGroups.length > 0 ? uiText(selectedSequenceLabel) : uiText('Not connected')}</strong></div>
      <div className="coherent-signal-status" aria-live="polite"><span>{uiText("Status")}</span><strong>{uiText(status)}</strong></div>
      <div className="coherent-signal-target-summary"><span>{uiText("Target")}</span><strong>{getUiLanguage()==='ja' ? selectedTargetSummary.replace('Target','対象物').replace('Flat','平面') : selectedTargetSummary}</strong></div>
    </section>

    {compiledSystem ? <section className={`coherent-system-check is-${compiledSystem.status}`} aria-label={uiText("System Check")}>
      <div className="coherent-system-check__status">
        <span><strong>{uiText("System Check")}</strong><small>{uiText("Blocks → exact lens trains → physical paths → Detector")}</small></span>
        <em>{compiledSystem.status === 'ready' ? uiText("Ready") : compiledSystem.status === 'warning' ? compileWarnings.length+' '+uiText('checks') : compileErrors.length+' '+uiText('errors')}</em>
      </div>
      <div className="coherent-system-check__facts">
        <span><b>{compiledSystem.paths.length}</b> {uiText("paths")}</span>
        <span><b>{compiledSystem.detectors.length}</b> {uiText("receivers")}</span>
        <span><b>{compiledMemory}</b> {uiText("memory estimate")}</span>
        <span><b>{compiledSystem.routeSource === 'physical-scene' ? uiText('Physical scene') : compiledSystem.routeSource === 'saved-paths' ? uiText('Stored branch hints') : uiText('Compatibility fallback')}</b></span>
      </div>
      {compiledSystem.issues.length ? <details className="coherent-system-check__issues" open={compileErrors.length > 0}>
        <summary>{uiText("Review")} {compiledSystem.issues.length} {compiledSystem.issues.length === 1 ? uiText('item') : uiText('items')}</summary>
        <div>{compiledSystem.issues.map((issue) => <p className={`is-${issue.severity}`} key={issue.id}><b>{uiText(issue.title)}</b><span>{uiText(issue.message)}</span></p>)}</div>
      </details> : null}
    </section> : null}

    {progress.visible ? <section className={`coherent-signal-progress${progress.running ? ' is-running' : ''}`} aria-label={uiText("Detector signal calculation progress")}>
      <div className="coherent-signal-progress__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.percent)}>
        <div className="coherent-signal-progress__value" style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }} />
      </div>
      <span>{Math.round(progress.percent)}% · {analysisProgress(progress.message)}</span>
    </section> : null}

    {error ? <div className="analysis-window-error coherent-signal-error">{uiText(error)}</div> : null}
    {physicalDetectorCount === 0 ? <div className="coherent-signal-warning coherent-signal-page-warning">{uiText("Add an Area Detector or Time Detector in Design Intents, then connect it to the assembly.")}</div> : null}
    {selectedEntry && !physicalDetectorConnected ? <div className="coherent-signal-warning coherent-signal-page-warning">{uiText(selectedEntry.label)} {uiText("is not connected, so it cannot receive assembly rays.")}</div> : null}
    {!automaticSceneRouting && selectedSequentialGroups.length > 1 && routeMetrics.length === 0 ? <div className="coherent-signal-warning coherent-signal-page-warning">{uiText(selectedEntry?.label ?? '')} {uiText("has")} {selectedSequentialGroups.length} {uiText("Exact Sequential Groups upstream. Save an Optical Route to trace them in explicit Port order.")}</div> : null}
    {detectorEntries.length > 1 ? <div className="coherent-signal-note">{uiText("All detectors are calculated in one run. Choose a detector above to inspect it. A detector absorbs the first ray that reaches its active surface; a detector directly behind it will not receive that ray.")}</div> : null}

    <main className="coherent-signal-results-grid">
      {selectedEntry?.detector.kind !== 'time' ? <>
        <section className="coherent-signal-result-card coherent-signal-result-card--primary">
          <header><div><h2>{uiText(selectedEntry?.label ?? 'Detector')} {uiText("· Physical signal")}</h2><p>{selectedAreaResult?.propagation === 'routed-coherent' ? 'Complex amplitudes traced through the complete optical routes to the Camera are combined by wavelength and coherence group. No standalone lens PSF is applied again.' : selectedAreaResult?.propagation === 'coherent-field' ? uiText('Complex fields pass through the exact-lens coherent PSF and interfere by wavelength and coherence group.') : selectedAreaResult?.propagation === 'port-routed-exact' ? (automaticSceneRouting ? uiText('Automatic scene tracing traverses every inferred physical branch and Exact Sequential Group.') : uiText('Saved Optical Routes traverse every Exact Sequential Group and physical component in order.')) : uiText('Assembly amplitude and phase pass through the exact sequential-lens complex PSF before detector conversion.')}</p></div></header>
          {selectedAreaResult && selectedRawResult ? <>
            <figure className="coherent-signal-figure">
              <ImagingSignalCanvas signal={selectedAreaResult.signal} quantity={quantity} logScale={logScale} pixelPitchUm={finite(selectedEntry?.detector.pixelPitchUm, 1)} />
              <figcaption>{quantity === 'adu' ? 'ADU' : quantity === 'electrons' ? uiText('Electrons / pixel') : uiText('W / pixel')} · {logScale ? uiText("Log") : uiText("Linear")} · {selectedAreaResult.signal.width} × {selectedAreaResult.signal.height} {uiText("pixels")}</figcaption>
            </figure>
            <div className="coherent-signal-metrics">
              <span>{uiText("Propagation")}<strong>{selectedAreaResult.propagation === 'routed-coherent' ? uiText('Routed wavefront · ray-based') : selectedAreaResult.propagation === 'port-routed-exact' ? uiText('Port-routed exact') : selectedAreaResult.propagation === 'coherent-field' ? uiText('Complex field + exact lens') : uiText('Intensity fallback')}</strong></span>
              <span>{uiText("Detected")}<strong>{selectedAreaResult.signal.integratedPowerW.toExponential(4)} W</strong></span>
              <span>{uiText("Maximum")}<strong>{selectedAreaResult.signal.maximumPowerWPerPixel.toExponential(4)} W/pixel</strong></span>
              <span>{uiText("Peak charge")}<strong>{selectedAreaResult.signal.maximumElectronsPerPixel.toExponential(4)} e⁻</strong></span>
              <span>{uiText("Saturated")}<strong>{selectedAreaResult.signal.saturatedPixelCount.toLocaleString()} px</strong></span>
              <span>{uiText("Detector hits")}<strong>{selectedRawResult.hitCount.toLocaleString()}</strong></span>
              <span>{uiText("Rays launched")}<strong>{selectedLaunchedRays.toLocaleString()}</strong></span>
              <span>{uiText("Ray hit rate")}<strong>{selectedLaunchedRays > 0 ? `${format(selectedReachedRays / selectedLaunchedRays * 100, 2)}%` : '—'}</strong></span>
              <span>{uiText("Interfering modes")}<strong>{selectedAreaResult.interferingModeCount.toLocaleString()}</strong></span>
              <span>{uiText("Spectral modes")}<strong>{selectedAreaResult.spectralModeCount.toLocaleString()}</strong></span>
              {selectedAreaResult.propagation !== 'routed-coherent' ? <span>{uiText("Lens wavelengths")}<strong>{selectedAreaResult.complexKernelCount.toLocaleString()}</strong></span> : null}
              <span>{uiText("Physical OPD")}<strong>{selectedRouteMetrics.length > 1 ? `${format(selectedPhysicalOpdMm, 6)} mm` : '—'}</strong></span>
              <span>{uiText("Calibrated OPD")}<strong>{selectedRouteMetrics.length > 1 ? `${format(selectedCalibratedOpdMm, 6)} mm` : '—'}</strong></span>
              <span>{uiText("Beam offset")}<strong>{selectedRouteMetrics.length > 1 ? `${format(selectedBeamOffsetMm, 4)} mm` : '—'}</strong></span>
              <span>{uiText("Detector plane")}<strong>{selectedPlaneOffset?.supported ? `ΔZ ${format(selectedPlaneOffset.defocusMm, 3)} mm` : uiText('Sequential image')}</strong></span>
              <span>{uiText("Energy accounted")}<strong>{format(accountedEnergy, 2)}%</strong></span>
            </div>
            {selectedAreaResult.warning ? <div className="coherent-signal-warning">{selectedAreaResult.warning}</div> : null}
            {selectedAreaResult.propagation === 'routed-coherent' ? <div className="coherent-signal-note">{uiText("Ray-based wavefront reconstruction retains traced OPL, material dispersion and interference. Aperture diffraction and unresolved wavefront discontinuities are not a full wave-optics solution.")}</div> : null}
          </> : <div className="coherent-signal-empty">{hasPhysicalSignalPath ? uiText('No rays reached this detector.') : uiText('Connect this detector to the optical assembly.')}</div>}
        </section>

        <section className="coherent-signal-result-card">
          <header><div><h2>{routeMetrics.length > 0 ? uiText('Single-group PSF reference') : uiText('Exact lens reference')} · {uiText(selectedSequenceLabel)}</h2><p>{routeMetrics.length > 0 ? uiText('Diagnostic reference only; it does not replace or post-process the Port-routed physical signal.') : uiText('Sequential lens PSF on the selected detector without Beam Splitter, grating, target or path loss.')}</p></div></header>
          {selectedReference ? <>
            <figure className="coherent-signal-figure">
              <ImagingSignalCanvas signal={selectedReference} quantity={quantity} logScale={logScale} pixelPitchUm={finite(selectedEntry?.detector.pixelPitchUm, 1)} />
              <figcaption>{uiText("Reference only ·")} {selectedReference.width} × {selectedReference.height} {uiText("pixels")}</figcaption>
            </figure>
            <div className="coherent-signal-metrics">
              <span>{uiText("Input on detector")}<strong>{selectedReference.integratedPowerW.toExponential(4)} W</strong></span>
              <span>{uiText("Captured")}<strong>{format(selectedReference.capturedFraction * 100, 2)}%</strong></span>
              <span>{uiText("Detector plane")}<strong>{selectedPlaneOffset?.supported ? `ΔZ ${format(selectedPlaneOffset.defocusMm, 3)} mm` : uiText('Sequential image')}</strong></span>
              <span>{uiText("Strehl")}<strong>{format(selectedPsf?.metrics?.strehlRatio, 4)}</strong></span>
              <span>OPD RMS<strong>{format(selectedPsf?.metrics?.opdRmsUm, 4)} µm</strong></span>
              <span>{uiText("PSF sample")}<strong>{format(selectedPsf?.pixelSizeUm, 4)} µm</strong></span>
            </div>
          </> : routeMetrics.length > 0 && selectedPsf ? <>
            <div className="coherent-signal-metrics">
              <span>{uiText("Detector raster")}<strong>{uiText("Not allocated")}</strong></span>
              <span>{uiText("Strehl")}<strong>{format(selectedPsf.metrics?.strehlRatio, 4)}</strong></span>
              <span>OPD RMS<strong>{format(selectedPsf.metrics?.opdRmsUm, 4)} µm</strong></span>
              <span>{uiText("PSF sample")}<strong>{format(selectedPsf.pixelSizeUm, 4)} µm</strong></span>
            </div>
            <div className="coherent-signal-note">{uiText("The diagnostic detector-sized reference image is omitted for routed calculations. The physical Camera signal and exact-lens PSF metrics are unchanged.")}</div>
          </> : <div className="coherent-signal-empty">{routeMetrics.length > 0 ? uiText('Standalone PSF is not applied to routed Camera fields. Use the separate PSF analysis for a lens-design reference.') : uiText('Waiting for the exact sequential PSF.')}</div>}
        </section>

        {selectedSurfaceReconstruction && !selectedSurfaceReconstruction.usable ? <section className="coherent-signal-result-card coherent-signal-result-card--wide coherent-signal-reconstruction-card">
          <header><div><h2>{uiText("Surface reconstruction unavailable")}</h2><p>{surfaceReconstructionBlockingSummary}</p></div></header>
          <div className="coherent-signal-metrics">
            <span>{uiText("Target span sampled")}<strong>{format(selectedSurfaceReconstruction.sampledTargetSpanMm, 3)} mm · {format(selectedSurfaceReconstruction.targetCoverageFraction * 100, 1)}%</strong></span>
            <span>{uiText("Configured Target span")}<strong>{format(design.target.spanMm, 3)} mm</strong></span>
            <span>{uiText("Depth sampling")}<strong>{format(selectedSurfaceReconstruction.result.detectorHeightStepUm, 4)} {uiText("µm / Camera pixel")}</strong></span>
            <span>{uiText("Envelope sampling")}<strong>{format(selectedSurfaceReconstruction.result.envelopeSamplesPerFwhm, 2)} {uiText("pixels / FWHM")}</strong></span>
            <span>{uiText("Camera ray samples")}<strong>{selectedSurfaceReconstruction.result.measurementSampleCount?.toLocaleString() ?? '—'} {uiText("hits")}</strong></span>
            <span>{uiText("Camera signal columns")}<strong>{format(selectedSurfaceReconstruction.result.signalCoverageFraction * 100, 1)}%</strong></span>
            <span>{uiText("Interfering spectral modes")}<strong>{selectedAreaResult ? `${selectedAreaResult.interferingModeCount} / ${selectedAreaResult.spectralModeCount}` : '—'}</strong></span>
            <span>{uiText("Diagnostic recovered P–V")}<strong>{format(profilePeakToValley(selectedSurfaceReconstruction.result.recoveredHeightUm), 3)} µm</strong></span>
            <span>{uiText("Diagnostic RMS error")}<strong>{format(selectedSurfaceReconstruction.result.rmsHeightErrorUm, 4)} µm</strong></span>
            <span>{uiText("Ridge confidence")}<strong>{format(selectedSurfaceReconstruction.result.meanRidgeConfidence * 100, 1)}%</strong></span>
          </div>
          {selectedSurfaceReconstruction.blockingReasons.map((reason) => <div className="coherent-signal-warning" key={reason}>{reason}</div>)}
          <div className="coherent-signal-note">{uiText("Increase the sample-arm field of view, overlap corresponding measurement/reference pupil samples on the Camera, and resolve one flat-referenced delay peak along Camera Y. Run again after those physical settings are corrected.")}</div>
        </section> : null}

        {selectedUsableSurfaceReconstruction ? <section className="coherent-signal-result-card coherent-signal-result-card--wide coherent-signal-reconstruction-card">
          <header><div><h2>{uiText("Surface reconstruction · area-detector signal")}</h2><p>{uiText("The detector")} {selectedUsableSurfaceReconstruction.measurementQuantity === 'electrons' ? uiText('QE-weighted electron') : uiText('W/pixel')} {uiText("raster is the shape-measurement input. The configured profile maps to Detector X; each column is differentially correlated with a flat-reference capture to measure the white-light delay shift along Detector Y. A linear-delay relay model is used when configured; this is not a full vector diffraction calculation.")}</p></div></header>
          <div className="coherent-signal-reconstruction-grid">
            <figure className="coherent-signal-figure">
              <CoherenceEnvelopeCanvas result={selectedUsableSurfaceReconstruction.result} />
              <figcaption>{uiText("Detector")} {selectedUsableSurfaceReconstruction.measurementQuantity === 'electrons' ? 'electrons/pixel' : uiText('W/pixel')} {uiText("→ DC removal → flat-referenced correlation · cyan: detected y")}<sub>{uiText("peak")}</sub>(x)</figcaption>
            </figure>
            <figure className="coherent-signal-figure">
              <HeightProfileCanvas result={selectedUsableSurfaceReconstruction.result} />
              <figcaption className="coherent-signal-profile-legend"><span><i className="is-input" />{uiText("Input Target")}</span><span><i className="is-recovered" />{uiText("Reconstructed")}</span></figcaption>
            </figure>
          </div>
          <div className="coherent-signal-metrics">
            <span>{uiText("Recovery")}<strong>{uiText("Flat-referenced Camera Y shift → OPD → height")}</strong></span>
            <span>{uiText("Input P–V")}<strong>{format(profilePeakToValley(selectedUsableSurfaceReconstruction.result.targetHeightUm), 3)} µm</strong></span>
            <span>{uiText("Recovered P–V")}<strong>{format(profilePeakToValley(selectedUsableSurfaceReconstruction.result.recoveredHeightUm), 3)} µm</strong></span>
            {selectedRecoveredStepUm !== null ? <span>{uiText("Recovered step")}<strong>{format(selectedRecoveredStepUm, 3)} µm</strong></span> : null}
            <span>{uiText("Height RMS error")}<strong>{format(selectedUsableSurfaceReconstruction.result.rmsHeightErrorUm, 4)} µm</strong></span>
            <span>{uiText("Maximum error")}<strong>{format(selectedUsableSurfaceReconstruction.result.maxAbsHeightErrorUm, 4)} µm</strong></span>
            <span>{uiText("Target X sampling")}<strong>{selectedUsableSurfaceReconstruction.result.width.toLocaleString()} {uiText("points · ΔX")} {format(selectedUsableSurfaceReconstruction.result.xSampleIntervalMm, 4)} mm</strong></span>
            {selectedUsableSurfaceReconstruction.result.samplesPerTargetPeriod !== null ? <span>{uiText("Sin sampling")}<strong>{format(selectedUsableSurfaceReconstruction.result.samplesPerTargetPeriod, 2)} {uiText("samples / period")}</strong></span> : null}
            <span>{uiText("Depth sampling")}<strong>{format(selectedUsableSurfaceReconstruction.result.detectorHeightStepUm, 4)} {uiText("µm / pixel")}</strong></span>
            <span>{uiText("Detected spectral modes")}<strong>{selectedUsableSurfaceReconstruction.result.spectralSampleCount.toLocaleString()}</strong></span>
            <span>{uiText("Camera ray samples")}<strong>{selectedUsableSurfaceReconstruction.result.measurementSampleCount?.toLocaleString() ?? '—'} {uiText("hits")}</strong></span>
            <span>{uiText("Camera X coverage")}<strong>{format(selectedUsableSurfaceReconstruction.result.signalCoverageFraction * 100, 1)}%</strong></span>
            <span>{uiText("System calibration")}<strong>{selectedUsableSurfaceReconstruction.result.flatReferenceApplied ? uiText('Flat Camera interferogram applied') : uiText('Routed OPD + grating axis')}</strong></span>
            <span>{uiText("Ridge confidence")}<strong>{format(selectedUsableSurfaceReconstruction.result.meanRidgeConfidence * 100, 1)}%</strong></span>
            <span>{selectedUsableSurfaceReconstruction.measurementQuantity === 'electrons' ? uiText('Transform-limited envelope (spectrum)') : uiText('Envelope width (Gaussian estimate)')}<strong>{format(selectedUsableSurfaceReconstruction.result.coherenceEnvelopeFwhmUm, 4)} µm FWHM</strong></span>
            <span>{uiText("Envelope sampling")}<strong>{format(selectedUsableSurfaceReconstruction.result.envelopeSamplesPerFwhm, 2)} {uiText("pixels / FWHM")}</strong></span>
            <span>{uiText("Route OPD metadata")}<strong>{format(selectedUsableSurfaceReconstruction.baseOpdMm * 1000, 3)} µm</strong></span>
            <span>{uiText("Depth zero")}<strong>{selectedUsableSurfaceReconstruction.result.flatReferenceApplied ? uiText('Flat Target Camera ridge = 0 µm') : uiText('Routed zero-OPD plane')}</strong></span>
            <span>{uiText("Calibration range")}<strong>{format(selectedUsableSurfaceReconstruction.calibrationMinUm, 1)} … {format(selectedUsableSurfaceReconstruction.calibrationMaxUm, 1)} µm</strong></span>
            <span>{uiText("Spectrum propagated")}<strong>{format(selectedUsableSurfaceReconstruction.result.propagatingFraction * 100, 2)}%</strong></span>
          </div>
          {selectedUsableSurfaceReconstruction.result.warningMessages
            .filter((warning) => !warning.startsWith(uiText('Assembly dimensions')) && !warning.includes('mechanical-envelope'))
            .map((warning) => <div className="coherent-signal-warning" key={warning}>{warning}</div>)}
          <div className="coherent-signal-note">{uiText("The orange profile is derived from the measured and flat-reference Camera interferograms. The configured Target supplies only the gray comparison curve and error figures; it is not used by the reconstruction.")}</div>
        </section> : null}

        {selectedDualCombReconstruction ? <section className="coherent-signal-result-card coherent-signal-result-card--wide coherent-signal-reconstruction-card">
          <header><div><h2>{uiText("Dual-comb surface reconstruction · Camera RF phase")}</h2><p>{uiText("The current and flat-reference Camera pixel I/Q fields are differentially demodulated with the same LO. The optical-frequency phase slope gives OPD; reflected-path OPD is converted to relative surface height.")}</p></div></header>
          <figure className="coherent-signal-figure coherent-signal-dual-comb-profile">
            <HeightProfileCanvas result={selectedDualCombReconstruction.result} />
            <figcaption className="coherent-signal-profile-legend"><span><i className="is-input" />{uiText("Input Target (comparison only)")}</span><span><i className="is-recovered" />{uiText("Camera RF reconstruction")}</span></figcaption>
          </figure>
          <div className="coherent-signal-metrics">
            <span>{uiText("Recovery")}<strong>{selectedDualCombReconstruction.result.reconstructionMethod === 'camera-slope' ? uiText('Camera X/Y shift + RF phase → calibrated height') : uiText('Camera RF I/Q → phase slope → OPD → height')}</strong></span>
            <span>{uiText("Input P–V")}<strong>{format(profilePeakToValley(selectedDualCombReconstruction.result.targetHeightUm), 3)} µm</strong></span>
            <span>{uiText("Recovered P–V")}<strong>{format(profilePeakToValley(selectedDualCombReconstruction.result.recoveredHeightUm), 3)} µm</strong></span>
            <span>{uiText("Height RMS error")}<strong>{format(selectedDualCombReconstruction.result.rmsHeightErrorUm, 4)} µm</strong></span>
            <span>{uiText("Maximum error")}<strong>{format(selectedDualCombReconstruction.result.maxAbsHeightErrorUm, 4)} µm</strong></span>
            <span>{uiText("Profile mapping")}<strong>{uiText("Target profile → Camera")} {selectedDualCombReconstruction.result.profileAxis.toUpperCase()}</strong></span>
            <span>{uiText("Camera sampling")}<strong>{selectedDualCombReconstruction.result.width.toLocaleString()} {uiText("points")}</strong></span>
            <span>{uiText("Camera bins recovered")}<strong>{format(selectedDualCombReconstruction.result.coverageFraction * 100, 1)}%</strong></span>
            <span>{uiText("Target span sampled")}<strong>{format(selectedDualCombReconstruction.result.targetRangeMm, 3)} mm · {format(selectedDualCombReconstruction.result.targetCoverageFraction * 100, 1)}%</strong></span>
            <span>{uiText("Matched comb lines")}<strong>{format(selectedDualCombReconstruction.result.meanLineCount, 1)} {uiText("/ profile bin")}</strong></span>
            <span>{uiText("Phase-fit RMS")}<strong>{format(selectedDualCombReconstruction.result.meanPhaseFitRmsRad, 5)} rad</strong></span>
            <span>{uiText("System-phase calibration")}<strong>{selectedDualCombReconstruction.result.flatReferenceApplied ? uiText('Flat Camera RF reference applied') : uiText('Not applied')}</strong></span>
            <span>{uiText("Surface calibration")}<strong>{selectedDualCombReconstruction.result.slopeCalibrationApplied ? `${selectedDualCombReconstruction.result.slopeCalibrationReferenceCount ?? 1} tilt × ${selectedDualCombReconstruction.result.heightCalibrationReferenceCount ?? 0} height references · mean shift ${format(selectedDualCombReconstruction.result.meanCameraShiftPx, 3)} px` : uiText('Not required / not detected')}</strong></span>
            <span>{uiText("Maximum RF beat")}<strong>{format(selectedDualCombReconstruction.result.maximumBeatFrequencyHz / 1e6, 6)} MHz</strong></span>
            <span>{uiText("Required Camera rate")}<strong>≥ {format(selectedDualCombReconstruction.result.requiredFrameRateHz / 1e6, 3)} {uiText("Mfps or pixel I/Q")}</strong></span>
            <span>{uiText("Depth zero")}<strong>X {format(selectedDualCombReconstruction.result.referenceXmm, 4)} {uiText("mm · column")} {selectedDualCombReconstruction.result.referenceColumn + 1}</strong></span>
            <span>{uiText("Measurement route")}<strong>{selectedDualCombReconstruction.measurementRouteLabel}</strong></span>
            <span>{uiText("Reference route")}<strong>{selectedDualCombReconstruction.referenceRouteLabel}</strong></span>
            <span>{uiText("LO route")}<strong>{selectedDualCombReconstruction.localOscillatorRouteLabel}</strong></span>
          </div>
          {selectedDualCombReconstruction.result.warningMessages.map((warning) => <div className="coherent-signal-warning" key={warning}>{warning}</div>)}
          <div className="coherent-signal-note">{uiText("The orange profile is recovered only from the measured and flat-reference Camera RF fields. The configured Target supplies only the gray comparison curve and error figures. A conventional single time-integrated Camera image cannot retain dual-comb RF phase; use a high-speed frame sequence or per-pixel lock-in I/Q acquisition.")}</div>
        </section> : null}
      </> : <section className="coherent-signal-result-card coherent-signal-result-card--wide">
        <header><div><h2>{uiText(selectedEntry?.label ?? 'Time Detector')} {uiText("· Time signal")}</h2><p>{uiText("Fields with the same optical frequency and coherence group interfere; comb-pair differences appear as RF beats.")}</p></div></header>
        {selectedRawResult?.kind === 'time' && selectedRawResult.timeSignalW?.length ? <>
          <figure className="coherent-signal-figure">
            <TimeSignalCanvas result={selectedRawResult} />
            <figcaption>{selectedRawResult.timeSignalW.length.toLocaleString()} {uiText("samples ·")} {format((selectedRawResult.timeSeconds.at(-1) ?? 0) * 1e6, 3)} µs</figcaption>
          </figure>
          <div className="coherent-signal-metrics">
            <span>{uiText("Integrated")}<strong>{selectedRawResult.integratedPowerW.toExponential(4)} W</strong></span>
            <span>{uiText("Maximum")}<strong>{selectedRawResult.maximumWPerPixel.toExponential(4)} W</strong></span>
            <span>{uiText("Detector hits")}<strong>{selectedRawResult.hitCount.toLocaleString()}</strong></span>
            <span>{uiText("RF beats")}<strong>{selectedRawResult.rfBeats.length.toLocaleString()}</strong></span>
            <span>{uiText("Strongest beat")}<strong>{selectedRawResult.rfBeats.length ? `${(selectedRawResult.rfBeats.reduce((best, item) => item.powerW > best.powerW ? item : best).frequencyHz / 1e6).toFixed(6)} MHz` : '—'}</strong></span>
            <span>{uiText("Energy accounted")}<strong>{format(accountedEnergy, 2)}%</strong></span>
          </div>
        </> : <div className="coherent-signal-empty">{hasPhysicalSignalPath ? uiText('No time-domain signal reached this detector.') : uiText('Connect this detector to the optical assembly.')}</div>}
        {isDualCombDesign ? <div className="coherent-signal-note">{uiText("A 1 × 1 Time Detector recovers one mean OPD only; it has no spatial pixels from which to reconstruct a surface. For a height profile, use an Area Detector (phase Camera) on the same Route Set and acquire per-pixel RF I/Q or a frame rate above twice the maximum beat frequency.")}</div> : null}
      </section>}

      {routeMetrics.length > 0 ? <section className="coherent-signal-result-card coherent-signal-result-card--wide">
        <header><div><h2>{uiText("Optical route results")}</h2><p>{uiText("One physical trace supplies Render, Detector signal and optimization metrics.")}</p></div></header>
        <div className="coherent-signal-metrics">
          {routeMetrics.map((route) => <span key={route.routeId} className={route.valid ? '' : 'coherent-signal-route-invalid'}>
            {route.routeLabel}<strong>{route.valid
              ? `${route.launchedRays.toLocaleString()} launched / ${route.reachedRays.toLocaleString()} hit · OPL ${format(route.oplMm, 4)} mm · Spot ${format(route.spotRmsMm * 1000, 3)} µm · WFE ${format(route.wavefrontRmsUm, 4)} µm · Strehl ${format(route.strehl, 4)} · ${route.receivedPowerW.toExponential(3)} W`
              : `Invalid · ${route.failureReason ?? uiText('Detector not reached')}`}</strong>
          </span>)}
        </div>
      </section> : null}

      {(branchResult?.warnings ?? []).length ? <section className="coherent-signal-result-card coherent-signal-result-card--wide">
        <header><div><h2>{uiText("Trace messages")}</h2></div></header>
        {branchResult!.warnings.map((warning) => <div className="coherent-signal-warning" key={warning}>{warning}</div>)}
      </section> : null}
    </main>
  </div>;
}

export default CoherentSignalPage;
