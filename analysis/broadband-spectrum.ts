import type { CoherentSourceSpec } from './coherent-assembly.ts';

export type SpectralIntegration = 'legacy' | 'wavelength' | 'wavenumber';
export interface SpectralSample { wavelengthNm: number; frequencyHz: number; powerFraction: number; lineIndex: number }
export interface SpectralTransferPoint { wavelengthNm: number; efficiency: number; phaseDeg: number }
export interface SpectralTransfer {
  points: SpectralTransferPoint[];
  /** If supplied for a grating, a saved path with a different order must not reuse this table. */
  diffractionOrder?: number;
  /** A table is valid only within its supplied wavelength interval. */
  provenance?: string;
}

/** Strict input validation: never silently replace a bad measurement table. */
export function validateSpectralTable<T extends { wavelengthNm: number }>(points: T[], values: (point: T) => number[]): T[] {
  if (!Array.isArray(points) || points.length < 2) throw new Error('A spectral table needs at least two wavelength rows.');
  const sorted = points.map(point => ({ ...point })).sort((a, b) => a.wavelengthNm - b.wavelengthNm);
  sorted.forEach((point, index) => {
    if (!Number.isFinite(point.wavelengthNm) || point.wavelengthNm <= 0
      || values(point).some(value => !Number.isFinite(value))
      || (index > 0 && sorted[index - 1].wavelengthNm === point.wavelengthNm)) {
      throw new Error('Spectral wavelengths must be positive and unique; all values must be finite.');
    }
  });
  return sorted;
}

export function interpolateSpectrum<T extends { wavelengthNm: number }>(points: T[], wavelengthNm: number, value: (point: T) => number, outside = 0): number {
  if (!points.length || wavelengthNm < points[0].wavelengthNm || wavelengthNm > points[points.length - 1].wavelengthNm) return outside;
  for (let i = 1; i < points.length; i++) {
    if (wavelengthNm > points[i].wavelengthNm) continue;
    const a = points[i - 1]; const b = points[i];
    const t = (wavelengthNm - a.wavelengthNm) / (b.wavelengthNm - a.wavelengthNm);
    return value(a) * (1 - t) + value(b) * t;
  }
  return value(points[0]);
}

export function validateSpectralTransfer(table: SpectralTransfer): SpectralTransferPoint[] {
  if (table.diffractionOrder !== undefined && !Number.isInteger(table.diffractionOrder)) throw new Error('Diffraction order must be an integer.');
  const points = validateSpectralTable(table.points, p => [p.efficiency, p.phaseDeg]);
  if (points.some(p => p.efficiency < 0 || p.efficiency > 1)) throw new Error('Power efficiency must be between 0 and 1 (not amplitude or percent).');
  return points;
}

/** The phase column must be unwrapped by the supplier; do not guess phase from efficiency. */
export function spectralTransferAt(table: SpectralTransfer, wavelengthNm: number): { power: number; phaseRad: number } {
  return {
    power: interpolateSpectrum(table.points, wavelengthNm, p => p.efficiency),
    phaseRad: interpolateSpectrum(table.points, wavelengthNm, p => p.phaseDeg) * Math.PI / 180,
  };
}

export function sourceSpectrum(source: CoherentSourceSpec, requestedSamples?: number): SpectralSample[] {
  const legacy = !source.spectralIntegration || source.spectralIntegration === 'legacy';
  const requested = requestedSamples ?? (source.kind === 'frequency-comb' ? source.lineCount : undefined) ?? source.spectralSamples ?? 1;
  if (!Number.isFinite(requested) || requested < 1) throw new Error('Spectral samples must be a positive number.');
  if (!legacy && requested > 4097) throw new Error('Broadband quadrature supports at most 4097 samples per run.');
  const count = Math.max(1, Math.min(legacy ? 129 : 4097, Math.round(requested)));
  const c = 299_792_458;
  if (source.kind === 'frequency-comb') {
    const repetition = Math.max(1, source.repetitionRateHz ?? 100e6);
    const ceo = source.ceoFrequencyHz ?? 0;
    const mode = Math.round((c / (source.centerWavelengthNm * 1e-9) - ceo) / repetition);
    return Array.from({ length: count }, (_, lineIndex) => {
      const frequencyHz = ceo + (mode + lineIndex - Math.floor(count / 2)) * repetition;
      return { wavelengthNm: c / frequencyHz * 1e9, frequencyHz, powerFraction: 1 / count, lineIndex };
    });
  }
  const min = source.minWavelengthNm ?? source.centerWavelengthNm;
  const max = source.maxWavelengthNm ?? source.centerWavelengthNm;
  if (!(Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min)) throw new Error('Source wavelength limits must satisfy 0 < minimum ≤ maximum.');
  if (!(Number.isFinite(source.centerWavelengthNm) && source.centerWavelengthNm > 0)) throw new Error('Reference wavelength must be positive.');
  if ((!source.spectralShape || source.spectralShape === 'gaussian') && !(Number.isFinite(source.bandwidthFwhmNm) && source.bandwidthFwhmNm > 0)) throw new Error('Gaussian FWHM must be positive.');
  let table: NonNullable<CoherentSourceSpec['spectrumCsv']> = [];
  if (source.spectralShape === 'csv') {
    table = validateSpectralTable(source.spectrumCsv ?? [], p => [p.powerWPerNm]);
    if (table.some(p => p.powerWPerNm < 0)) throw new Error('Spectral density cannot be negative.');
    if (table[0].wavelengthNm > min || table[table.length - 1].wavelengthNm < max) throw new Error('The source spectrum table must cover the complete selected source band.');
  }
  const reciprocal = source.spectralIntegration === 'wavenumber';
  const raw = Array.from({ length: count }, (_, lineIndex) => {
    const t = count === 1 ? 0.5 : lineIndex / (count - 1);
    const wavelengthNm = t === 0 ? min : t === 1 ? max : reciprocal ? 1 / ((1 - t) / min + t / max) : min + (max - min) * t;
    const density = source.spectralShape === 'flat' ? 1 : source.spectralShape === 'csv'
      ? interpolateSpectrum(table, wavelengthNm, p => p.powerWPerNm)
      : Math.exp(-4 * Math.log(2) * ((wavelengthNm - source.centerWavelengthNm) / Math.max(1e-9, source.bandwidthFwhmNm)) ** 2);
    // Input density is per nm, even on a uniform 1/lambda grid: d lambda / d(1/lambda) = lambda².
    const jacobian = reciprocal ? wavelengthNm ** 2 : 1;
    const endpoint = !legacy && count > 1 && (lineIndex === 0 || lineIndex === count - 1) ? 0.5 : 1;
    return { wavelengthNm, frequencyHz: c / (wavelengthNm * 1e-9), powerFraction: density * jacobian * endpoint, lineIndex };
  });
  const sum = raw.reduce((total, point) => total + point.powerFraction, 0);
  if (!(sum > 0)) throw new Error('The selected source band contains no spectral power.');
  return raw.map(point => ({ ...point, powerFraction: point.powerFraction / sum }));
}

