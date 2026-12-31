import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  beginExecution, currentExecution, computationFailed, executionSnapshot, resetExecution,
  subscribeExecution, withExecution,
} from '../src/shared/execution.ts';
import { observeNative, observeWasmApi } from '../src/shared/kernel-observation.ts';

test('setup, advertised GPU support, route names and failed attempts are not evidence', async () => {
  resetExecution();
  assert.equal(executionSnapshot().status, 'idle');
  const run = beginExecution('psf');
  run.response('PSF', { backend: 'native-rust-psf', error: 'unsupported' });
  run.response('PSF', { backend: 'cuda', available: true });
  run.response('MTF', { backend: 'web-rust-wasm-mtf-rayon', ok: false });
  const api = observeWasmApi({
    initThreadPool: () => 8, run_native_psf_from_opd_wasm_json: () => ({ error: 'error' }),
    solve_spd: () => null, trace_ray: () => { throw Error('bad ray'); },
  });
  api.initThreadPool();
  api.run_native_psf_from_opd_wasm_json();
  api.solve_spd();
  assert.throws(() => api.trace_ray(), /bad ray/);
  await assert.rejects(observeNative('run_native_psf_map', Promise.reject(Error('bad pupil'))), /bad pupil/);
  await observeNative('get_device', Promise.resolve({ name:'CUDA', available:true }));
  await observeNative('run_native_psf_map', Promise.resolve({ ok:false }));
  run.finish();
  const r=executionSnapshot();
  assert.deepEqual(r.steps, []);
  for (const flag of ['cubecl','cuda','rayon','nativeRust','rustWasm']) assert.equal(r[flag],null);
});

test('mixed engines, deduplication, immutable snapshot and actual participants per batch', async () => {
  const events = [];
  const unsubscribe = subscribeExecution(() => events.push(executionSnapshot()));
  const api = observeWasmApi({
    scale: 5, trace_ray(n) { return n*this.scale; }, run_native_mtf_from_psf_wasm_json: n=>({rayonWorkersObserved:n}),
  });
  const run = beginExecution('mixed');
  assert.equal(api.trace_ray(3), 15);
  api.trace_ray(1);
  run.response('MTF', {backend:'web-rust-wasm-mtf-rayon', webWorkersObserved:3});
  run.response('MTF', {backend:'tauri-rust-wasm', webWorkersObserved:1});
  run.response('MTF', {backend:'tauri-rust-wasm', webWorkersObserved:-4});
  assert.equal(executionSnapshot().rayon,null);
  assert.equal(executionSnapshot().cuda,null);
  api.run_native_mtf_from_psf_wasm_json(1);
  api.run_native_mtf_from_psf_wasm_json(4);
  api.run_native_mtf_from_psf_wasm_json(2);
  const value = {rayonWorkersObserved:2};
  assert.equal(await observeNative('run_native_psf_map', Promise.resolve(value)),value);
  run.finish();
  unsubscribe();
  const r=executionSnapshot();
  assert.equal(r.status,'completed');
  assert.deepEqual([r.nativeRust,r.rustWasm,r.rayon,r.cubecl,r.cuda],[true,true,true,false,false]);
  assert.equal(r.rayonWorkersObserved,4);
  assert.equal(r.webWorkersObserved,3);
  assert.equal(r.steps.length,3);
  assert.equal(events.length,7);
  assert.equal(events[2].steps[1].rayonWorkersObserved,0);
  assert.throws(()=>{r.steps[0].engine='javascript';},TypeError);
  assert.throws(()=>r.steps.pop(),TypeError);
  assert.throws(()=>{r.cuda=true;},TypeError);
  resetExecution();
  assert.equal(events.length,7);
});

test('late IPC replies, cancellation and invalid counts cannot contaminate another run', async () => {
  let resolve;
  const old = beginExecution('old');
  const pending = observeNative('run_native_mtf_map',new Promise(r=>{resolve=r;}));
  old.add({stage:'Spot tracing',engine:'native-rust',rayonWorkersObserved:4});
  computationFailed(new DOMException('stopped','AbortError'),old);
  old.finish();
  const before=executionSnapshot();
  assert.equal(before.status,'cancelled');
  assert.equal(before.nativeRust,true);
  assert.equal(before.cuda,null);
  const now=beginExecution('new');
  assert.deepEqual(executionSnapshot().steps,[]);
  resolve({rayonWorkersObserved:5});
  await pending;
  old.finish();
  computationFailed('error',old);
  now.response('PSF',{backend:'web-rust-wasm',rayonWorkersObserved:1.1,webWorkersObserved:Infinity});
  now.finish();
  assert.deepEqual([executionSnapshot().nativeRust,executionSnapshot().rayon,executionSnapshot().webWorkersObserved],
    [false,false,0]);
  assert.equal(executionSnapshot().status,'completed');
  assert.equal(executionSnapshot().steps.length,1);
});

