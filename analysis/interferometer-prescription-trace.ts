import { Matrix4, Vector3 } from 'three';
import { calculateGlassRefractiveIndex, getGlassDataWithSellmeier } from '../data/glass';
import { resolveOptalixLayout, type OptalixInterferometerPrescription } from '../import-export/optalix-interferometer';
import { interpolateSpectrum } from './broadband-spectrum';

type Layout = ReturnType<typeof resolveOptalixLayout>;
type Prescription = OptalixInterferometerPrescription['routes'][number];
export type InterferometerIndex = (material: string, wavelengthNm: number) => number;
export type AirIndexTable = Array<{ wavelengthNm: number; value: number }>;

export function catalogInterferometerIndex(material: string, wavelengthNm: number): number {
  if (material === 'AIR') return 1;
  const glass = getGlassDataWithSellmeier(material);
  if (!glass) throw new Error(`Missing dispersion for ${material}.`);
  return calculateGlassRefractiveIndex(glass, wavelengthNm / 1000);
}

export function interferometerIndex(air?: AirIndexTable): InterferometerIndex {
  return (material, wavelengthNm) => material === 'AIR' && air?.length
    ? interpolateSpectrum(air, wavelengthNm, point => point.value, NaN)
    : catalogInterferometerIndex(material, wavelengthNm);
}

export function interferometerFace(surface: Layout[number]) {
  if (surface.asphere && surface.asphere.mode !== 'none') {
    throw new Error(`S${surface.id} (${surface.label}) is aspheric. The connected broadband scan does not support this surface.`);
  }
  const fields = surface.fields;
  const type = fields.get('SUT')?.[0] ?? 'S';
  const curvatureY = Number(fields.get('CUY')?.[0] ?? 0);
  const curvatureX = type.includes('A') ? Number(fields.get('CUX')?.[0] ?? curvatureY) : curvatureY;
  const aperture = fields.get('APE');
  const semix = Number(fields.get('REX')?.[0] ?? fields.get('CIR')?.[0] ?? aperture?.[1] ?? Infinity);
  const semiy = Number(fields.get('REY')?.[0] ?? fields.get('CIR')?.[0] ?? aperture?.[2] ?? Infinity);
  const rectangular = fields.get('APT')?.[0] === 'REC' || (!fields.has('APT') && !fields.has('CIR') && aperture?.[6] === '2');
  const material = fields.get('GLA')?.[0] ?? 'AIR';
  return {
    ...surface, inverse: new Matrix4().copy(surface.frame).invert(), curvatureX, curvatureY, semix, semiy, rectangular,
    mirror: type.includes('M'), material,
    grooveDensity: Number(fields.get('GRY')?.[0] ?? 0), order: Number(fields.get('HOR')?.[0] ?? 0),
  };
}

function surfaceData(surface: Layout[number], wavelengthNm: number, index: InterferometerIndex) {
  const face=interferometerFace(surface);
  const value=index(face.material,wavelengthNm);
  if(!Number.isFinite(value)||value<=0)throw Error('Invalid refractive index at S'+surface.id+' and '+wavelengthNm+' nm.');
  return {...face,index:value};
}

type Surface = ReturnType<typeof surfaceData>;
export function slitCrossings(surfaces: Surface[]) {
  const marked=surfaces.filter(s=>s.fields.get('ROLE')?.[0]==='slit');
  return marked.length ? marked : surfaces.filter(s=>s.rectangular && s.semiy<0.025);
}

function intersect(surface: Surface, position: Vector3, direction: Vector3) {
  const origin = position.clone().applyMatrix4(surface.inverse);
  const ray = direction.clone().transformDirection(surface.inverse);
  let distance = -origin.z / ray.z;
  let x = 0, y = 0, dx = 0, dy = 0;
  const a = surface.curvatureX, b = surface.curvatureY;
  for (let step = 0; step < 12; step++) {
    x = origin.x + distance * ray.x;
    y = origin.y + distance * ray.y;
    const rootSquared = 1 - (a * x) ** 2 - (b * y) ** 2;
    if (!(rootSquared > 0)) return null;
    const root = Math.sqrt(rootSquared);
    const numerator = a * x * x + b * y * y;
    const denom = 1 + root;
    dx = 2 * a * x / denom + numerator * a * a * x / (root * denom * denom);
    dy = 2 * b * y / denom + numerator * b * b * y / (root * denom * denom);
    const delta = (origin.z + distance * ray.z - numerator / denom) / (ray.z - dx * ray.x - dy * ray.y);
    if (!Number.isFinite(delta)) return null;
    if (Math.abs(delta) < 1e-10) {
      return { x, y, distance, normal: new Vector3(-dx, -dy, 1).transformDirection(surface.frame) };
    }
    distance -= delta;
  }
  return null;
}

