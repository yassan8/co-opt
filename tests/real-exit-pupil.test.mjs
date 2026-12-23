import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {testTriplet} from './triplet-fixture.ts';
import {runSavedAnalysis} from '../src/analysis/saved-design.mjs';
import {selectDesignConfiguration} from '../src/analysis/configurations.mjs';
import {primaryTraceRows} from '../data/optical-subsystems.ts';
import {zernikeRequest} from '../src/analysis/zernike-request.ts';
import {prepareOpdInput,runNativeOpdMap,runNativeOpdRmsWaves} from '../src/desktop/ipc/client.ts';
import {preloadRustRayTracingWasm} from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import {asCsv} from '../tools/cli/csv.mjs';

const real='real-exit-pupil';
const near=(x,y,tol=1e-9)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=tol,x+' vs '+y);
const rms=grid=>{
  const finite=grid.flat().filter(Number.isFinite);
  assert.ok(finite.length>0);
  return Math.sqrt(finite.reduce((s,v)=>s+v*v,0)/finite.length);
};

function triplet() {
  const model=testTriplet(JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8')));
  model.configurations.configurations[0].systemData.opdReferenceMode=real;
  return model;
}

function input(field=3,wavelength=.5875618) {
  const c=selectDesignConfiguration(triplet(),1);
  return zernikeRequest(primaryTraceRows(c),c.source,c.object,field-1,wavelength,32,c.systemData);
}

// Exercise first-use field preparation before explicitly loading the module.
const coldImage=input();
Object.assign(coldImage.objectRows[2],{position:'ImageHeight',yHeightAngle:8});
const coldField=await prepareOpdInput(coldImage);
const rust=await preloadRustRayTracingWasm();
test('first real-pupil height solve uses the Rust pair solver before caching angles',async()=>{
  const row=coldField.request.objectRows[2];
  assert.equal(row.__cooptImageHeightSolve.solver,'rust-pair');
  const warm=await prepareOpdInput(coldImage);
  assert.deepEqual(warm.request.objectRows[2],row);
  near(row.__cooptImageHeightSolve.hit.y,8,2e-6);
});
function map(request) {
  const m=rust.run_native_opd_map_wasm_json(JSON.stringify(request));
  return typeof m==='string'?JSON.parse(m):m;
}

test('real exit pupil · independent intercept from two hits, explicit plane and masked OPD',async()=>{
  for(const [x,y] of [[0,12],[-6,4],[10,0]]) {
    const q=input();
    Object.assign(q.objectRows[2],{xHeightAngle:x,yHeightAngle:y});
    const {request}=await prepareOpdInput(q);
    const result=map(request);
    const hit=i=>result.chiefSurfaceTrace.find(h=>h.surfaceIndex===i);
    near(Math.hypot(...hit(5).point.slice(0,2)),0,1e-8);
    assert.equal(result.chiefReferenceMode,'physical-stop-center');
    assert.equal(result.exitPupil.source,'real-chief-ray');
    assert.equal(result.exitPupil.lastSurface,7);
    // Construct the line from two intersections, independently of its direction cosines.
    const p=hit(7).globalPoint,c=hit(8).globalPoint;
    const i=Math.abs(p[1])>Math.abs(p[0])?1:0;
    const t=-p[i]/(c[i]-p[i]);
    assert.ok(t<0);
    near(p[1-i]+t*(c[1-i]-p[1-i]),0,1e-8);
    const z=p[2]+t*(c[2]-p[2]),dz=z-(p[2]-hit(7).point[2]);
    near(result.exitPupil.positionFromLastSurfaceMm,dz);
    near(result.referenceSphereRadiusMm,Math.hypot(c[0],c[1],c[2]-z));
    for(const j of [0,1,2]) near(result.referenceSphereCenter[j],c[j]);
    const manual=map({...request,referenceMode:'exit-pupil',exitPupilPositionFromLastSurfaceMm:dz});
    assert.equal(manual.exitPupil.source,'explicit');
    assert.equal(result.referenceCorrectedSampleCount,result.hitCount);
    for(const key of ['displayOpdGrid','rawOpdGrid']) {
      const expected=manual[key].flat(),actual=result[key].flat();
      assert.equal(actual.length,32*32);
      assert.equal(actual.filter(Number.isFinite).length,result.hitCount);
      assert.ok(result.hitCount<actual.length);
      actual.forEach((v,k)=>v==null?assert.equal(expected[k],null):near(v,expected[k],1e-7));
    }
    const scalar=await runNativeOpdRmsWaves(q);
    near(rms(result.displayOpdGrid),scalar.rmsWaves);
    if(x===0) {
      near(dz,-7.178100946,1e-8);
      near(scalar.rmsWaves,1.80330546568,1e-7);
      const para=map({...request,referenceMode:'exit-pupil'});
      assert.ok(Math.abs(para.exitPupil.positionFromLastSurfaceMm-dz)>.05);
      assert.ok(Math.abs(rms(para.displayOpdGrid)-scalar.rmsWaves)>1e-5);
    }
  }
});

test('on-axis paraxial limit, finite object, image-height field and fixed focus',async()=>{
  const axial=input(1);
  const a=await runNativeOpdRmsWaves(axial);
  const b=await runNativeOpdRmsWaves({...axial,referenceMode:'exit-pupil'});
  assert.equal(a.exitPupil.source,'paraxial-limit');
  near(a.exitPupil.positionFromLastSurfaceMm,b.exitPupil.positionFromLastSurfaceMm);
  near(a.referenceSphereRadiusMm,b.referenceSphereRadiusMm);
  near(a.rmsWaves,b.rmsWaves);
  const small=input();
  small.objectRows[2].yHeightAngle=.00001;
  near((await runNativeOpdMap(small)).exitPupil.positionFromLastSurfaceMm,a.exitPupil.positionFromLastSurfaceMm,1e-6);
  const finite=input();
  finite.opticalSystemRows[0].thickness=250;
  for(const row of finite.objectRows) Object.assign(row,{position:'Rectangle',xHeightAngle:0,yHeightAngle:5});
  const f=await runNativeOpdMap(finite);
  assert.equal(f.exitPupil.source,'real-chief-ray');
  near(f.exitPupil.stopCenterMissMm,0,1e-8);
  const height=input();
  Object.assign(height.objectRows[2],{position:'ImageHeight',yHeightAngle:8});
  near((await runNativeOpdMap(height)).chiefImagePoint.y,8,2e-6);
  const q=input(),before=await runNativeOpdMap(q);
  q.opticalSystemRows[7].thickness+=2;
  const displaced=await runNativeOpdMap(q);
  near(displaced.exitPupil.positionFromLastSurfaceMm,before.exitPupil.positionFromLastSurfaceMm);
  near(displaced.referenceSphereCenter.z-before.referenceSphereCenter.z,2);
  assert.ok(rms(displaced.displayOpdGrid)>rms(before.displayOpdGrid)+3);
  const noDefocus=await runNativeOpdMap({...q,opdDisplayMode:'pistonTiltDefocusRemoved'});
  assert.ok(rms(noDefocus.displayOpdGrid)<rms(displaced.displayOpdGrid)-1);
});

test('three wavelengths · saved reference, intentional override, JSON and CSV agree',async()=>{
  const model=triplet();
  const run=(op,conditions)=>runSavedAnalysis({model:structuredClone(model),op,conditions});
  const info=await run('inspect');
  assert.equal(info.configurations[0].opdReferenceMode,real);
  for(const referenceMode of [undefined,'exit-pupil']) {
    const cases=[486.1327,587.5618,656.2725].map(wavelengthNm=>({field:3,wavelengthNm,gridSize:32,referenceMode}));
    const bundle=await run('wavefront-rms',cases);
    const csv=asCsv('wavefront-rms',bundle);
    assert.match(csv,/exitPupilPositionFromLastSurfaceMm,lastSurface,exitPupilSource/);
    assert.equal(new Set(bundle.results.map(r=>r.conditions.referenceSphere.radiusMm)).size,3);
    for(const {rms:wave,conditions:c,samples} of bundle.results) {
      assert.equal(c.referenceMode,referenceMode??real);
      assert.equal(c.exitPupil.source,referenceMode?'paraxial':'real-chief-ray');
      assert.deepEqual(c.removedTerms,['piston','tilt']);
      assert.ok(c.retainedTerms.includes('defocus'));
      assert.equal(c.opdDisplayMode,'pistonTiltRemoved');
      assert.ok(csv.includes(String(c.exitPupil.positionFromLastSurfaceMm)));
      const parameters={objectIndex:2,wavelengthUm:c.wavelengthUm,gridSize:32,referenceMode};
      const raw=await run('calculate',{name:'opd-map',parameters});
      const map=raw.result;
      const scalar=(await run('calculate',{name:'opd-rms',parameters})).result;
      near(wave.value,rms(map.displayOpdGrid));
      near(wave.value,scalar.rmsWaves);
      near(wave.opticalPathRmsUm,wave.value*c.wavelengthUm);
      near(c.referenceSphere.radiusMm,map.referenceSphereRadiusMm);
      near(c.exitPupil.positionFromLastSurfaceMm,scalar.exitPupil.positionFromLastSurfaceMm);
      assert.equal(samples.valid,map.hitCount);
      assert.equal(samples.referenceCorrected,samples.valid);
    }
  }
  const condition={field:3,wavelengthNm:587.5618,gridSize:32};
  const raw=(await run('wavefront-rms',[{...condition,opdDisplayMode:'raw'}])).results[0];
  near(raw.rms.value,rms((await runNativeOpdMap(input())).rawOpdGrid));
  assert.deepEqual(raw.conditions.removedTerms,[]);
  await assert.rejects(run('wavefront-rms',[{...condition,referenceMode:real,referenceSphereRadiusMm:50}]),/optalix-direct/);
  await assert.rejects(run('wavefront-rms',[{...condition,referenceSphereRadiusMm:50}]),/optalix-direct/);
  await assert.rejects(run('wavefront-rms',[{...condition,referenceMode:real,exitPupilPositionFromLastSurfaceMm:1}]),/Afocal/);
  const config=model.configurations.configurations[0];
  config.systemData.imageSpace='afocal';
  await assert.rejects(run('wavefront-rms',[{...condition,referenceMode:real}]),/focal image space/);
  delete config.systemData.imageSpace;
  delete config.systemData.opdReferenceMode;
  const legacy=(await run('wavefront-rms',[condition])).results[0];
  assert.equal(legacy.conditions.referenceMode,'exit-pupil');
  assert.equal(legacy.conditions.opdDisplayMode,'raw');
  assert.notEqual((await run('inspect')).configurations[0].prescriptionSha256,info.configurations[0].prescriptionSha256);
});

test('a parallel chief or an infinite axial pupil has no finite sphere',async()=>{
  const q=input(1,.55),r=q.opticalSystemRows;
  q.opticalSystemRows=[r[0],r[5],r[6],r[7],r[8]];
  q.opticalSystemRows.forEach((row,i)=>row.id=i);
  q.surfaceIndex=4;
  q.pupilRadiusMm=1;
  Object.assign(r[5],{thickness:100,semidia:1});
  Object.assign(r[6],{radius:50,material:'1.5',thickness:5,semidia:22});
  Object.assign(r[7],{radius:'INF',semidia:22,thickness:30});
  await assert.rejects(runNativeOpdRmsWaves(q),/EXIT_PUPIL_AT_INFINITY/);
  // Snell at the first sphere gives sin(theta+alpha) = n sin(alpha)
  // when the transmitted chief is parallel to Z. Include sag in the gap.
  const theta=5*Math.PI/180,alpha=Math.atan2(Math.sin(theta),1.5-Math.cos(theta));
  q.objectRows[0].yHeightAngle=5;
  r[5].thickness=50*(Math.sin(alpha)/Math.tan(theta)+Math.cos(alpha)-1);
  await assert.rejects(runNativeOpdMap(q),/EXIT_PUPIL_PARALLEL/);
  r[5].thickness=95;
  assert.ok((await runNativeOpdMap(q)).exitPupil.positionFromLastSurfaceMm<0);
  r[5].thickness=119;
  assert.ok((await runNativeOpdMap(q)).exitPupil.positionFromLastSurfaceMm>0);
});

test('no silent zero, field clamping or substitute sphere on invalid traces',async()=>{
  const q=input();
  await assert.rejects(runNativeOpdMap({...q,objectIndex:37}),/CHIEF_FIELD/);
  await assert.rejects(runNativeOpdMap({...q,chiefRayMode:'entrance-pupil-center'}),/CHIEF_STOP_REQUIRED/);
  await assert.rejects(runNativeOpdMap({...q,exitPupilPositionFromLastSurfaceMm:3}),/explicit/);
  const stop=input();
  stop.opticalSystemRows[5]['object type']='';
  await assert.rejects(runNativeOpdRmsWaves(stop),/CHIEF_STOP_REQUIRED/);
  const image=input();
  image.opticalSystemRows[8]['object type']='';
  await assert.rejects(runNativeOpdRmsWaves(image),/CHIEF_IMAGE_REQUIRED/);
  const blocked=input();
  blocked.opticalSystemRows[1].semidia=.001;
  await assert.rejects(runNativeOpdRmsWaves(blocked),/CHIEF_STOP_AIM|CHIEF_STOP_TRACE/);
});
