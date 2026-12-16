// Compare an explicitly linked prescription against three separate traces.
// The 48-point AD check and the convergence of the pupil integral are
// deliberately different tests. A fixed active set does not predict vignetting.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';

const design='WO2023090050A1';
const files=readdirSync('Examples').filter(s=>s.startsWith(design) && s.endsWith('.json'));
assert.equal(files.length,1);
const model=JSON.parse(readFileSync(join('Examples',files[0]),'utf8').replace(/^\uFEFF/,''));
const info=(await runSavedAnalysis({op:'inspect',model})).configurations;
assert.deepEqual(info.map(c=>String(c.configurationId)),['1','2','3']);
for(const c of info) {
  assert.equal(c.fieldCount,8);
  assert.equal(c.surfaceCount,40);
  assert.equal(c.wavelengthsNm[1],.5875618*1000);
  assert.ok(c.entrancePupilDiameterMm>0);
}
const dir=process.argv[2];
if(dir)mkdirSync(dir);
const labels=['wide','mid','tele'];
const parameters=['shared.s1.base.c',...labels.map(s=>'config.'+s+'.pupil.radius')];
const radii=info.map(c=>c.entrancePupilDiameterMm/2);
const common={op:'traceWithJacobian',fieldNumber:1,wavelengthNm:info[0].wavelengthsNm[1],
  originZMm:-10,pupilRule:{rings:3,domain:'entrance'},
  wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']}};
const conditions={...common,configurationSet:labels.map((id,i)=>({id,configurationId:info[i].configurationId})),
  sharedParameters:['s1.base.c'],gradient:{mode:'adRequired',variables:parameters}};
const run=conditions=>runSavedAnalysis({op:'surface',model,conditions});
const ad=await run(conditions);
const checked=await run({...conditions,op:'checkConvergence',gradient:{mode:'valueOnly'}});
const {convergence}=checked.result;
assert.equal(convergence.status,'hold');
const data=[];
const find=(result,id)=>result.rows.find(r=>r.id===id);
for (const [i,id] of labels.entries()) {
  const configurationId=info[i].configurationId;
  const reference=await run({...common,configurationId,returnRays:true,
    gradient:{mode:'adRequired',variables:['s1.base.c','pupil.radius']}});
  const opt=reference.conditions.resolved;
  assert.equal(opt.pupilRadiusMm,radii[i]);
  assert.deepEqual(opt.field,{kind:'imageHeight',xyMm:[0,0]});
  assert.equal(opt.surfaces[13].interaction,'pass');
  const c=ad.result.configurationSet[i];
  assert.equal(c.id,id);
  assert.equal(c.configurationId,configurationId);
  assert.equal(c.result.failed,0);
  assert.equal(c.result.passed,48);
  for(const name of ['spotRmsUm','waveRms']) {
    const separate=find(reference.result,name);
    const together=find(ad.result,'config.'+id+'.'+name);
    assert.equal(together.value,separate.value);
    const expected=[separate.derivatives[0],0,0,0];
    expected[1+i]=separate.derivatives[1];
    assert.ok(expected.every(Number.isFinite));
    assert.deepEqual(together.derivatives,expected);
    data.push(together);
  }
  const tests=convergence.tests.filter(t=>t.configurationKey===id);
  assert.deepEqual(tests.map(t=>t.test),['double','phaseShift','independent'].map(t=>id+'.'+t));
  assert.ok(tests.every(t=>!t.issue));
  assert.equal(tests[0].within,false);
  if(dir)writeFileSync(join(dir,'real-'+design+'-'+configurationId+'.json'),JSON.stringify(reference),{flag:'wx'});
}
const steps=[1e-3,1e-4,1e-5,1e-6];
async function differences(curvatureScale) {
  const scales=[curvatureScale,...radii];
  const measurements=[];
  for(const step of steps) {
    const fd=await run({...conditions,gradient:{mode:'finiteDifferenceCheck',variables:parameters,scales,step}});
    assert.equal(fd.result.activeSetId,ad.result.activeSetId);
    const ratios=[];
    for (const row of data) {
      const m=find(fd.result,row.id);
      assert.equal(m.value,row.value);
      for (const [i,d] of row.derivatives.entries()) {
        const f=m.derivatives[i];
        assert.ok(Number.isFinite(f));
        const norm=scales[i]/(m.unit==='um'?1000:1);
        const ratio=Math.abs(d-f)*norm / (1e-8+1e-5*Math.max(Math.abs(d),Math.abs(f))*norm);
        ratios.push(ratio);
      }
    }
    measurements.push({step,within:ratios.filter(x=>x<=1).length,maxRatio:Math.max(...ratios),ratios});
  }
  const stable=measurements[0].ratios.map((_,i)=>measurements.slice(1)
    .some((row,j)=>row.ratios[i]<=1 && measurements[j].ratios[i]<=1));
  return {scales,measurements,adjacentPass:stable.filter(Boolean).length,total:stable.length};
}
// Retain the exploratory wide step as evidence of truncation at the long end.
// At a scale of 1e-4 /mm the last two perturbations are 1e-9 and 1e-10 /mm.
const coarse=await differences(.01);
const fine=await differences(.0001);
assert.equal(fine.adjacentPass,24);
assert.ok(fine.measurements.slice(-2).every(m=>m.within===24));
const record={model:files[0],requestSha256:ad.conditions.requestSha256,
  configurations:ad.model.configurations,backend:ad.conditions.backend,conditions,
  metrics:data,ratioOrder:'by row, then gradient variable',metricScale:{um:1000,waves:1},
  coarse,fine,convergence};
process.stdout.write(JSON.stringify(record,null,2)+'\n');
