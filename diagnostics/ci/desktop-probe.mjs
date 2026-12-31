import {measureRequirements,measureMixedRequirements} from './requirement-cases.mjs';
import { workspaceCases,verifyAnalysis } from './workspace-cases.mjs';
import { verifyDesktopPsf } from './psf-parity.mjs';
import { directExample } from '../../scripts/release/direct-example.mjs';
import { desktopSlsqp } from '../../src/desktop/ipc/direct-slsqp.mjs';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';

// Install at document start. A finished navigation does not guarantee that
// both module entries have executed, especially in a background WKWebView.
async function ready() {
  const issues = [];
  window.addEventListener('error', e => {
    const src = e.target?.src || e.target?.href || e.filename;
    issues.push([e.message || 'load error', src, e.lineno, e.colno].join(' '));
  }, true);
  window.addEventListener('unhandledrejection', e => issues.push(String(e.reason)));
  const started = Date.now();
  while (!(window.__cooptReactMounted && typeof window.coopt?.run === 'function'
      && document.querySelector('#react-root')?.firstElementChild)) {
    if (Date.now() - started > 30000) {
      throw new Error('Desktop startup: ' + JSON.stringify({
        state: document.readyState, protocol: location.protocol, api: typeof window.coopt,
        react: !!window.__cooptReactMounted, tabulator: !!window.Tabulator, issues: issues.slice(0, 8),
      }));
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (issues.length) throw new Error('Desktop startup errors: ' + issues.slice(0, 6).join(' / '));
}

async function verifyOptimizer({ triplet, iterations, grid, mac, filename='Cooke Triplet Start.json', rayBackend }) {
  const wait = async (check, description, ms = 20000) => {
    const deadline = performance.now() + ms;
    while (performance.now() < deadline) {
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const frame = document.querySelector('iframe[data-coopt-window="optimize"]')?.contentWindow;
    const status = frame?.__cooptOptimizerCommand?.({ action: 'status' });
    const metrics = Array.from(frame?.document.querySelectorAll('.optimize-progress-metrics dd') ?? [], e => e.textContent);
    if (description.startsWith('completion of ')) {
      frame?.__cooptOptimizerCommand?.({ action: 'stop' });
      await stage('optimizer-timeout', { status, metrics, limitMs: ms });
    }
    throw new Error('Optimizer timeout waiting for ' + description + ' / ' + JSON.stringify({
      metrics, visibility: document.visibilityState, child: frame?.document.visibilityState, status,
      details: frame?.document.querySelector('.optimize-progress-details')?.textContent,
    }));
  };
  await wait(() => window.getWASMSystem?.()?.isWASMReady && window.__loadAllDataObjectIntoApp, 'design loader');
  let imported = false;
  let failure;
  Promise.resolve(window.__loadAllDataObjectIntoApp(triplet, { filename }))
    .then(() => { imported = true; }, err => { failure = err; imported = true; });
  await wait(() => imported, 'Cooke design import', 30000);
  if (failure) throw failure;
  const button = await wait(() => [...document.querySelectorAll('.app-shell__menuItem')]
    .find(el => /^(Optimize|最適化)$/.test(el.textContent.trim())), 'Optimize button');
  button.click();
  const child = await wait(() => {
    const w = document.querySelector('iframe[data-coopt-window="optimize"]')?.contentWindow;
    return w?.getWASMSystem?.()?.isWASMReady && w.__cooptOptimizerCommand && w;
  }, 'optimizer frame');
  const frameInfo = {
    protocol: child.location.protocol, native: !!child.__cooptSurfaceOriginsModule?.native,
    frameInvoke: typeof child.__TAURI_INTERNALS__?.invoke === 'function',
    hostInvoke: typeof window.__TAURI_INTERNALS__?.invoke === 'function',
  };
  await stage('optimizer-frame', frameInfo);
  if (!frameInfo.native || (!frameInfo.hostInvoke && !frameInfo.frameInvoke)) {
    throw Error('No native optics on the optimizer frame: ' + JSON.stringify(frameInfo));
  }
  let analysis, outcome;
  if (rayBackend) {
    const receive=child.__cooptAnalysisReceive;
    child.__cooptAnalysisReceive=(name,value)=>{
      if(name==='optimize') {
        const {method,iterations,variables,aborted,score,best,requirements}=value;
        outcome={method,iterations,variables,aborted,score,best,requirements};
      }
      return receive?.(name,value);
    };
    // Change the actual selector so the settings/window storage event also
    // reaches the parent that prepares the analysis requests.
    const choose=await wait(()=>child.document.querySelector('[data-coopt-ray-backend]'),'ray selector');
    choose.value=rayBackend;
    choose.dispatchEvent(new child.Event('change',{bubbles:true}));
    await wait(()=>choose.value===rayBackend &&
      child.localStorage.getItem('coopt.desktop.ray-backend.v1')===rayBackend,'ray choice');
    await new Promise(resolve=>setTimeout(resolve,100));
    // Match the CLI control: use the actual chief ray in the last medium,
    // with fixed focus and no fitted defocus. This profile is disposable.
    window.__COOPT_OPD_REFERENCE_MODE='real-exit-pupil';
    const stamp=performance.now();
    const wave=[];
    for (let objectIndex=0; objectIndex<8; ++objectIndex) {
      const map=await window.runDesktopNativeOpdMapForPopup({objectIndex,gridSize:257,wavelengthUm:587.5618/1000,
        opdDisplayMode:'pistonTiltRemoved',suppressProgressHud:true});
      let sum=0, count=0;
      for (const row of map.displayOpdGrid) for(const x of row) {
        if(Number.isFinite(x)){sum+=x*x;count++;}
      }
      if(!count) throw Error('No pupil samples');
      wave.push({rms:Math.sqrt(sum/count),valid:count,accelerator:map.accelerator,
        radiusMm:map.referenceSphereRadiusMm,rayonWorkers:map.rayonWorkersObserved,
        cudaRays:map.cudaRays,backend:map.backend,reference:map.referenceMode,
        pupil:map.pupilSamplingMode,fallback:map.fallback});
    }
    const mid=performance.now();
    const spot=await window.runDesktopNativeSpotRaytraceForPopup({
      rayCount:4096,ringCount:10,pattern:'annular',wavelengthMode:'all'
    });
    const stop=performance.now();
    // Cross the same plotting boundary as the OPD window, outside the timer.
    // The chosen backend is not proof that any GPU result was accepted.
    const chart=document.createElement('div');
    chart.style.cssText='position:absolute;left:-1200px;width:460px;height:320px';
    document.body.append(chart);
    try {
      const plot=await window.showWavefrontDiagram('heatmap','opd',257,7,{
        containerElement:chart,wavelength:587.5618/1000,opdReferenceMode:'real-exit-pupil',
        opdDisplayMode:'pistonTiltRemoved',throwOnError:true,showAlert:false,
      });
      const meta=plot?.nativeMeta;
      if(!meta || meta.backend!==wave[7].backend || meta.accelerator!==wave[7].accelerator ||
          (meta.cudaRays??0)!==(wave[7].cudaRays??0) || !(meta.rayonWorkersObserved>0)) {
        throw Error('OPD chart lost the native execution result: '+JSON.stringify(meta));
      }
    } finally { chart.remove(); }
    analysis={wave,waveMs:mid-stamp,spotMs:stop-mid,spot:spot.series.map(s=>({
      rms:s.rmsUm,valid:s.points?.length,wavelength:s.wavelengthUm})),
      spotAccelerator:spot.accelerator,spotFallback:spot.fallback,spotBackend:spot.backend,
      spotCudaRays:spot.cudaRays,spotTiming:spot.timingMs,spotWorkers:spot.rayonWorkersObserved};
  }
  let accepted = 0;
  window.addEventListener('coopt:optimizer-lens-preview', e => {
    if (e.detail?.phase === 'accepted') accepted++;
  });
  const labels = async () => (await getAllWebviewWindows()).map(w => w.label).sort();
  const before = await labels();
  const started=performance.now();
  const command = child.__cooptOptimizerCommand({ action: 'run', options: { method: 'kkt-sqp', maxIterations: iterations, grid } });
  await wait(() => {
    const status = child.document.querySelector('.optimize-progress-status');
    if (!status) return false;
    if (status.classList.contains('is-error')) throw new Error(child.document.querySelector('.optimize-progress-details').innerText);
    return status.dataset.optimizeState === 'done' && child.__cooptExecutionReport?.status !== 'running';
  }, 'completion of ' + command, iterations >= 10 ? 299000 : (mac ? 240000 : 120000));
  const compute = child.document.querySelector('[data-coopt-compute]');
  const gpu = child.document.querySelector('[data-coopt-gpu-aimed]')?.dataset;
  return {
    ...(rayBackend && {analysis,outcome,wallMs:performance.now()-started}),
    before, after: await labels(), command, accepted,
    renderFrames: document.querySelectorAll('iframe[data-coopt-window="render"]').length,
    device: compute.dataset.device, cuda: compute.dataset.cuda, label: compute.textContent,
    rayBackend: child.document.querySelector('[data-coopt-ray-backend]')?.value ?? null,
    rayChoices: Array.from(child.document.querySelectorAll('[data-coopt-ray-backend] option'),option=>option.value),
    gpuCount: gpu?.cooptGpuAimed ?? null,
    gpuTraced: gpu?.cooptGpuTraced ?? null,
    gpuDifferentiated: gpu?.cooptGpuDifferentiated ?? null,
    execution: child.__cooptExecutionReport,
    profile: child.OptimizationMVP?.getLastProfile?.()?.compute,
    adFallback: child.OptimizationMVP?.getLastProfile?.()?.adFallbackReason,
    nativeInOptimizer: frameInfo.native, frameInfo,
    elapsedMs: child.OptimizationMVP?.getLastProfile?.()?.totalMs,
    score: child.__cooptOptimizerCommand({action:'status'}),
    adError: child.OptimizationMVP?.getLastProfile?.()?.adKernelError,
  };
}

const stage = (name,extra={}) => emit('coopt-verification-step',{name,...extra});

function physicalResult(model, name, data) {
  const selection = data.settings.find(s=>s.id==='analysis-mtf-wavelength')?.value;
  const {spectrum, xAxis} = data.responses[0].result;
  const expectedEnd = name==='mtf' ? 100 : model==='wide' ? 21.633 : 1;
  if (selection!=='all' || spectrum.length!==3 || xAxis.at(-1)!==expectedEnd) {
    throw new Error(model+' '+name+' input mismatch: '+JSON.stringify({selection,spectrum,end:xAxis.at(-1)}));
  }
  const stage=name==='field-mtf' ? 'Field MTF' : 'MTF';
  const item=data.execution.steps.find(s=>s.stage===stage && s.engine==='native-rust');
  if (!item || (stage==='Field MTF' ? !(item.rayonWorkersObserved>0) : item.rayonWorkersObserved!==0)) {
    throw new Error('Missing native MTF or incorrect worker count in '+name+': '+JSON.stringify(data.execution.steps));
  }
  return data.responses[0].result;
}

async function verifyWorkspace({ singlet,interferometer,mtfModels,afocal },mac) {
  const { ids,steps,michelson }=workspaceCases(window.coopt.catalog());
  async function run(model,requests) {
    const reply=await window.coopt.run({model,steps:requests,timeoutMs:mac?240000:120000});
    if (!reply.ok) throw new Error(requests.at(-1).name+' '+reply.error);
    return reply.results.at(-1).data;
  }
  const paraxial=await run(singlet,[{op:'command',text:'OPTION PUPIL 32'},
    {op:'calculate',conditions:{name:'paraxial'}}]);
  const checks=[];
  const physicalMtf={singlet:{}};
  for(const step of [...steps,{op:'analyze',name:michelson}]) {
    const started=performance.now();
    await stage(step.name);
    const stamp=setInterval(()=>{
      const doc=document.querySelector('iframe[aria-hidden="true"]')?.contentDocument;
      const bar=doc?.querySelector('[role="progressbar"],progress');
      void stage(step.name,{elapsedMs:Math.round(performance.now()-started),
        progress:bar?.getAttribute('aria-valuenow') ?? bar?.value,ready:!!doc?.defaultView?.__cooptMainReady});
    },12000);
    let d;
    try {
      d=await run(step.name===michelson ? interferometer : undefined,[step]);
      verifyAnalysis(step.name,d);
      if (step.name==='mtf' || step.name==='field-mtf') {
        physicalMtf.singlet[step.name]=physicalResult('singlet',step.name,d);
      }
    } finally { clearInterval(stamp); }
    checks.push({name:step.name,milliseconds:Math.round(performance.now()-started),
      backend:d.responses[0]?.result?.metadata?.backend ?? d.responses[0]?.result?.backend,
      execution:d.execution,fields:d.responses.length,plots:d.plots.length,tables:d.tables.length});
    await stage(step.name,{done:true,elapsedMs:checks.at(-1).milliseconds});
  }
  if (checks.length!==ids.length) throw new Error('Desktop analysis coverage incomplete');
  for (const [key,model] of Object.entries(mtfModels)) {
    physicalMtf[key]={};
    for (const name of ['mtf','field-mtf']) {
      const data=await run(model,[{op:'command',text:'OPTION PUPIL 32'},{op:'analyze',name}]);
      verifyAnalysis(name,data);
      physicalMtf[key][name]=physicalResult(key,name,data);
    }
  }
  await stage('angular reference plane');
  const calc=async(name,parameters)=>(await run(afocal,[{op:'calculate',conditions:{name,parameters}}])).result;
  const wave=await calc('opd-rms',{wavelengthUm:0.55,opdDisplayMode:'pistonTiltRemoved',gridSize:33,objectIndex:1});
  const spectrum={objectIndex:0,wavelengths:[.45,.55,.65],weights:[1,2,1],gridSize:32};
  const psf=await calc('angular-psf',spectrum);
  const mtf=await calc('angular-mtf',{...spectrum,frequenciesCyclesPerMrad:[0,1,2,4,6,8,10]});
  const angular={rms:wave.rmsWaves,normal:wave.afocalPlane?.normal,backends:[wave.backend,psf.backend,mtf.backend],
    pitchMrad:psf.pixelSizeMrad,curve:mtf.tangential};
  await stage('angular reference plane',{done:true,...angular});
  return { efl:paraxial.result.metrics.EFL,checks,physicalMtf,angular };
}

// Exercise the same saved designs through the real packaged WebView. CI
// VMs can have no hardware adapter. Only a stated CPU fallback is valid.
async function verifyPhysical([mirror,beam,target],mac){
  async function calc(model,conditions) {
    const reply=await window.coopt.run({op:'surface',model,conditions});
    const data=reply.results?.[0]?.data;
    if(!reply.ok||data?.conditions?.backend!=='native-rust')
      throw Error('Physical optics '+conditions.op+': '+(reply.error||data?.conditions?.backend));
    return data.result;
  }
  const close=(x,y,eps,k)=>{
    if(!Number.isFinite(x)||Math.abs(x-y)>eps)throw Error(k+' '+x+' vs '+y);
  };
  const film=await calc(mirror,{op:'filmSpectrum',surfaceIndex:1,samples:[{wavelengthNm:550,angleDeg:0}]});
  const y=1.52*(2.25/1.45)**12,reflectance=((y-1)/(y+1))**2;
  close(film.samples[0].r,reflectance,2e-12,'(HL)^6 reflectance');
  const band=(await calc(mirror,{op:'filmSpectrum',surfaceIndex:1,
    samples:[450,550,650].map(wavelengthNm=>({wavelengthNm})),
    angleMap:{anglesDeg:[0,25,65],engine:'gpu'}})).angleMap;
  close(band.rs[1],reflectance,2e-5,'mirror at normal incidence');
  close(band.rp[4],0.9788062984356,2e-5,'mirror p at 25°');
  if(band.engine.backend==='cpu'){
    if(!band.engine.fallback)throw Error('Missing film fallback diagnostic');
  }else if(band.engine.backend!==(mac?'metal':'vulkan')||!(band.engine.maxAuditError>=0&&band.engine.maxAuditError<=2e-5)){
    throw Error('Unexpected spectral map backend: '+JSON.stringify(band.engine));
  }
  const trace=(model,waveMap=null)=>calc(model,{op:'physicalTrace',summaryOnly:true,waveMap});
  close((await trace(mirror)).efficiency,reflectance,1e-10,'mirror throughput');
  const projection=(await trace(target)).projection;
  if(!projection?.complete)throw Error('Missing projected pattern point');
  close(projection.widthMm,9.920210015655432,1e-7,'projected width');
  const map={grid:65,widthUm:220,heightUm:220};
  const cpu=await trace(beam,{...map,engine:'cpu'});
  const device=await trace(beam,{...map,engine:'gpu'});
  close(cpu.waveMap.fwhmUm[0],Math.sqrt(2*Math.log(2))*0.55*100/(Math.PI*0.4),0.6,'Gaussian width');
  close(device.waveMap.fwhmUm[0],cpu.waveMap.fwhmUm[0],0.001,'device FWHM');
  const field=device.waveMap.engines[0];
  if(field.backend==='cpu'){
    if(!field.fallback)throw Error('Missing field fallback diagnostic');
  }else if(field.backend!==(mac?'metal':'vulkan')||!(field.maxAuditError>=0&&field.maxAuditError<=5e-5)){
    throw Error('Unexpected optical field backend: '+JSON.stringify(field));
  }
  return {reflectance:film.samples[0].r,band:band.engine,widthMm:projection.widthMm,
    fwhmUm:device.waveMap.fwhmUm,workers:device.rayonWorkers,field};
}

export async function verify({ model, conditions, waves, optimizer, spotRequests, workspace, surfaces, physicalModels }) {
  if (window.self !== window.top || /coopt_\w+_window=1/.test(location.search)) return;
  try {
    await ready();
    const {model:design,options}=directExample();
    const original=JSON.stringify(design);
    const direct=await desktopSlsqp(design.configurations,{...design,...options},()=>{},()=>false);
    if (!direct?.ok || direct.slsqp.engine!=='native-rust' || !(direct.compute.derivatives.probeBatches>0) ||
        !(Math.abs(direct.systemConfigSnapshot.systemRequirements[2].current-28)<1e-5) ||
        JSON.stringify(design)!==original) throw Error('Desktop direct SLSQP mismatch');
    const physical=await verifyPhysical(physicalModels,optimizer.mac);
    const surfaceResults=[];
    for (const {name,request} of surfaces) {
      const reply=await window.coopt.run(request);
      const data=reply.results?.[0]?.data;
      if (!reply.ok || data?.conditions?.backend!=='native-rust')
        throw new Error('Native surface v1 '+name+': '+(reply.error||data?.conditions?.backend));
      surfaceResults.push(data);
    }
    const historyBefore = localStorage.getItem('ai_assistant_history');
    for (const el of document.querySelectorAll('script[src], link[rel=stylesheet]')) {
      const url = new URL(el.src || el.href, location.href);
      if (url.host !== location.host) throw new Error('Remote application dependency: ' + url.host);
    }
    if (window.__cooptVersionWatcherInstalled || window.__cooptGaInitialized) throw new Error('Web-only hook');
    if (!window.Tabulator || !window.LZString) throw new Error('Offline vendor scripts missing');
    // Two adjacent point sources, horizontal separation 10 micrometres.
    const psfData = Array.from({ length: 16 }, () => Array(16).fill(0));
    psfData[8][7] = psfData[8][8] = 0.5;
    const native = await invoke('run_native_mtf_map', { req: {
      psfData, pixelSizeUm: 10, sampleFrequenciesLpmm: [0, 25, 50], directEvalOnly: true, method: 'fft',
    } });
    await stage('saved-design');
    const result = await window.coopt.run({ steps: [
      { op: 'wavefront-rms', model, conditions: waves },
      { op: 'mtf', model, conditions },
    ] });
    if (!result.ok) throw new Error(result.error || 'Desktop analysis failed');
    await stage('optimizer');
    const spots=await Promise.all(spotRequests.map(request => invoke('run_optimizer_spot_kernel', { request })));
    const optimized=await verifyOptimizer(optimizer);
    await stage('optimizer',{done:true});
    await stage('PSF parity');
    const run = async (model,steps) => {
      const reply=await window.coopt.run({model,steps,timeoutMs:120000});
      if (!reply.ok) throw new Error(reply.error);
      return reply.results.at(-1).data;
    };
    // Cover both auto-selected propagation modes without relying on
    // the path taken by this machine's optimizer.
    const {stopped}=workspace;
    const profiles = [
      ...await verifyDesktopPsf(run,optimizer.triplet),
      ...await verifyDesktopPsf(run,stopped),
      ...(optimizer.iterations===10 ? await verifyDesktopPsf(run,optimizer.triplet,'multi-field-psf') : []),
    ];
    await stage('PSF parity',{done:true});
    await stage('requirements');
    const requirements=await measureRequirements(workspace.interferometer);
    await stage('requirements',{done:true,elapsedMs:Math.round(requirements.elapsed)});
    if (optimizer.iterations===10) {
      await stage('mixed merit');
      const check = (options={})=>measureMixedRequirements({
        model:structuredClone(workspace.f2),cases:requirements.cases,...options,
      });
      requirements.mixed=await check();
      requirements.formula=await check({pair:{names:['ZERN_COEFF','REQMATH'],hard:'REQMATH',op:'='}});
      await stage('mixed merit',{done:true,...requirements.mixed});
    }
    const desktopWorkspace=await verifyWorkspace(workspace,optimizer.mac);
    if (localStorage.getItem('ai_assistant_history') !== historyBefore) {
      throw new Error('Unrelated application events modified assistant history');
    }
    if (!window.__cooptSurfaceOriginsModule?.native ||
        performance.getEntriesByType('resource').some(r=>/surface_origins[^/]*\.wasm/i.test(r.name))) {
      throw new Error('Desktop loaded the Web optical runtime');
    }
    await emit('coopt-verified', {
      native, waves: result.results[0].data.results, mtf: result.results[1].data,
      spots,optimizer:optimized,profiles,requirements,surfaceResults,physical,
      workspace: desktopWorkspace,
    });
  } catch (error) {
    await emit('coopt-verified', { error: String(error) });
  }
}

// Optional, isolated test on a workstation with an NVIDIA device. Unlike
// the hosted smoke test this also measures the two actual analysis windows.
export async function measureWindowsGpu(lens,rayBackend) {
  if (window.self !== window.top || /coopt_\w+_window=1/.test(location.search)) return;
  try {
    await ready();
    const data=await verifyOptimizer({triplet:lens,iterations:10,grid:32,mac:false,
      filename:'Double Gauss F2 Reference Start.json',rayBackend});
    if (performance.getEntriesByType('resource').some(r=>/surface_origins[^/]*\.wasm/i.test(r.name))) {
      throw Error('Desktop loaded the Web optical runtime');
    }
    await emit('coopt-verified',data);
  } catch(error) {
    await emit('coopt-verified',{error:String(error)});
  }
}
