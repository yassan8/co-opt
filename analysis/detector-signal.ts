import { getRustRayTracingWasmSync } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import type { CoherentDetectorSpec } from './coherent-assembly.ts';
import { reconstructCoherentRayField } from './coherent-ray-field.ts';
import { interpolateSpectrum, validateSpectralTable, transformLimitedHeightFwhmUm } from './broadband-spectrum.ts';

const PLANCK_J_S = 6.62607015e-34;
const LIGHT_M_S = 299792458;
const TWO_PI = Math.PI * 2;

export interface SpectralPsfPlane {
  wavelengthUm: number;
  weight: number;
  psfData: number[][];
  pixelSizeUm: number;
}

export interface ImagingDetectorSignal {
  kind: 'area';
  width: number;
  height: number;
  powerWPerPixel: Float64Array;
  electronsPerPixel: Float64Array;
  aduPerPixel: Uint32Array;
  integratedPowerW: number;
  maximumPowerWPerPixel: number;
  maximumElectronsPerPixel: number;
  capturedFraction: number;
  saturatedPixelCount: number;
  bitDepth: number;
  exposureTimeS: number;
}

export interface CoherentDetectorFieldSample {
  routeId?: string;
  sourceId?: string;
  lineIndex?: number;
  /** Target-local X coordinate carried by a reflected routed ray. */
  targetXmm?: number;
  pupilXmm?: number;
  pupilYmm?: number;
  opticalPathLengthMm?: number;
  /** Reference-arm OPL gradient encoded on final Detector local Y. */
  detectorDelaySlopeMmPerMm?: number;
  /** Additional coating/diffraction-efficiency phase, excluding geometric grating phase and OPL. */
  coatingPhaseRad?: number;
  broadbandQuadrature?: boolean;
  pixelX: number;
  pixelY: number;
  coherenceGroupId: string;
  frequencyHz: number;
  wavelengthNm: number;
  fieldRe: number;
  fieldIm: number;
}

export interface CoherentPsfPlane extends SpectralPsfPlane {
  fieldReal?: number[][];
  fieldImag?: number[][];
}

export interface CoherentFieldDetectorSignal {
  signal: ImagingDetectorSignal;
  spectralModeCount: number;
  interferingModeCount: number;
  inputFieldPowerW: number;
  complexKernelCount: number;
  warning: string;
}

export interface DetectorLinearOpdCameraRaster {
  electronsPerPixel?: Float64Array;
  transformLimitedHeightFwhmUm?: number;
  width: number;
  height: number;
  powerWPerPixel: Float64Array;
  pairedSampleCount: number;
  spectralModeCount: number;
}

function accumulateFractionalComplex(
  field: Map<number, { re: number; im: number }>,
  width: number,
  height: number,
  x: number,
  y: number,
  re: number,
  im: number,
): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const taps = [
    { x: x0, y: y0, weight: (1 - fx) * (1 - fy) },
    { x: x0 + 1, y: y0, weight: fx * (1 - fy) },
    { x: x0, y: y0 + 1, weight: (1 - fx) * fy },
    { x: x0 + 1, y: y0 + 1, weight: fx * fy },
  ].filter((tap) => tap.weight > 1e-12 && tap.x >= 0 && tap.x < width && tap.y >= 0 && tap.y < height);
  const powerNormalization = Math.sqrt(taps.reduce((sum, tap) => sum + tap.weight * tap.weight, 0)) || 1;
  for (const tap of taps) {
    const amplitudeWeight = tap.weight / powerNormalization;
    const index = tap.y * width + tap.x;
    const previous = field.get(index) ?? { re: 0, im: 0 };
    previous.re += re * amplitudeWeight;
    previous.im += im * amplitudeWeight;
    field.set(index, previous);
  }
}

const finite = (value: unknown, fallback = 0): number => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value: number, minimum: number, maximum: number): number => Math.max(minimum, Math.min(maximum, value));

/**
 * Builds the broadband Camera interferogram for a routed linear-OPD
 * reference arm. Measurement and reference rays are paired by source mode and
 * launch pupil before their traced OPL is compared. This preserves the
 * physical Target phase while preventing two unrelated sparse Monte-Carlo
 * hits from being treated as one coherent field sample.
 */
