// Assemble a small, independently checkable summary from the measured runs.
// Raw prescriptions, per-ray events and individual stopwatch readings stay
// in the measurement directories. This file contains no local file paths.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

import {fullFieldView} from './transmitted-matrix-report.mjs';
const [axial,field,dest,matrix]=process.argv.slice(2);
assert.ok(axial&&field&&dest,'Use transmitted-report.mjs axial-directory field-directory output-directory');
const read=(path,key)=>JSON.parse(readFileSync(join(path,key+'.json'),'utf8').replace(/^\uFEFF/,''));
const metrics=['spotRmsUm','waveRms','throughput'];
const backends=['native','wasm'];
const max=(values)=>Math.max(...values.map(Math.abs));
const digest=s=>assert.match(s,/^[0-9a-f]{64}$/);
const metricMap=fn=>Object.fromEntries(metrics.map(k=>[k,fn(k)]));
const labelMap={axis:'軸上',field:'軸外'};
const clean=(s)=>String(s??'').replaceAll('"','""');
function csv(name,rows){
  const lines=rows.map(r=>r.map(c=>typeof c==='number'?(assert.ok(Number.isFinite(c)),String(c)):'"'+clean(c)+'"').join(','));
  writeFileSync(join(dest,name+'.csv'),'\uFEFF'+lines.join('\r\n')+'\r\n',{flag:'wx'});
}
function time(rec) {
  if(!rec)return;
  const v=rec.timesMs.slice().sort((x,y)=>x-y);
  assert.ok(v.every(n=>Number.isFinite(n)&&n>0));
  assert.equal(v.length,rec.trials);
  assert.equal(rec.medianMs,v[(v.length-1)/2]);
  const p95Ms=v[Math.ceil(.95*v.length)-1];
  if(rec.p95Ms!==undefined)assert.equal(rec.p95Ms,p95Ms);
  return {trials:v.length,warmupPerBlock:rec.warmup,block:rec.block,medianMs:rec.medianMs,p95Ms};
}
function gradient(auto) {
  let count=0,passed=0,tests=0;
  const issues=[];
  for(const c of auto.checks)for(const k of metrics){
    const good=[];
    count++;
    for(const s of c.series){
      const m=s.metrics.find(v=>v.id===k);
      assert.equal(m.ok,m.scaledError<=m.tolerance);
      tests++;
      passed+=Number(m.ok);
      good.push(m.ok);
      if(!m.ok)issues.push({variable:c.variable,id:k,step:s.step,scaledError:m.scaledError,tolerance:m.tolerance});
    }
    assert.ok(good.some((a,i)=>a&&good[i+1]),c.variable+' '+k+' requires two consecutive steps');
  }
  return {count,passed,tests,issues};
}

const report={version:1,groups:[]};
const comparison=[['視野','視野番号','像高 mm','構成 ID','構成','波長 nm','方式','半径変数','リング数','方位数','積分点','遮蔽点',
  '境界探索','実追跡点','回転再利用','鏡映再利用','透過率','Optiland 透過率','透過率差','スポット RMS µm',
  'Optiland スポット RMS µm','スポット差 µm','波面 RMS λ','Optiland 波面 RMS λ','波面差 λ','許容差内',
  '同一点の像面座標差 最大 mm','Native 中央値 ms','Native P95 ms','WASM 中央値 ms','WASM P95 ms','各経路の測定回数','要求 SHA-256']];
