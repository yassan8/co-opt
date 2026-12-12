import assert from 'node:assert/strict';
import { interiorStart, spotRmsWeight } from '../optimization/sqp-spot-objective.ts';

const bounds = [{min:20, max:32}, {min:-96, max:-52}, {min:null,max:null}];
assert.deepEqual(interiorStart([0,0,4.5], bounds), [26,-74,4.5]);
assert.equal(interiorStart([20,-96,4.5], bounds), null);
assert.equal(interiorStart([0,-60,4.5], bounds), null);
const item = {req: {enabled:true, operand:'SPOT_SIZE_ANNULAR', param3:'rms', weight:2, op:'<=', target:0}};
const limit = {req:{enabled:true, operand:'FNO_IMG', sqpRole:'constraint'}};
const isLimit = r => r.sqpRole === 'constraint';
assert.equal(spotRmsWeight([item,{...item,scenarioWeight:0.5},limit],isLimit),3);
assert.equal(spotRmsWeight([item,{req:{...item.req,operand:'MTFT'}}],isLimit),0);
assert.equal(spotRmsWeight([{req:{...item.req,target:20}}],isLimit),0);
assert.equal(spotRmsWeight([{req:{...item.req,param3:'diameter'}}],isLimit),0);
assert.equal(spotRmsWeight([limit],isLimit),0);
console.log('PASS SQP interior starts and weighted RMS-only selection');
