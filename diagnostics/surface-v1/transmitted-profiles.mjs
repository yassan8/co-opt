// Render only the transmitted intervals found by real boundary probes.
// Drawing requests are separate from the timed requests.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';
import {canonical,sha256Text} from '../../src/analysis/saved-design-wavefront.ts';

const dir=process.argv[2];
const read=n=>JSON.parse(readFileSync(join(dir,n+'.json'),'utf8'));
const inputs=read('inputs');
const accuracy=read('matrix-accuracy');
assert.equal(inputs.documentSha256,accuracy.documentSha256);
const profiles=[];
for(const c of inputs.cases){
  for(const spokes of [52,80]){
    const measured=accuracy.rows.find(r=>r.id===c.id&&r.mode==='transmitted'&&r.spokes===spokes);
    const q=structuredClone(c.request);
    q.pupilRule.spokes=spokes;
    assert.equal(await sha256Text(canonical(q)),measured.requestSha256);
    q.returnRays=true;
    q.rayDetail='intercepts';
    const {result:t}=await invokeSurface(q);
    const b=t.pupilBoundary;
    for(const k of Object.keys(measured.value))assert.ok(Math.abs(t[k]-measured.value[k])<1e-9);
    assert.equal(t.rays.length,q.pupilRule.rings*spokes);
    assert.equal(b.intervals.length,b.rotationalSymmetry?1:spokes);
    const sum=b.intervals.reduce((s,v)=>s+(v.rho[1]**2-v.rho[0]**2)*v.angularWeight,0);
    if(!b.rotationalSymmetry)assert.ok(Math.abs(sum-b.clearFraction)<1e-10);
    else assert.ok(Math.abs(b.intervals[0].rho[1]**2-b.clearFraction)<1e-10);
    assert.ok(b.intervals.every(s=>s.rho[0]===0));
    profiles.push({id:c.id,spokes,radiusMm:q.pupilRadiusMm,centreYMm:q.pupilPose.originMm[1],
      radiusRangeMm:b.outerRangeMm,arcSamples:b.samplesPerArc,rotational:b.rotationalSymmetry,
      limits:b.intervals.map(s=>[s.angleRad,s.rho[1],s.to?.surfaceId??null]),
      requestSha256:await sha256Text(canonical(q))});
  }
}
writeFileSync(join(dir,'profiles.json'),JSON.stringify({documentSha256:inputs.documentSha256,profiles},null,2)+'\n',{flag:'wx'});
