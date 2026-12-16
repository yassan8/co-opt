import test from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';

test('WKWebView keeps the optical command in its owning main frame', async t => {
  const {hasOpticalHost,invokeOptics} = await tsImport('../../src/desktop/ipc/optical-invoke.ts', import.meta.url);
  assert.equal(hasOpticalHost(), false);
  const calls=[];
  const main = {location:new URL('tauri://localhost/'),
    __TAURI_INTERNALS__: {async invoke(command,args){calls.push([command,args]);return 42;}}};
  const frame = {
    top:main,parent:main,frameElement: {hasAttribute:k=>k==='data-coopt-window'},
  };
  globalThis.location = new URL('tauri://localhost/?coopt_analysis=optimize');
  globalThis.window = frame;
  t.after(() => {delete globalThis.location;delete globalThis.window;});
  assert.ok(hasOpticalHost());
  assert.equal(await invokeOptics('run_optimizer_spot_kernel',{request:{count:8}}),42);
  assert.deepEqual(calls,[['run_optimizer_spot_kernel',{request:{count:8}}]]);
  const inputs = {requests:['{"op":"spotRequirement"}']};
  assert.equal(await invokeOptics('run_optimizer_surface_spots',inputs),42);
  assert.deepEqual(calls.pop(),['run_optimizer_surface_spots',inputs]);
  await assert.rejects(async()=>invokeOptics('read_text_file',{req:{}}));
  assert.equal(calls.length,1);
  globalThis.location = new URL('tauri://localhost/?coopt_analysis_window=1&coopt_analysis=mtf');
  assert.equal(await invokeOptics('run_physical_mtf',{fields:[1,2]}),42);
  assert.deepEqual(calls.pop(),['run_physical_mtf',{fields:[1,2]}]);
  frame.frameElement={hasAttribute:()=>false};
  assert.equal(hasOpticalHost(),false);
  frame.frameElement={hasAttribute:k=>k==='data-coopt-window'};
  globalThis.location = new URL('https://example.org/');
  assert.equal(hasOpticalHost(),false);
  globalThis.location = main.location;
  frame.frameElement=null;
  assert.equal(hasOpticalHost(),false);
  frame.__TAURI_INTERNALS__={async invoke(){return 17;}};
  assert.equal(await invokeOptics('run_optimizer_spot_kernel'),17);
  assert.equal(calls.length,1);
});

test('Desktop spot batches preserve field order, derivatives, failed aims and cancellation', async t => {
  const {nativeSurfaceSpots} = await tsImport('../../src/desktop/ipc/surface-spots.ts', import.meta.url);
  const calls=[], observed=[];
  const main = {location:new URL('tauri://localhost/'),__TAURI_INTERNALS__:{
    async invoke(command,{requests}) {
      assert.equal(command,'run_optimizer_surface_spots');
      calls.push(requests.length);
      const jobs=requests.map(text=>JSON.parse(text));
      if (jobs[0].cancel) closed=true;
      return {
        backend:'native-rust-surface-spot-rayon',rayonWorkersObserved:Math.min(requests.length,3),
        answers:jobs.map(q=>q.failed ? {version:1,ok:false,error:{
          code:'AIM_FAILED',surfaceId:'s5',rayId:996,message:'Aim stalled',
        }} : {version:1,ok:true,result:{
          spotRmsUm:q.i,passed:12,pointCount:14,blocked:2,rayNormal:[10],
          rows:[{id:'spotRmsUm',derivatives:[-q.i]}],
        }}),
      };
    },
  }};
  globalThis.location=new URL('tauri://localhost/?coopt_analysis=optimize');
  globalThis.window={top:main,parent:main,frameElement:{hasAttribute:()=>true}};
  t.after(()=>{delete globalThis.location;delete globalThis.window;});
  let closed=false;
  const submit=nativeSurfaceSpots(()=>closed,n=>observed.push(n));
  const job=(i,extra={})=>({surfaceRequest:{i,gradient:{variables:['S1.base.c']},...extra},metric:'rms'});
  const data=await Promise.all(Array.from({length:19},(_,i)=>submit(job(i+1))));
  assert.deepEqual(calls,[8,8,3]);
  assert.deepEqual(observed,[3,3,3]);
  data.forEach((v,i)=>assert.deepEqual(v,Float64Array.of(i+1,-i-1,10)));
  await assert.rejects(submit(job(1,{failed:true})),e=>e.diagnostic?.code==='AIM_FAILED' && e.diagnostic.rayId===996);
  assert.deepEqual(await submit(job(14)),Float64Array.of(14,-14,10));
  await assert.rejects(Promise.all(Array.from({length:16},(_,i)=>submit(job(i,{cancel:true})))),/pool closed/);
  assert.deepEqual(calls,[8,8,3,1,1,8]);
  assert.deepEqual(observed,[3,3,3,1]);
});
