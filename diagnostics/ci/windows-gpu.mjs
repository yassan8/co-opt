// Optional real-hardware regression. Hosted CPU-only jobs use desktop.mjs.
// node --import tsx diagnostics/ci/windows-gpu.mjs packets|cli|desktop <F2 JSON> <new folder> [1..3]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';
import { withEngine } from '../../tools/local/native-engine.mjs';
import { runLocal } from '../../tools/local/model.mjs';

const [action, source, folder, rounds='1'] = process.argv.slice(2);
assert.equal(process.platform,'win32');
assert.ok(source && folder && ['packets','cli','desktop'].includes(action) && /^[123]$/.test(rounds));
const model=resolve(source);
const out=resolve(folder);
const setup=await runLocal('inspect',model);
const config=setup.configurations[0];
// The fixture is pinned by optical input, not JSON whitespace. Do not run
// a benchmark on a locally re-saved start point under the same label.
assert.equal(config.prescriptionSha256,'0c7dfd86e3a89a4a08dd8c01dc8e573c3697ed00d686551d89e103b5f447f818',
  'Use the released Double Gauss F2 Reference Start.json');
assert.equal(config.fieldCount,8);
assert.equal(config.surfaceCount,13);
assert.equal(config.savedReferenceSphereRadiusMm,null);
const waves=config.wavelengthsNm.map(x=>+x.toFixed(6));
assert.deepEqual(waves,[486.1327,587.5618,656.2725]);
mkdirSync(out);
const save=(name,value)=>writeFileSync(join(out,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
save('inspection',setup);

const orders=[[0,1,2],[1,2,0],[2,0,1]];
if(action!=='desktop') {
  const fields=Array.from({length:8},(_,i)=>i+1);
  const wave=fields.map(field=>({field,configurationId:1,wavelengthNm:waves[1],gridSize:257,
    referenceMode:'real-exit-pupil',opdDisplayMode:'pistonTiltRemoved'}));
  const spot=fields.flatMap(field=>waves.map(wavelengthNm=>({field,configurationId:1,wavelengthNm,
    pattern:'annular',ringCount:10,rayCount:4096})));
  const opt={configurationId:1,method:'kkt-sqp',maxIterations:10,grid:32,autoDiff:true,
    inequalityConstraints:true,rankGlass:true,detail:'full',includeModel:true,timeoutMs:292000};
  for(const [op,conditions,name] of [['wavefront-rms',wave,'wave'],['spot-rms',spot,'spot'],['optimize',opt,'ad']]) {
    save(name+'-input',conditions);
    if(action==='cli') {
      checkCli(op,name);
      continue;
    }
    let saved=false;
    await withEngine(op,{engine:'native',threads:'8'},native=>runLocal(op,model,conditions,{nativeCall:packet=>{
      if(!saved && (name!=='ad' || (packet.op==='surface-spots' && JSON.parse(packet.requests[0]).gradient))) {
        save(name,packet);
        saved=true;
      }
      return native(packet);
    }}));
    assert.ok(saved,name+' not exercised');
  }
} else {
  const engine=resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target','release/examples/verify_desktop.exe');
  const scratch=resolve('.tmp/desktop-verification');
  mkdirSync(scratch,{recursive:true});
  const data=JSON.parse(readFileSync(model,'utf8').replace(/^\uFEFF/,''));
  const ids=['cpu','cubecl','cuda-oxide'];
  let control;
  const sourceCli=process.env.COOPT_GPU_CLI_COMPARISON;
  const cliFile=name=>JSON.parse(readFileSync(join(sourceCli,name+'.json'),'utf8'));
  if(sourceCli) assert.equal(cliFile('inspection').documentSha256,setup.documentSha256);
  for(let i=0;i<Number(rounds);i++) for(const index of orders[i]) {
    const id=ids[index];
    const name=id+'-'+(i+1);
    const content="import {measureWindowsGpu} from './diagnostics/ci/desktop-probe.mjs'; measureWindowsGpu("+
      JSON.stringify(data)+','+JSON.stringify(id)+');';
    await build({stdin:{contents:content,resolveDir:process.cwd()}, bundle:true,platform:'browser',
      target:'es2020',outfile:join(scratch,'windows-gpu.js')});
    const profile=mkdtempSync(join(out,'profile-'));
    const start=Date.now();
    const child=spawnSync(engine,[],{windowsHide:true,encoding:'utf8',timeout:360000,
      maxBuffer:8*1024**2,env:{...process.env,COOPT_GPU:'cpu',RAYON_NUM_THREADS:'8',
        COOPT_VERIFY_GPU:'1',COOPT_VERIFY_LOCAL_SITE:'1',WEBVIEW2_USER_DATA_FOLDER:join(profile,'data'),
        LOCALAPPDATA:join(profile,'local'),APPDATA:join(profile,'roaming')}});
    const prefix='COOPT_DESKTOP_RESULT=';
    const record=child.stdout?.split(/\r?\n/).find(line=>line.startsWith(prefix));
    const result=record && JSON.parse(record.slice(prefix.length));
    save(name,{id,totalMs:Date.now()-start,exit:child.status,result,
      error:child.error?.message,steps:child.stderr?.split(/\r?\n/).filter(s=>s.startsWith('Desktop check'))});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stderr?.slice(-512));
    assert.ok(result && !result.error,result?.error);
    assert.deepEqual(result.rayChoices,ids);
    assert.equal(result.rayBackend,id);
    assert.equal(result.nativeInOptimizer,true);
    assert.equal(result.execution.rustWasm,false);
    assert.ok(result.profile.rayonWorkers>0 && result.profile.nativeSpotBatches>0);
    assert.equal(result.profile.cudaOxideUsed,id==='cuda-oxide');
    assert.equal(result.profile.cubeclUsed,id==='cubecl');
    const label=id==='cpu'?undefined:id==='cubecl'?'cubecl-cuda':'cuda-oxide';
    const a=result.analysis;
    assert.ok(a.wave.length===8 && a.wave.every(w=>w.accelerator===label && w.reference==='real-exit-pupil' &&
      w.valid>0 && Number.isFinite(w.rms) && (!label || w.cudaRays>0)),JSON.stringify(a.wave));
    assert.equal(a.spotAccelerator,label,a.spotFallback);
    assert.ok(a.spot.length===24 && a.spot.every(p=>p.valid>0 && Number.isFinite(p.rms)));
    assert.equal(a.spotBackend,'native-rust-surface-spot-rayon');
    assert.ok(a.spotWorkers>0 && a.wave.every(v=>v.rayonWorkers>0));
    assert.ok(result.accepted>0 && result.outcome.iterations===10 && !result.outcome.aborted);
    assert.ok(result.outcome.score>0 && result.wallMs<300000);
    control??=result;
    for(const [key,tolerance] of [['wave',1e-10],['spot',1e-6]]) {
      a[key].forEach((sample,j)=>{
        const reference=control.analysis[key][j];
        assert.equal(sample.valid,reference.valid);
        assert.equal(sample.wavelength,reference.wavelength);
        assert.equal(sample.radiusMm,reference.radiusMm);
        assert.ok(Math.abs(sample.rms-reference.rms)<=tolerance,key+' discrepancy at '+j);
      });
    }
    assert.ok(Math.abs(result.outcome.score-control.outcome.score)<=
      1e-6*Math.max(1,Math.abs(control.outcome.score)));
    if(sourceCli) {
      const engine=['native','cuda','cuda-oxide'][index];
      for(const [task,limit] of [['wave',1e-10],['spot',1e-6]]) {
        const ref=cliFile(task+'-'+engine+'-1').results;
        assert.equal(a[task].length,ref.length);
        for(const [j,{samples,rms,conditions}] of ref.entries()) {
          const actual=a[task][j];
          assert.equal(actual.valid,samples.valid);
          if(task==='wave') assert.ok(Math.abs(actual.radiusMm-conditions.referenceSphere.radiusMm)<1e-8);
          else assert.ok(Math.abs(actual.wavelength*1000-conditions.wavelengthNm)<1e-6);
          assert.ok(Math.abs(actual.rms-rms.value)<=limit,task+' CLI/Desktop divergence at '+j);
        }
      }
      const target=cliFile('ad-'+engine+'-1').result.responses[0].result.score;
      assert.ok(Math.abs(result.outcome.score-target)<=1e-6*Math.max(1,Math.abs(target)));
    }
    console.log(name,'wave, spot, solver and end-to-end (ms)',a.waveMs,a.spotMs,
      result.elapsedMs,result.wallMs,JSON.stringify(result.score).slice(0,150));
  }
}

// Run a new process per sample. Timings include startup, model loading and
// writing the complete response. Do not compare them to kernel-only timings.
function checkCli(operation,name) {
  const kit=process.env.COOPT_TEST_KIT;
  const runtime=kit ? resolve(kit,'runtime/node.exe') : process.execPath;
  const command=kit ? [resolve(kit,'engine/ts/raytracing/main.mjs')] :
    ['--import','tsx','tools/cli/main.mjs'];
  const modes=['native','cuda','cuda-oxide'];
  const rows=[];
  let control;
  for(let i=0;i<Number(rounds);i++) for(const index of orders[i]) {
    const engine=modes[index];
    const key=name+'-'+engine+'-'+(i+1);
    const output=join(out,key+'.json');
    const start=performance.now();
    const child=spawnSync(runtime,[...command,operation,'--engine',engine,'--threads','8',
      '--model',model,'--conditions',join(out,name+'-input.json'),'--out',output],
      {encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:8*1024**2});
    const ms=performance.now()-start;
    save(key+'-run',{ms,status:child.status,error:child.error?.message,stderr:child.stderr?.slice(-900)});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stderr?.slice(-512));
    const value=JSON.parse(readFileSync(output,'utf8'));
    control??=value;
    const e=value.execution;
    assert.equal(e.requested,engine);
    assert.ok(e.nativeRust && e.threads===8 && e.rayonWorkersObserved>0);
    assert.equal(e.cudaOxide,engine==='cuda-oxide');
    assert.equal(e.cubecl,engine==='cuda');
    assert.equal(e.cuda,engine!=='native');
    assert.equal(e.fallbacks['cuda-cpu-check-failed'],undefined);
    const item={engine,round:i+1,ms,workers:e.rayonWorkersObserved,
      waveRays:e.wavefront.cudaRays,spotRays:e.spots.cudaTracedRays,adRays:e.spots.cudaDifferentiatedRays};
    if(operation==='optimize') {
      const r=value.result.responses[0].result;
      const target=control.result.responses[0].result.score;
      const required=value.optimizedModel.systemRequirements.filter(x=>x.sqpRole==='constraint');
      Object.assign(item,{score:r.score,delta:r.score-target,iterations:r.iterations,required:required.length});
      assert.ok(!r.aborted && r.iterations===10 && required.length>0 && required.every(x=>x.status==='OK'));
      assert.ok(Math.abs(item.delta)<=1e-6*Math.max(1,Math.abs(target)));
      if(e.cuda) assert.ok(item.spotRays>0 && item.adRays>0);
    } else {
      const isWave=operation==='wavefront-rms';
      assert.equal(value.results.length,isWave?8:24);
      item.maxError=Math.max(...value.results.map((v,j)=>{
        const ref=control.results[j];
        assert.equal(v.model.prescriptionSha256,config.prescriptionSha256);
        assert.equal(v.conditions.field,ref.conditions.field);
        assert.equal(v.conditions.wavelengthNm,ref.conditions.wavelengthNm);
        assert.deepEqual(v.samples,ref.samples);
        assert.ok(v.samples.valid>0);
        if(isWave) assert.equal(v.conditions.referenceSphere.radiusMm,ref.conditions.referenceSphere.radiusMm);
        assert.equal(v.rms.unit,isWave?'waves':'µm');
        return Math.abs(v.rms.value-ref.rms.value);
      }));
      assert.ok(item.maxError<=(isWave?1e-10:1e-6));
      if(e.cuda) assert.ok(isWave ? item.waveRays>0 : item.spotRays>0);
    }
    console.log(operation,JSON.stringify(item));
    rows.push(item);
  }
  save(name+'-comparison',rows);
}
