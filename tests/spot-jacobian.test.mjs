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

test('DIST keeps the RMS AD rows, differencing the isolated edge response into the box', async()=>{
  const input=request();
  const dist={req:{operand:'DIST',enabled:true,op:'<=',weight:4,target:1.5,param1:'d'}};
  input.items.push(dist);
  input.limit=r=>r.operand!=='SPOT_SIZE_ANNULAR';
  input.r0=[12,3,1,3,1];
  input.steps=()=>[-0.125];
  const seen=[];
  input.editor.calculateDistortionAtMaxFieldAsync=async(op,rows,diagram,opts)=>{
    assert.equal(op.configId,'1');
    assert.equal(opts.candidate,true);
    const r=rows[1].radius;
    seen.push(r);
    return 2+5*(r-10);
  };
  const mixed=await spotJacobian(input);
  assert.deepEqual(mixed.jacobian,[[4],[-9],[10],[-9],[10]]);
  assert.deepEqual(seen,[10,9.875]);
  assert.equal(mixed.adSpotRows,1);
  assert.equal(mixed.fdDistortionRows,1);
  input.editor.calculateDistortionAtMaxFieldAsync=async()=>1e9;
  assert.equal((await spotJacobian(input)).reason,'distortion');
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

test('the last paraxial gap follows both a bounded radius and an independent spacing in the spot gradient and normal',async()=>{
  const gap=(r,d)=>18+0.2*(r-20)-0.4*(d-3)+0.01*(r-20)**2;
  const project=([radius,d])=>{
    const r=Math.max(20,radius);
    return {A:[
      {...row(Infinity),id:0,'object type':'Object'},
      {...row(r),id:1,thickness:d},
      {...row(-40),id:2,thickness:gap(r,d),lensCellControls:{thickness:{mode:'S',kind:'focus'}}},
      {...row(Infinity),id:3,'object type':'Image'}
    ]};
  };
  const spot={req:{operand:'SPOT_SIZE_ANNULAR',enabled:true,op:'<=',target:0}};
  const input={vars:[variable,{id:'d',key:'thickness'}],x:[20,3],config:'A',project,items:[spot],groups:[[{item:spot}]],
    pool:null,limit:()=>false,r0:[8],steps:()=>[1e-5,1e-5],editor:{
      usesSurfaceSpot:()=>true,
      surfaceSpotGradient(_,rows,names) {
        assert.deepEqual(names,['S1.base.c','S1.gap','S2.gap']);
        return {value:8,gradient:[-80,1,3],normal:[5,1,6,2,-1,7]};
      },
    }};
  const out=await spotJacobian(input);
  const close=(v,e)=>assert.ok(Math.abs(v-e)<1e-7,v+' vs '+e);
  close(out.jacobian[0][0],0.8);
  close(out.jacobian[0][1],-0.2);
  const A=[[-1/400,0],[0,1],[.2,-.4]],N=[[5,1,2],[1,6,-1],[2,-1,7]];
  for(let i=0;i<2;i++)for(let j=0;j<2;j++){
    let v=0;
    for(let k=0;k<3;k++)for(let l=0;l<3;l++)v+=A[k][i]*N[k][l]*A[l][j];
    close(out.normal[i][j],v);
  }
  const coupled=point=>{
    const obj=project(point);
    obj.A[1].lensCellControls={thickness:{mode:'S',kind:'pickup'}};
    return obj;
  };
  assert.equal((await spotJacobian({...input,project:coupled})).reason,'surface-variables');
});