const gradients=[['視野','視野番号','構成 ID','構成','変数','評価値','変数尺度','刻み','co-opt 自動微分','Optiland 中央差分','尺度調整後の差','許容差','許容差内']];
for(const [group,folder,target,source] of [
  ['axis',axial,'transmitted-8','optTimed'],['field',field,'transmitted-12','optField']
]){
  const input=read(folder,'inputs'),ref=read(folder,source),timed=read(folder,'timing'),auto=read(folder,'optGrad');
  const fieldNumber=input.fieldNumber??1;
  digest(input.documentSha256);
  for(const d of [ref,timed,auto])assert.equal(d.documentSha256,input.documentSha256);
  assert.equal(ref.optiland,auto.optiland);
  assert.equal(ref.results.length,input.inputs.length);
  assert.equal(auto.results.length,input.inputs.length);
  const meta={model:input.model,documentSha256:input.documentSha256,
    optiland:ref.optiland,numpy:ref.numpy,tolerances:ref.tolerances,
    machine:timed.machine,kernelSha256:timed.sha256,rounds:timed.rounds,scope:timed.scope};
  for(const p of Object.values(meta.kernelSha256))digest(p);
  if(group==='axis')report.common=meta;
  else assert.deepEqual(report.common,meta);
  const cases=[];
  for(const [i,c] of input.inputs.entries()){
    const data=ref.results[i],g=auto.results[i];
    assert.equal(c.id,data.id);
    assert.equal(g.id,c.id);
    const checks=gradient(g);
    for(const v of g.checks)for(const s of v.series)for(const m of s.metrics)
      gradients.push([labelMap[group],fieldNumber,c.configurationId,c.name,v.variable,m.id,v.scale,s.step,m.ad,m.optiland,m.scaledError,m.tolerance,m.ok?'合格':'範囲外']);
    const q=c.samples[0].request;
    assert.equal(c.convergence.status,'converged');
    assert.equal(q.field.kind,'imageHeight');
    assert.equal(q.pupilRule.domain,'entrance');
    assert.equal(q.wavefront.reference.kind,'detector');
    assert.deepEqual(q.wavefront.remove,['piston']);
    assert.equal(q.wavefront.sign,'rayMinusChief');
    assert.equal(q.spotReference,'chief');
    const last=data.independent.simpson.at(-1);
    const independent=metricMap(k=>last[k]??data.independent[k]);
    const items=[];
    const hr=read(folder,c.id+'-'+target);
    const boundary=hr.result.pupilBoundary;
    assert.equal(hr.result.chief.weight,0);
    assert.equal(hr.result.failed,0);
    assert.ok(boundary.intervals.length>0);
    assert.equal(boundary.rotatedNodes+boundary.reflectedNodes+boundary.integrationTraces,hr.result.pointCount);
    const summary={id:c.id,configId:c.configurationId,name:c.name,wavelengthNm:c.wavelengthNm,
      imageXYmm:q.field.xyMm,originMm:q.pupilPose?.originMm??[0,0,q.originZMm],nominalRadiusMm:c.radiusMm,
      initialSlopes:q.field.initialSlopes,independent,independentDetail:data.independent,independentTiming:time(data.referenceTiming),
      gradient:checks,convergence:c.convergence.status,
      maxFullTraceDelta:metricMap(k=>Math.abs(c.allAzimuths[k]-hr.result[k])),
      boundary,items};
    assert.ok(max(Object.values(summary.maxFullTraceDelta))<1e-9);
    for(const [idx,s] of c.samples.entries()){
      const r=data.comparisons[idx];
      const {mode,key,rings,pointCount,blocked,requestSha256}=s;
      assert.equal(key,r.key);
      digest(requestSha256);
      const v=s.metrics;
      const delta=metricMap(k=>v[k]-independent[k]);
      assert.deepEqual(delta,r.deltas);
      const valid=metrics.every(k=>Math.abs(delta[k])<=ref.tolerances[k]);
      assert.equal(valid,r.within);
      if(key===target){
        assert.ok(valid);
        for(const k of metrics)assert.equal(hr.result[k],v[k]);
      }
      const matched=r.matched;
      if(matched){
        assert.ok(matched.imageXYmm<=ref.tolerances.imageXYmm);
        for(const k of metrics)assert.ok(Math.abs(matched[k]-v[k])<=ref.tolerances[k]);
      }
      const clocks={};
      for(const name of backends){
        const rec=timed.stats[name].find(a=>a.id===c.id&&a.key===key);
        assert.equal(!!rec,s.measure!==false);
        if(rec){
          assert.equal(rec.requestSha256,requestSha256);
          assert.ok(max(Object.values(rec.delta))<=1e-9);
          clocks[name]=time(rec);
        }
      }
      const arc=mode==='transmitted';
      const probes=arc?s.probes??c.probeCount:0;
      const rotated=arc?s.rotatedNodes??pointCount-rings:0;
      const mirrored=arc?s.reflectedNodes??0:0;
      const traced=pointCount-rotated-mirrored;
      if(key===target){
        assert.equal(traced,boundary.integrationTraces);
        assert.equal(probes,boundary.probes);
      }
      const {spokes,radialVariable='squaredRadius'}=s.request.pupilRule;
      const item={key,mode,rings,spokes,radialVariable,pointCount,blocked,probes,traced,rotated,mirrored,
        requestSha256,metrics:v,delta,valid,matched,matchedTiming:time(r.timing),clocks};
      items.push(item);
      comparison.push([labelMap[group],fieldNumber,c.field?.xyMm?.[1]??0,c.configurationId,c.name,c.wavelengthNm,
        arc?'通過境界':'固定点',radialVariable==='radius'?'半径':'半径²',rings,spokes,pointCount,blocked,probes,traced,rotated,mirrored,
        v.throughput,independent.throughput,delta.throughput,v.spotRmsUm,independent.spotRmsUm,delta.spotRmsUm,
        v.waveRms,independent.waveRms,delta.waveRms,valid?'合格':'範囲外',matched?.imageXYmm,
        ...backends.flatMap(k=>[clocks[k]?.medianMs,clocks[k]?.p95Ms]),clocks.native?.trials,requestSha256]);
    }
    cases.push(summary);
  }
  const targets=cases.map(c=>c.items.find(s=>s.key===target));
  const ratios=Object.fromEntries(backends.map(k=>[k,cases.map((c,i)=>{
    const fixed=c.items.find(x=>x.key===target.replace('transmitted','fixed'));
    assert.equal(fixed.pointCount,targets[i].pointCount);
    return fixed.clocks[k].medianMs/targets[i].clocks[k].medianMs;
  })]));
  const matched=cases.flatMap(c=>c.items.filter(s=>s.matched));
  const total=key=>cases.reduce((n,c)=>n+c.gradient[key],0);
  report.groups.push({id:group,fieldNumber,target,ratios,
    maxError:metricMap(k=>max(targets.map(s=>s.delta[k]))),
    maxImageXYmm:max(matched.map(s=>s.matched.imageXYmm)),
    maxMatchedError:metricMap(k=>max(matched.map(s=>s.matched[k]-s.metrics[k]))),
    gradient:{metrics:total('count'),passed:total('passed'),tests:total('tests')},cases});
}
mkdirSync(dest,{recursive:true});
writeFileSync(join(dest,'transmitted-pupil.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
csv('comparison',comparison);
csv('gradients',gradients);
const template=readFileSync(new URL('./transmitted-view.html',import.meta.url),'utf8');
const extra=matrix?fullFieldView({folder:matrix,dest,common:report.common,read,time,csv,template}):'';
const embedded=JSON.stringify(report).replaceAll('<','\\u003c');
writeFileSync(join(dest,'index.html'),template.replace('<!--MATRIX_LINK-->',()=>extra).replace('__DATA__',()=>embedded),{flag:'wx'});
for(const {cases,...info} of report.groups) process.stdout.write(JSON.stringify(info)+'\n');
