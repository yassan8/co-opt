// Trace each integration point separately. Selecting a ray for its surface
// history disables both the rotational and the reflection shortcut in Rust.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';
import {canonical,sha256Text} from '../../src/analysis/saved-design-wavefront.ts';

const dir=process.argv[2];
const read=name=>JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'));
const inputs=read('inputs');
const accuracy=read('matrix-accuracy');
assert.equal(inputs.documentSha256,accuracy.documentSha256);
const rows=[];
const maxDelta={spotRmsUm:0,waveRms:0,throughput:0};
for(const c of inputs.cases){
  for(const spokes of [52,80]){
    const expected=accuracy.rows.find(r=>r.id===c.id&&r.key==='transmitted-'+spokes);
    const request=structuredClone(c.request);
    request.pupilRule.spokes=spokes;
    assert.equal(await sha256Text(canonical(request)),expected.requestSha256);
    request.traceRayIds=[0];
    const {result}=await invokeSurface(request);
    const {integrationTraces,reflectedNodes,rotatedNodes}=result.pupilBoundary;
    assert.equal(result.failed,0);
    assert.equal(integrationTraces,request.pupilRule.rings*spokes);
    assert.equal(reflectedNodes+rotatedNodes,0);
    const delta={};
    for(const k of Object.keys(maxDelta)){
      const v=Math.abs(result[k]-expected.value[k]);
      assert.ok(v<=accuracy.tolerances[k]/100,c.id+' '+spokes+' '+k+' '+v);
      delta[k]=v;
      maxDelta[k]=Math.max(maxDelta[k],v);
    }
    rows.push({id:c.id,spokes,requestSha256:await sha256Text(canonical(request)),
      actualTraces:expected.actualTraces,directTraces:integrationTraces,delta});
  }
}
const result={documentSha256:inputs.documentSha256,maxDelta,rows};
writeFileSync(join(dir,'mirror-checks.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(rows.length,'direct tracing checks',maxDelta);