export function synthesizeDetectorLinearOpdCameraRaster(options: {
  spectralFields: CoherentDetectorFieldSample[];
  measurementRouteId: string;
  referenceRouteId: string;
  opdCalibrationMm?: number;
  detector: CoherentDetectorSpec;
  cameraXMin: number;
  cameraXMax: number;
  maximumWidth?: number;
  maximumHeight?: number;
  /** New broadband mode: phase-preserving pupil sum, pixel-area integration and QE-weighted electrons. */
  integratePixelResponse?: boolean;
}): DetectorLinearOpdCameraRaster | null {
  const detectorWidth = Math.max(1, Math.round(finite(options.detector.pixelCountX, 1)));
  const detectorHeight = Math.max(1, Math.round(finite(options.detector.pixelCountY, 1)));
  const cameraXMin = clamp(Math.floor(finite(options.cameraXMin)), 0, detectorWidth - 1);
  const cameraXMax = clamp(Math.ceil(finite(options.cameraXMax, detectorWidth - 1)), cameraXMin, detectorWidth - 1);
  const width = Math.max(1, Math.min(
    cameraXMax - cameraXMin + 1,
    Math.max(16, Math.round(finite(options.maximumWidth, 256))),
  ));
  const height = Math.max(1, Math.min(
    detectorHeight,
    Math.max(16, Math.round(finite(options.maximumHeight, 2048))),
  ));
  const pupilKey = (sample: CoherentDetectorFieldSample): string => [
    sample.sourceId ?? '',
    Math.round(finite(sample.lineIndex, -1)),
    finite(sample.pupilXmm).toFixed(9),
    finite(sample.pupilYmm).toFixed(9),
  ].join(':');
  const references = new Map<string, CoherentDetectorFieldSample[]>();
  for (const sample of options.spectralFields) {
    if (sample.routeId === options.referenceRouteId
      && Number.isFinite(sample.opticalPathLengthMm)
      && Math.abs(finite(sample.detectorDelaySlopeMmPerMm)) > 1e-15) {
      // A source can reuse its pupil and line index at several wavelengths.
      const key = pupilKey(sample);
      const list = references.get(key);
      if (list) list.push(sample);
      else references.set(key, [sample]);
    }
  }
  type Column = {
    count: number;
    dcPower: number;
    interferenceAmplitude: number;
    weightedOpdMm: number;
    weightedSlope: number;
    crossRe: number;
    crossIm: number;
  };
  type Mode = { wavelengthNm: number; columns: Map<number, Column> };
  const modes = new Map<string, Mode>();
  let pairedSampleCount = 0;
  const calibrationMm = finite(options.opdCalibrationMm);
  for (const measurement of options.spectralFields) {
    if (measurement.routeId !== options.measurementRouteId
      || !Number.isFinite(measurement.opticalPathLengthMm)) continue;
    const reference = references.get(pupilKey(measurement))?.find(candidate =>
      candidate.coherenceGroupId === measurement.coherenceGroupId &&
      Math.abs(candidate.frequencyHz - measurement.frequencyHz) <= Math.max(1e-3, measurement.frequencyHz * 1e-12));
    if (!reference) continue;
    const normalizedX = (measurement.pixelX - cameraXMin) / Math.max(1, cameraXMax - cameraXMin + 1);
    const x = clamp(Math.floor(normalizedX * width), 0, width - 1);
    const measurementPower = measurement.fieldRe ** 2 + measurement.fieldIm ** 2;
    const referencePower = reference.fieldRe ** 2 + reference.fieldIm ** 2;
    const interferenceAmplitude = Math.sqrt(Math.max(0, measurementPower * referencePower));
    if (!(interferenceAmplitude > 0)) continue;
    const modeKey = `${measurement.coherenceGroupId || 'source'}:${measurement.frequencyHz.toPrecision(15)}`;
    const mode = modes.get(modeKey) ?? { wavelengthNm: measurement.wavelengthNm, columns: new Map<number, Column>() };
    const column = mode.columns.get(x) ?? {
      count: 0,
      dcPower: 0,
      interferenceAmplitude: 0,
      weightedOpdMm: 0,
      weightedSlope: 0,
      crossRe: 0, crossIm: 0,
    };
    const opdMm = finite(measurement.opticalPathLengthMm)
      - finite(reference.opticalPathLengthMm)
      + calibrationMm;
    column.count += 1;
    column.dcPower += measurementPower + referencePower;
    column.interferenceAmplitude += interferenceAmplitude;
    column.weightedOpdMm += opdMm * interferenceAmplitude;
    column.weightedSlope += finite(reference.detectorDelaySlopeMmPerMm) * interferenceAmplitude;
    const crossPhase = TWO_PI * opdMm * 1e6 / measurement.wavelengthNm
      + finite(measurement.coatingPhaseRad) - finite(reference.coatingPhaseRad);
    column.crossRe += interferenceAmplitude * Math.cos(crossPhase);
    column.crossIm += interferenceAmplitude * Math.sin(crossPhase);
    mode.columns.set(x, column);
    modes.set(modeKey, mode);
    pairedSampleCount += 1;
  }
  if (!modes.size || pairedSampleCount === 0) return null;

  type ResolvedColumn = { dcPower: number; interferenceAmplitude: number; opdMm: number; slope: number; crossRe: number; crossIm: number };
  const resolve = (column: Column): ResolvedColumn => ({
    dcPower: column.dcPower / Math.max(1, column.count),
    interferenceAmplitude: column.interferenceAmplitude / Math.max(1, column.count),
    opdMm: column.weightedOpdMm / Math.max(1e-30, column.interferenceAmplitude),
    slope: column.weightedSlope / Math.max(1e-30, column.interferenceAmplitude),
    crossRe: column.crossRe / Math.max(1, column.count),
    crossIm: column.crossIm / Math.max(1, column.count),
  });
  const interpolateColumns = (columns: Map<number, Column>): Array<ResolvedColumn | null> => {
    const known = Array.from(columns.entries())
      .map(([x, column]) => ({ x, value: resolve(column) }))
      .sort((left, right) => left.x - right.x);
    if (!known.length) return new Array(width).fill(null);
    const result = new Array<ResolvedColumn | null>(width).fill(null);
    let rightIndex = 0;
    for (let x = 0; x < width; x += 1) {
      while (rightIndex < known.length && known[rightIndex].x < x) rightIndex += 1;
      const right = known[Math.min(known.length - 1, rightIndex)];
      const left = known[rightIndex <= 0 ? 0 : Math.min(known.length - 1, rightIndex - 1)];
      if (right.x === x) {
        result[x] = { ...right.value };
        continue;
      }
      if (left.x === right.x) {
        result[x] = { ...left.value };
        continue;
      }
      const fraction = clamp((x - left.x) / (right.x - left.x), 0, 1);
      result[x] = {
        dcPower: left.value.dcPower + (right.value.dcPower - left.value.dcPower) * fraction,
        interferenceAmplitude: left.value.interferenceAmplitude
          + (right.value.interferenceAmplitude - left.value.interferenceAmplitude) * fraction,
        opdMm: left.value.opdMm + (right.value.opdMm - left.value.opdMm) * fraction,
        slope: left.value.slope + (right.value.slope - left.value.slope) * fraction,
        crossRe: left.value.crossRe + (right.value.crossRe - left.value.crossRe) * fraction,
        crossIm: left.value.crossIm + (right.value.crossIm - left.value.crossIm) * fraction,
      };
    }
    return result;
  };

  const powerWPerPixel = new Float64Array(width * height);
  const electronsPerPixel = options.integratePixelResponse ? new Float64Array(width * height) : undefined;
  const detectorPitchMm = Math.max(1e-12, finite(options.detector.pixelPitchUm, 5) * 1e-3);
  const detectorYScale = detectorHeight / height;
  const integrate = getRustRayTracingWasmSync()?.accumulate_fringe_modes;
  // Bound scratch space to about 4 MiB. Each dispatch adds a block of
  // wavelengths to the same detector, with one conversion factor per mode.
  const capacity = Math.min(modes.size, Math.max(1, Math.floor(131072 / width)));
  const batch = integrate ? new Float64Array(capacity * width * 4) : null;
  const conversion = new Float64Array(capacity);
  let count = 0;
  const flush = () => {
    if (!integrate || !batch || !count) return;
    if (!integrate(batch.subarray(0, count * width * 4), powerWPerPixel,
      electronsPerPixel ?? new Float64Array(0), conversion.subarray(0, count))) {
      throw new Error('Invalid interference image buffers.');
    }
    count = 0;
    batch.fill(0);
  };
  for (const mode of modes.values()) {
    const electronsPerWatt = quantumEfficiency(options.detector, mode.wavelengthNm)
      * Math.max(0, finite(options.detector.exposureTimeS, 0.01)) * mode.wavelengthNm * 1e-9 / (PLANCK_J_S * LIGHT_M_S);
    const columns = interpolateColumns(mode.columns);
    for (let x = 0; x < width; x += 1) {
      const column = columns[x];
      if (!column) continue;
      const wavelengthMm = Math.max(1e-12, mode.wavelengthNm * 1e-6);
      const y0Mm = ((0.5 * detectorYScale) - detectorHeight / 2) * detectorPitchMm;
      const yStepMm = detectorYScale * detectorPitchMm;
      const resolvedPhase = options.integratePixelResponse ? Math.atan2(column.crossIm, column.crossRe) : TWO_PI * column.opdMm / wavelengthMm;
      let phase = resolvedPhase - TWO_PI * column.slope * y0Mm / wavelengthMm;
      const phaseStep = -TWO_PI * column.slope * yStepMm / wavelengthMm;
      const halfPixelPhase = Math.PI * column.slope * yStepMm / wavelengthMm;
      const pixelVisibility = options.integratePixelResponse && Math.abs(halfPixelPhase) > 1e-12 ? Math.sin(halfPixelPhase) / halfPixelPhase : 1;
      const crossAmplitude = options.integratePixelResponse ? Math.hypot(column.crossRe, column.crossIm) : column.interferenceAmplitude;
      if (batch) {
        const offset = (count * width + x) * 4;
        batch[offset] = column.dcPower;
        batch[offset + 1] = 2 * crossAmplitude * pixelVisibility;
        batch[offset + 2] = phase;
        batch[offset + 3] = phaseStep;
        continue;
      }
      const incrementRe = Math.cos(phaseStep);
      const incrementIm = Math.sin(phaseStep);
      let phaseRe = Math.cos(phase);
      let phaseIm = Math.sin(phase);
      for (let y = 0; y < height; y += 1) {
        const power = Math.max(
          0,
          column.dcPower + 2 * crossAmplitude * pixelVisibility * phaseRe,
        );
        powerWPerPixel[y * width + x] += power;
        if (electronsPerPixel) electronsPerPixel[y * width + x] += power * electronsPerWatt;
        const nextRe = phaseRe * incrementRe - phaseIm * incrementIm;
        phaseIm = phaseRe * incrementIm + phaseIm * incrementRe;
        phaseRe = nextRe;
        if ((y & 255) === 255) {
          phase += phaseStep * 256;
          phaseRe = Math.cos(phase);
          phaseIm = Math.sin(phase);
        }
      }
    }
    if (batch) {
      conversion[count++] = electronsPerWatt;
      if (count === capacity) flush();
    }
  }
  flush();
  const spectralEnvelope = options.integratePixelResponse ? transformLimitedHeightFwhmUm(Array.from(modes.values()).map(mode => ({
    wavelengthNm: mode.wavelengthNm,
    weight: Array.from(mode.columns.values()).reduce((sum, column) => sum + column.interferenceAmplitude / Math.max(1, column.count), 0)
      / Math.max(1, mode.columns.size) * quantumEfficiency(options.detector, mode.wavelengthNm) * mode.wavelengthNm,
  }))) : undefined;
  return { width, height, powerWPerPixel, electronsPerPixel, transformLimitedHeightFwhmUm: spectralEnvelope, pairedSampleCount, spectralModeCount: modes.size };
}

