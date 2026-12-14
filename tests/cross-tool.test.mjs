import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, cases } from '../diagnostics/cross-tool/coopt.mjs';
import { baseline, compare, diffraction } from '../diagnostics/cross-tool/compare.mjs';
import { parseOutput, signature, primarySignature } from '../diagnostics/cross-tool/optalix.mjs';
import { fitFringe37 } from '../evaluation/wavefront/zernike-fitting.ts';
import { hexapolarPupil } from '../src/analysis/normalized-rays.mjs';

const evaluate = (overrides={})=>compare({
  geometrical:run(), primary:structuredClone(diffraction.systems),full:true,...overrides,
});

test('public fixtures have the expected coverage and displayed precision',()=>{
  const r = evaluate();
  assert.equal(r.summary.failed,0);
  assert.equal(r.summary.threeWay,0);
  assert.equal(r.rows.filter(row=>row.metric==='波面 RMS').length,33);
  assert.equal(r.rows.filter(row=>row.metric==='MTF 64').length,54);
  assert.equal(r.rows.filter(row=>row.metric==='Fringe 37').length,148);
  assert.equal(r.rows.filter(row=>row.metric==='光線位置').length,48);
  for (const row of r.rows.filter(r=>r.printed!=null)) {
    assert.ok(Math.abs(row.printDiff) <= Math.max(row.limit,5.001e-7),JSON.stringify(row));
  }
  const otherCenter = r.rows.filter(r=>r.checkPrint && r.metric==='主波長主光線 RMS');
  assert.equal(otherCenter.length,2);
  for (const r of otherCenter) {
    assert.equal(r.id,'double-gauss');
    const v=rpoint(r);
    assert.ok(Math.abs(v-r.printed)<=5.001e-7);
  }
  function rpoint(row) {
    return r.rows.find(s=>s.id===row.id && s.metric==='各色主光線 RMS' && s.point===row.point).optiland;
  }
});

test('never pass incomplete, skewed or non-finite results',()=>{
  for (const fn of [
    r=>{delete r.systems.cooke;},
    r=>{r.systems.singlet.first[2]=NaN;},
    r=>{r.systems.cooke.rays.pop();},
    r=>{r.systems.hubble.transmitted[2]=true;},
    r=>{r.systems.hubble.primarySpots[1][2]++;},
    r=>{r.systems['double-gauss'].spots.reverse();},
  ]) {
    const geometrical=run();
    fn(geometrical);
    assert.throws(()=>evaluate({geometrical}));
  }
  const reference = structuredClone(baseline);
  reference.conditions.spot.rings=12;
  assert.throws(()=>evaluate({reference}));
  const refPrimary=structuredClone(diffraction);
  refPrimary.systems.singlet.fftExplicit.pupil=64;
  assert.throws(()=>evaluate({refPrimary}));
  const changed=structuredClone(baseline);
  changed.systems.cooke.shape[0][3][1]+=1e-8;
  assert.throws(()=>evaluate({reference:changed}));
  assert.throws(()=>parseOutput('cooke','BEGIN_cooke_'+signature+'\nEND_cooke'),/missing GAP/);
  assert.throws(()=>parseOutput('hubble','BEGIN_hubble_'+signature+'\nERROR\nEND_hubble'),/incomplete/);
});

test('out of tolerance values cannot be hidden by printed rounding',()=>{
  const geometrical=run(), primary=structuredClone(diffraction.systems);
  geometrical.systems.cooke.rays[0][1]+=5*cases.tolerance.interceptMm;
  primary.hubble.wave['1024'][1][2]+=0.05;
  primary.singlet.fftDefault.values[0][2]+=0.03;
  const r=evaluate({geometrical,primary});
  assert.deepEqual(r.rows.filter(v=>!v.pass).map(v=>v.metric),['MTF 64','光線位置','波面 RMS']);
});

test('all three comparable pairs are gated and native diffraction stays informational',()=>{
  // A synthetic adapter fixture. It must never be emitted as a vendor run.
  const fixture={optalix:'0.0', signature,primarySignature,hashes:{},systems:structuredClone(baseline.systems)};
  for (const [key,s] of Object.entries(fixture.systems)) {
    fixture.hashes[key]='f'.repeat(64);
    const d=diffraction.systems[key];
    s.edge=d.edge;
    s.native={grid:128, wave:d.wave[1024].map(()=>10),mtf:d.fftExplicit?.values??[]};
  }
  const r=evaluate({ot:fixture});
  assert.equal(r.summary.threeWay,286);
  assert.equal(r.summary.informational,65);
  assert.equal(r.summary.failed,0);
  const geometrical=run();
  geometrical.systems.cooke.rays[0][0]=0.75e-6;
  fixture.systems.cooke.rays[0][0]=-0.75e-6;
  assert.equal(evaluate({geometrical,ot:fixture}).summary.failed,1);
  fixture.signature='stale';
  assert.throws(()=>evaluate({ot:fixture}));
});

test('Fringe coefficient order and signs include piston, tilt and defocus',()=>{
  const s=hexapolarPupil(12).map(([x,y])=>[x,y,1+2*x-3*y+4*(2*(x*x+y*y)-1)]);
  const fit=fitFringe37(s);
  fit.forEach((v,i)=>assert.ok(Math.abs(v-([1,2,-3,4][i]??0))<1e-10));
  assert.throws(()=>fitFringe37([]));
});
