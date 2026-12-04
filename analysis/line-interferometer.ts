import { fft2D_WASM, ifft2D_WASM } from '../rust-wasm/ts/raytracing/fft-wasm-wrapper.ts';

export interface LineField {
  real: number[];
  imag: number[];
}

export type LineOptic =
  | { kind: 'space'; distanceMm: number; index?: number }
  | { kind: 'slit'; widthMm: number }
  | { kind: 'lens'; focalLengthMm: number }
  | { kind: 'surface'; heightUm: number[]; index?: number }
  | { kind: 'grating'; linesPerMm: number; order: number }
  | { kind: 'pupil'; field: LineField };

/** Scalar propagation on an unfolded transverse line, using exp(+ikz) for forward travel. */
export async function propagateLine(input: LineField, pitchMm: number, wavelengthNm: number, route: readonly LineOptic[]): Promise<LineField> {
  const n = input.real.length;
  const wavelengthMm = wavelengthNm * 1e-6;
  if (n < 2 || input.imag.length !== n || !(pitchMm > 0) || !(wavelengthMm > 0)) {
    throw new Error('Invalid interferometer field or sampling.');
  }
  let real = input.real.slice();
  let imag = input.imag.slice();
  const multiply = (i: number, re: number, im: number) => {
    const oldReal = real[i];
    real[i] = oldReal * re - imag[i] * im;
    imag[i] = oldReal * im + imag[i] * re;
  };
  for (const optic of route) {
    if (optic.kind === 'space') {
      const k = (optic.index ?? 1) / wavelengthMm;
      const spectrum = await fft2D_WASM([real], [imag], { fallbackToJS: false, quiet: true });
      real = spectrum.real[0];
      imag = spectrum.imag[0];
      for (let i = 0; i < n; i++) {
        const f = (i < Math.ceil(n / 2) ? i : i - n) / (n * pitchMm);
        if (Math.abs(f) > k) {
          multiply(i, 0, 0);
          continue;
        }
        const phase = 2 * Math.PI * optic.distanceMm * Math.sqrt(k * k - f * f);
        multiply(i, Math.cos(phase), Math.sin(phase));
      }
      const spatial = await ifft2D_WASM([real], [imag], { fallbackToJS: false, quiet: true });
      real = spatial.real[0];
      imag = spatial.imag[0];
      continue;
    }
    if (optic.kind === 'pupil' && (optic.field.real.length !== n || optic.field.imag.length !== n) ||
        optic.kind === 'surface' && optic.heightUm.length !== n) throw new Error('Optic does not match the field grid.');
    if (optic.kind === 'slit' && !(optic.widthMm > 0)) throw new Error('Slit width must be positive.');
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * pitchMm;
      if (optic.kind === 'slit') {
        const overlap = Math.min(x + pitchMm / 2, optic.widthMm / 2) - Math.max(x - pitchMm / 2, -optic.widthMm / 2);
        multiply(i, Math.max(0, overlap / pitchMm), 0);
      } else if (optic.kind === 'pupil') {
        multiply(i, optic.field.real[i], optic.field.imag[i]);
      } else {
        const phase = optic.kind === 'lens' ? -Math.PI * x * x / (optic.focalLengthMm * wavelengthMm)
          : optic.kind === 'surface' ? -4 * Math.PI * (optic.index ?? 1) * optic.heightUm[i] * 1e-3 / wavelengthMm
            : 2 * Math.PI * optic.order * optic.linesPerMm * x;
        multiply(i, Math.cos(phase), Math.sin(phase));
      }
    }
  }
  return { real, imag };
}

export interface LineInterferometerSample {
  wavelengthNm: number;
  weight: number;
  source: LineField;
  measurement: LineOptic[];
  reference: LineOptic[];
}

/** Combine arms within each wavelength, then integrate mutually incoherent wavelengths. */
export async function acquireLineInterferogram(samples: readonly LineInterferometerSample[], pitchMm: number): Promise<Float64Array> {
  if (!samples.length) throw new Error('No interferometer wavelengths.');
  const power = new Float64Array(samples[0].source.real.length);
  for (const sample of samples) {
    if (sample.source.real.length !== power.length || !Number.isFinite(sample.weight) || sample.weight < 0) {
      throw new Error('Invalid spectral sample.');
    }
    const [measurement, reference] = await Promise.all([
      propagateLine(sample.source, pitchMm, sample.wavelengthNm, sample.measurement),
      propagateLine(sample.source, pitchMm, sample.wavelengthNm, sample.reference),
    ]);
    for (let i = 0; i < power.length; i++) {
      power[i] += sample.weight * ((measurement.real[i] + reference.real[i]) ** 2 +
        (measurement.imag[i] + reference.imag[i]) ** 2);
    }
  }
  return power;
}
