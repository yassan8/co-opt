import assert from 'node:assert/strict';
import test from 'node:test';
import { inputs, reference, verifyMtf, verifyWave, waveCases } from './references.mjs';

test('optics checks fail closed for missing, duplicate or out-of-tolerance samples', () => {
  const { conditions } = inputs();
  const records = reference.mtf.filter(([,h,g]) => g === 129 && [0,14,21.6].includes(h)).map(
    ([configurationId,imageHeightMm,pupilGrid,method,spectrum,frequencyLpMm,fieldAngleDeg,sagittal,tangential]) =>
      ({configurationId,imageHeightMm,pupilGrid,method,spectrum,frequencyLpMm,fieldAngleDeg,sagittal,tangential}));
  const result = { records, conditions, resolvedSpectra:reference.resolvedSpectra };
  assert.equal(verifyMtf(result).comparedValues, 96);
  assert.throws(() => verifyMtf({...result,records:records.slice(1)}), /incomplete/);
  assert.throws(() => verifyMtf({...result,records:[records[1],...records.slice(1)]}), /duplicate/);
  assert.throws(() => verifyMtf({...result,resolvedSpectra:[]}), /spectral/);
  records[0].sagittal += 2e-9;
  assert.throws(() => verifyMtf(result), /sagittal/);
  records[0].sagittal = NaN;
  assert.throws(() => verifyMtf(result), /invalid/);
  const expected = waveCases[0];
  assert.throws(() => verifyWave(expected.rmsWaves + 2e-8, expected.valid, expected), /RMS/);
  assert.throws(() => verifyWave(expected.rmsWaves, 0, expected), /valid/);
});
