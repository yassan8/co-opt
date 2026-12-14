import test from 'node:test';
import assert from 'node:assert/strict';
import { derivativeKeys, spotJacobian } from '../optimization/spot-jacobian.ts';
import { optimizerCompute } from '../optimization/compute-report.ts';

const variable = {id:'v',key:'radius'};
const row = radius=>({surfType:'Spherical',radius,thickness:2,semidia:8,material:'air'});
const project = ([x])=>({'1':[row(Infinity),row(Math.min(10,x)),row(Infinity)]});
const original = project([10])['1'];

test('direct variables include inward motion at a bound but never pickups or solves', ()=>{
  const keys = map=>derivativeKeys([variable],[10],original,'1',map);
  assert.deepEqual(keys(project),[3]);
  assert.equal(keys(([x])=>project([10+(x-10)*.5])),null);
  assert.equal(keys(()=>project([10])),null);
  assert.equal(keys(([x])=>{
    const z=project([x]);
    z['1'][1].thickness=2+(x-10);
    return z;
  }),null);
  assert.equal(derivativeKeys([variable,variable],[10,10],original,'1',([a,b])=>project([a+b-10])),null);
  assert.equal(derivativeKeys([{...variable,key:'semidia'}],[8],original,'1',([d])=>{
    const out=project([10]);out['1'][1].semidia=d;return out;
  }),null);
});

function request() {
  const spot={req:{operand:'SPOT_SIZE_ANNULAR',enabled:true,op:'<=',weight:4,param1:'d'}};
  const limit={req:{operand:'EFL',enabled:true,op:'>=',target:50,weight:9,param1:'d'}};
  return {vars:[variable], x:[10], config:'1', project, items:[spot,limit], groups:[[{item:spot}]],
    pool:{}, limit:r=>r.operand==='EFL', r0:[12,3,3], editor:{
      async calculateSpotSizeBatchViaNativeAsync(rows,opts) {
        assert.deepEqual(opts.gradientKeys,[3]);
        opts.onGradient(0,Float64Array.of(24,6,20,2,49,3,11,0,4.55,0,0));
      },
    }};
}

test('KKT consumes signed, weighted residuals only if the complete nominal vector agrees',async()=>{
  const input=request();
  assert.deepEqual((await spotJacobian(input)).jacobian,[[4],[-9],[-9]]);
  assert.deepEqual(await spotJacobian({...input,r0:[12,3,3.001]}),{reason:'nominal-mismatch'});
  assert.deepEqual(await spotJacobian({...input,r0:[12,NaN,3]}),{reason:'nominal-mismatch'});
  input.items[1].req.operand='MTF';
  assert.deepEqual(await spotJacobian(input),{reason:'unsupported-operands'});
});

test('unresolved pupil targets use bounded FD only for affected spot rows',async()=>{
  const input=request();
  const spot={req:{...input.items[0].req,param2:'2'}};
  input.groups[0].push({item:spot});
  input.items.push(spot);
  input.r0.splice(2,0,12);
  input.steps=()=>[-.25];
  input.editor.calculateSpotSizeBatchViaNativeAsync=async (rows,opts)=>{
    if (opts.gradientKeys) {
      opts.onGradient(0,Float64Array.of(20,6,18,2,49,3,11,0,4.55,0,0));
      opts.onGradient(1,Float64Array.of(20,6,18,999,49,3,11,0,4.55,0,1));
    } else {
      assert.equal(opts.candidateRows[1].radius,9.75);
      assert.equal(rows.length,1);
      assert.equal(rows[0].param2,'2');
      return [5];
    }
  };
  const result=await spotJacobian(input);
  assert.deepEqual(result.jacobian,[[4],[-9],[8],[-9]]);
  assert.equal(result.adSpotRows,1);
  assert.equal(result.fdSpotRows,1);
});

test('invalid derivatives are never accepted as zero gradients',async()=>{
  const input=request();
  input.editor.calculateSpotSizeBatchViaNativeAsync=async (rows,opts)=>{
    opts.onGradient(0,Float64Array.of(24,6,20,Infinity,49,3,11,0,4.55,0,0));
  };
  assert.deepEqual(await spotJacobian(input),{reason:'incomplete'});
  const attempts=optimizerCompute('shared',{kktAdFallbacks:2,kktFiniteDiffJacobianCalls:2});
  assert.equal(attempts.adJacobianCalls,0);
  assert.equal(attempts.fdJacobianCalls,2);
  assert.deepEqual(attempts.engines,['TypeScript']);
  assert.equal(attempts.rayonWorkers,0);
  assert.equal(attempts.cudaUsed,false);
});
