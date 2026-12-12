import { Vector3 } from 'three';
import { buildInterferometerTrace, slitCrossings, type InterferometerIndex } from './interferometer-prescription-trace';
import type { OptalixInterferometerPrescription } from '../import-export/optalix-interferometer';
import type { LineField } from './line-interferometer';
import { fft2D_WASM, ifft2D_WASM } from '../rust-wasm/ts/raytracing/fft-wasm-wrapper';

type Route = OptalixInterferometerPrescription['routes'][number];

async function fresnelConvolution(input: LineField, step: number, chirp: number): Promise<LineField> {
  const count = input.real.length;
  const size = 2 ** Math.ceil(Math.log2(2 * count - 1));
  const real = Array(size).fill(0), imag = Array(size).fill(0);
  const kernelReal = Array(size).fill(0), kernelImag = Array(size).fill(0);
  const scale = step / Math.sqrt(Math.abs(chirp));
  for (let i = 0; i < count; i++) {
    real[i] = input.real[i];
    imag[i] = input.imag[i];
    const phase = Math.sign(chirp) * Math.PI / 4 - Math.PI * (i * step) ** 2 / chirp;
    kernelReal[i] = scale * Math.cos(phase);
    kernelImag[i] = scale * Math.sin(phase);
    if (i !== 0) {
      kernelReal[size - i] = kernelReal[i];
      kernelImag[size - i] = kernelImag[i];
    }
  }
  const options = { quiet: true, fallbackToJS: false };
  const field = await fft2D_WASM([real], [imag], options);
  const kernel = await fft2D_WASM([kernelReal], [kernelImag], options);
  for (let i = 0; i < size; i++) {
    const a = field.real[0][i], b = field.imag[0][i];
    const c = kernel.real[0][i], d = kernel.imag[0][i];
    real[i] = a * c - b * d;
    imag[i] = a * d + b * c;
  }
  const result = await ifft2D_WASM([real], [imag], options);
  return { real: result.real[0].slice(0, count), imag: result.imag[0].slice(0, count) };
}

/**
 * Meridional scalar propagation between an explicit pair of slit crossings.
 * This stage returns the field at the return slit, before the camera relay.
 */