export type SourceSpectrumTable = NonNullable<CoherentSourceSpec['spectrumCsv']>;

export function parseSourceSpectrum(text: string): SourceSpectrumTable {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const header = rows[0] ?? '';
  if (/^"?wavelength(?:[_ ]?nm|\s*\(nm\))?"?\s*[,;\t ]/i.test(header)) {
    if (/\bdBm?\b/i.test(header)) throw new Error('Use linear spectral density. Convert logarithmic readings before importing.');
    rows.shift();
  }
  const points = rows.map((row, i) => {
    const values = row.split(/[,;\t ]+/).map(token => token.replace(/^"|"$/g, ''));
    if (values.length !== 2 || values.some(value => !value || !Number.isFinite(Number(value)))) {
      throw new Error(`Spectrum row ${i + 1} must contain wavelength (nm) and density.`);
    }
    return { wavelengthNm: Number(values[0]), powerWPerNm: Number(values[1]) };
  });
  const sorted = validateSpectralTable(points, p => [p.powerWPerNm]);
  if (sorted.some(p => p.powerWPerNm < 0) || !sorted.some(p => p.powerWPerNm > 0)) {
    throw new Error('Spectrum density must be nonnegative with at least one positive value.');
  }
  return sorted;
}

export function withSourceSpectrum(source: CoherentSourceSpec, table: SourceSpectrumTable): CoherentSourceSpec {
  const minWavelengthNm = table[0].wavelengthNm;
  const maxWavelengthNm = table[table.length - 1].wavelengthNm;
  const centerWavelengthNm = Math.min(maxWavelengthNm, Math.max(minWavelengthNm, source.centerWavelengthNm));
  return { ...source, kind: 'supercontinuum', minWavelengthNm, maxWavelengthNm, centerWavelengthNm,
    spectralShape: 'csv', spectrumCsv: table, spectralIntegration: 'wavenumber',
    spectralSamples: Math.max(3, source.spectralSamples ?? 1), spectrumProvenance: undefined };
}

/** Full width at half amplitude of |Σ w exp(i 4π h/λ)|, on the reflected HEIGHT axis.
 * This is a transform-limited spectral estimate; optical dispersion may broaden it.
 * Unlike the narrowband Gaussian formula it accepts any measured broadband density.
 */
export function transformLimitedHeightFwhmUm(points: Array<{ wavelengthNm: number; weight: number }>): number | undefined {
  const samples = points.filter(p => p.weight > 0 && Number.isFinite(p.weight) && p.wavelengthNm > 0);
  if (samples.length < 2) return undefined;
  const kMin = Math.min(...samples.map(p => 1000 / p.wavelengthNm));
  const kMax = Math.max(...samples.map(p => 1000 / p.wavelengthNm));
  if (!(kMax > kMin)) return undefined;
  const total = samples.reduce((sum, p) => sum + p.weight, 0);
  const stepUm = 1 / (200 * (kMax - kMin));
  let before = 1;
  for (let i = 1; i <= 2000; i++) {
    let re = 0, im = 0;
    for (const p of samples) {
      const phase = 4 * Math.PI * i * stepUm * (1000 / p.wavelengthNm - kMin);
      re += p.weight * Math.cos(phase); im += p.weight * Math.sin(phase);
    }
    const amplitude = Math.hypot(re, im) / total;
    if (amplitude <= 0.5) return 2 * stepUm * (i - 1 + (before - 0.5) / (before - amplitude));
    before = amplitude;
  }
  return undefined;
}
