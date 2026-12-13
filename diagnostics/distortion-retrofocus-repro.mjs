import { clearFourthSurface, meridionalReference, paraxialFocalLength } from './analysis-verification/meridional-reference.mjs';
import { parseSavedInput } from './analysis-verification/saved-input.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const inputPath = path.join(root, 'tests/fixtures/retrofocus-angle.json');
const input = parseSavedInput(fs.readFileSync(inputPath, 'utf8'));
globalThis.self = new EventTarget();
const { default: init, run_native_distortion_wasm_json } = await import('../rust-wasm/pkg/surface_origins.js');
await init({ module_or_path: fs.readFileSync(path.join(root, 'rust-wasm', 'pkg', 'surface_origins_bg.wasm')) });

const maxAngle = Math.max(...input.object.map((row) => Math.abs(Number(row.yHeightAngle) || 0)));
const step = Math.ceil(maxAngle / 25);
const fields = [];
for (let angle = maxAngle * 0.001; angle <= maxAngle + 1e-9; angle += step) {
  fields.push(Number(angle.toFixed(6)));
}
if (fields.at(-1) !== maxAngle) fields.push(maxAngle);

assert.equal(maxAngle, 46);
assert.equal(input.source.length, 3);
const efl = paraxialFocalLength(input.opticalSystem);
const summaries = [];
for (const source of input.source) {
  const request = {
    opticalSystemRows: input.opticalSystem,
    sourceRows: input.source,
    objectRows: input.object,
    fieldSamples: fields,
    heightMode: false,
    wavelength: source.wavelength,
    distortionMetric: 'chief-ray',
  };
  const result = run_native_distortion_wasm_json(JSON.stringify(request));
  const openRows = clearFourthSurface(input.opticalSystem);
  const open = run_native_distortion_wasm_json(JSON.stringify({ ...request, opticalSystemRows: openRows }));
  assert.equal(result.fieldValues.length, fields.length, `field count at ${source.wavelength} um`);
  assert.equal(result.realHeights.length, fields.length, `real-height count at ${source.wavelength} um`);
  assert.equal(result.distortionPercent.length, fields.length, `distortion count at ${source.wavelength} um`);
  let maxErrorMm = 0;
  for (const [i, field] of fields.entries()) {
    const ref = meridionalReference(input.opticalSystem, source.wavelength, field);
    assert.deepEqual(ref.clipped, field === 46 ? [4] : [], `clipped surfaces at ${field}°`);
    assert.deepEqual(meridionalReference(openRows, source.wavelength, field).clipped, []);
    const ideal = efl * Math.tan(field * Math.PI / 180);
    const expectedPercent = 100 * (ref.imageY - ideal) / ideal;
    for (const traced of [result, open]) {
      const y = traced.realHeights[i], percent = traced.distortionPercent[i];
      if (traced === result && ref.clipped.length) {
        assert.equal(y, null, 'a blocked chief ray must not be reported as measured');
        assert.equal(percent, null);
        continue;
      }
      assert.ok(Number.isFinite(y) && Number.isFinite(percent), `missing ray at ${field}°`);
      assert.ok(Math.abs(ideal - traced.idealHeights[i]) < 1e-12);
      assert.ok(Math.abs(y - ref.imageY) < 1e-6, `chief-ray mismatch at ${field}°`);
      assert.ok(Math.abs(percent - expectedPercent) < 0.0002, `distortion mismatch at ${field}°`);
      maxErrorMm = Math.max(maxErrorMm, Math.abs(y - ref.imageY));
      if (i) assert.ok(y > traced.realHeights[i-1], `image-height reversal at ${field}°`);
    }
  }
  summaries.push({
    maxErrorMm,
    blockedAtDeg: 46,
    clearApertureLastPercent: open.distortionPercent.at(-1),
    wavelengthUm: source.wavelength,
    points: fields.length,
    minFieldDeg: fields[0],
    maxFieldDeg: fields.at(-1),
    firstDistortionPercent: result.distortionPercent[0],
    lastDistortionPercent: result.distortionPercent.at(-1),
    backend: result.backend,
  });
}

console.log(JSON.stringify({ ok: true, case: path.basename(inputPath), summaries }, null, 2));