export function calculatePrescriptionSlitRoundTrip(route: Route, wavelengthNm: number, index: InterferometerIndex,
  targetHeightUm: (positionUm: number) => number = () => 0,
  pupilReference?: { imagingStopDistanceMm: number; coneHalfAngleRad: number }) {
  if (pupilReference && (!(pupilReference.coneHalfAngleRad > 0 && pupilReference.coneHalfAngleRad < Math.PI / 2)
    || !Number.isFinite(pupilReference.imagingStopDistanceMm))) throw new Error('Invalid diffraction pupil reference.');
  const trace = buildInterferometerTrace(route, wavelengthNm, index);
  const { surfaces } = trace;
  const apertures = slitCrossings(surfaces);
  if (apertures.length !== 2) throw new Error('This calculation requires two meridional slit crossings.');
  const [outward, returning] = apertures;
  if (outward.position.distanceTo(returning.position) > 1e-6) {
    throw new Error('The outward and return slits must represent the same physical aperture.');
  }
  const inside = surfaces.slice(surfaces.indexOf(outward)+1,surfaces.indexOf(returning));
  const targets = inside.filter(s=>s.fields.get('ROLE')?.[0]==='sample');
  const target = targets.length ? (targets.length===1 && targets[0].mirror ? targets[0] : undefined)
    : inside.length%2===1 && inside[(inside.length-1)/2]?.mirror ? inside[(inside.length-1)/2] : undefined;
  if (!target) throw new Error('The reflector must be at the midpoint of the reciprocal slit relay.');
  const targetPredecessor = surfaces[surfaces.indexOf(target) - 1];
  const lastIlluminationFold = surfaces[surfaces.indexOf(outward) - 1];
  if (!lastIlluminationFold?.mirror) throw new Error('The illumination path must end in a flat fold before the slit.');
  const illuminationExit = surfaces[surfaces.indexOf(lastIlluminationFold) - 1];
  const stop = surfaces[0];
  const air = index('AIR', wavelengthNm);
  const waveMm = wavelengthNm * 1e-6;
  const k = 2 * Math.PI * air / waveMm;
  const grid = (count: number, pitch: number) => Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * pitch);
  const build = (size: number): LineField => ({ real: Array(size).fill(0), imag: Array(size).fill(0) });
  const count = 64;
  const slitPitchMm = 2 * outward.semiy / count;
  const slitNodes = grid(count, slitPitchMm);
  const objectPitchMm = 0.00025;
  const objectNodes = grid(2048, objectPitchMm);
  const centerRay = trace.trace(stop.id, illuminationExit.id, stop.position, stop.normal);
  if (!centerRay) throw new Error('The chief ray does not reach the illumination exit.');
  const slitAxis = new Vector3(0, 1, 0).transformDirection(outward.frame);
  const targetAxis = new Vector3(0, 1, 0).transformDirection(target.frame);
  const reflectAcrossFold = (point: Vector3) => point.addScaledVector(lastIlluminationFold.normal,
    -2 * point.clone().sub(lastIlluminationFold.position).dot(lastIlluminationFold.normal));
  const virtualCenter = reflectAcrossFold(outward.position.clone());
  const centerReference = centerRay.oplMm + air * virtualCenter.distanceTo(centerRay.point);
  const illuminationRays = grid(257, 2 * stop.semiy / 256).map(y =>
    trace.trace(stop.id, illuminationExit.id, new Vector3(0, y, 0).applyMatrix4(stop.frame), stop.normal));
  const virtualAxis = reflectAcrossFold(outward.position.clone().add(slitAxis)).sub(virtualCenter);
  // A chief-ray-centered reference sphere is imaged through each relay.
  // The entrance pupil of an angular source can be specified by a plane in
  // front of that source. Its location determines the exit pupil conjugate.
  const ignored = new Set(surfaces.map(s => s.id));
  function referenceSphere(start: typeof stop, end: typeof target, distance: number) {
    const axis = new Vector3(0, 1, 0).transformDirection(start.frame);
    const outAxis = new Vector3(0, 1, 0).transformDirection(end.frame);
    const eps = 1e-5;
    const cross = (sign: number) => trace.trace(start.id, end.id,
      start.position.clone().addScaledVector(axis, -distance * sign * eps),
      start.normal.clone().addScaledVector(axis, sign * eps), ignored, true);
    const a = cross(-1), b = cross(1);
    if (!a || !b) throw new Error('Cannot locate the exit pupil.');
    const slope = (ray: typeof a) => ray.direction.dot(outAxis) / Math.abs(ray.direction.dot(end.normal));
    const radius = (b.y - a.y) / (slope(b) - slope(a));
    if (!Number.isFinite(radius) || Math.abs(radius) < 1e-6) throw new Error('Degenerate diffraction reference sphere.');
    return radius;
  }
  function referencePath(ray: NonNullable<typeof centerRay>, center: Vector3, radius: number) {
    const difference = center.clone().sub(ray.point);
    const along = difference.dot(ray.direction);
    const transverse = difference.addScaledVector(ray.direction, -along).lengthSq();
    const root = radius * radius - transverse;
    if (root < 0) throw new Error('A pupil ray misses the diffraction reference sphere.');
    return ray.oplMm + air * (along - Math.sign(radius) * Math.sqrt(root));
  }
  const illuminationRadius = pupilReference ? referenceSphere(stop, outward, 0) : 0;
  const imagingRadius = pupilReference ? referenceSphere(outward, target, pupilReference.imagingStopDistanceMm) : 0;
  const illumChiefAtImage = pupilReference && trace.trace(stop.id, outward.id, stop.position, stop.normal, ignored, true);
  const objectChiefAtImage = pupilReference && trace.trace(outward.id, target.id, outward.position, outward.normal, ignored, true);
  if (pupilReference && (!illumChiefAtImage || !objectChiefAtImage)) throw new Error('The chief ray misses the reference image.');
  const incidentSpectrum = illuminationRays.flatMap((ray, i) => {
    if (!ray) return [];
    const imageRay = pupilReference && trace.trace(stop.id, outward.id,
      new Vector3(0, (i / 256 - .5) * 2 * stop.semiy, 0).applyMatrix4(stop.frame), stop.normal, ignored, true);
    if (pupilReference && !imageRay) throw new Error('Illumination ray misses the reference image.');
    const delta = virtualCenter.clone().sub(ray.point);
    const realFrequency = air * delta.clone().normalize().dot(virtualAxis) / waveMm;
    return [{
      frequency: realFrequency,
      phase: 2 * Math.PI / waveMm * (pupilReference
        ? referencePath(illumChiefAtImage!, outward.position, illuminationRadius) - referencePath(imageRay!, outward.position, illuminationRadius)
        : ray.oplMm + air * delta.length() - centerReference),
    }];
  });
  if (pupilReference && incidentSpectrum.length === illuminationRays.length) {
    const mid = (incidentSpectrum.length - 1) / 2;
    const scale = (incidentSpectrum[mid + 1].frequency - incidentSpectrum[mid - 1].frequency) * mid / 2;
    incidentSpectrum.forEach((p, i) => { p.frequency = (i / mid - 1) * scale; });
  }
  if (incidentSpectrum.length < 2) throw new Error('The illumination pupil has insufficient accepted rays.');
  const illumination = build(count);
  for (let j = 0; j < count; j++) {
    const point = reflectAcrossFold(outward.position.clone().addScaledVector(slitAxis, slitNodes[j]));
    for (const ray of illuminationRays) {
      if (!ray) continue;
      const phase = 2 * Math.PI * (ray.oplMm + air * ray.point.distanceTo(point) - centerReference) / waveMm;
      illumination.real[j] += Math.cos(phase) / illuminationRays.length;
      illumination.imag[j] += Math.sin(phase) / illuminationRays.length;
    }
  }
  const slitDirection = outward.normal;
  const delta = 1e-4;
  const a = trace.trace(outward.id, target.id, outward.position.clone().addScaledVector(slitAxis, -delta), slitDirection);
  const b = trace.trace(outward.id, target.id, outward.position.clone().addScaledVector(slitAxis, delta), slitDirection);
  const pupilChief = trace.trace(outward.id, targetPredecessor.id, outward.position, slitDirection);
  if (!a || !b || !pupilChief) throw new Error('The object relay does not pass the paraxial rays.');
  const magnification = (b.y - a.y) / (2 * delta);
  if (Math.abs(magnification) < 1e-6) throw new Error('The object relay magnification is singular.');
  const slope = (ray: typeof a) => ray.direction.dot(targetAxis) / Math.abs(ray.direction.dot(target.normal));
  const curvature = (slope(b) - slope(a)) / (2 * delta);
  const sphericalChief = pupilChief.oplMm + air * pupilChief.point.distanceTo(target.position);
  const cone = pupilReference?.coneHalfAngleRad ?? 0.25;
  const trial = trace.trace(outward.id, target.id, outward.position,
    slitDirection.clone().multiplyScalar(Math.cos(cone)).addScaledVector(slitAxis, Math.sin(cone)), ignored, true);
  if (pupilReference && !trial) throw new Error('The numerical aperture cannot be determined.');
  const imageNA = trial ? air * Math.abs(trial.direction.dot(targetAxis)) : 0;
  const pupilSample = (angle: number) => {
    const direction = slitDirection.clone().multiplyScalar(Math.cos(angle)).addScaledVector(slitAxis, Math.sin(angle));
    const ray = trace.trace(outward.id, targetPredecessor.id, outward.position, direction);
    if (!ray) return null;
    const imageRay = pupilReference && trace.trace(outward.id, target.id, outward.position, direction, ignored, true);
    if (pupilReference && !imageRay) throw new Error('Object relay ray misses the reference image.');
    const sineAtObject = ray.point.clone().sub(target.position).normalize().dot(targetAxis);
    const coordinate = Math.tan(angle) / Math.tan(cone);
    return {
      frequency: pupilReference ? Math.sign(sineAtObject * angle) * coordinate * imageNA * magnification / waveMm :
        air * sineAtObject * magnification / waveMm,
      phase: 2 * Math.PI / waveMm * (pupilReference ?
        referencePath(objectChiefAtImage!, target.position, imagingRadius) - referencePath(imageRay!, target.position, imagingRadius)
        : ray.oplMm + air * ray.point.distanceTo(target.position) - sphericalChief),
    };
  };
  const angles = grid(513, 2 * cone / 512);
  const sampled = angles.map(pupilSample);
  const pupil = sampled.filter(p => p !== null);
  if (pupilReference) {
    // Locate the actual clear aperture between the last admitted and first rejected ray.
    for (let i = 1; i < angles.length; i++) {
      if (!!sampled[i] === !!sampled[i - 1]) continue;
      let inside = sampled[i] ? angles[i] : angles[i - 1];
      let outside = sampled[i] ? angles[i - 1] : angles[i];
      for (let iteration = 0; iteration < 24; iteration++) {
        const mid = (inside + outside) / 2;
        if (pupilSample(mid)) inside = mid; else outside = mid;
      }
      pupil.push(pupilSample(inside)!);
    }
  }
  pupil.sort((a, b) => a.frequency - b.frequency);
  if (pupil.length < 3) throw new Error('The object relay has insufficient accepted pupil rays.');
  const freqWeights = pupil.map((sample, i) =>
    (pupil[Math.min(i + 1, pupil.length - 1)].frequency - pupil[Math.max(0, i - 1)].frequency) / 2);
  const launchAngle = 1e-4;
  const illuminationTilt = trace.trace(stop.id, outward.id, stop.position,
    stop.normal.clone().addScaledVector(new Vector3(0, 1, 0).transformDirection(stop.frame), launchAngle),
    new Set([outward.id]));
  const illuminationChief = trace.trace(stop.id, outward.id, stop.position, stop.normal, new Set([outward.id]));
  if (!illuminationTilt || !illuminationChief) throw new Error('The illumination relay does not pass the angular test rays.');
  const angleAtSlit = (ray: NonNullable<typeof illuminationTilt>) => ray.direction.dot(slitAxis) / ray.direction.dot(outward.normal);
  const illuminationChirp = air / waveMm * (angleAtSlit(illuminationTilt) - angleAtSlit(illuminationChief)) /
    (illuminationTilt.y - illuminationChief.y);
  if (pupilReference) {
    // Use the same signed pupil OPD for the finite and the open slit.
    illumination.real.fill(0); illumination.imag.fill(0);
    for (let j = 0; j < count; j++) for (const sample of incidentSpectrum) {
      const position = slitNodes[j];
      const phase = sample.phase + 2 * Math.PI * sample.frequency * position + Math.PI * illuminationChirp * position * position;
      illumination.real[j] += Math.cos(phase) / illuminationRays.length;
      illumination.imag[j] += Math.sin(phase) / illuminationRays.length;
    }
  }
  const returnChirp = 2 * air / waveMm * curvature * magnification;
  if (![illuminationChirp, returnChirp].every(value => Number.isFinite(value) && Math.abs(value) > 1e-9)) {
    throw new Error('The scalar open-slit normalization requires nonzero relay chirps.');
  }
  async function prepareOpenSpectrum(frequencyStep = 0.005, includeFlatBackground = false) {
    const half = Math.ceil(200 / frequencyStep);
    const gridSize = 2 * half + 1;
    const frequencies = Array.from({ length: gridSize }, (_, i) => (i - half) * frequencyStep);
    const incident = incidentSpectrum.slice().sort((a, b) => a.frequency - b.frequency);
    const tabulate = (samples: typeof incident, density: (i: number) => number) => {
      const field = build(gridSize);
      let j = 0;
      for (const [i, frequency] of frequencies.entries()) {
        while (j + 1 < samples.length && samples[j + 1].frequency < frequency) j++;
        const a = samples[j], b = samples[j + 1];
        if (!b || frequency < a.frequency) continue;
        const fraction = (frequency - a.frequency) / (b.frequency - a.frequency);
        const phase = a.phase + fraction * (b.phase - a.phase);
        const amplitude = (1 - fraction) * density(j) + fraction * density(j + 1);
        field.real[i] = amplitude * Math.cos(phase);
        field.imag[i] = amplitude * Math.sin(phase);
      }
      return field;
    };
    const input = tabulate(incident, i => 1 / (illuminationRays.length *
      (incident[Math.min(i + 1, incident.length - 1)].frequency - incident[Math.max(i - 1, 0)].frequency) /
      (i === 0 || i === incident.length - 1 ? 1 : 2)));
    const transfer = tabulate(pupil, () => 1);
    const forward = await fresnelConvolution(input, frequencyStep, illuminationChirp);
    for (let i = 0; i < gridSize; i++) {
      const a = forward.real[i], b = forward.imag[i];
      forward.real[i] = a * transfer.real[i] - b * transfer.imag[i];
      forward.imag[i] = a * transfer.imag[i] + b * transfer.real[i];
    }
    const returned = await fresnelConvolution(forward, frequencyStep, returnChirp);
    for (let i = 0; i < gridSize; i++) {
      const reverse = gridSize - 1 - i;
      const a = returned.real[i], b = returned.imag[i];
      returned.real[i] = a * transfer.real[reverse] - b * transfer.imag[reverse];
      returned.imag[i] = a * transfer.imag[reverse] + b * transfer.real[reverse];
    }
    // Propagate the infinite flat reflector in frequency space. Only the finite
    // height perturbations below require a bounded spatial integration window.
    let flatReturn: LineField | undefined;
    if (includeFlatBackground) {
      const finiteSlit = build(gridSize);
      const cos = new Float64Array(count), sin = new Float64Array(count);
      const phase = new Float64Array(count), quadrature = new Float64Array(count);
      for (let j = 0; j < count; j++) {
        const inc = -2 * Math.PI * frequencyStep * slitNodes[j];
        cos[j] = Math.cos(inc); sin[j] = Math.sin(inc);
        phase[j] = Math.cos(-2 * Math.PI * frequencies[0] * slitNodes[j]); quadrature[j] = Math.sin(-2 * Math.PI * frequencies[0] * slitNodes[j]);
      }
      for (let i = 0; i < gridSize; i++) {
        let re = 0, im = 0;
        for (let j = 0; j < count; j++) {
          re += illumination.real[j] * phase[j] - illumination.imag[j] * quadrature[j];
          im += illumination.real[j] * quadrature[j] + illumination.imag[j] * phase[j];
          const next = phase[j] * cos[j] - quadrature[j] * sin[j];
          quadrature[j] = phase[j] * sin[j] + quadrature[j] * cos[j]; phase[j] = next;
        }
        finiteSlit.real[i] = slitPitchMm * (re * transfer.real[i] - im * transfer.imag[i]);
        finiteSlit.imag[i] = slitPitchMm * (re * transfer.imag[i] + im * transfer.real[i]);
      }
      const propagated = await fresnelConvolution(finiteSlit, frequencyStep, returnChirp);
      flatReturn = build(count);
      for (let j = 0; j < count; j++) {
        let re = Math.cos(2 * Math.PI * frequencies[0] * slitNodes[j]), im = Math.sin(2 * Math.PI * frequencies[0] * slitNodes[j]);
        for (let i = 0; i < gridSize; i++) {
          const k = gridSize - 1 - i;
          const a = propagated.real[i] * transfer.real[k] - propagated.imag[i] * transfer.imag[k];
          const b = propagated.real[i] * transfer.imag[k] + propagated.imag[i] * transfer.real[k];
          flatReturn.real[j] += (a * re - b * im) * frequencyStep; flatReturn.imag[j] += (a * im + b * re) * frequencyStep;
          const next = re * cos[j] + im * sin[j]; im = im * cos[j] - re * sin[j]; re = next;
        }
      }
    }
    return Object.assign((frequency: number) => {
      const address = frequency / frequencyStep + half;
      const left = Math.floor(address), fraction = address - left;
      if (!(left >= 0 && left + 1 < gridSize)) return { real: 0, imag: 0 };
      const interpolate = (array: number[]) => array[left] * (1 - fraction) + array[left + 1] * fraction;
      return { real: interpolate(returned.real), imag: interpolate(returned.imag) };
    }, { flatReturn });
  }
  const kernelLimit = Math.abs(objectNodes[0] / magnification) + outward.semiy;
  const kernelPitch = Math.min(objectPitchMm / (2 * Math.abs(magnification)), slitPitchMm / 2);
  const kernelSize = 2 * Math.ceil(kernelLimit / kernelPitch) + 3;
  if (!Number.isSafeInteger(kernelSize) || kernelSize > 100_000) throw new Error('The relay requires a finer diffraction grid than this model supports.');
  const kernel = grid(kernelSize, kernelPitch).map(position => {
    let real = 0, imag = 0;
    for (let j = 0; j < pupil.length; j++) {
      const phase = pupil[j].phase + 2 * Math.PI * pupil[j].frequency * position;
      real += freqWeights[j] * Math.cos(phase);
      imag += freqWeights[j] * Math.sin(phase);
    }
    return [real, imag] as const;
  });
  const reflected = build(count);
  const sampledKernel = build(count);
  const deltaField = build(count);
  const integrateReal = Array.from({ length: count }, () => new Float64Array(objectNodes.length + 1));
  const integrateImag = Array.from({ length: count }, () => new Float64Array(objectNodes.length + 1));
  const weight = slitPitchMm * objectPitchMm / Math.abs(magnification);
  let row = 0;
  for (const x of objectNodes) {
    let incidentReal = 0, incidentImag = 0;
    for (let j = 0; j < count; j++) {
      const address = (x / magnification - slitNodes[j]) / kernelPitch + (kernelSize - 1) / 2;
      const i = Math.floor(address), fraction = address - i;
      const re = kernel[i][0] * (1 - fraction) + kernel[i + 1][0] * fraction;
      const im = kernel[i][1] * (1 - fraction) + kernel[i + 1][1] * fraction;
      sampledKernel.real[j] = re;
      sampledKernel.imag[j] = im;
      incidentReal += illumination.real[j] * re - illumination.imag[j] * im;
      incidentImag += illumination.real[j] * im + illumination.imag[j] * re;
    }
    const phase = k * x * x * curvature / magnification;
    const heightPhase = -2 * k * targetHeightUm(x * 1000) * 1e-3;
    const re = weight * (incidentReal * Math.cos(phase) - incidentImag * Math.sin(phase));
    const im = weight * (incidentReal * Math.sin(phase) + incidentImag * Math.cos(phase));
    for (let j = 0; j < count; j++) {
      const a = re * sampledKernel.real[j] - im * sampledKernel.imag[j];
      const b = re * sampledKernel.imag[j] + im * sampledKernel.real[j];
      reflected.real[j] += a * Math.cos(heightPhase) - b * Math.sin(heightPhase);
      reflected.imag[j] += a * Math.sin(heightPhase) + b * Math.cos(heightPhase);
      integrateReal[j][row + 1] = integrateReal[j][row] + a;
      integrateImag[j][row + 1] = integrateImag[j][row] + b;
    }
    row++;
  }
  const prefixAt = (prefix: Float64Array, boundUm: number) => {
    const position = (boundUm * 1e-3 - objectNodes[0]) / objectPitchMm + 0.5;
    const address = Math.min(objectNodes.length, Math.max(0, position));
    const left = Math.floor(address);
    return prefix[left] + (left < objectNodes.length ? (address - left) * (prefix[left + 1] - prefix[left]) : 0);
  };
  const flat = { real: integrateReal.map(p => p[p.length - 1]), imag: integrateImag.map(p => p[p.length - 1]) };
  const withSteps = (steps: ReadonlyArray<{ leftUm: number; rightUm: number; heightUm: number }>, background: LineField = flat) => {
    deltaField.real.fill(0);
    deltaField.imag.fill(0);
    for (const step of steps) {
      const phase = -2 * k * step.heightUm * 1e-3;
      const re = Math.cos(phase) - 1, im = Math.sin(phase);
      for (let j = 0; j < count; j++) {
        const a = prefixAt(integrateReal[j], step.rightUm) - prefixAt(integrateReal[j], step.leftUm);
        const b = prefixAt(integrateImag[j], step.rightUm) - prefixAt(integrateImag[j], step.leftUm);
        deltaField.real[j] += a * re - b * im;
        deltaField.imag[j] += a * im + b * re;
      }
    }
    return {
      real: background.real.map((value, j) => value + deltaField.real[j]),
      imag: background.imag.map((value, j) => value + deltaField.imag[j])
    };
  };
  return {
    slitNodesMm: slitNodes, slitPitchMm, illumination, reflected, withSteps, prepareOpenSpectrum,
    magnification, illuminationRadius, imagingRadius, pupilCount: pupil.length, returnSlitSurface: returning.id
  };
}

