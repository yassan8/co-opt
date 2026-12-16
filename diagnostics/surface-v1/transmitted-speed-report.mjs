// Build a portable report from the paired runs and the independent stop check.
// No data is fetched by the resulting HTML. Raw times stay in the output folder.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';

const [matrix,layoutPath,out]=process.argv.slice(2);
assert.ok(matrix&&layoutPath&&out,'Use a matrix directory, checked layout JSON and new output folder.');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const result=read(join(matrix,'speed.json'));
const {raw,...rawMeta}=read(join(matrix,'speed-samples.json'));
assert.deepEqual(result,rawMeta);
const check=read(join(matrix,'matrix-accuracy.json'));
const layout=read(layoutPath);
for(const file of [layout,check]){
  for(const key of ['model','documentSha256','optiland'])assert.equal(result[key],file[key]);
}
const engines=['native','wasm'],metrics=['spotRmsUm','waveRms','throughput'];
const records=check.rows.filter(r=>r.key==='transmitted-80');
assert.equal(records.length,result.rows.length);
assert.equal(records.length,raw.length);
assert.equal(result.threads,1);
assert.deepEqual(result.rows.map(r=>r.id),records.map(r=>r.id));
assert.equal(new Set(records.map(r=>r.id)).size,records.length);
const fields=[['configuration','field','image_y_mm','backend','rings','spokes','wavelength_nm',
  'before_ms','after_ms','speedup','before_p95_ms','after_p95_ms','before_probes','after_probes',
  'before_traced','after_traced',...metrics.flatMap(k=>[k+'_before',k+'_after',k+'_optiland',
    k+'_abs_change',k+'_abs_error',k+'_tolerance']),'request_sha256']];
for(const [i,r] of result.rows.entries()){
  const test=records[i];
  assert.ok(test.within);
  for(const k of ['configurationId','id','field','imageYmm','wavelengthNm','rings','spokes','requestSha256','reference'])
    assert.deepEqual(r[k],test[k]);
  assert.equal(raw[i].id,r.id);
  for(const engine of engines){
    assert.equal(result.sha256.after[engine],check.sha256[engine]);
    assert.notEqual(result.sha256.after[engine],result.sha256.before[engine]);
    const {before,after,change,speedup}=r[engine];
    for(const [label,rec] of Object.entries({before,after})){
      const {timesMs,...stats}=raw[i][engine][label];
      const times=timesMs.toSorted((x,y)=>x-y),n=times.length;
      assert.ok(n===result.rounds*result.trials&&times.every(t=>Number.isFinite(t)&&t>0));
      assert.equal(rec.medianMs,(times[(n-1)>>1]+times[n>>1])/2);
      assert.equal(rec.p95Ms,times[Math.ceil(.95*n)-1]);
      for(const key of Object.keys(stats))assert.deepEqual(rec[key],stats[key]);
      for(const k of metrics){
        assert.equal(result.tolerances[k],check.tolerances[k]);
        assert.equal(rec.residual[k],Math.abs(rec.value[k]-r.reference[k]));
        assert.ok(rec.residual[k]<=result.tolerances[k]);
        assert.equal(change[k],Math.abs(after.value[k]-before.value[k]));
        assert.ok(change[k]<=result.tolerances[k]);
        if(engine==='wasm')assert.equal(after.value[k],test.value[k]);
        else assert.equal(after.value[k]-test.value[k],test.nativeDelta[k]);
      }
    }
    assert.equal(speedup,before.medianMs/after.medianMs);
    fields.push([r.configurationId,r.field,r.imageYmm,engine,r.rings,r.spokes,r.wavelengthNm,
      before.medianMs,after.medianMs,speedup,before.p95Ms,after.p95Ms,before.probes,after.probes,
      before.integrationTraces,after.integrationTraces,...metrics.flatMap(k=>[before.value[k],after.value[k],
        r.reference[k],change[k],after.residual[k],result.tolerances[k]]),r.requestSha256]);
  }
}
const aim=[['configuration','field','point','stop_x_mm','stop_y_mm','first_block','recovered','outside_mm',
  'continued_faces','coopt_stop_residual_mm','optiland_stop_residual_mm','maximum_delta_mm']];
const configurations=check.configurations.map(cfg=>{
  const {configurationId:id,configurationName:name,fieldCount}=cfg;
  const c=layout.cases.find(v=>v.configurationId===id);
  const list=result.rows.filter(r=>r.configurationId===id);
  assert.equal(list.length,fieldCount);
  assert.equal(c.rows.length,c.attempted);
  assert.equal(c.rows.filter(v=>v.blockedAt).length,c.blocked);
  assert.equal(c.rows.filter(v=>v.recovered).length,c.recovered);
  assert.equal(c.maximumDeltaMm,Math.max(...c.rows.map(v=>v.maximumDeltaMm)));
  assert.ok(c.maximumDeltaMm<=check.tolerances.imageXYmm);
  for(const v of c.rows){
    assert.ok(list.some(r=>r.field===v.field));
    if(v.recovered)assert.ok(v.blockedAt&&v.outsideMm>0&&v.reversedFaces.length);
    aim.push([id,v.field,v.point,...v.targetMm,v.blockedAt??'',v.recovered,v.outsideMm??'',
      v.reversedFaces.join('/'),v.cooptResidualMm??'',v.optilandResidualMm,v.maximumDeltaMm]);
  }
  return {id,name,attempted:c.attempted,blocked:c.blocked,maximumDeltaMm:c.maximumDeltaMm,
    recovered:c.rows.filter(v=>v.recovered)};
});
function summarize(engine,rows) {
  assert.ok(rows.length);
  const entries=rows.map(r=>r[engine]);
  const maximum=fn=>Object.fromEntries(metrics.map(k=>[k,Math.max(...entries.map(v=>fn(v,k)))]));
  const ms=side=>entries.reduce((n,r)=>n+r[side].medianMs,0);
  return {count:entries.length,beforeMs:ms('before'),afterMs:ms('after'),speedup:ms('before')/ms('after'),
    slowestGain:Math.min(...entries.map(r=>r.speedup)),maxError:maximum((v,k)=>v.after.residual[k]),
    maxChange:maximum((v,k)=>v.change[k])};
}
const off=result.rows.filter(r=>r.imageYmm!==0);
const summary=Object.fromEntries(engines.map(engine=>[engine,{
  offAxis:summarize(engine,off),all:summarize(engine,result.rows),
  byConfiguration:configurations.map(({id})=>({id,...summarize(engine,off.filter(r=>r.configurationId===id))})),
}]));
const data={...result,configurations,summary};
const tpl=readFileSync(new URL('./transmitted-speed-view.html',import.meta.url),'utf8');
const escaped=JSON.stringify(data).replaceAll('<','\\u003c');
assert.equal(tpl.split('__DATA__').length,2);
const html=tpl.replace('__DATA__',()=>escaped);
if(!existsSync(out))mkdirSync(out,{recursive:true});
const write=(p,s)=>writeFileSync(join(out,p),s,{flag:'wx'});
const cell=v=>{
  if(typeof v==='number'){assert.ok(Number.isFinite(v));return String(v);}
  const s=String(v);
  return '"'+(/^\s*[=+\-@]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';
};
const csv=rows=>'\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
write('speed.csv',csv(fields));
write('layout.csv',csv(aim));
write('results.json',JSON.stringify(data,null,2)+'\n');
write('speed-samples.json',JSON.stringify({...result,raw},null,2)+'\n');
write('index.html',html);
console.log(JSON.stringify(summary,null,2));
