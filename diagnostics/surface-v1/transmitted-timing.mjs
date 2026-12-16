// Compare only within a backend. Both paths compile the same resolved JSON
// prescription, trace rays and build all requested metric rows. Neither
// clock includes model-file I/O, process startup, plotting or hash generation.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpus} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

const [folder,app='rust-wasm/target/release/examples/surface_probe'+(process.platform==='win32'?'.exe':'')]=process.argv.slice(2);
const data=JSON.parse(readFileSync(join(folder,'inputs.json'),'utf8'));
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const jobs=data.inputs.flatMap(c=>c.samples.filter(s=>s.measure!==false).map(sample=>({id:c.id,sample})));
const wasm='public/rust-wasm/pkg/surface_origins_bg.wasm';
const id={native:hash(app),wasm:hash(wasm)};
const stats={};
const rounds=3;
for(const backend of ['native','wasm']) {
  stats[backend]=jobs.map(({id,sample:s})=>({id,key:s.key,requestSha256:s.requestSha256,
    warmup:s.pointCount>=2000?1:2,block:s.pointCount>=2000?3:7,timesMs:[]}));
}
function check(a,b){
  const delta={};
  for(const key of Object.keys(b)){
    delta[key]=a[key]-b[key];
    assert.ok(Math.abs(delta[key])<=1e-9,key+' disagreement '+delta[key]);
  }
  assert.equal(a.failed,0);
  return delta;
}
for(let round=0;round<rounds;++round){
  // Rotate cases and alternate execution order, with fresh warm-up per block.
  for(let j=0;j<jobs.length;j++){
    const i=(round%2?jobs.length-1-j:j+round*5)%jobs.length;
    const {id,sample:s}=jobs[i];
    const {request:q}=s;
    for(const backend of (j+round)%2?['native','wasm']:['wasm','native']){
      const p=stats[backend][i];
      if(backend==='native'){
        const raw=execFileSync(app,[String(p.block),String(p.warmup)],
          {input:JSON.stringify(q)+'\n',windowsHide:true,encoding:'utf8',maxBuffer:32*1024**2});
        const a=JSON.parse(raw);
        assert.equal(a.result.ok,true,JSON.stringify(a.result.error));
        assert.equal(a.threads,1);
        p.delta=check(a.result.result,s.metrics);
        p.timesMs.push(...a.timesMs);
      }else{
        for(let t=-p.warmup;t<p.block;t++){
          const start=performance.now();
          const {result,backend}=await invokeSurface(q);
          const ms=performance.now()-start;
          assert.equal(backend,'rust-wasm');
          p.delta=check(result,s.metrics);
          if(t>=0)p.timesMs.push(ms);
        }
      }
    }
    process.stderr.write([round+1,id,s.key].join(' ')+'\n');
  }
}
for(const set of Object.values(stats))for(const job of set){
  const sorted=job.timesMs.slice().sort((x,y)=>x-y);
  assert.equal(sorted.length,rounds*job.block);
  assert.ok(sorted.every(n=>Number.isFinite(n)&&n>0));
  job.trials=sorted.length;
  job.medianMs=sorted[(job.trials-1)/2];
  job.p95Ms=sorted[Math.ceil(.95*job.trials)-1];
}
assert.equal(id.native,hash(app));
assert.equal(id.wasm,hash(wasm));
const machine={cpu:cpus()[0].model,os:process.platform,arch:process.arch,node:process.version,
  rustc:execFileSync('rustc',['--version'],{encoding:'utf8',windowsHide:true}).trim()};
const result={model:data.model,documentSha256:data.documentSha256,machine,sha256:id,rounds,
  scope:{native:'FP64, single-threaded surface_probe release, parsed request to result',
    wasm:'FP64, single-threaded Node, invokeSurface including JSON bridge',
    order:'Rotated blocks with alternating backends and fresh warm-up per block'},stats};
writeFileSync(join(folder,'timing.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
for(const [key,rows] of Object.entries(stats)){
  for(const c of data.inputs){
    const a=rows.filter(r=>r.id===c.id);
    process.stdout.write([key,c.id,...a.map(r=>r.key+'='+r.medianMs.toFixed(3))].join(' ')+'\n');
  }
}
