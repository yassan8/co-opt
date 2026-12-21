import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareMerit } from '../cross-tool/merit.mjs';
import { reference } from './requirement-cases.mjs';

const data = JSON.parse(readFileSync(new URL('../cross-tool/merit-0.6.3.json', import.meta.url), 'utf8'));

test('the reference check fails closed on missing, nonfinite, wrong-unit or stale data', () => {
  // Exercise only the comparator here. The live measurements come from
  // tests/requirement-cases.spec.ts and the installed desktop probe.
  const sample = {out: {...reference}, angles:data.angles,
    spherical:{1:data.spherical[0], 2:data.spherical[1], 3:data.spherical[2]},
    penalties:data.penalties,finiteObject:data.finiteObject};
  sample.wavefront = Array.from({length:3},()=>({radius:data.wavefront.pupilRadiusMm,reference:data.wavefront.sphereRadiusMm}));
  assert.equal(compareMerit(sample).comparisons,81);
  assert.throws(() => compareMerit({...sample,out:{...reference,OPD_RMS_UM:reference.OPD_RMS_WAVES}}), /OPD_RMS_UM/);
  assert.throws(() => compareMerit({...sample,wavefront:sample.wavefront.slice(0,2)}), /inconsistent pupil/);
  assert.throws(() => compareMerit({...sample,wavefront:[]}), /inconsistent pupil/);
  assert.throws(() => compareMerit(sample,{...data,wavefront:{...data.wavefront,sphereRadiusMm:85.3}}), /inconsistent pupil/);
  assert.equal(compareMerit(sample).operands,61);
  assert.throws(() => compareMerit({...sample,finiteObject:{}}), /finite OBJD/);
  assert.throws(() => compareMerit(sample,{...data,finiteObject:undefined}), /conditions/);
  for (const value of [null, undefined, NaN, Infinity, 0, reference.SA/1000]) {
    assert.throws(() => compareMerit({...sample, out:{...reference, SA:value}}), /"SA"/);
  }
  assert.throws(() => compareMerit({...sample, penalties:[]}), /weighted error/);
  assert.throws(() => compareMerit({...sample, spherical:{}}), /LA_RMS_UM/);
  assert.throws(() => compareMerit(sample, {...data, out:{}}), /operand set/);
  assert.throws(() => compareMerit(sample, {...data, stopMm:4.5}), /conditions/);
});