export interface DetectorDisplayRaster {
  width: number;
  height: number;
  values: Float64Array;
  maximum: number;
  downsampled: boolean;
}

/**
 * Builds a display-sized detector raster without losing isolated detector
 * hits. Browser image interpolation can erase one bright detector pixel when a
 * large sensor (for example 2048 x 2048) is fitted into a much smaller window,
 * so every display cell keeps the peak value of the source pixels it covers.
 * This only affects visualization; signal totals and detector metrics continue
 * to use the full-resolution arrays.
 */
export function buildDetectorDisplayRaster(
  source: ArrayLike<number>,
  sourceWidth: number,
  sourceHeight: number,
  maximumDisplayEdge = 512,
): DetectorDisplayRaster {
  const width = Math.max(1, Math.round(finite(sourceWidth, 1)));
  const height = Math.max(1, Math.round(finite(sourceHeight, 1)));
  const edge = Math.max(1, Math.round(finite(maximumDisplayEdge, 512)));
  const scale = Math.min(1, edge / Math.max(width, height));
  const displayWidth = Math.max(1, Math.round(width * scale));
  const displayHeight = Math.max(1, Math.round(height * scale));
  const values = new Float64Array(displayWidth * displayHeight);
  let maximum = 0;
  for (let index = 0; index < width * height; index += 1) {
    const value = Math.max(0, finite(source[index]));
    if (!(value > 0)) continue;
    const sourceX = index % width;
    const sourceY = Math.floor(index / width);
    const displayX = Math.min(displayWidth - 1, Math.floor(sourceX * displayWidth / width));
    const displayY = Math.min(displayHeight - 1, Math.floor(sourceY * displayHeight / height));
    const displayIndex = displayY * displayWidth + displayX;
    values[displayIndex] = Math.max(values[displayIndex], value);
    maximum = Math.max(maximum, value);
  }
  return {
    width: displayWidth,
    height: displayHeight,
    values,
    maximum,
    downsampled: displayWidth !== width || displayHeight !== height,
  };
}

export function quantumEfficiency(detector: CoherentDetectorSpec, wavelengthNm: number): number {
  const samples = Array.isArray(detector.quantumEfficiency)
    ? detector.quantumEfficiency.filter((sample) => Number.isFinite(sample?.wavelengthNm) && Number.isFinite(sample?.value)).sort((a, b) => a.wavelengthNm - b.wavelengthNm)
    : [];
  if (!samples.length) return clamp(finite((detector as any).quantumEfficiencyValue, finite(detector.responsivity, 1)), 0, 1);
  if (samples.length > 1 && detector.quantumEfficiencyOutside === 'zero') {
    const validated = validateSpectralTable(samples, point => [point.value]);
    if (validated.some(point => point.value < 0 || point.value > 1)) throw new Error('Camera QE must be between 0 and 1.');
    return interpolateSpectrum(validated, wavelengthNm, point => point.value);
  }
  if (wavelengthNm <= samples[0].wavelengthNm) return clamp(samples[0].value, 0, 1);
  if (wavelengthNm >= samples[samples.length - 1].wavelengthNm) return clamp(samples[samples.length - 1].value, 0, 1);
  for (let index = 1; index < samples.length; index += 1) {
    const right = samples[index];
    const left = samples[index - 1];
    if (wavelengthNm > right.wavelengthNm) continue;
    const t = (wavelengthNm - left.wavelengthNm) / Math.max(1e-30, right.wavelengthNm - left.wavelengthNm);
    return clamp(left.value + (right.value - left.value) * t, 0, 1);
  }
  return 1;
}

function sumPositive(grid: number[][]): number {
  let sum = 0;
  for (const row of grid) for (const value of row) if (Number.isFinite(value) && value > 0) sum += value;
  return sum;
}

/**
 * Deposits a square PSF sample into every detector pixel it geometrically
 * overlaps. This conserves energy while allowing PSF and detector pitches to
 * differ by arbitrary, non-integer ratios.
 */
function depositSample(
  target: Float64Array,
  width: number,
  height: number,
  detectorPitchUm: number,
  centerXUm: number,
  centerYUm: number,
  samplePitchUm: number,
  energyFraction: number,
): number {
  const sensorMinX = -width * detectorPitchUm / 2;
  const sensorMinY = -height * detectorPitchUm / 2;
  const left = centerXUm - samplePitchUm / 2;
  const right = centerXUm + samplePitchUm / 2;
  const top = centerYUm - samplePitchUm / 2;
  const bottom = centerYUm + samplePitchUm / 2;
  const startX = Math.max(0, Math.floor((left - sensorMinX) / detectorPitchUm));
  const endX = Math.min(width - 1, Math.floor((right - sensorMinX - 1e-12) / detectorPitchUm));
  const startY = Math.max(0, Math.floor((top - sensorMinY) / detectorPitchUm));
  const endY = Math.min(height - 1, Math.floor((bottom - sensorMinY - 1e-12) / detectorPitchUm));
  if (endX < startX || endY < startY) return 0;
  const sampleArea = samplePitchUm * samplePitchUm;
  let deposited = 0;
  for (let y = startY; y <= endY; y += 1) {
    const pixelTop = sensorMinY + y * detectorPitchUm;
    const overlapY = Math.max(0, Math.min(bottom, pixelTop + detectorPitchUm) - Math.max(top, pixelTop));
    if (!(overlapY > 0)) continue;
    for (let x = startX; x <= endX; x += 1) {
      const pixelLeft = sensorMinX + x * detectorPitchUm;
      const overlapX = Math.max(0, Math.min(right, pixelLeft + detectorPitchUm) - Math.max(left, pixelLeft));
      if (!(overlapX > 0)) continue;
      const portion = energyFraction * overlapX * overlapY / sampleArea;
      target[y * width + x] += portion;
      deposited += portion;
    }
  }
  return deposited;
}

