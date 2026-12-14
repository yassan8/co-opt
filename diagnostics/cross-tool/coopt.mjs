import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as core from '../../rust-wasm/pkg/surface_origins.js';
import { dimensionalSeidel, paraxialAtInfinity, launchPupilRays, hexapolarPupil, spotRadii } from '../../src/analysis/normalized-rays.mjs';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
export const cases = read('cases.json');
export const shapes = read('prescriptions.json');
const wasm = readFileSync(new URL('../../rust-wasm/pkg/surface_origins_bg.wasm', import.meta.url));
export const instance = core.initSync({ module: wasm });

export function lensRows(id, wavelengthIndex) {
  const spec = cases.systems[id], { shape, imageRadius } = shapes[id];
  const rows = shape.map(([radius, thickness, conic, indices], i) => ({
    id: i + 1, 'object type': i + 1 === spec.stop ? 'Stop' : 'Standard',
    surfType: conic ? 'Aspheric even' : 'Spherical', radius: radius ?? 'Infinity', thickness, conic,
    material: spec.glasses[i].split('/')[0].toUpperCase(), __cooptResolvedRindex: indices[wavelengthIndex],
  }));
  const image = { id: rows.length + 1, 'object type': 'Image', surfType: 'Spherical',
    radius: imageRadius ?? 'Infinity', thickness: 0, material: 'AIR', __cooptResolvedRindex: 1 };
  return { rows, image };
}

function evaluate(id, spec) {
  const { rows, image } = lensRows(id, spec.primary);
  const pupil = paraxialAtInfinity(core, rows, spec.stop, spec);
  const maxField = Math.max(...spec.fields);
  const lagrange = -pupil.epd / 2 * Math.tan(maxField * Math.PI / 180);
  const first = cases.columns.map(key => ({ ...pupil, lagrange })[key]);
  const rays = launchPupilRays(core, [...rows, image], pupil, spec.waves[spec.primary],
    cases.realRaysHyPxPy.map(([h, x, y]) => [h * maxField, x, y]));
  const samples = hexapolarPupil(cases.spot.rings);
  // Only the telescope has an obscuration, concentric and in its entrance pupil.
  // The geometrical chief intercept remains the reference even when masked.
  const clear = ([x, y]) => Math.hypot(x, y) * pupil.epd / 2 >= (spec.obscurationRadius ?? 0);
  const transmitted = cases.realRaysHyPxPy.map(([, x, y]) => clear([x, y]));
  const primarySpots = [];
  const spots = spec.fields.flatMap(field => spec.waves.map((wl, wi) => {
    const surfaces = [...lensRows(id, wi).rows, image];
    const hits = launchPupilRays(core, surfaces, pupil, wl, samples.map(([x, y]) => [field, x, y]));
    const [chief] = launchPupilRays(core, [...rows, image], pupil, spec.waves[spec.primary], [[field,0,0]]);
    primarySpots.push([field, wl, ...spotRadii(hits, samples.map(clear), chief)]);
    return [field, wl, ...spotRadii(hits, samples.map(clear))];
  }));
  const profile = rows.map((row, i) => ({ ...row, indices: shapes[id].shape[i][3] }));
  const seidel = dimensionalSeidel(profile, pupil, maxField, spec.primary);
  return { first, rays, transmitted, spots, primarySpots, seidel };
}

export function run() {
  const systems = {};
  for (const [id, spec] of Object.entries(cases.systems)) systems[id] = evaluate(id, spec);
  return { engine: 'co-opt Rust/WASM', sha256: createHash('sha256').update(wasm).digest('hex'), systems };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = run();
  writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  for (const [id, data] of Object.entries(result.systems)) console.log(id, data.first, data.rays[0]);
}
