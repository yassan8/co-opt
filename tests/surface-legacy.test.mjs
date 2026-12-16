// Freeze the original equal-weight conventions before adding versioned shapes.
import { test } from 'node:test';
import { outsideCircularAperture } from '../data/lens-aperture.ts';
import { annularPupil } from '../src/shared/spot-sampling.ts';
import {probeDifference} from '../optimization/sqp-feasibility.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLocal } from '../tools/local/model.mjs';
import { toricSurfaceZ, asphericSurfaceZ } from '../optical/surface-math.ts';
import { parseSavedInput } from '../diagnostics/analysis-verification/saved-input.mjs';

const close=(v,w,t=1e-13)=>assert.ok(Math.abs(v-w)<=t,`${v} vs ${w}`);
test('a failed optical difference retries inside the box and uses its signed displacement',async()=>{
  const steps=[0.5];
  const seen=[];
  const issue=new Error('untraceable probe');
  const run=async x=>{seen.push(x[0]);if(x[0]>1)throw issue;return x[0]*2};
  assert.equal(await probeDifference([1],[0],steps,[{min:0,max:2}],run,e=>e===issue),1);
  assert.deepEqual(seen,[1.5,.5]);
  assert.equal(steps[0],-.5);
  seen.length=0;
  const inward=[.5];
  await probeDifference([0],[0],inward,[{min:0,max:1}],async x=>{
    seen.push(x[0]);if(x[0]>.25)throw issue;
  },e=>e===issue);
  assert.deepEqual(seen,[.5,.25]);
  assert.equal(inward[0],.25);
  const reject=()=>probeDifference([1],[0],steps,[{}],async()=>{throw issue},()=>true);
  await assert.rejects(reject,e=>e===issue);
  let calls=0;
  await assert.rejects(()=>probeDifference([1],[0],steps,[{}],async()=>{
    calls++;throw Error('worker unavailable');
  },()=>false),/worker unavailable/);
  assert.equal(calls,1);
});

test('unversioned surfaces keep original term numbering, Qcon scale/offset and Toric sum in mm',()=>{
  close(toricSurfaceZ(10,10,{radiusX:100,radiusY:100}),1.0025125786760092);
  close(asphericSurfaceZ(4,{radius:-100,conic:-.5,coef1:.02,coef2:-.04,qconNrad:10,qconOffset:.11},'qcon'),.0346329535967982);
  close(asphericSurfaceZ(2,{radius:50,conic:-1,coef1:.0001,higherOdd:{23:1e-10}},'odd'),.041638860800000004);
  close(asphericSurfaceZ(2,{radius:50,conic:-1,coef0:.005,coef1:-.0002,higherEven:{24:1e-10}},'even'),.0584777216);
  assert.ok(Number.isNaN(asphericSurfaceZ(11,{radius:10})));
});
test('saved Cooke start on the d line checks the closed rim, field counts, RMS and invalid inputs',async()=>{
  const source='Examples/Cooke Triplet Start.json';
  const text=readFileSync(source,'utf8').replace(/^\uFEFF/,'');
  const parsed=parseSavedInput(text);
  assert.equal(parsed.object.length,8);
  assert.equal(parsed.source.find(s=>s.primary).wavelength,.5875618);
  const saved=JSON.stringify(JSON.parse(text));
  assert.deepEqual(parseSavedInput(saved),parsed);
  mkdirSync('.tmp',{recursive:true});
  const temp=mkdtempSync(resolve('.tmp','spot-legacy-')),file=join(temp,'roundtrip.json');
  writeFileSync(file,saved);
  try{
    const baseline=await runLocal('inspect',source);
    const info=await runLocal('inspect',file);
    assert.deepEqual(info.configurations,baseline.configurations);
    assert.equal(info.configurations[0].savedReferenceSphereRadiusMm,null);
    // With plane interfaces p = n sin(theta) is constant. Solve
    // sum(gap*p/sqrt(n*n-p*p)) = image height behind the stop, then
    // translate the stop pattern by those same offsets at each aperture.
    // Fields 1..6 transmit the whole disk, fields 7 and 8 are vignetted.
    // The 64-sample pattern has 21 non-chief points on each of 3 rings.
    const config=JSON.parse(text).configurations.configurations[0];
    const rows=config.opticalSubsystems[0].rows;
    const stop=rows.find(r=>r['object type']==='Stop');
    const onAxis=Number(stop.semidia)*1000*Math.sqrt(21*(1+4+9)/(9*64));
    const cases=[
      ['annular',64,3,[onAxis,64],[3104.96758223511,59],[3043.00255918157,56]],
      ['grid',64,3,[3138.68662374227,48],[3102.18053633455,47],[3014.38170552758,42]],
      ['annular',1024,10,[2816.66807933903,1024],[2734.94515290328,984],[2639.91020507007,918]],
      ['grid',1024,10,[3189.66122693564,796],[3128.13400308828,759],[3043.82649861878,684]],
    ];
    const {prepareSpotLaunch}=await import('../optimization/spot-launch.ts');
    const renderer=await import('../optical/ray-renderer.ts');
    const trace=await import('../raytracing/core/ray-tracing.ts');
    const kernel=await import('../rust-wasm/pkg/surface_origins.js');
    kernel.initSync({module:readFileSync('rust-wasm/pkg/surface_origins_bg.wasm')});
    for(const [pattern,rayCount,ringCount,full,f7,f8] of cases){
      const {result}=await runLocal('calculate',file,{name:'spot',parameters:{rayCount,ringCount,wavelengthMode:'primary',pattern}});
      const launch={rows,objects:config.fieldSets[0].rows,wavelength:.5875618,count:rayCount,rings:ringCount,pattern};
      const {p,fields}=prepareSpotLaunch(launch,renderer,trace);
      const worker=kernel.optimizer_spots(pattern==='grid',fields,rayCount,ringCount,p.stop,p.stopOnly,launch.wavelength,
        p.rowMeta,p.rowParams,p.rowOrigins,p.rowInvRots,p.rowRots);
      assert.equal(result.series.length,8);
      assert.equal(worker.length,8*3);
      result.series.forEach((s,i)=>{
        const [rms,count]=i<6?full:i===6?f7:f8;
        assert.equal(s.points.length,count);
        close(s.rmsUm,rms,1e-6);
        assert.equal(worker[i*3],count);
        close(worker[i*3+1],rms,1e-6);
      });
    }
    await assert.rejects(runLocal('calculate',file,{name:'spot',parameters:{rayCount:0}}));
    await assert.rejects(runLocal('calculate',file,{name:'spot',parameters:{pattern:'gaussDisk'}}));
    assert.equal(readFileSync(file,'utf8'),saved);
  }finally{
    unlinkSync(file);rmdirSync(temp);
  }
});