export function calculateImagingDetectorSignal(options: {
  spectralPsf: SpectralPsfPlane[];
  detector: CoherentDetectorSpec;
  totalPowerW: number;
  opticalThroughput?: number;
}): ImagingDetectorSignal {
  const detector = options.detector;
  const width = Math.max(1, Math.round(finite(detector.pixelCountX, 1)));
  const height = Math.max(1, Math.round(finite(detector.pixelCountY, 1)));
  const pitchUm = Math.max(1e-9, finite(detector.pixelPitchUm, 1));
  const fillFactor = clamp(finite(detector.fillFactor, 1), 0, 1);
  const exposureTimeS = Math.max(0, finite(detector.exposureTimeS, 0));
  const throughput = clamp(finite(options.opticalThroughput, 1), 0, 1);
  const inputPowerW = Math.max(0, finite(options.totalPowerW, 0)) * throughput;
  const planes = options.spectralPsf.filter((plane) => Array.isArray(plane.psfData) && plane.psfData.length > 0 && finite(plane.weight) > 0);
  const weightSum = planes.reduce((sum, plane) => sum + finite(plane.weight), 0) || 1;
  const powerWPerPixel = new Float64Array(width * height);
  const electronsPerPixel = new Float64Array(width * height);
  let capturedFraction = 0;

  for (const plane of planes) {
    const planeSum = sumPositive(plane.psfData);
    if (!(planeSum > 0)) continue;
    const spectralWeight = finite(plane.weight) / weightSum;
    const sourcePitchUm = Math.max(1e-9, finite(plane.pixelSizeUm, 1));
    const sourceHeight = plane.psfData.length;
    const sourceWidth = Math.max(0, ...plane.psfData.map((row) => row.length));
    const sourceCenterX = (sourceWidth - 1) / 2;
    const sourceCenterY = (sourceHeight - 1) / 2;
    const fractions = new Float64Array(width * height);
    let planeCaptured = 0;
    for (let sy = 0; sy < sourceHeight; sy += 1) {
      const row = plane.psfData[sy] ?? [];
      for (let sx = 0; sx < row.length; sx += 1) {
        const value = finite(row[sx]);
        if (!(value > 0)) continue;
        const energyFraction = value / planeSum;
        planeCaptured += depositSample(
          fractions, width, height, pitchUm,
          (sx - sourceCenterX) * sourcePitchUm,
          (sy - sourceCenterY) * sourcePitchUm,
          sourcePitchUm, energyFraction,
        );
      }
    }
    const wavelengthM = Math.max(1e-12, finite(plane.wavelengthUm, 0.5875618) * 1e-6);
    const photonEnergyJ = PLANCK_J_S * LIGHT_M_S / wavelengthM;
    const qe = quantumEfficiency(detector, wavelengthM * 1e9);
    const planePowerW = inputPowerW * spectralWeight * fillFactor;
    for (let index = 0; index < fractions.length; index += 1) {
      const pixelPowerW = planePowerW * fractions[index];
      powerWPerPixel[index] += pixelPowerW;
      electronsPerPixel[index] += photonEnergyJ > 0 ? pixelPowerW * exposureTimeS / photonEnergyJ * qe : 0;
    }
    capturedFraction += spectralWeight * planeCaptured * fillFactor;
  }

  const bitDepth = Math.max(1, Math.min(30, Math.round(finite(detector.bitDepth, 16))));
  const maximumAdu = 2 ** bitDepth - 1;
  const fullWell = Math.max(1, finite(detector.saturationElectrons, Number.POSITIVE_INFINITY));
  const aduPerPixel = new Uint32Array(width * height);
  let integratedPowerW = 0;
  let maximumPowerWPerPixel = 0;
  let maximumElectronsPerPixel = 0;
  let saturatedPixelCount = 0;
  for (let index = 0; index < powerWPerPixel.length; index += 1) {
    const power = powerWPerPixel[index];
    const electrons = electronsPerPixel[index];
    integratedPowerW += power;
    maximumPowerWPerPixel = Math.max(maximumPowerWPerPixel, power);
    maximumElectronsPerPixel = Math.max(maximumElectronsPerPixel, electrons);
    if (electrons >= fullWell) saturatedPixelCount += 1;
    const normalized = Number.isFinite(fullWell) ? clamp(electrons / fullWell, 0, 1) : 0;
    aduPerPixel[index] = Math.round(normalized * maximumAdu);
  }
  return {
    kind: 'area', width, height, powerWPerPixel, electronsPerPixel, aduPerPixel,
    integratedPowerW, maximumPowerWPerPixel, maximumElectronsPerPixel,
    capturedFraction, saturatedPixelCount, bitDepth, exposureTimeS,
  };
}
export function calculateDetectorSignalFromPowerMap(options: {
  powerWPerPixel: ArrayLike<number>;
  width: number;
  height: number;
  detector: CoherentDetectorSpec;
  wavelengthNm: number;
  inputPowerW?: number;
}): ImagingDetectorSignal {
  const width = Math.max(1, Math.round(finite(options.width, 1)));
  const height = Math.max(1, Math.round(finite(options.height, 1)));
  const count = width * height;
  const powerWPerPixel = new Float64Array(count);
  const electronsPerPixel = new Float64Array(count);
  const exposureTimeS = Math.max(0, finite(options.detector.exposureTimeS, 0));
  const wavelengthM = Math.max(1e-12, finite(options.wavelengthNm, 587.5618) * 1e-9);
  const photonEnergyJ = PLANCK_J_S * LIGHT_M_S / wavelengthM;
  const qe = quantumEfficiency(options.detector, wavelengthM * 1e9);
  for (let index = 0; index < count; index += 1) {
    const power = Math.max(0, finite(options.powerWPerPixel[index]));
    powerWPerPixel[index] = power;
    electronsPerPixel[index] = photonEnergyJ > 0 ? power * exposureTimeS / photonEnergyJ * qe : 0;
  }
  const bitDepth = Math.max(1, Math.min(30, Math.round(finite(options.detector.bitDepth, 16))));
  const maximumAdu = 2 ** bitDepth - 1;
  const fullWell = Math.max(1, finite(options.detector.saturationElectrons, Number.POSITIVE_INFINITY));
  const aduPerPixel = new Uint32Array(count);
  let integratedPowerW = 0;
  let maximumPowerWPerPixel = 0;
  let maximumElectronsPerPixel = 0;
  let saturatedPixelCount = 0;
  for (let index = 0; index < count; index += 1) {
    const power = powerWPerPixel[index];
    const electrons = electronsPerPixel[index];
    integratedPowerW += power;
    maximumPowerWPerPixel = Math.max(maximumPowerWPerPixel, power);
    maximumElectronsPerPixel = Math.max(maximumElectronsPerPixel, electrons);
    if (electrons >= fullWell) saturatedPixelCount += 1;
    const normalized = Number.isFinite(fullWell) ? clamp(electrons / fullWell, 0, 1) : 0;
    aduPerPixel[index] = Math.round(normalized * maximumAdu);
  }
  const inputPowerW = Math.max(0, finite(options.inputPowerW, integratedPowerW));
  return {
    kind: 'area', width, height, powerWPerPixel, electronsPerPixel, aduPerPixel,
    integratedPowerW, maximumPowerWPerPixel, maximumElectronsPerPixel,
    capturedFraction: inputPowerW > 0 ? clamp(integratedPowerW / inputPowerW, 0, 1) : 0,
    saturatedPixelCount, bitDepth, exposureTimeS,
  };
}

/**
 * Converts discrete Monte-Carlo ray hits into a sampled irradiance estimate.
 * Each hit is spread by an adaptive, normalized Gaussian kernel, so detector
 * power is conserved while an undersampled pupil no longer appears as isolated
 * bright pixels. This is used only when no physical complex PSF is available.
 */
