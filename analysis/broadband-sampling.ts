import { sourceSpectrum } from './broadband-spectrum.ts';
import type { CoherentSourceSpec, CoherentDetectorSpec } from './coherent-assembly.ts';

/** Necessary sampling conditions, not a certificate of reconstruction accuracy. Height span is centred on zero. */
export function broadbandSamplingReport(source: CoherentSourceSpec, detector: CoherentDetectorSpec, delaySlope: number) {
  const samples = sourceSpectrum(source);
  const waveNumbers = samples.filter(sample => sample.powerFraction > 0).map(sample => 1e6 / sample.wavelengthNm).sort((a, b) => a - b);
  const span = Math.max(0, detector.measurementHeightRangeMm ?? 1);
  const resolutionUm = Math.max(0, detector.targetHeightResolutionUm ?? 6);
  const bandwidth = waveNumbers.length > 1 ? waveNumbers[waveNumbers.length - 1] - waveNumbers[0] : 0;
  const maximumStep = waveNumbers.slice(1).reduce((max, k, i) => Math.max(max, k - waveNumbers[i]), 0);
  // exp(i 2 pi k OPD), |OPD|max = height span for a reflected, centred interval.
  const unaliasedHeightSpanMm = maximumStep > 0 ? 1 / (2 * maximumStep) : 0;
  const minimumUniformKSamples = bandwidth > 0 ? Math.ceil(2 * bandwidth * span) + 1 : null;
  const heightPitchUm = Math.abs(delaySlope) * detector.pixelPitchUm / 2;
  const encodedHeightSpanMm = heightPitchUm * detector.pixelCountY / 1000;
  const shortestNm = samples.filter(sample => sample.powerFraction > 0).reduce((min, p) => Math.min(min, p.wavelengthNm), Infinity);
  const carrierCyclesPerPixel = Math.abs(delaySlope) * detector.pixelPitchUm * 1000 / shortestNm;
  return { samples: samples.length, unaliasedHeightSpanMm, minimumUniformKSamples, heightPitchUm, encodedHeightSpanMm, carrierCyclesPerPixel,
    spectralPass: span <= unaliasedHeightSpanMm,
    rangePass: heightPitchUm > 0 && encodedHeightSpanMm >= span,
    resolutionSamplingPass: heightPitchUm > 0 && 2 * heightPitchUm <= resolutionUm,
    carrierPass: carrierCyclesPerPixel <= 0.5 };
}

export interface BroadbandRunFingerprint {
  key: string;
  samples: number[];
  /** Three actual Camera columns (electron signal), not a theoretical curve. */
  waveform: number[];
  xMm: number[];
  heightUm: number[];
}
export function compareBroadbandRuns(previous: BroadbandRunFingerprint, current: BroadbandRunFingerprint) {
  if (previous.key !== current.key || previous.samples.length !== current.samples.length
    || previous.samples.every((n, i) => n === current.samples[i]) || previous.waveform.length !== current.waveform.length) return null;
  const norm = Math.sqrt(current.waveform.reduce((sum, value) => sum + value * value, 0));
  const waveformRelativeRms = norm > 0 ? Math.sqrt(current.waveform.reduce((sum, value, i) => sum + (value - previous.waveform[i]) ** 2, 0)) / norm : null;
  const errors: number[] = [];
  // Compare only the overlapping physical X range. Never use Target truth to fit or rescale height.
  const before = previous.xMm.map((x, i) => ({ x, h: previous.heightUm[i] })).filter(p => Number.isFinite(p.h)).sort((a, b) => a.x - b.x);
  if (before.length >= 2) current.xMm.forEach((x, i) => {
    if (!Number.isFinite(current.heightUm[i]) || x < before[0].x || x > before[before.length - 1].x) return;
    const right = before.findIndex(p => p.x >= x);
    const b = before[Math.max(1, right)]; const a = before[Math.max(1, right) - 1];
    const h = a.h + (b.h - a.h) * (x - a.x) / Math.max(1e-20, b.x - a.x);
    errors.push(current.heightUm[i] - h);
  });
  return { previousSamples: previous.samples, currentSamples: current.samples, waveformRelativeRms,
    heightRmsUm: errors.length ? Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length) : null,
    heightMaxUm: errors.length ? Math.max(...errors.map(Math.abs)) : null, comparedHeightPoints: errors.length };
}
