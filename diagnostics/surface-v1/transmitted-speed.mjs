// Paired comparison of two co-opt binaries on the same resolved prescriptions.
// Run after transmitted-matrix-check. These clocks are comparable within a
// backend only. Neither includes drawing, model loading or process startup.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {cpus} from 'node:os';
import {join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import '../../tools/local/model.mjs';
import {canonical,sha256Text} from '../../src/analysis/saved-design-wavefront.ts';

const [dir,oldNative,oldPkg,currentNative='rust-wasm/target/release/examples/surface_probe'+
  (process.platform==='win32'?'.exe':''),currentPkg='rust-wasm/pkg']=process.argv.slice(2);
assert.ok(dir&&oldNative&&oldPkg,'Provide the matrix directory, previous native probe and previous wasm package.');
const read=k=>JSON.parse(readFileSync(join(dir,k+'.json'),'utf8'));
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const accuracy=read('matrix-accuracy');
const {documentSha256,model,inputs}=read('timed/inputs');
assert.equal(documentSha256,accuracy.documentSha256);
const keys=['spotRmsUm','waveRms','throughput'];
const map=fn=>Object.fromEntries(keys.map(k=>[k,fn(k)]));
const tolerances=map(k=>accuracy.tolerances[k]);
function delta(a,b){
  return map(k=>{
    const e=Math.abs(a[k]-b[k]);
    assert.ok(e<=tolerances[k],k+' error '+e+' exceeds '+tolerances[k]);
    return e;
  });
}
function summary(values) {
  const sorted=values.slice().sort((a,b)=>a-b);
  assert.ok(sorted.length&&sorted.every(x=>Number.isFinite(x)&&x>0));
  const n=sorted.length;
  return {medianMs:(sorted[(n-1)>>1]+sorted[n>>1])/2,p95Ms:sorted[Math.ceil(.95*n)-1]};
}
const warmup=2,trials=7,rounds=3;
async function version(file,pkg) {
  const glue=resolve(pkg,'surface_origins.js'),wasm=resolve(pkg,'surface_origins_bg.wasm');
  const digest=()=>({native:hash(file),wasm:hash(wasm),glue:hash(glue)});
  const initial=digest();
  const engine=await import(pathToFileURL(glue).href);
  engine.initSync({module:readFileSync(wasm)});
  return {digest,initial,
    native(input) {
      const out=JSON.parse(execFileSync(file,[String(trials),String(warmup)],{
        input:input+'\n',encoding:'utf8',windowsHide:true,maxBuffer:64*1024**2}));
      assert.equal(out.threads,1);
      assert.ok(out.result.ok,JSON.stringify(out.result.error));
      return {result:out.result.result,times:out.timesMs};
    },
    wasm(input) {
      // Include the WASM JSON adapter on both sides, with the same input bytes.
      const times=[];
      let result;
      for(let i=-warmup;i<trials;++i){
        const start=performance.now();
        const reply=engine.surface_v1_wasm_json(input);
        const ms=performance.now()-start;
        assert.ok(reply.ok,JSON.stringify(reply.error));
        if(result)for(const key of keys)assert.equal(reply.result[key],result[key]);
        result=reply.result;
        if(i>=0)times.push(ms);
      }
      return {result,times};
    },
  };
}
const variants={before:await version(oldNative,oldPkg),after:await version(currentNative,currentPkg)};
const sha256={before:variants.before.initial,after:variants.after.initial};
for(const backend of ['native','wasm']){
  assert.notEqual(sha256.before[backend],sha256.after[backend]);
  assert.equal(sha256.after[backend],accuracy.sha256[backend]);
}
const jobs=[];
for(const c of inputs){
  const s=c.samples.find(v=>v.key==='transmitted-80');
  const row=accuracy.rows.find(v=>v.id===c.id&&v.key===s.key);
  assert.ok(row.within);
  assert.equal(s.requestSha256,await sha256Text(canonical(s.request)));
  assert.equal(s.requestSha256,row.requestSha256);
  const q=s.request;
  assert.equal(q.pupilRule.boundary,'transmitted');
  assert.equal(q.pupilRule.radialVariable,'radius');
  assert.equal(q.gradient.mode,'valueOnly');
  jobs.push({id:c.id,input:JSON.stringify(q),points:s.pointCount,row});
}
const raw=[];
for(let round=0;round<rounds;round++){
  for(let j=0;j<jobs.length;j++){
    const i=(round%2?jobs.length-1-j:j+5*round)%jobs.length;
    const {id,input,points,row}=jobs[i];
    const stats=raw[i]??={id};
    for(const backend of (round+j)%2?['native','wasm']:['wasm','native']){
      const pair=stats[backend]??={};
      const reversed=(round+j+Number(backend==='wasm'))%2;
      for(const name of reversed?['after','before']:['before','after']){
        const {result:v,times}=variants[name][backend](input);
        assert.equal(v.failed,0); assert.equal(v.blocked,0);
        assert.equal(v.pointCount,points);
        assert.equal(v.passed,points);
        assert.deepEqual(v.pupilBoundary.limitingSurfaceIds,row.limits);
        const value=map(k=>v[k]);
        const residual=delta(value,row.reference);
        const {probes,integrationTraces}=v.pupilBoundary;
        const rec=pair[name]??={value,residual,probes,integrationTraces,timesMs:[]};
        assert.deepEqual(value,rec.value);
        assert.equal(probes,rec.probes);assert.equal(integrationTraces,rec.integrationTraces);
        assert.equal(times.length,trials);
        rec.timesMs.push(...times);
      }
    }
    console.log('block',round+1,id);
  }
}
for(const v of Object.values(variants))assert.deepEqual(v.digest(),v.initial);
const rows=raw.map(({id,...stats},i)=>{
  const {configurationId,field,imageYmm,wavelengthNm,rings,spokes,requestSha256,reference}=jobs[i].row;
  function pair({before,after}){
    const entry=({timesMs,...v})=>{
      assert.equal(timesMs.length,rounds*trials);
      return {...summary(timesMs),...v};
    };
    const a=entry(before),b=entry(after);
    return {before:a,after:b,speedup:a.medianMs/b.medianMs,change:delta(a.value,b.value)};
  }
  return {id,configurationId,field,imageYmm,wavelengthNm,rings,spokes,requestSha256,reference,
    native:pair(stats.native),wasm:pair(stats.wasm)};
});
const report={model,documentSha256,sha256,cpu:cpus()[0].model,node:process.version,
  optiland:accuracy.optiland,tolerances,rounds,warmup,trials,threads:1,rows};
function save(k,obj){writeFileSync(join(dir,k+'.json'),JSON.stringify(obj,null,2)+'\n',{flag:'wx'});}
save('speed-samples',{...report,raw});
save('speed',report);
for(const backend of ['native','wasm']){
  const off=rows.filter(r=>r.imageYmm!==0).map(r=>r[backend]);
  const total=side=>off.reduce((s,r)=>s+r[side].medianMs,0);
  console.log(backend,{count:off.length,beforeMs:total('before'),afterMs:total('after'),
    speedup:total('before')/total('after'),worst:Math.min(...off.map(r=>r.speedup)),
    maxError:map(k=>Math.max(...off.map(r=>r.after.residual[k]))),
    maxChange:map(k=>Math.max(...off.map(r=>r.change[k])))});
}
