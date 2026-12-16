// A pair of implementations can agree exactly on a poorly resolved integral.
// Reuse the inspected, fully resolved prescriptions from export-systems.mjs.
// Leave the externally compared 48-point inputs and results untouched.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import '../../tools/local/model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

if(!process.argv[2]) throw Error('Specify the export-systems output directory');
const metrics=['spotRmsUm','waveRms','throughput'];
const reports=[];
for(const design of ['US3834556','WO2023090050A1','JPA1981042208']) {
  const source=JSON.parse(readFileSync(join(process.argv[2],'real-'+design+'.json'),'utf8'));
  const base=source.conditions.resolved;
  assert.equal(base.wavelengthNm,.5875618*1000);
  assert.deepEqual(base.field,{kind:'imageHeight',xyMm:[0,0]});
  assert.equal(source.result.pointCount,48);
  const sweeps=[];
  for(const rings of [3,6,8,16,32]) {
    const pupilRule={...base.pupilRule,rings,spokes:4*(rings+1)};
    const {result,backend}=await invokeSurface({...base,pupilRule,op:'checkConvergence',
      returnRays:false,traceRayIds:[],gradient:{mode:'valueOnly'}});
    assert.equal(backend,'rust-wasm');
    assert.equal(result.failed,0);
    assert.equal(result.pointCount,rings*pupilRule.spokes);
    assert.equal(result.passed+result.blocked,result.pointCount);
    for(const id of metrics) {
      assert.ok(Number.isFinite(result[id]),id);
      if(rings===3) assert.equal(result[id],source.result[id]);
    }
    const {status,tests}=result.convergence;
    assert.deepEqual(tests.map(t=>t.test),status==='converged'?['double','phaseShift']:['double','phaseShift','independent']);
    for(const probe of tests) {
      if(probe.issue) throw Error(design+' '+JSON.stringify(probe.issue));
      assert.deepEqual(probe.metrics.map(m=>m.id).sort(),[...metrics].sort());
      assert.equal(probe.within,probe.metrics.every(m=>m.absoluteDelta<=m.tolerance));
    }
    assert.equal(status==='converged',tests.every(p=>p.within));
    sweeps.push({pointCount:result.pointCount,passed:result.passed,blocked:result.blocked,
      ...Object.fromEntries(metrics.map(k=>[k,result[k]])),...result.convergence});
    // Always cover all three benchmark pupil sizes. If any are inconclusive,
    // show whether increasing density restores convergence.
    if(rings>=8 && sweeps.slice(-2).every(s=>s.status==='converged'))break;
  }
  reports.push({design,sourceRequestSha256:source.conditions.requestSha256,sweeps});
}
process.stdout.write(JSON.stringify(reports,null,2)+'\n');
