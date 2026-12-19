import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import '../tools/local/model.mjs';
import {preloadRustRayTracingWasm} from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import {surfaceSpotRequest} from '../src/analysis/surface-spot.mjs';
import {invokeSurfaceSync} from '../src/analysis/surface-kernel.mjs';
import {getRefractiveIndex} from '../raytracing/core/ray-paraxial.ts';

test('public F2 start reproduces all 24 annular fans including vignetting',async()=>{
  const model=JSON.parse(readFileSync(new URL('../Examples/Double Gauss F2 Reference Start.json',import.meta.url),'utf8'));
  const config=model.configurations.configurations[0];
  const rows=config.opticalSubsystems[0].rows;
  const kernel=await preloadRustRayTracingWasm();
  assert.equal(rows.length,13);
  assert.equal(rows[6]['object type'],'Stop');
  assert.deepEqual(rows[11].lensCellControls.thickness,{mode:'S',kind:'focus'});
  assert.equal(rows[1].rindex,1.613);
  assert.equal(rows[1].abbe,59.3);
  assert.deepEqual(config.fieldSets[0].rows,model.object);
  assert.deepEqual(config.sourceSets[0].rows,model.source);
  assert.equal(model.object.length,8);
  assert.deepEqual(model.source.map(s=>s.wavelength),[.4861327,.5875618,.6562725]);
  const objective=model.systemRequirements.filter(x=>x.sqpRole==='objective');
  assert.deepEqual(objective.map(x=>x.operand),['SPOT_SIZE_ANNULAR']);
  const results=model.object.flatMap(objectRow=>model.source.map(({wavelength})=>{
    const request=surfaceSpotRequest(rows,{objectRow,wavelength,pattern:'annular',rayCount:1024,
      ringCount:10,metric:'rms',targetSurfaceIndex:rows.length-1},getRefractiveIndex);
    return invokeSurfaceSync(request,kernel).result;
  }));
  assert.deepEqual(results.map(r=>r.passed),[
    1024,1024,1024, 1024,1024,1024, 1024,1024,1024, 1004,1005,1006,
    968,970,970, 898,901,902, 797,804,804, 682,684,686,
  ]);
  const rms=Math.sqrt(results.reduce((sum,r)=>sum+r.spotRmsUm**2,0)/24);
  assert.ok(Math.abs(rms-70.516942491)<1e-6,String(rms));
});

test('one physical stop per field gives consistent axes and distortion in a permuted batch',async()=>{
  const model=JSON.parse(readFileSync(new URL('../Examples/Double Gauss F2 Reference Start.json',import.meta.url),'utf8'));
  const kernel=await preloadRustRayTracingWasm();
  const wavelength=model.source[1].wavelength;
  const opticalSystemRows=model.configurations.configurations[0].opticalSubsystems[0].rows.map(row=>({
    ...row,__cooptResolvedRindex:getRefractiveIndex(row,wavelength),
  }));
  const fields=Array.from({length:21},(_,i)=>Number((model.object.at(-1).yHeightAngle*i/20).toFixed(6)));
  function trace(fieldSamples) {
    const raw=kernel.run_native_distortion_wasm_json(JSON.stringify({fieldSamples,heightMode:true,
      wavelength,objectRows:model.object,sourceRows:model.source,opticalSystemRows,distortionMetric:'chief-ray'}));
    const value=typeof raw==='string'?JSON.parse(raw):raw;
    assert.equal(value.meta.meridionalChiefCount,fieldSamples.length);
    const pairs=Float64Array.from(fieldSamples.flatMap((x,i)=>[x,value.distortionPercent[i]]));
    return Array.from(kernel.requirement_distortion_shift(pairs).subarray(6));
  }
  const forward=trace(fields);
  assert.deepEqual(trace([...fields].reverse()).reverse(),forward);
  assert.equal(forward[0],0);
  // Optiland 0.6.3, physical stop centre and same reduced field coordinates.
  assert.ok(Math.abs(forward.at(-1)+0.378399548)<1e-6);
});

