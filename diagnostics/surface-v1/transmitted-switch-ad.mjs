// Independently perturbing an aperture radius keeps the entrance pose and
// chief fixed. Trace derivatives through the changeover angles as well.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';
const [dir,app='rust-wasm/target/release/examples/surface_probe'+(process.platform==='win32'?'.exe':'')]=process.argv.slice(2);
const read=n=>JSON.parse(readFileSync(join(dir,n+'.json'),'utf8'));
const inputs=read('inputs');
const accuracy=read('matrix-accuracy');
assert.equal(inputs.documentSha256,accuracy.documentSha256);
const samples=[];
for(const c of inputs.cases){
  const b=accuracy.rows.find(r=>r.id===c.id&&r.mode==='transmitted'&&r.spokes===80);
  if(b.limits.length<2)continue;
  const variables=b.limits.map(id=>id+'.outerRadius');
  const q=structuredClone(c.request);
  q.pupilRule.spokes=b.spokes;
  q.gradient={mode:'adRequired',variables};
  const native=JSON.parse(execFileSync(app,['1','0'],{encoding:'utf8',windowsHide:true,
      input:JSON.stringify(q)+'\n',maxBuffer:32*1024**2})).result;
  assert.ok(native.ok,JSON.stringify(native.error));
  const {result}=await invokeSurface(q);
  const values=[];
  for(const key of ['spotRmsUm','waveRms','throughput']){
    const t=result.rows.find(r=>r.id===key),n=native.result.rows.find(r=>r.id===key);
    assert.ok(Math.abs(t.value-b.value[key])<1e-9);
    assert.equal(t.derivatives.length,variables.length);
    for(const [j,v] of t.derivatives.entries()){
      const x=n.derivatives[j];
      assert.ok(Number.isFinite(v)&&Number.isFinite(x));
      assert.ok(Math.abs(x-v)<1e-8*(1+Math.abs(v)));
      values.push({key,aperture:b.limits[j],unit:t.unit+'/mm',ad:v,native:x});
    }
  }
  samples.push({id:c.id,variables,values});
  process.stdout.write(c.id+' '+variables.join(' ')+' '+values.length+'\n');
}
assert.ok(samples.length);
writeFileSync(join(dir,'switch-ad.json'),JSON.stringify({documentSha256:inputs.documentSha256,samples},null,2)+'\n',{flag:'wx'});
