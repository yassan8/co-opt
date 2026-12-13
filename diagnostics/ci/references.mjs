import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const fixture = new URL('../../tests/fixtures/mtf-comparison/', import.meta.url);
export const read = name => readFileSync(new URL(name + '.json', fixture));
export const reference = JSON.parse(read('reference'));
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function inputs(full = false) {
  const model = read('model'), settings = read('conditions');
  assert.equal(sha256(model), reference.modelSha256, 'changed model requires a reviewed reference');
  assert.equal(sha256(settings), reference.conditionsSha256, 'changed evaluation conditions');
  const conditions = JSON.parse(settings);
  if (!full) conditions.sampling = [{ grid: 129, imageHeightsMm: [0, 14, 21.6] }];
  return { model: JSON.parse(model), conditions };
}

export function finiteClose(actual, expected, abs, name) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected) && Number.isFinite(abs) && abs >= 0,
    name + ': invalid or missing value');
  const delta = Math.abs(actual - expected);
  assert.ok(delta <= abs, name + ': ' + actual + ' vs ' + expected + ', |difference|=' + delta + ' > ' + abs);
  return delta;
}

export function verifyMtf(actual, full = false) {
  const { conditions } = inputs(full);
  const expected = new Map();
  for (const [id,h,g,m,s,f,a,t1,t2] of reference.mtf) {
    if (!full && !(g === 129 && conditions.sampling[0].imageHeightsMm.includes(h))) continue;
    const key = JSON.stringify([id,h,g,m,s,f]);
    assert.ok(!expected.has(key), 'duplicate MTF reference ' + key);
    expected.set(key, [a,t1,t2]);
  }
  const count = full ? 1808 : 48;
  assert.equal(expected.size, count);
  assert.equal(actual.records.length, count, 'incomplete MTF series');
  assert.deepEqual(actual.conditions, conditions, 'applied MTF conditions');
  assert.deepEqual(actual.resolvedSpectra, reference.resolvedSpectra, 'spectral lines or weights changed');
  let maximum = 0;
  for (const row of actual.records) {
    const key = JSON.stringify([row.configurationId,row.imageHeightMm,row.pupilGrid,row.method,row.spectrum,row.frequencyLpMm]);
    assert.ok(expected.has(key), 'unexpected or duplicate MTF row ' + key);
    const [angle,sagittal,tangential] = expected.get(key);
    expected.delete(key);
    finiteClose(row.fieldAngleDeg, angle, 1e-10, 'angle in degrees ' + key);
    maximum = Math.max(maximum,
      finiteClose(row.sagittal, sagittal, 1e-9, 'sagittal MTF ' + key),
      finiteClose(row.tangential, tangential, 1e-9, 'tangential MTF ' + key));
  }
  assert.equal(expected.size, 0);
  return { comparedValues: 2 * count, maxAbsoluteDifference: maximum, tolerance: 1e-9 };
}

export const rmsLimits = Object.freeze({ wave: 1e-8, reconstructed: 1e-12 });
export const waveCases = reference.wavefront.map(({ configurationId,field,rmsWaves,valid }) => ({
  conditions:{ configurationId, field, wavelengthNm:550, gridSize:33, referenceMode:'exit-pupil' },
  rmsWaves, valid,
}));
export function verifyWave(rms, valid, expected) {
  const where = JSON.stringify(expected.conditions);
  assert.equal(valid, expected.valid, 'valid pupil samples ' + where);
  return finiteClose(rms, expected.rmsWaves, rmsLimits.wave, 'RMS (waves) ' + where);
}
