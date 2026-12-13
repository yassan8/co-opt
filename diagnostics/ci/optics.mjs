import assert from 'node:assert/strict';
import { inputs, finiteClose, waveCases, verifyWave, verifyMtf } from './references.mjs';

// The production IPC client imports modules that also run in a WebView.
globalThis.self = new EventTarget();
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{
  getItem: () => null, setItem() {}, removeItem() {},
} });
const { runNativeOpdMap, runNativeOpdRmsWaves } = await import('../../src/desktop/ipc/client.ts');
const { runFieldMtf } = await import('../../src/commands/field-mtf-job.mjs');
const { primaryTraceRows } = await import('../../data/optical-subsystems.ts');
const full = process.argv.includes('--full');
const { model, conditions } = inputs(full);
const wavefront = [];
for (const expected of waveCases) {
  const { configurationId, field, wavelengthNm, gridSize, referenceMode } = expected.conditions;
  const config = model.configurations.configurations.find(c => String(c.id) === String(configurationId));
  const opticalSystemRows = primaryTraceRows(config) ?? config.opticalSystem;
  const surfaceIndex = opticalSystemRows.findLastIndex(row => row['object type'] === 'Image');
  assert.equal(surfaceIndex, 39);
  const request = {
    opticalSystemRows, objectRows: config.object, sourceRows: config.source, objectIndex:field - 1,
    wavelengthUm:wavelengthNm / 1000, opdReferenceWavelengthUm:wavelengthNm / 1000, surfaceIndex, gridSize,
    pupilRadiusMm:config.systemData.entrancePupilDiameterMm / 2,
    pupilSamplingMode:'entrance', pupilNormalizationMode:'fixed-entrance-pupil',
    referenceMode, opdDisplayMode:'raw', referenceSphereOptions:{referenceSphereWavelengthMode:'per-wavelength'},
  };
  const r = await runNativeOpdRmsWaves(request);
  assert.match(r.backend, /rust-wasm/);
  assert.equal(r.usedObjectIndex, field - 1);
  assert.equal(r.wavelengthUm, request.wavelengthUm);
  assert.equal(r.targetSurface, surfaceIndex);
  const pixels = (await runNativeOpdMap(request)).rawOpdGrid.flat().filter(Number.isFinite);
  assert.equal(pixels.length, expected.valid);
  const rms = Math.hypot(...pixels) / Math.sqrt(pixels.length);
  finiteClose(r.rmsWaves, rms, 1e-12, 'RMS reconstructed from raw OPD (waves)');
  verifyWave(r.rmsWaves, r.hitCount, expected);
  wavefront.push({ configurationId, field, wavelengthNm, rmsWaves:r.rmsWaves, valid:r.hitCount });
}
assert.equal(wavefront.length, 4);
const mtf = verifyMtf(await runFieldMtf({ model, conditions }, () => null, 900000, {}), full);
console.log(JSON.stringify({ wavefront, mtf }, null, 2));
