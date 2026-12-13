import { clearFourthSurface } from './analysis-verification/meridional-reference.mjs';
import { parseSavedInput } from './analysis-verification/saved-input.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
globalThis.self = new EventTarget();

// Initialize while the runtime is still recognizably Node, then add the small
// browser globals needed by the shared renderer helpers imported by the client.
const wasm = await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
const api = await wasm.preloadRustRayTracingWasm();
assert.ok(api, 'Rust ray-tracing WASM did not initialize');
const wasmService = await import('../core/wasm-service.ts');
wasmService.setWASMSystem({ backend: 'rust-wasm', isWASMReady: true, api });
const { runNativeGridDistortion } = await import('../src/desktop/ipc/client.ts');
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const cases = [
  {
    file: 'Examples/JPA1981042208_ex1.json',
    expectedMode: 'imageheight',
  },
  {
    file: 'tests/fixtures/retrofocus-angle.json',
    expectedMode: 'angle',
    blockedCorners: 4,
  },
  {
    file: 'tests/fixtures/retrofocus-angle.json',
    expectedMode: 'angle',
    clearAperture: true,
  },
];

const gridSize = 9;
const summaries = [];
for (const testCase of cases) {
  const inputPath = path.join(root, testCase.file);
  const input = parseSavedInput(fs.readFileSync(inputPath, 'utf8'));
  const result = await runNativeGridDistortion({
    opticalSystemRows: testCase.clearAperture ? clearFourthSurface(input.opticalSystem) : input.opticalSystem,
    sourceRows: input.source,
    objectRows: input.object,
    gridSize,
    wavelength: 0.5875618,
  });

  const pointCount = gridSize * gridSize;
  assert.equal(result.meta.gridFieldMode, testCase.expectedMode, `${testCase.file}: field mode`);
  assert.equal(result.realX.length, pointCount, `${testCase.file}: X point count`);
  assert.equal(result.realY.length, pointCount, `${testCase.file}: Y point count`);
  assert.equal(result.meta.missingFieldFallbackCount, 0, `${testCase.file}: missing fields`);
  const corners = testCase.blockedCorners ?? 0;
  assert.equal(result.meta.directChiefRayCount, pointCount);
  assert.equal(result.meta.spotFallbackChiefRayCount, corners);
  assert.equal(result.meta.radialWasmChiefRayCount, pointCount - corners, `${testCase.file}: radial chief-ray coverage`);
  result.realX.forEach((value, index) => assert.ok(Number.isFinite(value), `${testCase.file}: invalid X at ${index}`));
  result.realY.forEach((value, index) => assert.ok(Number.isFinite(value), `${testCase.file}: invalid Y at ${index}`));

  let maxSymmetryErrorMm = 0;
  let maxQuarterTurnSymmetryErrorMm = 0;
  let maxAxisExchangeErrorMm = 0;
  for (let index = 0; index < pointCount; index += 1) {
    const opposite = pointCount - 1 - index;
    maxSymmetryErrorMm = Math.max(
      maxSymmetryErrorMm,
      Math.abs(result.realX[index] + result.realX[opposite]),
      Math.abs(result.realY[index] + result.realY[opposite]),
    );
    const row = Math.floor(index / gridSize);
    const column = index % gridSize;
    const quarterTurn = column * gridSize + (gridSize - 1 - row);
    const transposed = column * gridSize + row;
    maxQuarterTurnSymmetryErrorMm = Math.max(
      maxQuarterTurnSymmetryErrorMm,
      Math.abs(result.realX[quarterTurn] + result.realY[index]),
      Math.abs(result.realY[quarterTurn] - result.realX[index]),
    );
    maxAxisExchangeErrorMm = Math.max(
      maxAxisExchangeErrorMm,
      Math.abs(result.realX[transposed] - result.realY[index]),
      Math.abs(result.realY[transposed] - result.realX[index]),
    );
  }
  assert.ok(maxSymmetryErrorMm < 1e-8, `${testCase.file}: broken central symmetry`);
  assert.ok(maxQuarterTurnSymmetryErrorMm < 1e-8, `${testCase.file}: broken quarter-turn symmetry`);
  assert.ok(maxAxisExchangeErrorMm < 1e-8, `${testCase.file}: broken X/Y symmetry`);

  for (let y = 0; y < gridSize; y += 1) {
    for (let x = 1; x < gridSize; x += 1) {
      const previous = y * gridSize + x - 1;
      const current = y * gridSize + x;
      assert.ok(result.realX[current] > result.realX[previous], `${testCase.file}: non-monotonic row ${y}`);
    }
  }
  for (let x = 0; x < gridSize; x += 1) {
    for (let y = 1; y < gridSize; y += 1) {
      const previous = (y - 1) * gridSize + x;
      const current = y * gridSize + x;
      assert.ok(result.realY[current] > result.realY[previous], `${testCase.file}: non-monotonic column ${x}`);
    }
  }

  summaries.push({
    case: testCase.file,
    openedFourthSurface: Boolean(testCase.clearAperture),
    mode: result.meta.gridFieldMode,
    points: pointCount,
    maxSymmetryErrorMm,
    maxQuarterTurnSymmetryErrorMm,
    maxAxisExchangeErrorMm,
    radialChiefRays: result.meta.radialWasmChiefRayCount,
    exactFallbackChiefRays: result.meta.exactWasmChiefRayCount,
    spotFallbackChiefRays: result.meta.spotFallbackChiefRayCount,
  });
}

console.log(JSON.stringify({ ok: true, summaries }, null, 2));
