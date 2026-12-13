import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStage, verificationStages } from '../analysis-verification/manifest.mjs';

test('every stage requires a nonempty set of unique IDs', () => {
  assert.equal(verificationStages.reduce((n, stage) => n + stage.checks.length, 0), 32);
  for (const stage of verificationStages) {
    const all = stage.checks.map(id => ({ id, status: 'pass' }));
    assert.deepEqual(validateStage(stage, all), all);
    assert.ok(validateStage(stage).every(row => row.status === 'fail'));
  }
});

test('a missing, duplicate, unexpected or skipped check cannot pass a stage', () => {
  const stage = { id: 'test', checks: ['rms'] };
  const row = { id: 'rms', status: 'pass' };
  for (const input of [[], [row, row], [{ ...row, status: 'skip' }], [{ ...row, id: 'other' }]]) {
    assert.ok(validateStage(stage, input).some(result => result.status === 'fail'));
  }
  assert.throws(() => validateStage({ ...stage, checks: [] }));
  assert.throws(() => validateStage({ ...stage, checks: ['rms', 'rms'] }));
});
