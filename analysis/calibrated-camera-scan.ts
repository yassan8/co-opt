import { fft2D_WASM, ifft2D_WASM } from '../rust-wasm/ts/raytracing/fft-wasm-wrapper.ts';
import { requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels';

export interface CameraScanBundle {
  kind: 'coopt-x-scan-v1';
  method?: 'meridional-center-normalized' | 'open-normalized-pixel-integrated';
  model: string;
  bandNm: [number, number];
  pixelMm: number;
  pixels: number;
  xUm: number[];
  barWidthUm: number;
  barHeightUm: number;
  referencePowerF64?: string;
  modes: Array<{
    mode: string;
    calibration: { heightsUm: number[]; framesU8: string };
    captures: Array<{ gapUm: number } & (
      { framesU8: string } | { measurementPowerF64: string; interferenceF64: string }
    )>;
  }>;
}

export interface PackedCameraScan {
  encoding: 'gzip-base64';
  data: string;
}

export interface CameraScanStudy {
  primary: string;
  runs: Record<string, { cameraScan?: PackedCameraScan }>;
  labels: Record<string, string>;
  rows: Array<{
    gapUm: number;
    vsPython: Record<string, {signalRmsDn: number; profileRmsUm: number}>;
  }>;
}

export interface CameraScanComparison {
  gapUm: number;
  previousSignalRmsDn: number;
  signalRmsDn: number;
  previousProfileRmsUm: number;
  profileRmsUm: number;
  commonValidSamples: number;
}

export async function packCameraScan(bundle: CameraScanBundle): Promise<PackedCameraScan> {
  const content = new Blob([JSON.stringify(bundle)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(content).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return { encoding: 'gzip-base64', data: btoa(text) };
}

export async function unpackCameraScan(packed: PackedCameraScan | CameraScanBundle): Promise<CameraScanBundle> {
  if ('kind' in packed) return packed;
  const bytes = Uint8Array.from(atob(packed.data), char => char.charCodeAt(0));
  const content = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(content).json();
}

type Envelope = { amplitude: number[]; valid: boolean };

function readBytes(value: string, length: number): Uint8Array {
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (bytes.length !== length) throw new Error('Camera input has an incorrect array length.');
  return bytes;
}

function readPower(value: string, length: number): Float64Array {
  const bytes = readBytes(value, length * 8);
  const data = new DataView(bytes.buffer);
  return Float64Array.from({ length }, (_, i) => data.getFloat64(i * 8, true));
}

const frequency = (i: number, n: number) => (i < Math.ceil(n / 2) ? i : i - n) / n;
const roundEven = (x: number) => {
  const floor = Math.floor(x);
  return x - floor === 0.5 ? floor + (floor % 2) : Math.round(x);
};
const fft = async (real: number[], imag = real.map(() => 0)) => {
  const result = await fft2D_WASM([real], [imag], { fallbackToJS: false, quiet: true });
  return { real: result.real[0], imag: result.imag[0] };
};
const ifft = async (real: number[], imag: number[]) => {
  const result = await ifft2D_WASM([real], [imag], { fallbackToJS: false, quiet: true });
  return { real: result.real[0], imag: result.imag[0] };
};

async function extract(row: Uint8Array, pixelMm: number): Promise<Envelope> {
  const n = row.length;
  const N = 3 * n;
  const period = 2 * (n - 1);
  const reflected = Array.from({ length: N }, (_, i) => {
    const j = ((i - n) % period + period) % period;
    return row[j < n ? j : period - j] / 255;
  });
  const F = await fft(reflected);
  const low = F.real.map((_, i) => Math.exp(-0.5 * (frequency(i, N) / (pixelMm * 3)) ** 4));
  const bg = await ifft(F.real.map((v, i) => v * low[i]), F.imag.map((v, i) => v * low[i]));
  const high = low.map((value, i) =>
    (1 - value) * (i === 0 || (N % 2 === 0 && i === N / 2) ? 1 : i < Math.ceil(N / 2) ? 2 : 0));
  const analytic = await ifft(F.real.map((v, i) => v * high[i]), F.imag.map((v, i) => v * high[i]));
  const amplitude = Array.from({ length: n }, (_, i) => Math.hypot(analytic.real[i + n], analytic.imag[i + n]));
  const A = await fft(amplitude);
  const smooth = amplitude.map((_, i) => Math.exp(-0.5 * (2 * Math.PI * frequency(i, n)) ** 2));
  const smoothed = await ifft(A.real.map((v, i) => v * smooth[i]), A.imag.map((v, i) => v * smooth[i]));
  const background = bg.real.slice(n, 2 * n);
  const threshold = 0.75 * Math.max(...background);
  const prefix = [0];
  for (const value of background) prefix.push(prefix[prefix.length - 1] + Number(value > threshold));
  const support = background.map((_, i) => i >= 20 && i + 20 < n && prefix[i + 21] - prefix[i - 20] === 41);
  const cleaned = smoothed.real.map((value, i) => support[i] ? value : 0);
  const peak = cleaned.indexOf(Math.max(...cleaned));
  const valid = peak > 40 && peak < n - 41 && support.slice(peak - 40, peak + 41).every(Boolean)
    && background[peak] > 1e-8 && cleaned[peak] / background[peak] > 0.03;
  return { amplitude: cleaned, valid };
}

async function makeCorrelator(template: number[], pixelMm: number) {
  const n = 2 ** Math.ceil(Math.log2(2 * template.length - 1));
  const pad = (values: number[]) => values.concat(Array(n - values.length).fill(0));
  const T = await fft(pad(template));
  const limit = Math.round(6.5 / pixelMm);
  if (limit < 1 || limit >= n / 2) throw new Error('The camera sampling does not support the ±6.5 mm correlation window.');
  return async (row: Envelope) => {
    const F = await fft(pad(row.amplitude));
    const result = await ifft(
      F.real.map((v, i) => v * T.real[i] + F.imag[i] * T.imag[i]),
      F.imag.map((v, i) => v * T.real[i] - F.real[i] * T.imag[i]),
    );
    const at = (lag: number) => result.real[(lag + n) % n];
    let peak = -limit;
    for (let lag = -limit + 1; lag <= limit; lag++) if (at(lag) > at(peak)) peak = lag;
    peak = Math.min(limit - 1, Math.max(-limit + 1, peak));
    const a = at(peak - 1), b = at(peak), c = at(peak + 1);
    const denominator = a - 2 * b + c;
    const offset = Math.abs(denominator) > 1e-20 ? Math.max(-1, Math.min(1, 0.5 * (a - c) / denominator)) : 0;
    return (peak + offset) * pixelMm;
  };
}

export interface CameraScanResult {
  mode: string;
  gapUm: number;
  frames: Uint8Array;
  heightUm: Array<number | null>;
  validCount: number;
  separatedPhases: number;
  valleyMinUm: number | null;
  rmsHeightUm: number | null;
}

export async function reconstructCameraScan(bundle: CameraScanBundle): Promise<CameraScanResult[]> {
  const { pixels, xUm, pixelMm, barWidthUm, barHeightUm } = bundle;
  if (bundle.kind !== 'coopt-x-scan-v1' || !Number.isInteger(pixels) || pixels < 128 || pixels > 8192 ||
      !Array.isArray(xUm) || !xUm.length || !xUm.every(Number.isFinite) || !(pixelMm > 0) ||
      !(barWidthUm > 0) || !(barHeightUm > 0) || !Array.isArray(bundle.modes)) {
    throw new Error('Invalid calibrated camera scan bundle.');
  }
  const reference = bundle.referencePowerF64 === undefined ? undefined : readPower(bundle.referencePowerF64, pixels);
  const results: CameraScanResult[] = [];
  for (const mode of bundle.modes) {
    const { heightsUm, framesU8 } = mode.calibration;
    const zero = heightsUm.indexOf(0);
    if (zero < 0 || !heightsUm.every((height, i) => Number.isFinite(height) && (!i || height > heightsUm[i - 1]))) {
      throw new Error('Calibration must contain increasing known heights and a zero-height frame.');
    }
    const encoded = readBytes(framesU8, heightsUm.length * pixels);
    const envelopes: Envelope[] = [];
    for (let i = 0; i < heightsUm.length; i++) envelopes.push(await extract(encoded.subarray(i * pixels, (i + 1) * pixels), pixelMm));
    const correlate = await makeCorrelator(envelopes[zero].amplitude, pixelMm);
    const shifts: number[] = [];
    for (const envelope of envelopes) shifts.push(await correlate(envelope));

    for (const capture of mode.captures) {
      const length = xUm.length * pixels;
      const frames = 'framesU8' in capture ? readBytes(capture.framesU8, length) : (() => {
        if (!reference) throw new Error('The camera power terms require a reference background.');
        const measurement = readPower(capture.measurementPowerF64, length);
        const interference = readPower(capture.interferenceF64, length);
        return Uint8Array.from(measurement, (power, i) => quantizeCameraPower(reference[i % pixels] + power + interference[i]));
      })();
      const evaluate = requirementWasm()?.requirement_profile;
      const heightUm: Array<number | null> = [];
      const measurements = new Float64Array(xUm.length * 2);
      for (let i = 0; i < xUm.length; i++) {
        const envelope = await extract(frames.subarray(i * pixels, (i + 1) * pixels), pixelMm);
        measurements[i*2] = xUm[i];
        measurements[i*2+1] = envelope.valid ? await correlate(envelope) : NaN;
      }
      let validCount = 0;
      let rmsHeightUm: number | null = null;
      if (evaluate && capture.gapUm > 0 && shifts.length >= 2) {
        const calibration = new Float64Array(shifts.length * 2);
        shifts.forEach((shift,i) => {
          calibration[i*2] = envelopes[i].valid ? shift : NaN;
          calibration[i*2+1] = heightsUm[i];
        });
        const result = evaluate(calibration, measurements, barWidthUm, barHeightUm, capture.gapUm);
        if (result.length !== xUm.length + 2) throw Error('Invalid profile reconstruction.');
        for (const z of result.subarray(0,xUm.length)) heightUm.push(Number.isFinite(z) ? z : null);
        validCount = result[xUm.length];
        rmsHeightUm = validCount ? result[xUm.length+1] : null;
        usedRequirementKernel('PROFILE_RMS_UM');
      } else {
        for (let i=0; i<xUm.length; i++) {
          let height: number | null = null;
          const shift = measurements[2*i+1];
          for (let j = 0; j + 1 < shifts.length; j++) {
            const a = shifts[j], b = shifts[j + 1];
            if (envelopes[j].valid && envelopes[j + 1].valid && b < a && shift >= b && shift <= a) {
              height = heightsUm[j] + (shift - a) / (b - a) * (heightsUm[j + 1] - heightsUm[j]);
            }
          }
          heightUm.push(height);
        }
      }
      const center = (barWidthUm + capture.gapUm) / 2;
      const valley = heightUm.filter((v, i) => v !== null && Math.abs(xUm[i]) < capture.gapUm / 2) as number[];
      if (!evaluate || !(capture.gapUm > 0) || shifts.length < 2) {
        const errors = heightUm.flatMap((v, i) => v === null ? [] : [
          (v - (Math.abs(Math.abs(xUm[i]) - center) < barWidthUm / 2 ? barHeightUm : 0)) ** 2,
        ]);
        validCount = errors.length;
        rmsHeightUm = errors.length ? Math.sqrt(errors.reduce((sum, error) => sum + error, 0) / errors.length) : null;
      }
      const separatedPhases = [0, 1].filter(phase => {
        const samples = xUm.flatMap((x, i) => i % 2 === phase ? [{ x, height: heightUm[i] }] : []);
        const signs = samples.map(({ height }) => height === null ? 0 : Math.sign(height - barHeightUm / 2));
        const runs = signs.filter((sign, i) => sign !== 0 && sign === signs[i + 1] && sign !== signs[i - 1])
          .filter((sign, i, list) => sign !== list[i - 1]);
        const pairIn = (predicate: (x: number) => boolean, sign: number) =>
          samples.some(({ x }, i) => signs[i] === sign && signs[i + 1] === sign && predicate(x) && predicate(samples[i + 1].x));
        return runs.join(',') === '-1,1,-1,1,-1' && pairIn(x => Math.abs(x) < capture.gapUm / 2, -1)
          && [-center, center].every(c => pairIn(x => Math.abs(x - c) < barWidthUm / 2, 1));
      }).length;
      results.push({ mode: mode.mode, gapUm: capture.gapUm, frames, heightUm, validCount,
        separatedPhases, valleyMinUm: valley.length ? Math.min(...valley) : null,
        rmsHeightUm });
    }
  }
  return results;
}

export function quantizeCameraPower(signal: number): number {
  if (!Number.isFinite(signal)) throw new Error('Non-finite camera intensity.');
  return roundEven(255 * Math.max(0, Math.min(1, signal)));
}
