
import { preloadRustRayTracingWasm } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels';
import { Vector3 } from 'three';
import { calculatePrescriptionSlitRoundTrip, projectReturnSlitToCamera } from './prescription-slit-diffraction';
import { buildInterferometerTrace, sampleCameraRow, slitCrossings, interferometerIndex, type AirIndexTable } from './interferometer-prescription-trace';
import { interpolateSpectrum, type SourceSpectrumTable } from './broadband-spectrum';
import { quantizeCameraPower, type CameraScanBundle } from './calibrated-camera-scan';
import type { OptalixInterferometerPrescription } from '../import-export/optalix-interferometer';

export interface MeridionalScanRequest {
  design: OptalixInterferometerPrescription;
  airIndex?: AirIndexTable;
  source: SourceSpectrumTable;
  model: string;
  pixels: number;
  pixelMm: number;
  xUm: number[];
  calibrationHeightsUm: number[];
  barWidthUm: number;
  barHeightUm: number;
  gapsUm: number[];
  exposureFullScale: number;
  diffractionWavelengthSamples: number;
  carrierWavelengthStepNm: number;
  pixelQuadrature?: '2x2' | '8x4';
  cameraGain?: 'chief' | 'local';
  apertureWavelengthsNm?: number[];
  pupilReference?: { imagingStopDistanceMm: number; coneHalfAngleRad: number };
  flatPropagation?: 'finite-window' | 'frequency';
  cameraRow?: 'area' | 'central-plane';

}

