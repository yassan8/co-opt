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
  assert.equal(await invokeOptics('optimizer_gpu_default'),42);
  assert.equal(calls.pop()[0],'optimizer_gpu_default');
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

test('WKWebView analysis frames read the current prescription from the Desktop host', async t => {
  // On macOS only the top frame has an IPC registry. The optimizer, analysis
  // frame and main window must still agree after a second load of the same ID.
  const {storageGetItem, projectChannelName, isOtherTabProjectEvent} =
    await tsImport('../../utils/local-storage-gateway.ts', import.meta.url);
  const storage = () => {
    const values = new Map();
    return {getItem:k=>values.get(k) ?? null, setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k)};
  };
  const main = {location:new URL('tauri://localhost/'), __TAURI_INTERNALS__:{invoke(){}}, sessionStorage:storage()};
  globalThis.location = new URL('tauri://localhost/?coopt_analysis_window=1&coopt_analysis=psf');
  globalThis.window = {document:{}, top:main, parent:main, sessionStorage:main.sessionStorage};
  globalThis.localStorage = storage();
  t.after(()=>{delete globalThis.window; delete globalThis.location; delete globalThis.localStorage;});
  const key = 'systemConfigurations';
  localStorage.setItem(key, 'optimized');
  assert.equal(storageGetItem(key), 'optimized');
  localStorage.setItem(key, 'reopened');
  assert.equal(storageGetItem(key), 'reopened');
  assert.equal(isOtherTabProjectEvent({key,storageArea:localStorage}), false);
  assert.equal(projectChannelName('coopt-coherent-design'), 'coopt-coherent-design');
  assert.equal(main.sessionStorage.getItem(key), null);
});

