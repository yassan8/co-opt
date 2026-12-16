// Hold all prescription inputs and the transmitted-domain algorithm fixed.
// Compare radius^2 at phase zero, then radius with a half-spoke shift.
// --refine checks twice as many rings, spokes and initial search intervals.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';
import {canonical,sha256Text} from '../../src/analysis/saved-design-wavefront.ts';

const args=process.argv.slice(2);
const refine=args.at(-1)==='--refine';
if(refine)args.pop();
const [dir,app='rust-wasm/target/release/examples/surface_probe'+(process.platform==='win32'?'.exe':'')]=args;
const read=name=>JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'));
const inputs=read('inputs'),matrix=read('matrix-accuracy');
assert.equal(inputs.documentSha256,matrix.documentSha256);
const hash=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
const checkBuild=()=>{
  assert.equal(hash('public/rust-wasm/pkg/surface_origins_bg.wasm'),matrix.sha256.wasm);
  assert.equal(hash(app),matrix.sha256.native);
};
checkBuild();
const records=[],summary=[];
const metrics=['spotRmsUm','waveRms','throughput'];
const map=f=>Object.fromEntries(metrics.map(k=>[k,f(k)]));
const settings=refine?[['radius',0]]:[['squaredRadius',0],['radius',Math.PI/80]];
for(const [variable,phase] of settings){
  const subset=[];
  for(const c of inputs.cases){
    const q=structuredClone(c.request);
    const standard=matrix.rows.find(v=>v.id===c.id&&v.key==='transmitted-80');
    q.pupilRule.spokes=80;
    assert.equal(await sha256Text(canonical(q)),standard.requestSha256);
    if(refine){
      q.pupilRule.rings*=2;
      q.pupilRule.spokes*=2;
      q.pupilRule.radialScan=Math.min(256,2*(q.pupilRule.radialScan??16));
    }
    q.pupilRule.phaseRad=phase;
    q.pupilRule.radialVariable=variable;
    const requestSha256=await sha256Text(canonical(q));
    const native=JSON.parse(execFileSync(app,['1','0'],{encoding:'utf8',windowsHide:true,
      input:JSON.stringify(q)+'\n',maxBuffer:32*1024**2})).result;
    assert.ok(native.ok,JSON.stringify(native.error));
    const {result:r}=await invokeSurface(q);
    const n=native.result;
    for(const p of [n,r]){
      assert.equal(p.pointCount,refine?3840:960);
      assert.equal(p.blocked,0);
      assert.equal(p.failed,0);
    }
    const value=map(k=>r[k]);
    const delta=map(k=>value[k]-standard.reference[k]);
    const nativeDelta=map(k=>n[k]-standard.reference[k]);
    const within=map(k=>Math.max(Math.abs(delta[k]),Math.abs(nativeDelta[k]))<=matrix.tolerances[k]);
    const passed=Object.values(within).every(Boolean);
    assert.ok(within.throughput);
    if(variable==='radius')assert.ok(passed,c.id+(refine?' refined grid':' phase check'));
    const item={id:c.id,configuration:c.configurationId,field:c.fieldNumber,variable,phaseRad:phase,
      requestSha256,points:r.pointCount,value,delta,nativeDelta,within,passed};
    if(refine){
      item.sampling=q.pupilRule;
      item.originalRequestSha256=standard.requestSha256;
      item.maxChange=map(k=>Math.max(Math.abs(value[k]-standard.value[k]),
        Math.abs(n[k]-(standard.value[k]+standard.nativeDelta[k]))));
      assert.ok(metrics.every(k=>item.maxChange[k]<=matrix.tolerances[k]),c.id+' grid convergence');
    }
    records.push(item);
    subset.push(item);
  }
  const maxDelta=map(k=>Math.max(...subset.map(r=>Math.max(Math.abs(r.delta[k]),Math.abs(r.nativeDelta[k])))));
  const passedByMetric=map(k=>subset.filter(r=>r.within[k]).length);
  const passed=subset.filter(r=>r.passed).length;
  summary.push({variable,phase,passed,total:subset.length,passedByMetric,maxDelta});
  if(refine)summary.at(-1).maxChange=map(k=>Math.max(...subset.map(r=>r.maxChange[k])));
  console.log(summary.at(-1));
}
checkBuild();
writeFileSync(join(dir,refine?'refinement.json':'radial-comparison.json'),JSON.stringify({
  documentSha256:inputs.documentSha256,sha256:matrix.sha256,tolerances:matrix.tolerances,summary,records,
},null,2)+'\n',{flag:'wx'});
