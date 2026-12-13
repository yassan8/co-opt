import assert from 'node:assert/strict';
import { appendSummary, opticsReport } from './summary.mjs';
import { rmsLimits, inputs, finiteClose, waveCases, verifyWave, verifyMtf } from './references.mjs';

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
const wavefront = [];
let phase = '入力の照合';
let mtf;
try {
  const { model, conditions } = inputs(full);
  for (const expected of waveCases) {
    const { configurationId, field, wavelengthNm, gridSize, referenceMode } = expected.conditions;
    phase = '波面RMS・構成' + configurationId + '・Field ' + field;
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
    const rawDifference = finiteClose(r.rmsWaves, rms, rmsLimits.reconstructed, 'RMS reconstructed from raw OPD (waves)');
    const difference = verifyWave(r.rmsWaves, r.hitCount, expected);
    wavefront.push({ configurationId, field, wavelengthNm, rmsWaves:r.rmsWaves, valid:r.hitCount,
      expectedRms:expected.rmsWaves, difference, rawDifference });
  }
  assert.equal(wavefront.length, 4);
  phase = 'MTF';
  mtf = verifyMtf(await runFieldMtf({ model, conditions }, () => null, 900000, {}), full);
  phase = null;
  console.log(JSON.stringify({ wavefront, mtf }, null, 2));
} finally {
  appendSummary(opticsReport({ wavefront, mtf, phase }, rmsLimits));
}
