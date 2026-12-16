// Explicit moving-edge derivatives. The independent check in
// transmitted_gradients.py perturbs the prescription and searches for the
// limiting aperture again, without reusing the co-opt boundary.
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

const folder=process.argv[2];
const data=JSON.parse(readFileSync(join(folder,'inputs.json'),'utf8'));
const results=[];
for(const c of data.inputs){
  const sample=c.samples.find(s=>s.key==='transmitted-12');
  const q=sample.request;
  const variables=c.stopSurfaceId?[c.stopSurfaceId+'.outerRadius','pupil.radius']:
    [q.surfaces[0].surfaceId+'.base.c',c.limit+'.outerRadius','pupil.radius'];
  const trace=gradient=>invokeSurface({...q,gradient}).then(r=>r.result);
  const b=await trace({mode:'adRequired',variables});
  assert.equal(b.pupilBoundary.rotatedNodes,0);
  assert.equal(b.pupilBoundary.reflectedNodes,0);
  const ids=['spotRmsUm','waveRms','throughput'];
  const measures=ids.map(id=>b.rows.find(r=>r.id===id));
  for(const [i,r] of measures.entries()) {
    assert.ok(r.derivatives.every(Number.isFinite));
    assert.ok(Math.abs(r.value-sample.metrics[r.id])<1e-9);
    // Moving the nominal pupil outside the clear disk leaves both RMS
    // values unchanged. The denominator of throughput still moves.
    if(c.stopSurfaceId)continue;
    const exact=i===2?-2*b.throughput/q.pupilRadiusMm:0;
    assert.ok(Math.abs(r.derivatives[2]-exact)<1e-8);
  }
  results.push({id:c.id,variables,measures});
  process.stderr.write(JSON.stringify(results.at(-1))+'\n');
}
writeFileSync(join(folder,'edge-ad.json'),JSON.stringify({documentSha256:data.documentSha256,results},null,2)+'\n',{flag:'wx'});
