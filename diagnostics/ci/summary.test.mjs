import assert from 'node:assert/strict';
import test from 'node:test';
import { opticsReport, typeReport } from './summary.mjs';
import { waveCases, rmsLimits } from './references.mjs';

test('the Actions summary distinguishes old diagnostics, partial tests and measured differences', () => {
  assert.match(typeReport(0, 0, 0), /0 \| 0 \| 0 \| 合格/);
  assert.match(typeReport(473, 0, 0), /不合格/);
  assert.match(typeReport(473, 1, 1), /不合格/);
  const wavefront = waveCases.map(c => ({ ...c, ...c.conditions, expectedRms:c.rmsWaves, difference:0, rawDifference:0 }));
  const partial = opticsReport({ wavefront:wavefront.slice(0,1), phase:'波面RMS・構成1・Field 2' }, rmsLimits);
  assert.match(partial, /未合格.*Field 2/);
  assert.equal(partial.split('\n').filter(line => /^\| [13] \| [12] \|/.test(line)).length, 1);
  const mtf = { comparedValues:3616, maxAbsoluteDifference:4.1e-11, tolerance:1e-9 };
  const full = opticsReport({ wavefront, mtf }, rmsLimits);
  assert.match(full, /MTF \| 3616 \| 4.1000e-11 \| 1e-9/);
  assert.match(full, /1e-8 waves.*1e-12 waves/);
  assert.equal(full.split('\n').filter(line => /^\| [13] \| [12] \|/.test(line)).length, 4);
  assert.doesNotMatch(full, /未合格|undefined|NaN/);
});