test('centered image-height spots share one kernel across conventional S1 presets',async()=>{
  const {usesSurfaceSpot}=await import('../src/analysis/surface-spot.mjs');
  const {surfaceColumns}=await import('../optimization/spot-jacobian.ts');
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const config=model.configurations.configurations[0],rows=config.opticalSubsystems[0].rows;
  const fields=config.fieldSets[0].rows;
  for(const surfType of ['Spherical','Aspheric even','Aspheric odd','Toric','Qcon']){
    const toric=surfType==='Toric';
    const keys=toric?['radiusX','radiusY']:['radius'];
    const project=x=>{
      const trial=structuredClone(rows);
      Object.assign(trial[1],{surfType},Object.fromEntries(keys.map((key,i)=>[key,x[i]])));
      return {trial};
    };
    const x=toric?[20,24]:[20];
    const {trial}=project(x);
    assert(usesSurfaceSpot(trial,fields));
    const columns=surfaceColumns(keys.map(key=>({key})),x,trial,'trial',project);
    assert.deepEqual(columns.names,toric?['triplet-s1.base.cx','triplet-s1.base.cy']:['triplet-s1.base.c']);
    assert.deepEqual(columns.factors,x.map(v=>-1/(v*v)));
  }
  assert(!usesSurfaceSpot(rows,[{position:'Angle',yHeightAngle:46}]));
  for(const [i,delta] of [[0,{thickness:200}],[1,{tiltY:2}],[2,{surfType:'Coord Break'}],
    [5,{apertureShape:'Ellipse'}],[5,{semidia:0}],[8,{radius:100}]]){
    const changed=structuredClone(rows);
    Object.assign(changed[i],delta);
    assert(!usesSurfaceSpot(changed,fields));
  }
});

test('the circular rim admits annular samples and rejects real overfill at all scales',()=>{
  for(const limit of [1e-6,4.534241601217275,1e5]) {
    for(const {offsetU:u,offsetV:v} of annularPupil(1024,limit,10)) {
      assert.equal(outsideCircularAperture(Math.sqrt(u*u+v*v),limit),false);
    }
    assert.equal(outsideCircularAperture(limit*(1+Number.EPSILON),limit),false);
    assert.equal(outsideCircularAperture(limit*(1+1e-12),limit),true);
  }
});