export function buildInterferometerTrace(route: Prescription, wavelengthNm: number, index: InterferometerIndex = catalogInterferometerIndex) {
  const surfaces = resolveOptalixLayout(route).map(surface => surfaceData(surface, wavelengthNm, index));
  const positions = new Map(surfaces.map((surface, i) => [surface.id, i]));
  return {
    surfaces,
    trace(from: number, to: number, start: Vector3, incident: Vector3, waveMasks: ReadonlySet<number> = new Set(),
      allowNonForward = false, onHit?: (surfaceIndex:number, point:Vector3, clipped:boolean)=>void) {
      const first = positions.get(from), last = positions.get(to);
      if (first === undefined || last === undefined || first >= last) throw new Error('Invalid interferometer surface interval.');
      const point = start.clone(), direction = incident.clone().normalize();
      let oplMm = 0, gratingPhaseCycles = 0, x = 0, y = 0;
      let forward = true;
      for (let i = first + 1; i <= last; i++) {
        const surface = surfaces[i];
        const hit = intersect(surface, point, direction);
        if (!hit) return null;
        if (hit.distance < -1e-7) {
          forward = false;
          if (!allowNonForward) return null;
        }
        ({ x, y } = hit);
        const ax = Math.abs(x) / surface.semix, ay = Math.abs(y) / surface.semiy;
        const clipped = !waveMasks.has(surface.id) && (surface.rectangular ? Math.max(ax, ay) : ax * ax + ay * ay) > 1 + 1e-9;
        if (onHit) onHit(i,point.clone().addScaledVector(direction,hit.distance),clipped);
        if (clipped) return null;
        const nBefore = surfaces[i - 1].index;
        oplMm += nBefore * hit.distance;
        point.addScaledVector(direction, hit.distance);
        if (i === last) break;
        const normal = hit.normal;
        if (surface.mirror && surface.order && surface.grooveDensity) {
          const local = direction.clone().transformDirection(surface.inverse);
          const shift = surface.order * surface.grooveDensity;
          const spatialFrequency = (local.y > 0 ? -1 : 1) * shift;
          local.y += spatialFrequency * wavelengthNm * 1e-6;
          const remaining = 1 - local.x * local.x - local.y * local.y;
          if (remaining < 0) return null;
          local.z = -Math.sign(local.z) * Math.sqrt(remaining);
          direction.copy(local.transformDirection(surface.frame));
          gratingPhaseCycles += spatialFrequency * y;
        } else if (surface.mirror) {
          direction.reflect(normal);
        } else {
          if (direction.dot(normal) > 0) normal.negate();
          const cosine = -direction.dot(normal), ratio = nBefore / surface.index;
          const root = 1 - ratio * ratio * (1 - cosine * cosine);
          if (root < 0) return null;
          direction.multiplyScalar(ratio).addScaledVector(normal, ratio * cosine - Math.sqrt(root)).normalize();
        }
      }
      return { point, direction, x, y, forward, oplMm, gratingPhaseCycles, phaseCycles: oplMm / (wavelengthNm * 1e-6) + gratingPhaseCycles };
    },
  };
}

export function sampleComplexPupil(
  rays: Array<{ oplMm: number; point: Vector3 } | null>,
  referencePoint: Vector3,
  wavelengthNm: number,
  mediumIndex = 1,
  referenceSign: 1 | -1 = 1,
) {
  const chief = rays[Math.floor(rays.length / 2)];
  if (!chief) throw new Error('The chief ray misses the pupil reference surface.');
  const chiefDistance = chief.point.distanceTo(referencePoint);
  return rays.map(ray => {
    if (!ray) return { real: 0, imag: 0, opdMm: null };
    const opdMm = ray.oplMm - chief.oplMm + referenceSign * mediumIndex * (ray.point.distanceTo(referencePoint) - chiefDistance);
    const phase = 2 * Math.PI * opdMm / (wavelengthNm * 1e-6);
    return { real: Math.cos(phase), imag: Math.sin(phase), opdMm };
  });
}

