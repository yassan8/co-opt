import { preloadRustRayTracingWasm } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

export type SpectralLine = { wavelengthNm: number; weight: number };
export type PlanePath = {
  group: string; intensity: number; opdUm: number; phaseDeg: number; angleX: number; angleY: number;
};
export type PlaneSignalInput = {
  width: number; height: number; pitchUm: number; paths: PlanePath[]; spectrum: SpectralLine[];
};

export function densityToLines(samples: { wavelengthNm: number; powerWPerNm: number }[]): SpectralLine[] {
  // A wavelength list already has line weights. A spectral density instead
  // needs the trapezoid width of each (possibly irregular) interval.
  if (samples.length < 2) throw Error('Invalid spectral density.');
  return samples.map(({ wavelengthNm, powerWPerNm }, i) => {
    const left = samples[Math.max(0,i-1)].wavelengthNm;
    const right = samples[Math.min(samples.length-1,i+1)].wavelengthNm;
    if (i && !(wavelengthNm > left)) throw Error('Invalid spectral density.');
    return { wavelengthNm, weight: powerWPerNm * (right - left) / 2 };
  });
}

type Integrator = (beams: Float64Array, lines: Float64Array, width: number,
  pitchUm: number, image: Float64Array) => boolean | Promise<boolean>;

export async function planeSignal(input: PlaneSignalInput, integrate?: Integrator) {
  const { width, height, pitchUm, paths, spectrum } = input;
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)
    || !Number.isFinite(pitchUm) || pitchUm <= 0) throw Error('Invalid detector dimensions.');
  if (!spectrum.length || !spectrum.some(line => line.weight > 0) ||
    spectrum.some(line => !Number.isFinite(line.weight) || line.weight < 0 ||
      !Number.isFinite(line.wavelengthNm) || line.wavelengthNm <= 0)) throw Error('Invalid wavelength or power.');
  const groups = new Map<string,number>();
  if (!paths.length) throw Error('Enable at least one path.');
  const beams = new Float64Array(paths.length * 6);
  const rad = Math.PI / 180;
  paths.forEach(({ group, intensity, opdUm, phaseDeg, angleX, angleY }, i) => {
    const id = group.trim();
    if (!groups.has(id)) groups.set(id, groups.size);
    const l = Math.sin(angleX * rad), m = Math.sin(angleY * rad);
    if (!id || ![intensity, opdUm, phaseDeg, angleX, angleY].every(Number.isFinite) ||
      intensity < 0 || Math.abs(angleX) > 90 || Math.abs(angleY) > 90 || l*l + m*m > 1 + 1e-12) {
      throw Error('Check path power, group and angles.');
    }
    beams.set([intensity, opdUm, phaseDeg * rad, l, m, groups.get(id)!], i * 6);
  });
  const kernel = integrate ?? (await preloadRustRayTracingWasm())?.integrate_plane_waves;
  if (!kernel) throw Error('Plane wave calculation is unavailable. Reload the application.');
  const lines = new Float64Array(spectrum.flatMap(s => [s.wavelengthNm, s.weight]));
  const image = new Float64Array(width * height);
  if (!await kernel(beams, lines, width, pitchUm, image)) throw Error('Invalid wave or detector parameters.');
  const dc = paths.reduce((sum, entry) => sum + entry.intensity, 0);
  let minimum = Infinity, maximum = -Infinity, sum = 0;
  for (const value of image) {
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
    sum += value;
  }
  return { width, height, dc, image, minimum, maximum, mean: sum / image.length };
}

export type PlaneSignalResult = Awaited<ReturnType<typeof planeSignal>>;