test('the direct constraint projection preserves signed hard rows and individual thickness',async()=>{
  const api=await preloadRustRayTracingWasm();
  const {prepareTrialLimits}=await import('../optimization/trial-limits.ts');
  const rows=[{'object type':'Object'},{id:1,thickness:4.5,material:'1.56'},{id:2,'object type':'Stop',semidia:1},{'object type':'Image'}];
  const limits=[
    {req:{operand:'CTCT',param1:'1',enabled:true,op:'>=',target:4,weight:4}},
    {req:{operand:'EFL',enabled:true,op:'=',target:50,tol:0.1,weight:1}},
    {req:{operand:'DIST',enabled:true,op:'<=',target:2,weight:1}},
    {req:{operand:'DIST',enabled:true,op:'>=',target:-2,weight:1}},
  ];
  const dims=new Float64Array(rows.length*16);
  let calls=0;
  const trial=prepareTrialLimits([4.5],{
    variables:[{id:'one',key:'thickness'}],limits,config:'1',
    project:([t])=>({'1':rows.map((row,i)=>i===1?{...row,thickness:t}:row)}),
    measure:()=>({EFL:50}),
    distortion:async()=>{calls++;return -1.5},
    dimensions:r=>{
      dims[19]=r[1].thickness;
      return {data:dims,select:()=>({op:0,start:1,end:0,maximum:false,height:0})};
    },
  });
  const eq=api.requirement_limits(Float64Array.of(50),0,50,.1,1);
  assert.ok(trial);
  assert.deepEqual(await trial([4.5]),[-1,eq[4],eq[5],-3.5,-.5]);
  assert.equal(calls,1);
  assert.deepEqual(await trial([3],true),[2,0,0,0,2,eq[4],eq[5],-3.5,-.5]);
  assert.equal(calls,2);
  assert.equal(rows[1].thickness,4.5);
});

test('mixed spot constraints preserve direction, equality pairs and live derivatives at a bound', async()=>{
  await preloadRustRayTracingWasm();
  const {prepareSpotLimits}=await import('../optimization/trial-spot-limits.ts');
  const {restoreSqpFeasibility}=await import('../optimization/sqp-feasibility.ts');
  const x=[2], config='1';
  const project=([t])=>({1:[{'object type':'Object'},{id:1,surfType:'Spherical',thickness:t},
    {'object type':'Stop',semidia:4},{'object type':'Image'}]});
  const limits=[
    {req:{operand:'SPOT_SIZE_ANNULAR',enabled:true,param1:'1',op:'<=',target:3,weight:9}},
    {req:{operand:'EFL',enabled:true,op:'=',target:18,tol:1,weight:4}},
    {req:{operand:'SPOT_SIZE_RECT',enabled:true,param1:'2',op:'>=',target:4.5,weight:4}},
  ];
  const request={variables:[{id:'one',key:'thickness'}],config,project,limits,
    measure:(_req,rows)=>({EFL:10*rows[1].thickness}),distortion:async()=>NaN};
  let traces=0;
  const ctx={pool:()=>null,autoDiff:true,count(){},checkpoint:async()=>{},editor:{
    usesSurfaceSpot:()=>true,
    calculateSpotSizeBatchViaNativeAsync:async(ops,{candidateRows})=>{
      traces++;
      assert.deepEqual(ops.map(r=>r.param1),['1','2']);
      const t=candidateRows[1].thickness;
      return [t*t,2*t];
    },
    surfaceSpotGradient:(op,rows,names)=>{
      const t=rows[1].thickness;
      assert.equal(names.length,1);
      return op.param1==='1' ? {value:t*t,gradient:[2*t]} : {value:2*t,gradient:[2]};
    },
  }};
  const trial=prepareSpotLimits(x,request,ctx);
  assert.ok(trial);
  const near=(actual,expected)=>{
    assert.equal(actual.length,expected.length);
    expected.forEach((v,i)=>assert.ok(Math.abs(actual[i]-v)<1e-10));
  };
  near(await trial(x,true),[3,2,1,3,2,-6,1]);
  const signed=await trial(x);
  near(signed,[3,2,-6,1]);
  const J=await trial.linearize(x,[-1e-5],signed);
  assert.equal(traces,2);
  assert.equal(J.length,4);
  [12,20,-20,-4].forEach((v,i)=>assert.ok(Math.abs(J[i][0]-v)<1e-7));
  assert.equal(await trial.linearize(x,[-1e-5],signed),null);
  await trial(x);
  assert.equal(await trial.linearize([1.99],[-1e-5],signed),null);
  await trial(x);
  assert.equal(await trial.linearize(x,[-1e-5],signed.slice().reverse()),null);

  // Unavailable AD or a missing optical value must never invent a valid correction.
  const fd=prepareSpotLimits(x,request,{...ctx,autoDiff:false});
  const base=await fd(x);
  assert.deepEqual(base,signed);
  assert.equal(await fd.linearize(x,[-1e-5],base),null);
  assert.equal(await restoreSqpFeasibility(x,null,[1],[{min:1,max:2}],trial),null);
  ctx.editor.calculateSpotSizeBatchViaNativeAsync=async()=>[null,4];
  assert.equal(await trial(x),null);
  assert.equal(prepareSpotLimits(x,{...request,limits:[{...limits[0],scenarioId:'alt'}]},ctx),null);
});