export function traceCameraLine(
  route: Prescription,
  detectorSurface: number,
  wavelengthNm: number,
  detectorPositionsMm: number[],
  index?: InterferometerIndex,
  waveMasks: ReadonlySet<number> = new Set(),
  detectorXMm = 0,
) {
  const raytrace = buildInterferometerTrace(route, wavelengthNm, index);
  const stop = raytrace.surfaces[0];
  const ignoredApertures = new Set(raytrace.surfaces.map(surface => surface.id));
  const direction = stop.normal;
  let pupilX = 0;
  const trace = (pupilMm: number, masks: ReadonlySet<number>, aiming = false, x = pupilX) => raytrace.trace(stop.id, detectorSurface,
    new Vector3(x, pupilMm, 0).applyMatrix4(stop.frame), direction, masks, aiming);
  if (detectorXMm !== 0) {
    const chief = trace(0, ignoredApertures, true);
    const offset = trace(0, ignoredApertures, true, 0.001);
    if (!chief || !offset || Math.abs(offset.x - chief.x) < 1e-12) throw new Error('Unable to aim the sagittal camera samples.');
    pupilX = 0.001 * (detectorXMm - chief.x) / (offset.x - chief.x);
  }
  const samples = Array.from({ length: 129 }, (_, i) => {
    const pupil = (i / 64 - 1) * stop.semiy;
    const ray = trace(pupil, ignoredApertures, true);
    return ray ? { pupil, y: ray.y } : null;
  });
  const brackets = samples.flatMap((point, i) => point && samples[i + 1] ? [[point, samples[i + 1]!] as const] : []);
  return detectorPositionsMm.map(y => {
    const pair = brackets.find(([a, b]) => (y - a.y) * (y - b.y) <= 0 && a.y !== b.y);
    if (!pair) return null;
    let [a, b] = pair;
    let pupil = a.pupil;
    for (let i = 0; i < 20; i++) {
      pupil = a.pupil + (b.pupil - a.pupil) * (y - a.y) / (b.y - a.y);
      const ray = trace(pupil, ignoredApertures, true);
      if (!ray) return null;
      const residual = ray.y - y;
      if (Math.abs(residual) < 1e-8) {
        let x = pupilX;
        if (detectorXMm !== 0) {
          const displaced = trace(pupil, ignoredApertures, true, x + 0.001);
          if (!displaced || Math.abs(displaced.x - ray.x) < 1e-12) return null;
          x += 0.001 * (detectorXMm - ray.x) / (displaced.x - ray.x);
        }
        const physical = trace(pupil, waveMasks, false, x);
        return physical ? { ...physical, pupilMm: pupil } : null;
      }
      if (residual * (a.y - y) > 0) a = { pupil, y: ray.y };
      else b = { pupil, y: ray.y };
    }
    return null;
  });
}

export function summarizeInterferometerWavelength(
  prescription: OptalixInterferometerPrescription, wavelengthNm: number, air?: AirIndexTable,
) {
  const index = interferometerIndex(air);
  const camera = prescription.detectorSurface;
  return prescription.routes.map(route => {
    const tracer = buildInterferometerTrace(route, wavelengthNm, index);
    const stop = tracer.surfaces[0];
    const sensor = tracer.surfaces.find(surface => surface.id === camera)!;
    const measurementMasks = tracer.surfaces.filter(surface => surface.rectangular && surface.semiy < 0.025);
    const maskedSurfaces = new Set(measurementMasks.map(surface => surface.id));
    const launch = (y: number) => new Vector3(0, y, 0).applyMatrix4(stop.frame);
    const exitSurface = tracer.surfaces[tracer.surfaces.findIndex(surface => surface.id === camera) - 1];
    const pupil = exitSurface && Array.from({ length: 65 }, (_, i) => tracer.trace(
      stop.id, exitSurface.id, launch((i / 32 - 1) * stop.semiy), stop.normal, maskedSurfaces,
    ));
    const openGeometry = new Set(tracer.surfaces.map(surface => surface.id));
    const nominalChief = tracer.trace(stop.id, camera, stop.position, stop.normal, openGeometry, true);
    const center = nominalChief ? new Vector3(0, nominalChief.y, 0).applyMatrix4(sensor.frame) : undefined;
    const complexPupil = pupil?.[32] && center
      ? sampleComplexPupil(pupil, center, wavelengthNm, exitSurface.index) : undefined;
    return { setting: route.setting, nominalChief, complexPupil, slitSurfaces: [...maskedSurfaces] };
  });
}
/** Inverse ray map on one detector row. Refine clipping transitions before
 * interpolating optical path, so an aperture edge is never interpolated across. */
