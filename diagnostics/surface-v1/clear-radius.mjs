// Additional axisymmetric diagnostic. Measure the clipping boundary before
// integrating the clear subdisk. Do not change the input design or override
// the production convergence verdict for the original grid.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

if (!process.argv[2]) throw Error('Supply the export-systems output directory');
async function check(design) {
  const original=JSON.parse(readFileSync(join(process.argv[2],'real-'+design+'.json'),'utf8'));
  const q=original.conditions.resolved;
  assert.deepEqual(q.field,{kind:'imageHeight',xyMm:[0,0]});
  assert.equal(q.pupilRule.domain,'entrance');
  assert.equal(q.pupilRule.innerRatio,0);
  assert.ok(!q.pupilPose && !q.intensity && q.wavelengthNm===.5875618*1000);
  for (const f of q.surfaces) {
    assert.deepEqual(f.pose,{originMm:[0,0,0],anglesRad:[0,0,0]});
    assert.equal(f.shape.base.kind,'conic');
    assert.ok(f.shape.deformations.every(d=>d.kind==='radial'));
    assert.equal(f.transmission??1,1);
    if(f.aperture) {
      assert.equal(f.aperture.innerRadiusMm,0);
      assert.deepEqual(f.aperture.centerMm,[0,0]);
    }
  }
  const run=async(radius,rings,spokes,phaseRad=0)=> {
    const {result}=await invokeSurface({...q,op:'traceWithJacobian',pupilRadiusMm:radius,
      gradient:{mode:'valueOnly'},rayDetail:'intercepts',returnRays:true,
      pupilRule:{...q.pupilRule,rings,spokes,phaseRad}});
    assert.equal(result.failed,0);
    return result;
  };
  // Place the outer abscissa of a two-ring rule at a known physical radius.
  // The inner ring keeps the flux well-defined on the blocked side.
  const node=Math.sqrt((1+1/Math.sqrt(3))/2);
  async function blocked(radius,phase=0) {
    const result=await run(radius/node,2,8,phase);
    const outer=result.rays.filter(r=>Math.hypot(...r.uv)>.8);
    assert.equal(outer.length,8);
    for(const ray of outer)assert.ok(Math.abs(radius/node*Math.hypot(...ray.uv)-radius)<1e-12);
    return outer.map(r=>r.blockedAt);
  }
  const R=q.pupilRadiusMm;
  let lo=R/2,hi=R;
  assert.ok((await blocked(lo)).every(id=>id===null));
  assert.ok((await blocked(hi)).every(Boolean));
  for(let i=0;i<39;i++) {
    const r=(lo+hi)/2;
    if ((await blocked(r))[0])hi=r;
    else lo=r;
  }
  const edge=(hi+lo)/2;
  const delta=1e-8*R;
  const outside=await blocked(edge+delta,Math.PI/11);
  assert.ok(outside[0]&&outside.every(id=>id===outside[0]));
  assert.ok((await blocked(edge-delta,Math.PI/11)).every(id=>id===null));
  const integrate=async n=>{
    const result=await run(edge,n,4*(n+1));
    assert.equal(result.blocked,0);
    return {pointCount:result.pointCount,spotRmsUm:result.spotRmsUm,waveRms:result.waveRms};
  };
  const a=await integrate(12),b=await integrate(24);
  assert.ok(Math.abs(a.spotRmsUm-b.spotRmsUm)<1e-7);
  assert.ok(Math.abs(a.waveRms-b.waveRms)<1e-8);
  return {design,requestSha256:original.conditions.requestSha256,pupilRadiusMm:R,
    blockedAt:outside[0],clearRadiusMm:edge,intervalWidthMm:hi-lo,
    throughput:(edge/R)**2,coopt:[a,b]};
}
const output=[];
const names=process.argv.includes('--zoom')?[1,2,3].map(i=>'WO2023090050A1-'+i):['US3834556','WO2023090050A1'];
for(const name of names)output.push(await check(name));
process.stdout.write(JSON.stringify(output,null,2)+'\n');