/** Fraunhofer spectrum at the camera coordinates mapped by the actual detection relay. */
export function projectReturnSlitToCamera(route: Route, detectorSurface: number, wavelengthNm: number,
  index: InterferometerIndex, roundTrip: ReturnType<typeof calculatePrescriptionSlitRoundTrip>, cameraYmm: number[],
  openSpectrum?: (frequency: number) => { real: number; imag: number }) {
  const tracer = buildInterferometerTrace(route, wavelengthNm, index);
  const slit = tracer.surfaces.find(surface => surface.id === roundTrip.returnSlitSurface);
  if (!slit) throw new Error('The return slit is missing from the camera route.');
  const axis = new Vector3(0, 1, 0).transformDirection(slit.frame);
  const ignored = new Set(tracer.surfaces.map(surface => surface.id));
  const waveNumber = index('AIR', wavelengthNm) / (wavelengthNm * 1e-6);
  const mapping = Array.from({ length: 257 }, (_, i) => {
    const angle = (i / 128 - 1) * 0.065;
    const direction = slit.normal.clone().multiplyScalar(Math.cos(angle)).addScaledVector(axis, Math.sin(angle));
    const ray = tracer.trace(slit.id, detectorSurface, slit.position, direction, ignored);
    return ray ? { y: ray.y, frequency: waveNumber * Math.sin(angle) } : null;
  }).filter(point => point !== null).sort((a, b) => a.y - b.y);
  const cameraFrequencies = cameraYmm.map(y => {
    const upper = mapping.findIndex(point => point.y >= y);
    if (upper <= 0) return NaN;
    const a = mapping[upper - 1], b = mapping[upper];
    return a.frequency + (y - a.y) / (b.y - a.y) * (b.frequency - a.frequency);
  });
  const sampleCount = roundTrip.slitNodesMm.length;
  // Only the numerator is a Fourier transform of a finite-width slit. Its
  // fourth derivative is bounded by (2π halfWidth)^4 times integrated |field|.
  // Interpolate it on a uniform grid; divide by the exact open field afterwards.
  const valid = cameraFrequencies.filter(Number.isFinite);
  if (!valid.length) throw new Error('The return slit does not reach the camera.');
  const halfWidth = Math.max(...roundTrip.slitNodesMm.map(Math.abs));
  const spacing = 0.025 / (2 * Math.PI * halfWidth);
  const origin = Math.min(...valid) - 2 * spacing;
  const grid = Array.from({ length: Math.ceil((Math.max(...valid) - origin) / spacing) + 4 }, (_, i) => origin + i * spacing);
  const cosine = new Float64Array(grid.length * sampleCount);
  const sine = new Float64Array(cosine.length);
  for (const [pixel, frequency] of grid.entries()) {
    for (let i = 0; i < sampleCount; i++) {
      const phase = -2 * Math.PI * frequency * roundTrip.slitNodesMm[i];
      cosine[pixel * sampleCount + i] = Math.cos(phase) * roundTrip.slitPitchMm;
      sine[pixel * sampleCount + i] = Math.sin(phase) * roundTrip.slitPitchMm;
    }
  }
  const addresses = cameraFrequencies.map(f => {
    if (!Number.isFinite(f)) return null;
    const ix = (f - origin) / spacing, floor = Math.floor(ix), t = ix - floor;
    return {
      start: floor - 1, weights: [-t * (t - 1) * (t - 2) / 6, (t + 1) * (t - 1) * (t - 2) / 2,
      -(t + 1) * t * (t - 2) / 2, (t + 1) * t * (t - 1) / 6]
    };
  });
  const open = openSpectrum ? cameraFrequencies.map(frequency => Number.isFinite(frequency)
    ? openSpectrum(frequency) : { real: 0, imag: 0 }) : [];
  const largestOpenPower = open.reduce((max, value) => Math.max(max, value.real ** 2 + value.imag ** 2), 0);
  const project = (field: LineField): LineField => {
    const real: number[] = [], imag: number[] = [];
    for (let pixel = 0; pixel < grid.length; pixel++) {
      let re = 0, im = 0;
      for (let i = 0; i < sampleCount; i++) {
        const address = pixel * sampleCount + i;
        re += field.real[i] * cosine[address] - field.imag[i] * sine[address];
        im += field.real[i] * sine[address] + field.imag[i] * cosine[address];
      }
      real.push(re);
      imag.push(im);
    }
    const interpolate = (v: number[]) => addresses.map(a => a ? a.weights[0] * v[a.start] + a.weights[1] * v[a.start + 1] + a.weights[2] * v[a.start + 2] + a.weights[3] * v[a.start + 3] : 0);
    return { real: interpolate(real), imag: interpolate(imag) };
  };
  return Object.assign(project, {
    // One upload per diffraction wavelength, shared by every pattern and X position.
    projectionBuffers(reference: Float64Array, measurement: Float64Array, real: Float64Array, imag: Float64Array) {
      if (!openSpectrum || !(largestOpenPower > 0) || !Number.isFinite(largestOpenPower)) {
        throw new Error('The open-slit reference does not reach the sampled detector.');
      }
      const fourier = new Float64Array(2 * cosine.length);
      for (let i = 0; i < grid.length; i++) {
        const start = i * sampleCount;
        fourier.set(cosine.subarray(start, start + sampleCount), 2 * start);
        fourier.set(sine.subarray(start, start + sampleCount), 2 * start + sampleCount);
      }
      const samples = new Float64Array(addresses.length * 11);
      for (let i = 0; i < addresses.length; i++) {
        const a = addresses[i], start = i * 11;
        if (a) {
          samples[start] = a.start;
          samples.set(a.weights, start + 1);
          samples[start + 5] = open[i].real;
          samples[start + 6] = open[i].imag;
        }
        samples[start + 7] = reference[i];
        samples[start + 8] = measurement[i];
        samples[start + 9] = real[i];
        samples[start + 10] = imag[i];
      }
      return { fourier, samples, minOpenPower: largestOpenPower * 1e-12 };
    },
    normalized(field: LineField): LineField {
      if (!openSpectrum) throw new Error('The complex open-slit reference is required.');
      if (!(largestOpenPower > 0) || !Number.isFinite(largestOpenPower)) throw new Error('The open-slit reference does not reach the sampled detector.');
      const projected = project(field);
      for (const [i, value] of open.entries()) {
        const power = value.real ** 2 + value.imag ** 2;
        const re = projected.real[i], im = projected.imag[i];
        projected.real[i] = power > largestOpenPower * 1e-12 ? (re * value.real + im * value.imag) / power : 0;
        projected.imag[i] = power > largestOpenPower * 1e-12 ? (im * value.real - re * value.imag) / power : 0;
      }
      return projected;
    }
  });
}