test('partial results and failures do not imply unused accelerators', () => {
  for (const status of ['partial','failed']) {
    const run=beginExecution('multi-field-psf');
    run.response('PSF',{backend:'native-rust-psf',rayonWorkersObserved:1});
    if (status==='failed') computationFailed('numerical error');
    run.mark('partial');
    run.finish();
    assert.equal(executionSnapshot().status,status);
    assert.equal(executionSnapshot().rayon,true);
    assert.equal(executionSnapshot().cuda,null);
  }
});

test('cached optical rays are not a fresh kernel invocation', () => {
  const run = beginExecution('render');
  run.reuse('Ray tracing');
  run.reuse('Ray tracing');
  run.finish();
  assert.deepEqual(executionSnapshot().reused,['Ray tracing']);
  assert.equal(executionSnapshot().rustWasm,null);
  assert.equal(executionSnapshot().cuda,null);
  const next=beginExecution('render');
  next.finish();
  assert.deepEqual(executionSnapshot().reused,[]);
});

test('host setup belongs only to the calling frame, even on throw or await', async () => {
  const child = await import('../src/shared/execution.ts?other-frame');
  const owner=child.beginExecution('client');
  const api=observeWasmApi({ trace_image_height: () => true });
  assert.equal(currentExecution(),undefined);
  assert.throws(()=>withExecution(owner,()=>{api.trace_image_height();throw Error('bad input');}), /bad input/);
  assert.equal(currentExecution(),undefined);
  const host=beginExecution('host');
  await withExecution(owner,async()=>{
    assert.equal(currentExecution(),owner);
    await Promise.resolve();
    assert.equal(currentExecution(),host);
  });
  owner.finish();
  host.finish();
  assert.equal(child.executionSnapshot().rustWasm,true);
  assert.equal(executionSnapshot().rustWasm,null);
});

test('the prior receipt cannot mask an empty run or suppress the next observer', () => {
  const run = beginExecution('psf');
  run.response('PSF',{backend:'web-rust-wasm'});
  resetExecution();
  assert.equal(currentExecution(),run);
  let next;
  const stop=subscribeExecution(()=>{
    if(executionSnapshot().status==='completed') next=beginExecution('next');
  });
  run.finish();
  stop();
  assert.equal(currentExecution(),next);
  next.finish();
  assert.equal(executionSnapshot().nativeRust,null);
  assert.deepEqual(executionSnapshot().steps,[]);
});

test('GPU use requires a successful native transform and is never inherited by the next run', async () => {
  for (const [accelerator,cube,cuda] of [['cuda-cufft',false,true],['cuda-oxide',false,true],['cubecl-cuda',true,true],['cuda',false,false],[undefined,false,false]]) {
    const run=beginExecution('psf');
    run.response('PSF',{backend:'web-rust-wasm-psf',accelerator});
    run.response('PSF',{backend:'native-rust-psf',error:'driver',accelerator});
    assert.equal(executionSnapshot().cuda,null);
    run.response('PSF',{backend:'native-rust-psf',accelerator});
    run.response('PSF',{backend:'native-rust-psf'});
    run.finish();
    const r=executionSnapshot();
    assert.deepEqual([r.cubecl,r.cuda],[cube,cuda]);
  }
});

test('Desktop spot points preserve field order, chief reference, units and device identity', async () => {
  const {readDiagram}=await import('../src/desktop/ipc/spot-diagram.ts');
  const labels=[0,1].map(objectIndex=>({objectIndex,label:'F'+objectIndex,
    color:'#000',wavelengthUm:.55,hasFieldAngle:false}));
  const answers=labels.map(({objectIndex:i})=>({ok:true,version:1,result:{
    imagePointsUm:[0,i,3,i+4],pointCount:3,passed:2,spotRmsUm:Math.sqrt(12.5),diameterUm:10,
  }}));
  const data={backend:'native-rust-surface-spot-rayon',answers,kernelMs:2,
    accelerator:'cuda-oxide',gpuAimedRays:4,gpuTracedRays:4,rayonWorkersObserved:2};
  const read=(packet,id='cuda-oxide')=>readDiagram(packet,labels,id,7,3,1);
  const r=read(data);
  assert.equal(r.cudaRays,4);
  assert.equal(r.totalAttemptedRays,6);
  assert.equal(r.totalHitRays,4);
  assert.equal(r.rayonWorkersObserved,2);
  assert.deepEqual(r.series[1].chiefPointUm,{xUm:0,yUm:1});
  assert.deepEqual(r.series[1].points[1],{xUm:3,yUm:5});
  assert.equal(r.series[1].rmsUm,Math.sqrt(12.5));
  assert.equal(r.series[1].diameterUm,10);
  assert.throws(()=>read(data,'cubecl'),/Inconsistent/);
  assert.throws(()=>read(data,'cpu'),/Inconsistent/);
  assert.throws(()=>read({...data,gpuTracedRays:5}),/Inconsistent/);
  const fallback=read({...data,accelerator:undefined,gpuAimedRays:0,gpuTracedRays:0});
  assert.equal(fallback.fallback,'spot-cpu');
  assert.equal(fallback.accelerator,undefined);
  const invalid=structuredClone(data);
  invalid.answers[0].result.imagePointsUm[3]=null;
  assert.throws(()=>read(invalid),/Non-finite/);
  invalid.answers[0].result.imagePointsUm.pop();
  assert.throws(()=>read(invalid),/Incomplete/);
});

