// Compare one low-order and one refined grid on the entire saved field
// list. Fixed and transmitted grids use the same nominal sample budget.
// The scalar indicator rule uses its historical squared-radius variable.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import '../../tools/local/model.mjs';
import {canonical,sha256Text} from '../../src/analysis/saved-design-wavefront.ts';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

const [dir,app='rust-wasm/target/release/examples/surface_probe'+(process.platform==='win32'?'.exe':'')]=process.argv.slice(2);
const read=name=>JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'));
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const binaries=()=>({native:hash(app),wasm:hash('public/rust-wasm/pkg/surface_origins_bg.wasm')});
const sha256=binaries();
const {model,documentSha256,configurations,cases}=read('inputs');
const {tolerances,results,...ref}=read('references');
assert.equal(model,ref.model);
assert.equal(documentSha256,ref.documentSha256);
assert.equal(cases.length,results.length);
const keys=['spotRmsUm','waveRms','throughput'];
const select=f=>Object.fromEntries(keys.map(k=>[k,f(k)]));
const metrics=o=>select(k=>o[k]);
const delta=(a,b)=>select(k=>a[k]-b[k]);
const pass=d=>keys.every(k=>Math.abs(d[k])<=tolerances[k]);
const inputs=[],rows=[];
for(const [i,c] of cases.entries()){
  assert.equal(results[i].id,c.id);
  const reference=metrics(results[i].simpson.at(-1));
  const samples=[];
  for(const spokes of [52,80])for(const mode of ['fixed','transmitted']){
    const q=structuredClone(c.request);
    const key=mode+'-'+spokes,rings=q.pupilRule.rings;
    q.pupilRule.spokes=spokes;
    q.pupilRule.boundary=mode;
    if(mode==='fixed')delete q.pupilRule.radialVariable;
    const requestSha256=await sha256Text(canonical(q));
    const meta={id:c.id,configurationId:c.configurationId,field:c.fieldNumber,
      imageYmm:q.field.xyMm[1],wavelengthNm:q.wavelengthNm,rings,spokes,key,mode,requestSha256,reference};
    const raw=JSON.parse(execFileSync(app,['1','0'],{encoding:'utf8',windowsHide:true,
      input:JSON.stringify(q)+'\n',maxBuffer:64*1024**2}));
    assert.equal(raw.threads,1);
    let v;
    try{v=await invokeSurface(q);}
    catch(err){
      assert.equal(mode,'fixed');
      assert.equal(raw.result.ok,false);
      assert.ok(err.diagnostic?.code);
      assert.equal(raw.result.error.code,err.diagnostic.code);
      rows.push({...meta,issue:err.diagnostic,within:false});
      continue;
    }
    assert.equal(v.backend,'rust-wasm');
    assert.equal(raw.result.ok,true);
    const t=v.result,n=raw.result.result;
    assert.equal(t.failed,0);
    assert.equal(n.failed,0);
    assert.equal(t.pointCount,rings*spokes);
    const diff=delta(n,t);
    assert.ok(keys.every(k=>Math.abs(diff[k])<1e-9));
    const value=metrics(t),residual=delta(t,reference);
    const e=t.pupilBoundary;
    if(mode==='transmitted'){
      assert.equal(t.blocked,0);
      assert.equal(e.maxIntervalsPerSpoke,1);
      assert.ok(Math.abs(e.clearFraction-t.throughput)<1e-12);
      assert.deepEqual(n.pupilBoundary.limitingSurfaceIds,e.limitingSurfaceIds);
      if(spokes===80){
        assert.ok(pass(residual),JSON.stringify({id:c.id,residual}));
        assert.ok(pass(delta(n,reference)));
      }
    }
    rows.push({...meta,value,within:pass(residual)&&pass(delta(n,reference)),residual,nativeDelta:diff,
      blocked:t.blocked,limits:e?.limitingSurfaceIds,switches:e?.apertureCrossings,arcCount:e?.arcCount,
      probes:e?.probes,actualTraces:e?.integrationTraces,exteriorProbes:e?.outsideExtensionProbes});
    if(spokes===80)samples.push({key,mode,rings,spokes,pointCount:t.pointCount,
      requestSha256,metrics:value,request:q});
  }
  inputs.push({id:c.id,configurationId:c.configurationId,samples});
  process.stderr.write(c.id+' '+rows.slice(-4).map(r=>r.issue?.code??(r.within?'ok':'outside')).join(' ')+'\n');
}
assert.deepEqual(sha256,binaries());
const file=(name,data)=>writeFileSync(join(dir,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const summary={};
for(const key of new Set(rows.map(v=>v.key))){
  const set=rows.filter(v=>v.key===key);
  const numeric=set.filter(v=>v.value);
  summary[key]={passed:set.filter(v=>v.within).length,total:set.length,failedTrace:set.length-numeric.length,
    maxError:select(k=>Math.max(...numeric.map(v=>Math.abs(v.residual[k])))),
    maxBackendDelta:select(k=>Math.max(...numeric.map(v=>Math.abs(v.nativeDelta[k]))))};
}
file('matrix-accuracy.json',{model,documentSha256,sha256,configurations,optiland:ref.optiland,numpy:ref.numpy,
  tolerances,summary,rows});
mkdirSync(join(dir,'timed'));
file('timed/inputs.json',{model,documentSha256,inputs});
process.stdout.write(JSON.stringify(summary,null,2)+'\n');