export function reconstructSampledDetectorIrradiance(options: {
  powerWPerPixel: ArrayLike<number>;
  width: number;
  height: number;
  sampleCount?: number;
  maximumSigmaPx?: number;
}): Float64Array {
  const width = Math.max(1, Math.round(finite(options.width, 1)));
  const height = Math.max(1, Math.round(finite(options.height, 1)));
  const count = width * height;
  const samples: Array<{ x: number; y: number; powerW: number }> = [];
  let totalPowerW = 0;
  for (let index = 0; index < count; index += 1) {
    const powerW = Math.max(0, finite(options.powerWPerPixel[index]));
    if (!(powerW > 0)) continue;
    samples.push({ x: index % width, y: Math.floor(index / width), powerW });
    totalPowerW += powerW;
  }
  const output = new Float64Array(count);
  if (!samples.length || !(totalPowerW > 0)) return output;
  const effectiveSamples = Math.max(samples.length, Math.round(finite(options.sampleCount, samples.length)));
  const meanSpacingPx = Math.sqrt(count / Math.max(1, effectiveSamples));
  const sigmaPx = clamp(meanSpacingPx * 0.32, 0.75, Math.max(0.75, finite(options.maximumSigmaPx, 6)));
  const radius = Math.max(1, Math.ceil(sigmaPx * 3));
  const weights = Array.from({ length: radius * 2 + 1 }, (_, index) => {
    const offset = index - radius;
    return Math.exp(-0.5 * offset * offset / (sigmaPx * sigmaPx));
  });
  for (const sample of samples) {
    const minimumX = Math.max(0, sample.x - radius);
    const maximumX = Math.min(width - 1, sample.x + radius);
    const minimumY = Math.max(0, sample.y - radius);
    const maximumY = Math.min(height - 1, sample.y + radius);
    let normalization = 0;
    for (let y = minimumY; y <= maximumY; y += 1) {
      const wy = weights[y - sample.y + radius];
      for (let x = minimumX; x <= maximumX; x += 1) {
        normalization += wy * weights[x - sample.x + radius];
      }
    }
    if (!(normalization > 0)) continue;
    const scale = sample.powerW / normalization;
    for (let y = minimumY; y <= maximumY; y += 1) {
      const wy = weights[y - sample.y + radius];
      for (let x = minimumX; x <= maximumX; x += 1) {
        output[y * width + x] += scale * wy * weights[x - sample.x + radius];
      }
    }
  }
  return output;
}

/**
 * Applies the exact sequential PSF to a physical-path detector irradiance map.
 * The sparse kernel is expressed in detector-pixel offsets, so PSF and sensor
 * pitches may differ. Energy is conserved except for light blurred outside the
 * finite detector area.
 */
export function convolveDetectorPowerWithPsf(options: {
  powerWPerPixel: ArrayLike<number>;
  width: number;
  height: number;
  detector: CoherentDetectorSpec;
  psfData: number[][];
  psfPixelSizeUm: number;
  wavelengthNm: number;
  /**
   * The Hybrid sequential bridge represents the source aperture with a regular
   * ray grid. Those rays are pupil samples, not separate object points. Collapse
   * them to their power centroid before applying the exact-lens PSF so the
   * source sampling grid cannot appear in the detector image.
   */
  collapseInputToCentroid?: boolean;
}): ImagingDetectorSignal {
  const width = Math.max(1, Math.round(finite(options.width, 1)));
  const height = Math.max(1, Math.round(finite(options.height, 1)));
  const detectorPitchUm = Math.max(1e-9, finite(options.detector.pixelPitchUm, 1));
  const psfPitchUm = Math.max(1e-9, finite(options.psfPixelSizeUm, detectorPitchUm));
  const rows = Array.isArray(options.psfData) ? options.psfData : [];
  const psfHeight = rows.length;
  const psfWidth = rows.reduce((maximum, row) => Math.max(maximum, Array.isArray(row) ? row.length : 0), 0);
  const centerX = (psfWidth - 1) / 2;
  const centerY = (psfHeight - 1) / 2;
  const offsetWeights = new Map<string, { dx: number; dy: number; weight: number }>();
  let maximumWeight = 0;
  for (const row of rows) for (const value of row) maximumWeight = Math.max(maximumWeight, Math.max(0, finite(value)));
  const threshold = maximumWeight * 1e-7;
  for (let y = 0; y < psfHeight; y += 1) {
    const row = rows[y] ?? [];
    for (let x = 0; x < row.length; x += 1) {
      const weight = Math.max(0, finite(row[x]));
      if (!(weight > threshold)) continue;
      const dx = Math.round((x - centerX) * psfPitchUm / detectorPitchUm);
      const dy = Math.round((y - centerY) * psfPitchUm / detectorPitchUm);
      const key = `${dx}:${dy}`;
      const existing = offsetWeights.get(key);
      if (existing) existing.weight += weight;
      else offsetWeights.set(key, { dx, dy, weight });
    }
  }
  let kernel = Array.from(offsetWeights.values()).sort((a, b) => b.weight - a.weight).slice(0, 4096);
  const kernelSum = kernel.reduce((sum, entry) => sum + entry.weight, 0);
  if (!(kernelSum > 0)) kernel = [{ dx: 0, dy: 0, weight: 1 }];
  else kernel = kernel.map((entry) => ({ ...entry, weight: entry.weight / kernelSum }));

  const output = new Float64Array(width * height);
  let inputPowerW = 0;
  let weightedX = 0;
  let weightedY = 0;
  const sourceSamples: Array<{ x: number; y: number; power: number }> = [];
  for (let index = 0; index < width * height; index += 1) {
    const power = Math.max(0, finite(options.powerWPerPixel[index]));
    if (!(power > 0)) continue;
    inputPowerW += power;
    const x = index % width;
    const y = Math.floor(index / width);
    if (options.collapseInputToCentroid) {
      weightedX += x * power;
      weightedY += y * power;
    } else {
      sourceSamples.push({ x, y, power });
    }
  }
  if (options.collapseInputToCentroid && inputPowerW > 0) {
    // Bilinear placement retains a half-pixel centroid without reintroducing
    // the original regular pupil grid.
    const centerX = clamp(weightedX / inputPowerW, 0, width - 1);
    const centerY = clamp(weightedY / inputPowerW, 0, height - 1);
    const x0 = Math.floor(centerX);
    const y0 = Math.floor(centerY);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const tx = centerX - x0;
    const ty = centerY - y0;
    const deposits = [
      { x: x0, y: y0, weight: (1 - tx) * (1 - ty) },
      { x: x1, y: y0, weight: tx * (1 - ty) },
      { x: x0, y: y1, weight: (1 - tx) * ty },
      { x: x1, y: y1, weight: tx * ty },
    ];
    for (const deposit of deposits) {
      if (deposit.weight > 0) sourceSamples.push({
        x: deposit.x,
        y: deposit.y,
        power: inputPowerW * deposit.weight,
      });
    }
  }
  for (const sample of sourceSamples) {
    for (const entry of kernel) {
      const x = sample.x + entry.dx;
      const y = sample.y + entry.dy;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      output[y * width + x] += sample.power * entry.weight;
    }
  }
  return calculateDetectorSignalFromPowerMap({
    powerWPerPixel: output, width, height, detector: options.detector,
    wavelengthNm: options.wavelengthNm, inputPowerW,
  });
}

type ComplexKernelTap = { dx: number; dy: number; re: number; im: number; power: number };

function buildComplexDetectorKernel(
  plane: CoherentPsfPlane,
  detectorPitchUm: number,
  maximumTaps = 1024,
): ComplexKernelTap[] {
  const hasComplexField = Array.isArray(plane.fieldReal) && plane.fieldReal.length > 0
    && Array.isArray(plane.fieldImag) && plane.fieldImag.length > 0;
  const real = hasComplexField
    ? plane.fieldReal!
    : (Array.isArray(plane.psfData) ? plane.psfData.map((row) => row.map((value) => Math.sqrt(Math.max(0, finite(value))))) : []);
  const imag = hasComplexField
    ? plane.fieldImag!
    : real.map((row) => row.map(() => 0));
  const height = Math.min(real.length, imag.length);
  const rowWidths = real.slice(0, height)
    .map((row, index) => Math.min(row?.length ?? 0, imag[index]?.length ?? 0));
  const width = rowWidths.length ? Math.min(...rowWidths) : 0;
  if (!(height > 0 && width > 0)) return [];
  const sourcePitchUm = Math.max(1e-9, finite(plane.pixelSizeUm, detectorPitchUm));
  const centerX = (width - 1) / 2;
  const centerY = (height - 1) / 2;
  let maximumPower = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const re = finite(real[y]?.[x]);
      const im = finite(imag[y]?.[x]);
      maximumPower = Math.max(maximumPower, re * re + im * im);
    }
  }
  if (!(maximumPower > 0)) return [];
  const threshold = maximumPower * 1e-9;
  const aggregated = new Map<string, ComplexKernelTap>();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const re = finite(real[y]?.[x]);
      const im = finite(imag[y]?.[x]);
      const power = re * re + im * im;
      if (!(power > threshold)) continue;
      const dx = Math.round((x - centerX) * sourcePitchUm / detectorPitchUm);
      const dy = Math.round((y - centerY) * sourcePitchUm / detectorPitchUm);
      const key = `${dx}:${dy}`;
      const previous = aggregated.get(key);
      if (previous) {
        previous.re += re;
        previous.im += im;
        previous.power = previous.re * previous.re + previous.im * previous.im;
      } else {
        aggregated.set(key, { dx, dy, re, im, power });
      }
    }
  }
  const taps = Array.from(aggregated.values())
    .map((tap) => ({ ...tap, power: tap.re * tap.re + tap.im * tap.im }))
    .filter((tap) => tap.power > 0)
    .sort((left, right) => right.power - left.power)
    .slice(0, Math.max(1, maximumTaps));
  const energy = taps.reduce((sum, tap) => sum + tap.power, 0);
  if (!(energy > 0)) return [];
  const normalization = Math.sqrt(energy);
  return taps.map((tap) => ({
    ...tap,
    re: tap.re / normalization,
    im: tap.im / normalization,
    power: tap.power / energy,
  }));
}