test('optional desktop statistics only carry a closed tuple across the frame boundary', async()=>{
  const {usagePacket,validIdentity,validPacket,usageLabels} = await import('../src/shared/usage-schema.ts');
  const {WIN_ANALYSIS_ITEMS} = await import('../src/app/analysis-menu.ts');
  const bad='C:/PRIVATE/SECRET-513-A.json';
  for(const {value} of WIN_ANALYSIS_ITEMS) {
    const packet=usagePacket(value,undefined,'completed',10,[]);
    assert.ok(validPacket(packet));
    assert.equal(usageLabels(packet).coopt_feature,value);
  }
  for(const id of ['optimize','opd','sag','glass-map','render','system-data','lens-drawing']){
    assert.equal(usageLabels(usagePacket(id,undefined,'opened',0,[])).coopt_outcome,'opened');
  }
  assert.equal(usagePacket('render',undefined,'completed',250,[]),null);
  assert.equal(usagePacket(bad,'kkt-sqp','completed',450,[]),null);
  assert.equal(usagePacket('opd',undefined,bad,450,[]),null);
  for(const invalid of [null,[],[1,1,0,0,0,bad],[bad,0,0,0,0],[1,1,0,0,0.5],[2,3,0,0,Infinity],[-1,0,0,0,0],Array(5)])assert.equal(validPacket(invalid),false);
  const identity={clientId:'ba71a6c5b4c84642a00c792b28c79e1b',os:'macos',version:'0.1.10'};
  assert.ok(validIdentity(identity));
  for(const key of Object.keys(identity)) assert.equal(validIdentity({...identity,[key]:bad}),false);
  const privateFields=[{engine:'native-rust',stage:bad,accelerator:bad,rayonWorkersObserved:8,score:-270.12345,config:{lens:bad}}];
  assert.deepEqual(usageLabels(usagePacket('optimize',bad,'failed',15299.55,privateFields)),{
    coopt_feature:'optimize',coopt_method:'unknown',coopt_engine:'rayon',coopt_outcome:'failed',coopt_duration:'5_to_30s',
  });
  for(const name of ['cuda-oxide','cubecl-cuda','cuda-cufft']){
    const code=usagePacket('opd',undefined,'partial',123456,[{engine:'native-rust',accelerator:name}]);
    assert.equal(usageLabels(code).coopt_engine,name);
  }
});

test('desktop measurement follows actual execution and omits values, stale operations and free text',()=>{
  const packets=[];
  const old=globalThis.window;
  globalThis.window={top:{__cooptUsageHost:{ capture:()=>p=>packets.push(p) }}};
  try {
    const stale=beginExecution('mtf');
    const run=beginExecution('optimize','slsqp');
    run.add({stage:'PRIVATE_SURFACE',engine:'native-rust',accelerator:'cuda-oxide'});
    computationFailed(new Error('PRIVATE_INPUT'),run);
    stale.finish();
    run.finish();
    run.finish();
    assert.equal(packets.length,1);
    assert.ok(packets[0].every(Number.isInteger));
    assert.equal(packets[0][2],3);
    assert.equal(packets[0][3],3);
    assert(!JSON.stringify(packets).includes('PRIVATE_'));
    beginExecution('malicious-file.json').finish();
    assert.equal(packets.length,1);
  }finally{if(old===undefined)delete globalThis.window;else globalThis.window=old;resetExecution();}
});

test('native SLSQP records Metal without implying CUDA or losing the CPU stage', () => {
  const run=beginExecution('optimize','slsqp');
  run.add({stage:'SLSQP',engine:'native-rust',rayonWorkersObserved:4});
  run.add({stage:'SLSQP',engine:'native-rust',computeDevice:'Metal',rayonWorkersObserved:3});
  run.finish();
  const r=executionSnapshot();
  assert.deepEqual(r.steps.map(s=>s.computeDevice),[undefined,'Metal']);
  assert.equal(r.rayonWorkersObserved,4);
  assert.equal(r.cuda,false);
  assert.equal(r.nativeRust,true);
});
