// Cross-check the field-curvature batch against complete ray paths. Both
// calculations use co-opt's surfaces, but the check independently aims,
// finds the pupil limits, and projects the final two hits to best focus.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSavedInput } from './analysis-verification/saved-input.mjs';

const fixture = '../Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
const model = parseSavedInput(readFileSync(new URL(fixture, import.meta.url), 'utf8'));
const wide = model.configurations.configurations.find(c => String(c.id) === String(model.configurations.activeConfigId));
assert.match(wide.name, /^Wide/);
const { opticalSystem: rows, source, object } = wide;
assert.equal(object.at(-1).position, 'ImageHeight');
assert.equal(object.at(-1).yHeightAngle, 21.633);
const primary = source.find(s => s.primary).wavelength;
assert.equal(primary, 0.5875618);
const count = 201;
const stop = 14, image = 39;
const toleranceMm = { aim: 1e-8, focus: 1e-5 };

globalThis.self = new EventTarget();
const wasm = await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
const api = await wasm.preloadRustRayTracingWasm();
assert.ok(api?.solve_image_height_fans_with_meta && api.trace_astigmatism_fans_with_meta);
const { setWASMSystem } = await import('../core/wasm-service.ts');
setWASMSystem({ backend: 'rust-wasm', isWASMReady: true, api });
for (const key of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  globalThis[key] = self[key].bind(self);
}
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: () => null, setItem() {}, removeItem() {},
} });
const { runNativeAstigmatism } = await import('../src/desktop/ipc/client.ts');
const { convertImageHeightToEffectiveObject } = await import('../optical/ray-renderer.ts');
const { traceAimedFanPaths, calculateSurfaceOrigins, solveRayOriginsToStopPointsWithRustMeta } =
  await import('../raytracing/core/ray-tracing.ts');
const center = calculateSurfaceOrigins(rows)[stop].origin;
const trace = rays => traceAimedFanPaths(rows, rays, image);
function aim(pos, dir, wavelength) {
  const origins = solveRayOriginsToStopPointsWithRustMeta(rows, [pos], [dir], [center], stop, wavelength, {
    maxIter: 18, tolMm: 1e-11, eps: 1e-4, maxStep: 5.0,
  });
  return { pos: origins[0], dir, wavelength };
}

function chiefAtHeight(y) {
  const seed = convertImageHeightToEffectiveObject(
    { position: 'ImageHeight', xHeightAngle: 0, yHeightAngle: y }, rows, primary, 'infinite',
    { validationTraceBackend: 'rust', disableWarmStartCache: true, disableSolveCache: true }
  );
  function trial(angle) {
    const ray = aim(seed.__cooptImageHeightSolve.chiefRay.origin,
      { x: 0, y: Math.sin(angle), z: Math.cos(angle) }, primary);
    const [path] = trace([ray, ray]);
    assert.ok(path, 'Reference chief missed at ' + y + ' mm');
    return { angle, ray, error: path[image].y - y, stopError: path[stop].y - center.y };
  }
  // Re-aim at the stop after each secant update to the field angle.
  let best = trial(seed.yHeightAngle * Math.PI / 180);
  let last = trial(best.angle - 1e-5);
  for (let i = 0; i < 8 && Math.abs(best.error) > 1e-10; ++i) {
    const delta = best.error * (best.angle - last.angle) / (best.error - last.error);
    [last, best] = [best, trial(best.angle - delta)];
  }
  assert.ok(Math.max(Math.abs(best.error), Math.abs(best.stopError)) < toleranceMm.aim);
  return best;
}

function referenceFocus(chief, wavelength) {
  const { dir } = chief;
  const axisRay = aim(chief.pos, dir, wavelength);
  // Scan the actual apertures with full paths + interval halving.
  const axes = [[0, dir.z, -dir.y], [0, -dir.z, dir.y], [1, 0, 0], [-1, 0, 0]];
  const shifted = (axis, r) => {
    const [x, y, z] = axes[axis];
    const p = axisRay.pos;
    return { pos: { x: p.x + r*x, y: p.y + r*y, z: p.z + r*z }, dir, wavelength };
  };
  const lo = axes.map(() => 0);
  const hi = axes.map(() => rows[1].semidia * 2);
  for (let step = 0; step < 34; ++step) {
    const mid = lo.map((v,i) => (v + hi[i])/2);
    const paths = trace(mid.map((t,i) => shifted(i,t)));
    paths.forEach((path,i) => { (path ? lo : hi)[i] = mid[i]; });
  }
  // For 101 rays and 256 rings, the selected axes use 13 odd radial
  // samples on each side. The marginal point is one ring inside the rim.
  const half = i => Array.from({ length:13 }, (_,k) => shifted(i, lo[i]*(2*k+1)/25*256/257));
  return ['y', 'x'].map((axis,i) => {
    const [main, ...fan] = trace([axisRay, ...half(i*2), ...half(i*2+1)]);
    const slope = p => (p[image][axis] - p[image-1][axis]) / (p[image].z - p[image-1].z);
    let cross = 0, square = 0;
    for (const path of fan) {
      const delta = slope(path) - slope(main);
      cross += (path[image][axis] - main[image][axis]) * delta;
      square += delta * delta;
    }
    return -cross / square;
  });
}

const start = performance.now();
const result = await runNativeAstigmatism({
  opticalSystemRows: rows, objectRows: object, sourceRows: source, surfaceIndex: image,
  pointCount: count, rayCount: 101, ringCount: 256, pattern: 'annular', wavelengthMode: 'all',
});
const elapsedMs = performance.now() - start;
assert.equal(result.stopSurface, stop);
assert.equal(result.targetSurface, image);
assert.equal(result.data.length, count * source.length);
let maxAim = 0, maxFocus = 0;
for (let i = 0; i < count; ++i) {
  const y = i * 21.633 / (count - 1);
  const chief = chiefAtHeight(y);
  maxAim = Math.max(maxAim, Math.abs(chief.error), Math.abs(chief.stopError));
  for (const { wavelength } of source) {
    const sample = result.data.find(s => s.wavelength === wavelength && Math.abs(s.fieldAngle-y) < 1e-8);
    const ref = referenceFocus(chief.ray, wavelength);
    for (const [axis,key] of ['meridionalDeviation', 'sagittalDeviation'].entries()) {
      assert.ok(Number.isFinite(sample?.[key]));
      const error = Math.abs(sample[key] - ref[axis]);
      assert.ok(error < toleranceMm.focus, [y, wavelength, key, sample[key], ref[axis]].join(' '));
      maxFocus = Math.max(maxFocus, error);
    }
  }
}
console.log(JSON.stringify({ model:wide.name, count, wavelengthsUm:result.wavelengths,
  elapsedMs, maxReferenceAimErrorMm:maxAim, maxFocusErrorMm:maxFocus, toleranceMm }, null, 2));