/**
 * Propagates physical-path complex detector fields through the exact-lens
 * coherent impulse response before square-law detection. Fields interfere only
 * when both their optical frequency and coherence group match.
 */
export function convolveDetectorFieldsWithCoherentPsf(options: {
  spectralFields: CoherentDetectorFieldSample[];
  width: number;
  height: number;
  detector: CoherentDetectorSpec;
  spectralPsf: CoherentPsfPlane[];
  collapseSpatialSamplesPerMode?: boolean;
  /** Routed samples already include propagation through all lenses to Camera. */
  inputPlane?: 'before-psf' | 'detector';
}): CoherentFieldDetectorSignal | null {
  const width = Math.max(1, Math.round(finite(options.width, 1)));
  const height = Math.max(1, Math.round(finite(options.height, 1)));
  const detectorPitchUm = Math.max(1e-9, finite(options.detector.pixelPitchUm, 1));
  const planes = options.spectralPsf.filter((plane) => (
    (Array.isArray(plane.fieldReal) && plane.fieldReal.length > 0
      && Array.isArray(plane.fieldImag) && plane.fieldImag.length > 0)
    || (Array.isArray(plane.psfData) && plane.psfData.length > 0)
  ));
  const samples = options.spectralFields.filter((sample) => (
    Number.isFinite(sample.pixelX) && Number.isFinite(sample.pixelY)
    && Number.isFinite(sample.frequencyHz) && sample.frequencyHz > 0
    && Number.isFinite(sample.wavelengthNm) && sample.wavelengthNm > 0
    && Number.isFinite(sample.fieldRe) && Number.isFinite(sample.fieldIm)
  ));
  const detectorPlane = options.inputPlane === 'detector';
  if ((!planes.length && !detectorPlane) || !samples.length) return null;

  // A complex PSF cell cannot resolve structure finer than its own physical
  // pitch. When the Detector pixels are much smaller, reconstruct on the PSF
  // sampling grid and distribute each reconstructed cell over the physical
  // pixels it covers. Treating every PSF cell as a single tiny Detector pixel
  // creates the artificial dotted lattice seen with oversampled sensors.
  const finestPsfPitchUm = planes.reduce((minimum, plane) => {
    const pitch = finite(plane.pixelSizeUm);
    return pitch > 0 ? Math.min(minimum, pitch) : minimum;
  }, Number.POSITIVE_INFINITY);
  const calculationScale = !detectorPlane && Number.isFinite(finestPsfPitchUm)
    ? Math.min(1, detectorPitchUm / finestPsfPitchUm)
    : 1;
  const calculationWidth = Math.max(1, Math.round(width * calculationScale));
  const calculationHeight = Math.max(1, Math.round(height * calculationScale));
  const calculationPitchUm = detectorPitchUm / calculationScale;
  const toCalculationX = (pixelX: number): number => (pixelX + 0.5) * calculationWidth / width - 0.5;
  const toCalculationY = (pixelY: number): number => (pixelY + 0.5) * calculationHeight / height - 0.5;

  const kernelCache = new Map<number, ComplexKernelTap[]>();
  const nearestPlaneIndex = (wavelengthNm: number): number => {
    let best = 0;
    let distance = Number.POSITIVE_INFINITY;
    planes.forEach((plane, index) => {
      const candidate = Math.abs(finite(plane.wavelengthUm) * 1000 - wavelengthNm);
      if (candidate < distance) { best = index; distance = candidate; }
    });
    return best;
  };
  const kernelFor = (index: number): ComplexKernelTap[] => {
    // These fields already carry the physical lens OPL at the Camera plane.
    // An unrelated standalone point-source PSF must not be applied a second time.
    if (detectorPlane) return [{ dx: 0, dy: 0, re: 1, im: 0, power: 1 }];
    const cached = kernelCache.get(index);
    if (cached) return cached;
    const maximumTaps = calculationScale < 1
      ? Math.min(4096, calculationWidth * calculationHeight)
      : Math.min(2048, calculationWidth * calculationHeight);
    const kernel = buildComplexDetectorKernel(
      planes[index],
      calculationPitchUm,
      maximumTaps,
    );
    kernelCache.set(index, kernel);
    return kernel;
  };

  type EncodedRouteField = {
    detectorDelaySlopeMmPerMm: number;
    field: Map<number, { re: number; im: number }>;
  };
  type Mode = {
    wavelengthNm: number;
    field: Map<number, { re: number; im: number }>;
    encodedRouteFields: EncodedRouteField[];
  };
  const modes = new Map<string, Mode>();
  const routeIdsByMode = new Map<string, Set<string>>();
  for (const sample of samples) {
    const modeKey = `${sample.coherenceGroupId || 'source'}:${sample.frequencyHz.toPrecision(15)}`;
    const routeIds = routeIdsByMode.get(modeKey) ?? new Set<string>();
    routeIds.add(sample.routeId || 'unrouted');
    routeIdsByMode.set(modeKey, routeIds);
  }
  let inputFieldPowerW = 0;
  let unresolvedRayFields = 0;
  if (options.collapseSpatialSamplesPerMode) {
    type ModeInput = {
      modeKey: string;
      routeId: string;
      wavelengthNm: number;
      totalPower: number;
      weightedX: number;
      weightedY: number;
      sumRe: number;
      sumIm: number;
      strongestRe: number;
      strongestIm: number;
      strongestPower: number;
      detectorDelaySlopeMmPerMm: number;
    };
    const grouped = new Map<string, ModeInput>();
    for (const sample of samples) {
      if (sample.pixelX < 0 || sample.pixelX >= width || sample.pixelY < 0 || sample.pixelY >= height) continue;
      const sourceX = toCalculationX(sample.pixelX);
      const sourceY = toCalculationY(sample.pixelY);
      const power = sample.fieldRe * sample.fieldRe + sample.fieldIm * sample.fieldIm;
      inputFieldPowerW += power;
      const modeKey = `${sample.coherenceGroupId || 'source'}:${sample.frequencyHz.toPrecision(15)}`;
      const routeId = sample.routeId || 'unrouted';
      const groupKey = `${modeKey}:${routeId}`;
      const mode = grouped.get(groupKey) ?? {
        modeKey,
        routeId,
        wavelengthNm: sample.wavelengthNm,
        totalPower: 0, weightedX: 0, weightedY: 0,
        sumRe: 0, sumIm: 0,
        strongestRe: 1, strongestIm: 0, strongestPower: -1,
        detectorDelaySlopeMmPerMm: finite(sample.detectorDelaySlopeMmPerMm),
      };
      mode.totalPower += power;
      mode.weightedX += sourceX * power;
      mode.weightedY += sourceY * power;
      mode.sumRe += sample.fieldRe;
      mode.sumIm += sample.fieldIm;
      if (power > mode.strongestPower) {
        mode.strongestRe = sample.fieldRe;
        mode.strongestIm = sample.fieldIm;
        mode.strongestPower = power;
      }
      grouped.set(groupKey, mode);
    }
    for (const input of grouped.values()) {
      const kernel = kernelFor(nearestPlaneIndex(input.wavelengthNm));
      if (!kernel.length || !(input.totalPower > 0)) continue;
      const sourceX = clamp(input.weightedX / input.totalPower, 0, calculationWidth - 1);
      const sourceY = clamp(input.weightedY / input.totalPower, 0, calculationHeight - 1);
      // Detector-hit rays sample one routed pupil. They are therefore collapsed
      // into one complex image before the exact-lens PSF is applied. Routes stay
      // separate here so their PSFs can still interfere on the common Detector.
      let phaseRe = input.sumRe;
      let phaseIm = input.sumIm;
      let phaseLength = Math.hypot(phaseRe, phaseIm);
      if (!(phaseLength > 1e-15)) {
        phaseRe = input.strongestRe;
        phaseIm = input.strongestIm;
        phaseLength = Math.hypot(phaseRe, phaseIm);
      }
      if (!(phaseLength > 0)) continue;
      const sourceAmplitude = Math.sqrt(input.totalPower);
      const sourceRe = sourceAmplitude * phaseRe / phaseLength;
      const sourceIm = sourceAmplitude * phaseIm / phaseLength;
      const mode = modes.get(input.modeKey) ?? { wavelengthNm: input.wavelengthNm, field: new Map(), encodedRouteFields: [] };
      modes.set(input.modeKey, mode);
      const routeField = new Map<number, { re: number; im: number }>();
      for (const tap of kernel) {
        accumulateFractionalComplex(
          routeField,
          calculationWidth,
          calculationHeight,
          sourceX + tap.dx,
          sourceY + tap.dy,
          sourceRe * tap.re - sourceIm * tap.im,
          sourceRe * tap.im + sourceIm * tap.re,
        );
      }
      const reconstructedPower = Array.from(routeField.values()).reduce(
        (sum, field) => sum + field.re * field.re + field.im * field.im,
        0,
      );
      const routeScale = reconstructedPower > 0 ? Math.sqrt(input.totalPower / reconstructedPower) : 0;
      if (Math.abs(input.detectorDelaySlopeMmPerMm) > 1e-15) {
        const scaled = new Map<number, { re: number; im: number }>();
        for (const [index, field] of routeField) {
          scaled.set(index, { re: field.re * routeScale, im: field.im * routeScale });
        }
        mode.encodedRouteFields.push({
          detectorDelaySlopeMmPerMm: input.detectorDelaySlopeMmPerMm,
          field: scaled,
        });
        continue;
      }
      for (const [index, field] of routeField) {
        const previous = mode.field.get(index) ?? { re: 0, im: 0 };
        previous.re += field.re * routeScale;
        previous.im += field.im * routeScale;
        mode.field.set(index, previous);
      }
    }
  } else {
    type RoutedModeSamples = {
      modeKey: string;
      wavelengthNm: number;
      totalPower: number;
      samples: CoherentDetectorFieldSample[];
      detectorDelaySlopeMmPerMm: number;
    };
    const grouped = new Map<string, RoutedModeSamples>();
    for (const sample of samples) {
      if (sample.pixelX < 0 || sample.pixelX >= width || sample.pixelY < 0 || sample.pixelY >= height) continue;
      const power = sample.fieldRe * sample.fieldRe + sample.fieldIm * sample.fieldIm;
      inputFieldPowerW += power;
      const modeKey = `${sample.coherenceGroupId || 'source'}:${sample.frequencyHz.toPrecision(15)}`;
      const routeId = sample.routeId || 'unrouted';
      const groupKey = `${modeKey}:${routeId}`;
      const group = grouped.get(groupKey) ?? {
        modeKey,
        wavelengthNm: sample.wavelengthNm,
        totalPower: 0,
        samples: [],
        detectorDelaySlopeMmPerMm: finite(sample.detectorDelaySlopeMmPerMm),
      };
      group.totalPower += power;
      group.samples.push(sample);
      grouped.set(groupKey, group);
    }
    for (const group of grouped.values()) {
      const kernel = kernelFor(nearestPlaneIndex(group.wavelengthNm));
      if (!kernel.length || !(group.totalPower > 0)) continue;
      const routeField = new Map<number, { re: number; im: number }>();
      // Never stride through the golden-angle pupil: selecting 256 of 4096
      // rays creates deterministic spiral arms. Reconstruct the sampled field
      // before PSF convolution and keep every ray in the unresolved fallback.
      const continuous = reconstructCoherentRayField(group.samples, calculationWidth, calculationHeight, width, height);
      const sampledField = continuous ?? new Map<number, { re: number; im: number }>();
      if (!continuous) {
        if (group.samples.length >= 32) unresolvedRayFields++;
        for (const sample of group.samples) accumulateFractionalComplex(sampledField, calculationWidth, calculationHeight,
          toCalculationX(sample.pixelX), toCalculationY(sample.pixelY), sample.fieldRe, sample.fieldIm);
      }
      for (const [sourceIndex, sample] of sampledField) {
        const sourceX = sourceIndex % calculationWidth;
        const sourceY = Math.floor(sourceIndex / calculationWidth);
        for (const tap of kernel) {
          const x = sourceX + tap.dx, y = sourceY + tap.dy;
          if (x < 0 || x >= calculationWidth || y < 0 || y >= calculationHeight) continue;
          const index = y * calculationWidth + x;
          const value = routeField.get(index) ?? { re: 0, im: 0 };
          value.re += sample.re * tap.re - sample.im * tap.im;
          value.im += sample.re * tap.im + sample.im * tap.re;
          routeField.set(index, value);
        }
      }
      const reconstructedPower = Array.from(routeField.values()).reduce(
        (sum, field) => sum + field.re * field.re + field.im * field.im,
        0,
      );
      const mode = modes.get(group.modeKey) ?? { wavelengthNm: group.wavelengthNm, field: new Map(), encodedRouteFields: [] };
      modes.set(group.modeKey, mode);
      // Exact destructive interference is a valid zero-signal result. Keep
      // the mode even when its reconstructed field cancels completely so the
      // caller receives a calculated dark Detector image instead of null.
      if (!(reconstructedPower > 0)) continue;
      const routeScale = Math.sqrt(group.totalPower / reconstructedPower);
      if (Math.abs(group.detectorDelaySlopeMmPerMm) > 1e-15) {
        const scaled = new Map<number, { re: number; im: number }>();
        for (const [index, field] of routeField) {
          scaled.set(index, { re: field.re * routeScale, im: field.im * routeScale });
        }
        mode.encodedRouteFields.push({
          detectorDelaySlopeMmPerMm: group.detectorDelaySlopeMmPerMm,
          field: scaled,
        });
        continue;
      }
      for (const [index, field] of routeField) {
        const previous = mode.field.get(index) ?? { re: 0, im: 0 };
        previous.re += field.re * routeScale;
        previous.im += field.im * routeScale;
        mode.field.set(index, previous);
      }
    }
  }
  if (!modes.size) return null;

  const exposureTimeS = Math.max(0, finite(options.detector.exposureTimeS, 0));
  const hasDetectorDelayEncoding = Array.from(modes.values())
    .some((mode) => mode.encodedRouteFields.length > 0);
  let powerWPerPixel: Float64Array;
  let electronsPerPixel: Float64Array;
  if (hasDetectorDelayEncoding) {
    powerWPerPixel = new Float64Array(width * height);
    electronsPerPixel = new Float64Array(width * height);
    for (const mode of modes.values()) {
      const wavelengthM = mode.wavelengthNm * 1e-9;
      const photonEnergyJ = PLANCK_J_S * LIGHT_M_S / Math.max(1e-30, wavelengthM);
      const qe = quantumEfficiency(options.detector, mode.wavelengthNm);
      const activeIndices = new Set<number>(mode.field.keys());
      for (const encoded of mode.encodedRouteFields) {
        for (const index of encoded.field.keys()) activeIndices.add(index);
      }
      for (const calculationIndex of activeIndices) {
        const calculationX = calculationIndex % calculationWidth;
        const calculationY = Math.floor(calculationIndex / calculationWidth);
        const detectorX0 = Math.ceil(calculationX * width / calculationWidth);
        const detectorX1 = Math.min(width, Math.ceil((calculationX + 1) * width / calculationWidth));
        const detectorY0 = Math.ceil(calculationY * height / calculationHeight);
        const detectorY1 = Math.min(height, Math.ceil((calculationY + 1) * height / calculationHeight));
        const coveredPixelCount = Math.max(1, (detectorX1 - detectorX0) * (detectorY1 - detectorY0));
        const baseField = mode.field.get(calculationIndex) ?? { re: 0, im: 0 };
        for (let detectorY = detectorY0; detectorY < detectorY1; detectorY += 1) {
          const detectorYmm = (detectorY - height / 2 + 0.5) * detectorPitchUm * 1e-3;
          let re = baseField.re;
          let im = baseField.im;
          for (const encoded of mode.encodedRouteFields) {
            const field = encoded.field.get(calculationIndex);
            if (!field) continue;
            const phase = TWO_PI
              * encoded.detectorDelaySlopeMmPerMm
              * detectorYmm * 1e6
              / mode.wavelengthNm;
            const cosine = Math.cos(phase);
            const sine = Math.sin(phase);
            re += field.re * cosine - field.im * sine;
            im += field.re * sine + field.im * cosine;
          }
          const power = (re * re + im * im) / coveredPixelCount;
          const electrons = power * exposureTimeS / photonEnergyJ * qe;
          for (let detectorX = detectorX0; detectorX < detectorX1; detectorX += 1) {
            const detectorIndex = detectorY * width + detectorX;
            powerWPerPixel[detectorIndex] += power;
            electronsPerPixel[detectorIndex] += electrons;
          }
        }
      }
    }
  } else {
    const calculationPowerWPerPixel = new Float64Array(calculationWidth * calculationHeight);
    const calculationElectronsPerPixel = new Float64Array(calculationWidth * calculationHeight);
    for (const mode of modes.values()) {
      const wavelengthM = mode.wavelengthNm * 1e-9;
      const photonEnergyJ = PLANCK_J_S * LIGHT_M_S / Math.max(1e-30, wavelengthM);
      const qe = quantumEfficiency(options.detector, mode.wavelengthNm);
      for (const [index, field] of mode.field) {
        const power = field.re * field.re + field.im * field.im;
        calculationPowerWPerPixel[index] += power;
        calculationElectronsPerPixel[index] += power * exposureTimeS / photonEnergyJ * qe;
      }
    }
    powerWPerPixel = calculationPowerWPerPixel;
    electronsPerPixel = calculationElectronsPerPixel;
    if (calculationWidth !== width || calculationHeight !== height) {
      powerWPerPixel = new Float64Array(width * height);
      electronsPerPixel = new Float64Array(width * height);
      const xBinCounts = new Uint32Array(calculationWidth);
      const yBinCounts = new Uint32Array(calculationHeight);
      for (let x = 0; x < width; x += 1) xBinCounts[Math.min(calculationWidth - 1, Math.floor(x * calculationWidth / width))] += 1;
      for (let y = 0; y < height; y += 1) yBinCounts[Math.min(calculationHeight - 1, Math.floor(y * calculationHeight / height))] += 1;
      for (let y = 0; y < height; y += 1) {
        const calculationY = Math.min(calculationHeight - 1, Math.floor(y * calculationHeight / height));
        for (let x = 0; x < width; x += 1) {
          const calculationX = Math.min(calculationWidth - 1, Math.floor(x * calculationWidth / width));
          const calculationIndex = calculationY * calculationWidth + calculationX;
          const detectorIndex = y * width + x;
          const coveredPixelCount = Math.max(1, xBinCounts[calculationX] * yBinCounts[calculationY]);
          powerWPerPixel[detectorIndex] = calculationPowerWPerPixel[calculationIndex] / coveredPixelCount;
          electronsPerPixel[detectorIndex] = calculationElectronsPerPixel[calculationIndex] / coveredPixelCount;
        }
      }
    }
  }

  const bitDepth = Math.max(1, Math.min(30, Math.round(finite(options.detector.bitDepth, 16))));
  const maximumAdu = 2 ** bitDepth - 1;
  const fullWell = Math.max(1, finite(options.detector.saturationElectrons, Number.POSITIVE_INFINITY));
  const aduPerPixel = new Uint32Array(width * height);
  let integratedPowerW = 0;
  let maximumPowerWPerPixel = 0;
  let maximumElectronsPerPixel = 0;
  let saturatedPixelCount = 0;
  for (let index = 0; index < powerWPerPixel.length; index += 1) {
    const power = powerWPerPixel[index];
    const electrons = electronsPerPixel[index];
    integratedPowerW += power;
    maximumPowerWPerPixel = Math.max(maximumPowerWPerPixel, power);
    maximumElectronsPerPixel = Math.max(maximumElectronsPerPixel, electrons);
    if (electrons >= fullWell) saturatedPixelCount += 1;
    aduPerPixel[index] = Math.round(clamp(electrons / fullWell, 0, 1) * maximumAdu);
  }
  return {
    signal: {
      kind: 'area', width, height, powerWPerPixel, electronsPerPixel, aduPerPixel,
      integratedPowerW, maximumPowerWPerPixel, maximumElectronsPerPixel,
      capturedFraction: inputFieldPowerW > 0 ? clamp(integratedPowerW / inputFieldPowerW, 0, 1) : 0,
      saturatedPixelCount, bitDepth, exposureTimeS,
    },
    spectralModeCount: modes.size,
    interferingModeCount: Array.from(routeIdsByMode.values()).reduce((count, routeIds) => count + Number(routeIds.size > 1), 0),
    inputFieldPowerW,
    complexKernelCount: kernelCache.size,
    warning: [
      unresolvedRayFields > 0
        ? 'Some routed fields could not be reconstructed as a resolved smooth wavefront; all measured ray samples were retained without continuous interpolation.'
        : '',
      !detectorPlane && planes.length < new Set(samples.map((sample) => sample.wavelengthNm.toPrecision(12))).size
        ? `Exact-lens fields were sampled at ${planes.length} wavelength${planes.length === 1 ? '' : 's'} and matched to the nearest physical spectral line.`
        : '',
      !detectorPlane && planes.some((plane) => !(Array.isArray(plane.fieldReal) && plane.fieldReal.length > 0 && Array.isArray(plane.fieldImag) && plane.fieldImag.length > 0))
        ? 'Some exact-lens results supplied intensity only; their coherent kernel uses the measured PSF amplitude with zero residual phase.'
        : '',
      calculationScale < 1
        ? `Detector pixels oversample the exact-lens field; the complex signal was reconstructed at ${calculationPitchUm.toFixed(4)} µm and area-integrated onto the ${detectorPitchUm.toFixed(4)} µm pixels.`
        : '',
    ].filter(Boolean).join(' '),
  };
}