test('Desktop spot batches preserve field order, derivatives, failed aims and cancellation', async t => {
  const {nativeSurfaceSpots} = await tsImport('../../src/desktop/ipc/surface-spots.ts', import.meta.url);
  const calls=[], observed=[], preferences=[];
  const main = {location:new URL('tauri://localhost/'),__TAURI_INTERNALS__:{
    async invoke(command,{requests,gpuAiming}) {
      preferences.push(gpuAiming);
      assert.equal(command,'run_optimizer_surface_spots');
      calls.push(requests.length);
      const jobs=requests.map(text=>JSON.parse(text));
      if (jobs[0].cancel) closed=true;
      return {
        backend:'native-rust-surface-spot-rayon',rayonWorkersObserved:jobs[0].workers??Math.min(requests.length,3),
        gpuTracedRays:jobs[0].traced,gpuDifferentiatedRays:jobs[0].differentiated,
        ...(jobs[0].receipt?{gpuAimedRays:jobs[0].receipt,accelerator:'cubecl-cuda',kernelMs:2}:{}),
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
  const traffic={};
  const submit=nativeSurfaceSpots(()=>closed,n=>observed.push(n),false,(name,n)=>{
    traffic[name]=(traffic[name]??0)+n;
  });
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
  assert.deepEqual(traffic,{nativeSpotRequests:6,nativeSpotSubmittedFields:29,
    nativeSpotFailedBatches:1,nativeSpotFailedKernelMs:0});
  closed=false;
  assert.ok(preferences.every(p=>p===false));
  const events=[];
  const batch=nativeSurfaceSpots(()=>closed,(n,timing)=>events.push({n,...timing}),true);
  await Promise.all(Array.from({length:24},(_,i)=>batch(job(i,{rayCount:1024,receipt:15552}))));
  assert.equal(calls.at(-1),24);
  assert.equal(preferences.at(-1),true);
  assert.equal(events[0].gpuAimedRays,15552);
  assert.equal(events[0].kernelMs,2);
  await assert.rejects(batch(job(15,{rayCount:128,receipt:129})),/Invalid pupil predictor/);
  assert.equal(events[0].gpuTracedRays,0); // seed-only adapter
  await assert.rejects(batch(job(12,{rayCount:128,receipt:11,traced:12})),/Invalid GPU trace/);
  await assert.rejects(batch(job(13,{rayCount:128,receipt:11,traced:10,differentiated:11})),/Invalid GPU trace/);
  await assert.rejects(batch(job(14,{rayCount:128,receipt:11,traced:10,differentiated:5,gradient:null})),/Invalid GPU trace/);
  await assert.rejects(submit(job(15,{rayCount:128,receipt:11})),/Invalid GPU trace/);
  assert.equal(events.length,1);
  await batch(job(15,{rayCount:128,receipt:100,traced:96,differentiated:79}));
  assert.equal(events[1].gpuTracedRays,96);
  assert.equal(events[1].gpuDifferentiatedRays,79);
  const settled = await Promise.allSettled([batch(job(16,{workers:12,rayCount:1024})),
    batch(job(17,{failed:true,rayCount:1024})),batch(job(18,{rayCount:1024}))]);
  assert.deepEqual(settled.map(s=>s.status),['fulfilled','rejected','fulfilled']);
  assert.equal(settled[0].value[0],16);
  assert.equal(settled[1].reason.diagnostic.rayId,996);
  assert.equal(settled[2].value[0],18);
  assert.equal(events.at(-1).n,12);
  await assert.rejects(batch(job(19,{workers:33,rayCount:32})),/Invalid native surface spot batch/);
  const chief=await batch(job(20,{workers:0,rayCount:1}));
  assert.equal(chief[0],20);
  assert.equal(events.at(-1).n,0);
  await assert.rejects(batch(job(21,{workers:0,rayCount:1,failed:true})),e=>e.diagnostic?.code==='AIM_FAILED');
  await assert.rejects(batch(job(22,{workers:0,rayCount:256})),/Invalid native surface spot batch/);
  await assert.rejects(Promise.all([batch(job(23,{workers:0,rayCount:1})),batch(job(24,{rayCount:1}))]),
    /Invalid native surface spot batch/);
  assert.equal((await batch(job(25,{workers:6,rayCount:1024})))[0],25);
  assert.equal(events.at(-1).n,6);

  // The first block has both valid and invalid fields. Stop only the
  // unsent work for this candidate. Another glass and a standalone editor
  // measurement can be queued in the very same microtask.
  let skipped=0;
  const trial={skipped:()=>skipped++}, independent={skipped:()=>assert.fail('wrong trial')};
  const offset=calls.length;
  const result=await Promise.allSettled([
    ...Array.from({length:24},(_,i)=>batch(job(i,{rayCount:16384,failed:i===2}),trial)),
    batch(job(55,{rayCount:16384}),independent),
    batch(job(56,{rayCount:16384})),
  ]);
  assert.deepEqual(calls.slice(offset),[8,2]);
  assert.equal(skipped,16);
  assert.equal(result[0].value[0],0);
  assert.equal(result[2].reason.diagnostic.code,'AIM_FAILED');
  assert.equal(result[2].reason.diagnostic.rayId,996);
  for (const row of result.slice(8,24)) assert.equal(row.reason, result[2].reason);
  assert.equal(result[24].value[0],55);
  assert.equal(result[25].value[0],56);
  assert.equal((await batch(job(57,{rayCount:16384}),independent))[0],57);
  const separate=await Promise.allSettled(Array.from({length:10},(_,i)=>
    batch(job(i,{rayCount:16384,failed:!i}))));
  assert.equal(separate[0].reason.diagnostic.rayId,996);
  assert.equal(separate[9].value[0],9);
});

test('Native operand reuse requires the same solve, operation and every input byte',async t=>{
  const {nativeOperandPackets}=await tsImport('../../src/desktop/ipc/optimizer-packets.ts',import.meta.url);
  const name='requirement_paraxial';
  const scope={enabled:true,reuseNativeOperands:true};
  t.after(()=>{delete globalThis.__cooptMeritFastMode;delete globalThis.__cooptOptimizerProfileContext;});
  assert.equal(nativeOperandPackets(name),undefined);
  globalThis.__cooptOptimizerProfileContext={counts:{}};
  globalThis.__cooptMeritFastMode=scope;
  const input=new Uint8Array(40),reply=Uint8Array.of(4,2,1);
  const memo=nativeOperandPackets(name);
  assert.equal(nativeOperandPackets('OptimizerLoop.next_iteration'),undefined);
  assert.equal(nativeOperandPackets('requirement_restore'),undefined);
  const put=()=>memo.remember(name,input,reply,Float64Array.of(1));
  put();
  input[39]=1;
  assert.equal(memo.get(name,input),undefined);
  input[39]=0;
  assert.equal(memo.get('requirement_geometry',input),undefined);
  assert.equal(memo.get(name,input.subarray(0,39)),undefined);
  const first=memo.get(name,input);
  assert.deepEqual(first,reply);
  first.fill(0);reply.fill(0);
  assert.deepEqual(memo.get(name,input),Uint8Array.of(4,2,1));
  assert.equal(globalThis.__cooptOptimizerProfileContext.counts.nativeOperandReuses,2);
  input[2]=4;
  memo.remember(name,input,reply,Float64Array.of(NaN));
  assert.equal(memo.get(name,input),undefined);
  const large=new Uint8Array(32768);
  memo.remember(name,large,reply,1);
  assert.equal(memo.get(name,large),undefined);
  const dist='run_native_distortion_wasm_json';
  memo.remember(dist,input,reply,{distortionPercent:[1,null]});
  assert.equal(memo.get(dist,input),undefined);
  memo.remember(dist,input,reply,{distortionEndpoint:[4,-0.75]});
  assert.deepEqual(memo.get(dist,input),reply);
  globalThis.__cooptMeritFastMode={...scope,reuseNativeOperands:false};
  assert.equal(nativeOperandPackets(name),undefined);
  globalThis.__cooptMeritFastMode={...scope};
  assert.equal(nativeOperandPackets(dist).get(dist,input),undefined);
});

test('small stateless fan queries use the optical buffer and long traces bypass it',async t=>{
  const {shortPacket}=await tsImport('../../src/desktop/ipc/optical-slot.ts',import.meta.url);
  const {nativeSignatures}=await tsImport('../../src/desktop/ipc/kernel-signatures.ts',import.meta.url);
  const packet=new Uint8Array([3]);
  const calls=[];
  globalThis.window={top:{__cooptOpticalSlot:(name,p)=>{calls.push(name);return p;}}};
  t.after(()=>{delete globalThis.window});
  const aperture='scan_aperture_spokes_with_meta', chief='solve_image_height_fans_with_meta';
  const rms='transverse_rms_fans_with_meta';
  const send=(key,n,rows,count=51,steps=12)=>{
    const args=[new Float64Array(n),3,8];
    if (key===rms) args.push(17,count,steps);
    args.push(new Int32Array(rows*4),new Float64Array(rows*24),new Float64Array(rows*3),
      new Float64Array(rows*9),new Float64Array(rows*9),rows);
    assert.equal(args.length,nativeSignatures[key].length);
    return shortPacket(key,packet,args);
  };
  assert.equal(send(aperture,8*200,13),packet);
  assert.equal(send(chief,8,13),packet);
  assert.equal(send(rms,8,13),packet);
  assert.equal(send(rms,8,13,51,32),packet);
  assert.equal(send(aperture,8*420,25),null);
  assert.equal(send(aperture,9,13),null);
  assert.equal(send(chief,201,64),null);
  assert.equal(send(rms,50,42,1025),null);
  assert.equal(send(rms,1,13,51,31),null);
  assert.equal(shortPacket(chief,packet),null);
  assert.deepEqual(calls,[aperture,chief,rms,rms]);
  globalThis.window.top.__cooptOpticalSlot=()=>null;
  assert.equal(send(rms,8,13),null);
});

test('Only stateless optimizer calls can retry on the WebView shared buffer',async t=>{
  const {shortPacket}=await tsImport('../../src/desktop/ipc/optical-slot.ts',import.meta.url);
  const {nativeSignatures}=await tsImport('../../src/desktop/ipc/kernel-signatures.ts',import.meta.url);
  const packet=new Uint8Array([31]);
  globalThis.window={top:{__cooptOpticalSlot:(name,p)=>p}};
  t.after(()=>{delete globalThis.window});
  let counted=0;
  for (const [key,schema] of Object.entries(nativeSignatures)) {
    if (!key.startsWith('Slsqp.') && !key.startsWith('OptimizerLoop.') && !key.startsWith('EscapeSearch.')) continue;
    const transferable=!key.endsWith('.new')&&!schema.startsWith('h');
    assert.equal(shortPacket(key,packet),transferable?packet:null,key);
    if(transferable) counted++;
  }
  assert.ok(counted>=20);
  assert.equal(shortPacket('run_native_distortion_wasm_json',packet),packet);
  assert.equal(shortPacket('run_native_seidel_wasm_json',packet),packet);
  assert.equal(shortPacket('run_native_seidel_wasm_json',new Uint8Array(16385)),null);
  const restoration=new Uint8Array(4416);
  assert.equal(shortPacket('requirement_restore',restoration,{9:[2]}),null);
  assert.equal(shortPacket('requirement_restore',restoration,{9:[]}),restoration);
  assert.equal(shortPacket('release',packet),null);
});
