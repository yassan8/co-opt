// Reproduce the co-light LED comparison from the saved example. No live
// project or network involved. The output directory belongs to the caller.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';
import {withEngine} from '../../tools/local/native-engine.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';
import {example,readDocument,copyWithHousing,scanSettings,startingGrid,summaryRows,binRows} from '../../src/app/light/model.ts';

const {values:{out,native}}=parseArgs({options:{out:{type:'string'},native:{type:'boolean'}}});
if(!out)throw Error('Supply --out <new report directory> and optionally --native for CPU parity.');
const dir=resolve(out);
mkdirSync(dir,{recursive:true});
const base=new URL('../../Examples/LED Collimator.json',import.meta.url);
const file=readFileSync(base);
const sha=b=>createHash('sha256').update(b).digest('hex');
const model=JSON.parse(file.toString('utf8').replace(/^\uFEFF/,''));
const save=(file,data)=>writeFileSync(join(dir,file),JSON.stringify(data,null,2)+'\n');
const csv=(file,rows)=>writeFileSync(join(dir,file),'\uFEFF'+rows.map(row=>row.map(x=>x??'').join(',')).join('\r\n')+'\r\n');
const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8'));
const inspected=await runSavedAnalysis({op:'inspect',model});
const {source:{config,rows}}=readDocument(model);
const n=config.physicalOptics.emitter.samples;
assert.equal(n,32768,'Re-establish convergence thresholds if the source sampling changes');
const high=1048576;
const mainEngine=native?'native':'wasm';
const compare=(a,b,eps,label='')=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=eps,label+' '+a+' vs. '+b);
const tolerances={balanceMw:1e-9,irradianceWm2:1e-8,baselineMw:1e-9,engineMw:1e-10,scanMw:1e-10,
  convergenceHighEfficiencyPp:0.01,convergenceHighStrayUw:0.015};
const metrics=['efficiency','directEfficiency','strayFraction','receivedMw','strayMw','directMw',
  'baffleAbsorbedMw','wallAbsorbedMw','returnedMw','truncatedMw','balanceErrorMw','wallHits','baffleHits','strayCount','directCount'];
const checks={maxBalanceMw:0,maxMapIntegralErrorMw:0,maxBackendErrorMw:null,maxBackendPixelErrorWm2:null,maxScanErrorMw:0};
const info={sample:'LED Collimator.json',sha256:sha(file),configurationId:config.id,
  source:config.physicalOptics.emitter,sensor:config.physicalOptics.sensor,
  fieldNumber:config.physicalOptics.fieldNumber,rows:rows.length,tolerances,checks,results:[],scans:[],sensitivity:[]};