export async function acquireMeridionalScan(request: MeridionalScanRequest, progress?: (done: number, total: number) => void,
  onFringeRms?: (gapUm: number, rmsDn: number) => void): Promise<CameraScanBundle> {
  const { design, airIndex, source, model, pixels, pixelMm, xUm, calibrationHeightsUm: heights,
    gapsUm, barWidthUm: width, barHeightUm: height, exposureFullScale,
    diffractionWavelengthSamples, carrierWavelengthStepNm } = request;
  if (source.length < 2 || !Number.isInteger(pixels) || pixels < 128 || pixels > 8192 ||
    !gapsUm.length || new Set(gapsUm).size !== gapsUm.length ||
    ![pixelMm, width, height, exposureFullScale, ...gapsUm].every(value => Number.isFinite(value) && value > 0) ||
    !xUm.length || gapsUm.length * xUm.length * pixels > 8_000_000 ||
    heights.length * pixels > 8_000_000 || !xUm.every(Number.isFinite) ||
    !heights.includes(0) || !heights.every(Number.isFinite) ||
    !Number.isInteger(diffractionWavelengthSamples) || diffractionWavelengthSamples < 3 || diffractionWavelengthSamples > 1025 ||
    !(carrierWavelengthStepNm > 0)) {
    throw new Error('Invalid calibrated meridional scan settings.');
  }
  const index = interferometerIndex(airIndex);
  const band: [number, number] = [source[0].wavelengthNm, source[source.length - 1].wavelengthNm];
  const bandWidth = band[1] - band[0];
  const wavelengthStep = bandWidth / (diffractionWavelengthSamples - 1);
  if (!(wavelengthStep > 0)) throw new Error('The source spectrum must cover a nonzero wavelength range.');
  const samples = Array.from({ length: diffractionWavelengthSamples }, (_, i) => band[0] + i * wavelengthStep);
  const carrierIntervals = Math.ceil(bandWidth / carrierWavelengthStepNm);
  if (!Number.isSafeInteger(carrierIntervals) || carrierIntervals < diffractionWavelengthSamples - 1 || carrierIntervals > 100_000) {
    throw new Error('The carrier wavelength grid must resolve the diffraction wavelength grid.');
  }
  const fineStep = bandWidth / carrierIntervals;
  const paths = design.routes.map(route => ({
    route,
    masks: new Set(slitCrossings(buildInterferometerTrace(route, samples[Math.floor(samples.length / 2)], index).surfaces).map(surface => surface.id)),
  }));
  const measurementPath = paths.find(path => path.masks.size === 2);
  const referencePath = paths.find(path => path.masks.size === 0);
  if (!measurementPath || !referencePath) throw new Error('The prescription needs one reciprocal slit path and one open reference path.');
  const { route: measurement, masks } = measurementPath;
  const { route: reference, masks: referenceMasks } = referencePath;
  const order = request.pixelQuadrature ?? '8x4';
  // Gauss–Legendre nodes and weights for an average over one full pixel.
  const yNodes = order === '2x2' ? [-1 / Math.sqrt(3), 1 / Math.sqrt(3)] :
    [-.9602898564975363, -.7966664774136267, -.525532409916329, -.1834346424956498,
      .1834346424956498, .525532409916329, .7966664774136267, .9602898564975363];
  const weights = order === '2x2' ? [.5, .5] :
    [.1012285362903763, .2223810344533745, .3137066458778873, .362683783378362,
      .362683783378362, .3137066458778873, .2223810344533745, .1012285362903763].map(w => w / 2);
  const xNodes = request.cameraRow === 'central-plane' ? [[0, 1]] :
    order === '2x2' ? [[1 / Math.sqrt(3), 1]] : [[.3399810435848563, .6521451548625461], [.8611363115940526, .3478548451374539]];
  const yMm = Array.from({ length: pixels }, (_, i) => (i - (pixels - 1) / 2) * pixelMm)
    .flatMap(center => yNodes.map(node => center + pixelMm * node / 2));
  const sampleCount = yMm.length;
  // These prescriptions are mirror-symmetric about the central meridional plane.
  // The positive sagittal Gauss node therefore represents both sagittal nodes.
  for (const route of [measurement, reference]) {
    const surfaces = buildInterferometerTrace(route, samples[Math.floor(samples.length / 2)], index).surfaces;
    if (surfaces.some(surface => Math.abs(surface.position.x) > 1e-8 || Math.abs(surface.normal.x) > 1e-8 ||
      Math.abs(surface.frame.elements[1]) > 1e-8 || Math.abs(surface.frame.elements[2]) > 1e-8)) {
      throw new Error('Camera quadrature requires a prescription symmetric about the central detector row.');
    }
  }
  const density = (w: number) => interpolateSpectrum(source, w, point => point.powerWPerNm);

  function gain(route: typeof measurement, w: number) {
    const trace = buildInterferometerTrace(route, w, index);
    const stop = trace.surfaces[0];
    const d = 0.001;
    const ignored = new Set(trace.surfaces.map(surface => surface.id));
    const hit = (x: number, y: number) => trace.trace(stop.id, design.detectorSurface,
      new Vector3(x, y, 0).applyMatrix4(stop.frame), stop.normal, ignored, true);
    const ax = hit(-d, 0), bx = hit(d, 0), ay = hit(0, -d), by = hit(0, d);
    if (!ax || !ay || !bx || !by) throw new Error('The paraxial rays do not reach the camera.');
    const det = ((bx.x - ax.x) * (by.y - ay.y) - (bx.y - ax.y) * (by.x - ay.x)) / (4 * d * d);
    if (!(Math.abs(det) > 1e-9)) throw new Error('The camera relay magnification is singular.');
    return Math.sqrt(1 / (Math.abs(det) * exposureFullScale));
  }

  const apertureWaves = request.apertureWavelengthsNm;
  if (apertureWaves && (apertureWaves.length < 2 || apertureWaves[0] !== band[0] || apertureWaves[apertureWaves.length - 1] !== band[1] ||
    apertureWaves.some((w, i) => !Number.isFinite(w) || i > 0 && apertureWaves[i - 1] >= w))) throw new Error('Aperture wavelengths must span the band in ascending order.');
  function cameraAt(w: number, extendPhase = false) {
    const mt = request.cameraGain === 'chief' ? gain(measurement, w) : 0;
    const rt = request.cameraGain === 'chief' ? gain(reference, w) : 0;
    return xNodes.map(([x, weight]) => {
      const a = sampleCameraRow(measurement, design.detectorSurface, w, yMm, x * pixelMm / 2, index, masks, extendPhase);
      const b = sampleCameraRow(reference, design.detectorSurface, w, yMm, x * pixelMm / 2, index, referenceMasks, extendPhase);
      const scale = 1 / Math.sqrt(exposureFullScale);
      return {
        weight, path: Float64Array.from(a.path, (p, j) => p - b.path[j]),
        m: Float64Array.from(a.gain, g => g ? mt || g * scale : 0),
        r: Float64Array.from(b.gain, g => g ? rt || g * scale : 0)
      };
    });
  }

  const cache = new Map<number, ReturnType<typeof cameraAt>>();
  const row = (i: number) => {
    let result = cache.get(i);
    if (!result) {
      result = cameraAt(samples[i], !!apertureWaves);
      cache.set(i, result);
    }
    return result;
  };
  const apertureCache = new Map<number, ReturnType<typeof cameraAt>>();
  function apertureAt(w: number) {
    let values = apertureCache.get(w);
    if (!values) { values = cameraAt(w); apertureCache.set(w, values); }
    return values;
  }
  const flatCal = new Float64Array(heights.length * pixels);
  const projectBand = (await preloadRustRayTracingWasm())?.project_scan_band;
  const frameSize = xUm.length * pixels;
  const intensity = new Float64Array(gapsUm.length * frameSize);
  const fringe = new Float64Array(onFringeRms ? intensity.length : 0);
  const frames = (buffer: Float64Array) => gapsUm.map((_, i) => buffer.subarray(i * frameSize, (i + 1) * frameSize));
  const rawScans = frames(intensity);
  const fringeScans = onFringeRms ? frames(fringe) : undefined;
  const quadrature = Float64Array.from(weights);
  let total = 0;
  const patterns = gapsUm.map(gap => {
    const halfOffset = (gap + width) / 2;
    return xUm.map(x => [-halfOffset, halfOffset].map(center => ({
      leftUm: center - x - width / 2, rightUm: center - x + width / 2, heightUm: height,
    })));
  });
  for (const [i, wave] of samples.entries()) {
    const slit = calculatePrescriptionSlitRoundTrip(measurement, wave, index, undefined, request.pupilReference);
    const open = await slit.prepareOpenSpectrum(0.005, request.flatPropagation === 'frequency');
    const project = projectReturnSlitToCamera(measurement, design.detectorSurface, wave, index, slit, yMm, open);
    const base = project.normalized(open.flatReturn ?? slit.reflected);
    const carrier = row(i), before = row(Math.max(0, i - 1)), after = row(Math.min(i + 1, samples.length - 1));
    const crossReal = new Float64Array(sampleCount), crossImag = new Float64Array(sampleCount);
    const referencePower = new Float64Array(sampleCount), measurementPower = new Float64Array(sampleCount);
    // Accumulate the fine-grid cross spectrum first. Moment expansion evaluates
    // the known-height phase without a separate trigonometric loop per height.
    const beta = -4 * Math.PI * index('AIR', wave) * 1000 / wave;
    const maxHeight = Math.max(1, ...heights.map(Math.abs));
    const maxOffset = Math.max(...[Math.max(band[0], wave - wavelengthStep), Math.min(band[1], wave + wavelengthStep)]
      .map(w => Math.abs((-4 * Math.PI * index('AIR', w) * 1000 / w - beta) * maxHeight)));
    let degree = 0, remainder = maxOffset;
    while (remainder > 1e-12 && degree < 32) { degree++; remainder *= maxOffset / (degree + 1); }
    if (remainder > 1e-12) throw new Error('Refine the diffraction wavelength spacing for this calibration height.');
    const momentsR = Array.from({ length: degree + 1 }, () => new Float64Array(sampleCount));
    const momentsI = Array.from({ length: degree + 1 }, () => new Float64Array(sampleCount));
    const first = Math.max(0, Math.ceil((wave - wavelengthStep - band[0]) / fineStep));
    const last = Math.min(carrierIntervals, Math.floor((wave + wavelengthStep - band[0]) / fineStep));
    for (let sub = first; sub <= last; sub++) {
      const wavelength = sub === carrierIntervals ? band[1] : band[0] + sub * fineStep;
      const offset = (wavelength - wave) / wavelengthStep, fraction = Math.abs(offset);
      const weight = density(wavelength) * fineStep * ((sub === 0 || sub === carrierIntervals) ? 0.5 : 1) * Math.max(0, 1 - fraction);
      if (!weight) continue;
      total += weight;
      const neighbor = offset < 0 ? before : after;
      const phaseStep = (-4 * Math.PI * index('AIR', wavelength) * 1000 / wavelength - beta) * maxHeight;
      const coefficients = [1];
      for (let n = 1; n <= degree; n++) coefficients.push(coefficients[n - 1] * phaseStep / n);
      const upper = apertureWaves ? Math.max(1, apertureWaves.findIndex(w => w >= wavelength)) : 0;
      const lowGain = apertureWaves ? apertureAt(apertureWaves[upper - 1]) : carrier;
      const highGain = apertureWaves ? apertureAt(apertureWaves[upper]) : carrier;
      const gainFraction = apertureWaves ? (wavelength - apertureWaves[upper - 1]) / (apertureWaves[upper] - apertureWaves[upper - 1]) : 0;
      for (let j = 0; j < sampleCount; j++) {
        let re = 0, im = 0;
        for (let h = 0; h < carrier.length; h++) {
          const c = carrier[h], w = weight * c.weight;
          const rm = lowGain[h].r[j] + gainFraction * (highGain[h].r[j] - lowGain[h].r[j]);
          const mm = lowGain[h].m[j] + gainFraction * (highGain[h].m[j] - lowGain[h].m[j]);
          referencePower[j] += w * rm * rm;
          measurementPower[j] += w * mm * mm;
          if (!Number.isFinite(c.path[j])) continue;
          const next = neighbor[h].path[j];
          const path = c.path[j] + (Number.isFinite(next) ? fraction * (next - c.path[j]) : 0);
          const phase = 2 * Math.PI * path / (wavelength * 1e-6), scale = -2 * w * mm * rm;
          re += scale * Math.cos(phase); im += scale * Math.sin(phase);
        }
        for (let n = 0; n <= degree; n++) { momentsR[n][j] += coefficients[n] * re; momentsI[n][j] += coefficients[n] * im; }
      }
    }
    crossReal.set(momentsR[0]); crossImag.set(momentsI[0]);
    for (const [q, z] of heights.entries()) {
      const c = Math.cos(beta * z), s = Math.sin(beta * z), scale = z / maxHeight;
      for (let j = 0; j < sampleCount; j++) {
        let re = momentsR[degree][j], im = momentsI[degree][j];
        for (let n = degree - 1; n >= 0; n--) { const nr = momentsR[n][j] - scale * im; im = momentsI[n][j] + scale * re; re = nr; }
        const a = base.real[j], b = base.imag[j];
        const power = referencePower[j] + measurementPower[j] * (a * a + b * b);
        flatCal[q * pixels + Math.floor(j / yNodes.length)] += weights[j % yNodes.length] * (power + (c * re - s * im) * a - (s * re + c * im) * b);
      }
    }
    if (projectBand) {
      const n = slit.slitNodesMm.length;
      const fields = new Float64Array(2 * n * patterns.length * xUm.length);
      let offset = 0;
      for (const positions of patterns) for (const steps of positions) {
        const field = slit.withSteps(steps, open.flatReturn);
        fields.set(field.real, offset);
        fields.set(field.imag, offset + n);
        offset += 2 * n;
      }
      const buffers = project.projectionBuffers(referencePower, measurementPower, crossReal, crossImag);
      if (!projectBand(n, fields, buffers.fourier, buffers.samples, quadrature, buffers.minOpenPower, intensity, fringe)) {
        throw new Error('Invalid detector integration buffers.');
      }
    } else for (let capture = 0; capture < patterns.length; capture++) {
      const raw = rawScans[capture];
      for (let q = 0; q < xUm.length; q++) {
        const signal = project.normalized(slit.withSteps(patterns[capture][q], open.flatReturn));
        for (let j = 0; j < sampleCount; j++) {
          const re = signal.real[j];
          const im = signal.imag[j];
          if (fringeScans) fringeScans[capture][q * pixels + Math.floor(j / yNodes.length)] += weights[j % yNodes.length] *
            (crossReal[j] * re - crossImag[j] * im);
          raw[q * pixels + Math.floor(j / yNodes.length)] += weights[j % yNodes.length] * (referencePower[j] + measurementPower[j] * (re * re + im * im) +
            crossReal[j] * re - crossImag[j] * im);
        }
      }
    }
    cache.delete(i - 1);
    if (i % 6 === 0 || i === samples.length - 1) progress?.(i + 1, samples.length);
  }

  if (!(total > 0)) throw new Error('No spectral power in the selected band.');
  const evaluate = requirementWasm()?.requirement_fringe;
  fringeScans?.forEach((frame, i) => {
    const rms = evaluate ? evaluate(frame,total)
      : 255 / total * Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / frame.length);
    if (evaluate && Number.isFinite(rms)) usedRequirementKernel('FRINGE_RMS_DN');
    onFringeRms!(gapsUm[i], rms);
  });
  function encode(values: Float64Array) {
    const bytes = Uint8Array.from(values, value => quantizeCameraPower(value / total));
    let text = '';
    for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(text);
  }
  return {
    kind: 'coopt-x-scan-v1', method: 'open-normalized-pixel-integrated', model,
    bandNm: band, pixels, pixelMm, barWidthUm: width, barHeightUm: height, xUm,
    modes: [{
      mode: 'slit', calibration: { heightsUm: heights, framesU8: encode(flatCal) },
      captures: gapsUm.map((gapUm, i) => ({ gapUm, framesU8: encode(rawScans[i]) }))
    }],
  };
}