export function sampleCameraRow(route: Prescription, detector: number, wave: number, ys: number[],
  cameraX: number, index: InterferometerIndex, masks: ReadonlySet<number>, extendPhase = false) {
  const model = buildInterferometerTrace(route, wave, index);
  const stop = model.surfaces[0];
  const all = new Set(model.surfaces.map(s => s.id));
  const launch = (x: number, y: number, exclusions: ReadonlySet<number> = all, aiming = true) =>
    model.trace(stop.id, detector, new Vector3(x, y, 0).applyMatrix4(stop.frame), stop.normal, exclusions, aiming);
  const step = 0.0001;
  const at = (py: number) => {
    const axis = launch(0, py), dx = launch(step, py);
    if (!axis || !dx || Math.abs(dx.x - axis.x) < 1e-12) throw new Error('Singular camera row map.');
    const px = (cameraX - axis.x) * step / (dx.x - axis.x);
    const ray = launch(px, py), rx = launch(px + step, py), ry = launch(px, py + step);
    if (!ray || !rx || !ry) throw new Error('Invalid camera derivative.');
    const determinant = ((rx.x - ray.x) * (ry.y - ray.y) - (ry.x - ray.x) * (rx.y - ray.y)) / (step * step);
    if (Math.abs(determinant) < 1e-10) throw new Error('Camera pupil map is singular.');
    const inside = stop.rectangular ? Math.max(Math.abs(px / stop.semix), Math.abs(py / stop.semiy)) <= 1 :
      (px / stop.semix) ** 2 + (py / stop.semiy) ** 2 <= 1 + 1e-12;
    return {
      y: ray.y, path: ray.phaseCycles * wave * 1e-6, gain: 1 / Math.sqrt(Math.abs(determinant)),
      accepted: inside && !!launch(px, py, masks, false), py
    };
  };
  const nodes = Array.from({ length: 257 }, (_, i) => at((i / 128 - 1) * stop.semiy));
  const edges: typeof nodes = [];
  for (let i = 1; i < nodes.length; i++) {
    let lo = nodes[i - 1], hi = nodes[i];
    if (lo.accepted === hi.accepted) continue;
    for (let j = 0; j < 21; j++) {
      const mid = at((lo.py + hi.py) / 2);
      if (mid.accepted === lo.accepted) lo = mid; else hi = mid;
    }
    edges.push(lo, hi);
  }
  const extra = extendPhase ? Array.from({ length: 32 }, (_, k) => [at(stop.semiy * (1 + (k + 1) / 128)), at(-stop.semiy * (1 + (k + 1) / 128))]).flat() : [];
  const sorted = [...extra, ...nodes].sort((a, b) => a.y - b.y);
  const clipped = [...nodes, ...edges].sort((a, b) => a.y - b.y);
  function upper(table: typeof nodes, y: number) {
    let lo = 0, hi = table.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (table[mid].y <= y) lo = mid + 1; else hi = mid; }
    return lo;
  }
  const path = new Float64Array(ys.length), gain = new Float64Array(ys.length);
  for (const [j, y] of ys.entries()) {
    const right = upper(clipped, y);
    const accepted = right > 0 && right < clipped.length && clipped[right - 1].accepted;
    if ((!accepted && !extendPhase) || y < sorted[0].y || y > sorted[sorted.length - 1].y) { path[j] = NaN; continue; }
    const i = Math.min(sorted.length - 4, Math.max(0, upper(sorted, y) - 2));
    const four = sorted.slice(i, i + 4);
    const anchor = four[1].path;
    path[j] = anchor;
    for (let a = 0; a < 4; a++) {
      let weight = 1;
      for (let b = 0; b < 4; b++) if (a !== b) weight *= (y - four[b].y) / (four[a].y - four[b].y);
      path[j] += weight * (four[a].path - anchor);
      if (accepted) gain[j] += weight * four[a].gain;
    }
  }
  return { path, gain };
}