const run=async(design,conditions,engine=mainEngine)=>{
  const begin=performance.now();
  const answer=await withEngine('surface',engine==='native'?{engine,threads:6}:{engine},nativeCall=>
    runSavedAnalysis({model:design,op:'surface',conditions},{},{nativeCall}));
  if(engine==='native')assert.equal(answer.execution.engine,'native-rust');
  if(engine==='wasm')assert.equal(answer.execution.engine,'rust-wasm');
  return {report:answer.result,engine:answer.execution.engine,workers:answer.result.rayonWorkers,timeMs:performance.now()-begin};
};
function audit(report){
  for(const c of report.cases){
    for(const q of [c,...c.spectrum]){
      checks.maxBalanceMw=Math.max(checks.maxBalanceMw,Math.abs(q.balanceErrorMw));
      compare(q.balanceErrorMw,0,tolerances.balanceMw,'power budget');
      compare(q.receivedMw+q.upstreamLossMw+q.entranceBlockedMw+q.wallAbsorbedMw+q.baffleAbsorbedMw+
        q.returnedMw+q.outsideSensorMw+q.truncatedMw,q.inputMw,tolerances.balanceMw);
    }
    if(c.maps)for(const [channel,name] of [['total','receivedMw'],['direct','directMw'],['stray','strayMw']]){
      const v=c.maps[channel],integrated=v.reduce((a,b)=>a+b,0)*c.sensor.widthMm*c.sensor.heightMm/(1000*v.length);
      checks.maxMapIntegralErrorMw=Math.max(checks.maxMapIntegralErrorMw,Math.abs(integrated-c[name]));
      compare(integrated,c[name],tolerances.balanceMw,'map integral');
    }
  }
}
function record(group,samples,result){
  const {report,engine,timeMs,workers}=result;
  for(const c of report.cases)info.results.push({group,samples,launched:report.launched,engine,workers,timeMs,id:c.id,
    ...Object.fromEntries(metrics.map(m=>[m,c[m]])),uniformity:c.sensor.uniformity,cv:c.sensor.coefficientOfVariation});
}
const baseResult=await run(model,{op:'physicalTrace',waveMap:null});
info.physicalReference={receivedMw:baseResult.report.sensor.receivedMw,efficiency:baseResult.report.efficiency};
const basic={op:'lightTrace',summaryOnly:true};
save('conditions.json',basic);
for(const group of ['straight','tapered']){
  const h=example(group);
  const fileName='LED Collimator - '+group+'.json';
  save(fileName,copyWithHousing(model,config.id,h));
  const design=read(fileName);
  const clean=structuredClone(design);
  delete clean.configurations.configurations[0].physicalOptics.coLight;
  assert.deepEqual(clean,model);
  assert.deepEqual(readDocument(design).source.config.physicalOptics.coLight,h);
  const primary=await run(design,{op:'lightTrace'});
  const r=primary.report;
  audit(r);record(group,n,primary);
  compare(r.cases[0].receivedMw,info.physicalReference.receivedMw,tolerances.baselineMw);
  for(const [k,x] of r.cases[0].maps.total.entries())
    compare(x,baseResult.report.sensor.maps.irradiance[k],tolerances.irradianceWm2);
  save(group+'.json',r);
  csv(group+'.csv',summaryRows(r));
  for(const c of r.cases)csv(group+'-'+c.id+'-map.csv',binRows(c));
  if(native){
    const ref=await run(design,{op:'lightTrace'},'wasm');
    audit(ref.report);record(group,n,ref);
    for(const [i,a] of r.cases.entries()){
      const b=ref.report.cases[i];
      for(const key of metrics){
        compare(a[key],b[key],tolerances.engineMw,'backend '+key);
        if(key.endsWith('Mw'))checks.maxBackendErrorMw=Math.max(checks.maxBackendErrorMw??0,Math.abs(a[key]-b[key]));
      }
      for(const name of ['total','direct','stray'])for(const [j,x] of a.maps[name].entries()){
        const error=Math.abs(x-b.maps[name][j]);
        checks.maxBackendPixelErrorWm2=Math.max(checks.maxBackendPixelErrorWm2??0,error);
        compare(error,0,tolerances.irradianceWm2);
      }
    }
  }
  const sizes=group==='straight'?[n,high]:[n,131072,524288,high];
  const grid=scanSettings(startingGrid(h));
  if(group==='tapered')save('conditions-scan.json',{...basic,baffleScan:grid});
  let previous;
  for(const samples of sizes){
    const scan=samples===n||samples===high;
    const res=await run(design,{...basic,emitter:{samples},...(scan?{baffleScan:grid}:{})});
    const current=res.report;
    audit(current);
    if(samples!==n)record(group,samples,res);
    if(group==='straight')assert.equal(current.cases[1].wallHits,0);
    if(samples===high&&group==='tapered'){
      for(const [k,x] of current.cases.entries()){
        compare(100*x.efficiency,100*previous.cases[k].efficiency,tolerances.convergenceHighEfficiencyPp,'high density %');
        compare(x.strayMw*1000,previous.cases[k].strayMw*1000,tolerances.convergenceHighStrayUw,'high density uW');
      }
    }
    if(scan){
      const s=current.baffleScan;
      const best=s.rows[s.bestIndex]??null;
      const match=s.rows.find(row=>row.zMm===h.baffles[0].zMm&&row.radiusMm===h.baffles[0].radiusMm);
      for(const key of ['directMw','strayMw']){
        const diff=Math.abs(current.cases[2][key]-match[key]);
        checks.maxScanErrorMw=Math.max(checks.maxScanErrorMw,diff);
        compare(diff,0,tolerances.scanMw,'fast mask '+key);
      }
      const cols=Object.keys(s.rows[0]);
      csv(group+'-scan-'+samples+'.csv',[[...cols,'selected'],...s.rows.map(row=>[...cols.map(k=>row[k]),row===best])]);
      info.scans.push({group,samples,grid,valid:s.rows.length,skipped:s.skipped,best});
      if(group==='straight')assert.equal(best,null);
      if(best && (best.zMm!==match.zMm||best.radiusMm!==match.radiusMm)){
        const extra={...h,baffles:[{radiusMm:best.radiusMm,zMm:best.zMm}]};
        const trial=(await run(design,{...basic,emitter:{samples},coLight:extra})).report;
        audit(trial);
        compare(best.strayMw,trial.cases[2].strayMw,tolerances.scanMw);
        compare(best.directMw,trial.cases[2].directMw,tolerances.scanMw);
      }
    }
    if(samples===high)save(group+'-high.json',{...current,baffleScan:undefined});
    previous=current;
    console.log(group,samples,current.cases.map(x=>[x.id,(x.strayMw*1e3).toFixed(6),(x.efficiency*100).toFixed(6)]));
  }
}
const variants=[];
for(const zMm of [59.9,60,60.1])for(const radiusMm of [5.62,5.64,5.66])variants.push({zMm,radiusMm});
for(const reflectance of [0,.01,.1])variants.push({reflectance});
for(const diffuseFraction of [.5,1])variants.push({diffuseFraction});
for(const variant of variants){
  const {zMm=60,radiusMm=5.64,reflectance=.05,diffuseFraction=0}=variant;
  const h=example('tapered');
  Object.assign(h.barrel,{reflectance,diffuseFraction});
  Object.assign(h.baffles[0],{zMm,radiusMm});
  const samples=131072;
  const {report}=await run(model,{...basic,coLight:h,emitter:{samples}});
  audit(report);
  const [,b,a]=report.cases;
  info.sensitivity.push({samples,zMm,radiusMm,reflectance,diffuseFraction,
    barrelStrayUw:b.strayMw*1e3,withBaffleStrayUw:a.strayMw*1e3,
    directLossPp:(b.directEfficiency-a.directEfficiency)*100,barrelEfficiencyPct:b.efficiency*100,
    withBaffleEfficiencyPct:a.efficiency*100,returnedMw:a.returnedMw,truncatedMw:a.truncatedMw});
}
for(const name of ['sensitivity','results'])csv(name+'.csv',[Object.keys(info[name][0]),...info[name].map(a=>Object.values(a))]);
assert.equal(sha(readFileSync(base)),info.sha256);
save('verification.json',info);
console.log({sample:info.sample,sha256:info.sha256,checks,apiVersion:inspected.apiVersion});
