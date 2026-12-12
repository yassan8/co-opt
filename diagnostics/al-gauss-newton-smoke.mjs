import assert from 'node:assert/strict';
import { boundedAlStep } from '../optimization/al-gauss-newton.ts';
import { spotRmsWeight } from '../optimization/sqp-spot-objective.ts';

const solve = (a, b) => {
  const det = a[0][0] * a[1][1] - a[0][1] * a[1][0];
  return [(b[0]*a[1][1] - b[1]*a[0][1])/det, (b[1]*a[0][0] - b[0]*a[1][0])/det];
};
const run = (rows, offsets, eq, bounds = [{}, {}]) =>
  boundedAlStep([0,0], bounds, [[1,0],[0,1]], [-3,-1], 0, rows, offsets, new Set(eq), solve);
const near = (x,y) => assert.ok(Math.abs(x-y)<1e-6, x+' vs '+y);
for (const s of [0.1, 1, 100]) {
  const [x,y] = run([[s,s],[-s,-s]], [-2*s,2*s], [0]);
  near(x,2); near(y,0);
}
const [u,v] = run([[1,1]], [-2], [], [{max:1.5},{}]);
near(u,1.5); near(v,0.5);
assert.deepEqual(run([[1,1]],[-10],[]), [3,1]);
const items = ['TA_RMS_UM','SPOT_SIZE_ANNULAR'].map(operand=>({
  req:{enabled:true,operand,op:'<=',target:0,param3:operand==='TA_RMS_UM'?'':'rms'}
}));
assert.equal(spotRmsWeight(items,()=>false),2);
console.log('PASS AL bounds, active and inactive limits, scaled equalities, mixed RMS');
