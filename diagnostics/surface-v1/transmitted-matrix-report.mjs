// Join the full-field checks to the independent pupil profiles and
// single-threaded clocks. Link them only when all five identities agree.
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

export function fullFieldView({folder,dest,common,read,time,csv,template}){
  const a=read(folder,'matrix-accuracy');
  const refs=read(folder,'references');
  const timed=read(join(folder,'timed'),'timing');
  const shapes=read(folder,'profiles');
  for (const item of [a,refs,timed,shapes])assert.equal(item.documentSha256,common.documentSha256);
  assert.deepEqual(timed.sha256,a.sha256);
  assert.deepEqual(timed.sha256,common.kernelSha256);
  assert.deepEqual(timed.machine,common.machine);
  assert.equal(a.optiland,refs.optiland);
  const keys=['spotRmsUm','waveRms','throughput'];
  const engines=['native','wasm'];
  const samples=[['構成 ID','構成','視野','像高 mm','波長 nm','方式','リング','方位','積分点',
    '制限面','切替数','境界探索','実追跡点','スポット RMS µm','参照 µm','差 µm','波面 RMS λ','参照 λ','差 λ',
    '透過率','参照透過率','透過率差','3項目判定','診断','Native 中央値 ms','Native P95 ms','WASM 中央値 ms','WASM P95 ms',
    '各経路の実測回数','要求 SHA-256']];
  const seen=new Set();
  let count=0;
  for(const r of a.rows){
    const key=r.id+'-'+r.key;
    assert.ok(!seen.has(key));
    seen.add(key);
    const name=a.configurations.find(x=>x.configurationId===r.configurationId).configurationName;
    const independent=refs.results.find(v=>v.id===r.id).simpson.at(-1);
    assert.ok(keys.every(k=>r.reference[k]===independent[k]));
    assert.equal(r.within,!r.issue&&keys.every(k=>Math.abs(r.residual[k])<=a.tolerances[k]
      &&Math.abs(r.residual[k]+r.nativeDelta[k])<=a.tolerances[k]));
    if(r.mode==='transmitted'){
      const shape=shapes.profiles.find(p=>p.id===r.id&&p.spokes===r.spokes);
      assert.ok(shape);
      assert.ok(Math.abs(shape.centreYMm-refs.results.find(v=>v.id===r.id).centreYMm)<1e-8);
      assert.equal(shape.limits.length,shape.rotational?1:r.spokes);
    }
    if(r.spokes===80&&!r.issue){
      r.clocks={};
      for(const e of engines){
        const t=timed.stats[e].find(v=>v.id===r.id&&v.key===r.key);
        assert.equal(t.requestSha256,r.requestSha256);
        assert.ok(keys.every(k=>Math.abs(t.delta[k])<=1e-9));
        r.clocks[e]=time(t);
      }
      ++count;
    }
    samples.push([r.configurationId,name,r.field,r.imageYmm,r.wavelengthNm,r.mode==='fixed'?'固定点':'通過境界',
      r.rings,r.spokes,r.rings*r.spokes,r.limits?.join(' '),r.mode==='fixed'?null:r.switches?.length??0,
      r.probes,r.actualTraces,...keys.flatMap(k=>[r.value?.[k],r.reference[k],r.residual?.[k]]),
      r.issue?'計算不可':r.within?'合格':'範囲外',r.issue&&r.issue.surfaceId+' '+r.issue.code,
      ...engines.flatMap(k=>[r.clocks?.[k].medianMs,r.clocks?.[k].p95Ms]),r.clocks?.native.trials,r.requestSha256]);
  }
  assert.ok(engines.every(k=>timed.stats[k].length===count));
  assert.equal(a.rows.length,4*refs.results.length);
  assert.equal(shapes.profiles.length,2*refs.results.length);
  assert.equal(a.summary['transmitted-80'].passed,refs.results.length);
  csv('all-fields',samples);
  const data={...a,profiles:shapes.profiles,machine:timed.machine,reference:refs.results};
  const radial=existsSync(join(folder,'radial-comparison.json'))?read(folder,'radial-comparison'):null;
  if(radial){
    assert.equal(radial.documentSha256,a.documentSha256);
    assert.deepEqual(radial.sha256,a.sha256);
    assert.deepEqual(radial.tolerances,a.tolerances);
    assert.equal(radial.records.length,2*refs.results.length);
    const groups=refs.results.map(r=>r.id).sort();
    for(const [variable,phase] of [['squaredRadius',0],['radius',Math.PI/80]]){
      const subset=radial.records.filter(r=>r.variable===variable&&r.phaseRad===phase);
      assert.deepEqual(subset.map(r=>r.id).sort(),groups);
      for(const r of subset){
        const standard=a.rows.find(row=>row.id===r.id&&row.key==='transmitted-80');
        assert.equal(r.points,standard.rings*standard.spokes);
        for(const k of keys){
          assert.equal(r.value[k]-standard.reference[k],r.delta[k]);
          assert.equal(r.within[k],Math.max(Math.abs(r.delta[k]),Math.abs(r.nativeDelta[k]))<=a.tolerances[k]);
        }
        assert.equal(r.passed,keys.every(k=>r.within[k]));
      }
      const summary=radial.summary.find(s=>s.variable===variable&&s.phase===phase);
      assert.equal(summary.total,groups.length);
      assert.equal(summary.passed,subset.filter(r=>r.passed).length);
      for(const k of keys)assert.equal(summary.passedByMetric[k],subset.filter(r=>r.within[k]).length);
    }
    data.radial=radial;
  }
  writeFileSync(join(dest,'all-fields.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  const view=readFileSync(new URL('./transmitted-matrix-view.html',import.meta.url),'utf8');
  const css=template.match(/<style>([\s\S]*?)<\/style>/)[1];
  const html=view.replace('/*SHARED*/',()=>css)
    .replace('__DATA__',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
  writeFileSync(join(dest,'fields.html'),html,{flag:'wx'});
  const s=a.summary['transmitted-80'];
  return '<p class="matrix-link"><a href="fields.html">全視野の比較を開く　→</a>　12 × 80点の通過瞳で '+s.passed+' / '+s.total+' 条件が許容差内</p>';
}
