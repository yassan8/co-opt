// Export actual production requests for independent, on-axis, circular
// reference checks. The optical solver never depends on this diagnostic.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';

const [file,folder,nm,origin='-10']=process.argv.slice(2);
if(!file||!folder||!(Number(nm)>0)||!Number.isFinite(Number(origin)))
  throw new Error('Use path/to/design.json output-folder wavelength-nm [origin-z-mm]');
const model=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const info=await runSavedAnalysis({op:'inspect',model});
const configurations=info.configurations;
assert.ok(configurations.length>0);
const cfg=configurations.map((c,i)=>{
  const wavelengthNm=c.wavelengthsNm.find(v=>Math.abs(v-Number(nm))<1e-9);
  assert.ok(c.fieldCount>0&&wavelengthNm>0&&c.entrancePupilDiameterMm>0);
  return {id:'c'+(i+1),configurationId:c.configurationId,conditions:{wavelengthNm}};
});
const common={op:'traceWithJacobian',fieldNumber:1,originZMm:Number(origin),
  wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']},
  spotReference:'chief',includeReference:true,gradient:{mode:'valueOnly'},returnRays:false};
const conditions=(boundary,rings)=>({...common,pupilRule:{boundary,rings,spokes:4*(rings+1),domain:'entrance',
  innerRatio:0,phaseRad:0,...(boundary==='transmitted'?{radialScan:16,radialVariable:'squaredRadius'}:{})}});
const run=conditions=>runSavedAnalysis({op:'surface',model,conditions});
const write=(id,data)=>writeFileSync(join(folder,id+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
mkdirSync(folder);
const metrics=b=>({spotRmsUm:b.spotRmsUm,waveRms:b.waveRms,throughput:b.throughput});
const joint=cfg.length>1?await run({...conditions('transmitted',8),configurationSet:cfg}):null;
const inputs=[];
let documentSha256;
for (const [i,c] of cfg.entries()){
  const {configurationId,configurationName:name}=configurations[i];
  const samples=[];
  let design;
  for (const [mode,rings] of [['fixed',3],['transmitted',3],['fixed',8],['transmitted',8],['transmitted',12],['fixed',24]]){
    const opt={...conditions(mode,rings),configurationId,...c.conditions};
    const trial=await run(opt);
    const b=trial.result,q=trial.conditions.resolved;
    documentSha256??=trial.model.documentSha256;
    assert.match(documentSha256,/^[0-9a-f]{64}$/);
    assert.equal(documentSha256,trial.model.documentSha256);
    assert.equal(trial.conditions.backend,'rust-wasm');
    assert.equal(q.pupilRadiusMm,configurations[i].entrancePupilDiameterMm/2);
    assert.deepEqual(q.field,{kind:'imageHeight',xyMm:[0,0]});
    assert.equal(b.failed,0);
    assert.equal(b.auxiliaryCount,1);
    if(mode==='transmitted'){
      const edge=b.pupilBoundary;
      assert.equal(edge.rotationalSymmetry,true,'Independent reference requires a coaxial system');
      assert.equal(edge.maxIntervalsPerSpoke,1);
      assert.equal(edge.limitingSurfaceIds.length,1);
      assert.ok(edge.clearFraction>0&&edge.clearFraction<1,'This check needs a partially blocked pupil');
      assert.equal(edge.outerRangeMm[0],edge.outerRangeMm[1]);
      assert.equal(edge.integrationTraces,rings);
      assert.equal(b.inputWeight,1);
      assert.ok(Math.abs(edge.clearFraction-b.throughput)<1e-12);
      if(rings===8){
        if(joint)assert.deepEqual(metrics(joint.result.configurationSet[i].result),metrics(b));
        const audit=await run({...opt,op:'checkConvergence'});
        assert.equal(audit.result.convergence.status,'converged');
        write(c.id+'-refine',audit.result.convergence);
        // Selecting a ray disables all rotational reuse. Verify the compact
        // value-only execution against independent traces of every node.
        const slow=await run({...opt,traceRayIds:[0]});
        assert.equal(slow.result.pupilBoundary.integrationTraces,b.pointCount);
        for (const k of Object.keys(metrics(b))) assert.ok(Math.abs(b[k]-slow.result[k])<1e-9);
        write(c.id+'-all-azimuths',metrics(slow.result));
        design={radiusMm:q.pupilRadiusMm,edgeMm:edge.outerRangeMm[0],limit:edge.limitingSurfaceIds[0],
          probeCount:edge.probes,clearFraction:edge.clearFraction,wavelengthNm:q.wavelengthNm,
          convergence:audit.result.convergence,allAzimuths:metrics(slow.result)};
      }
    }
    const key=mode+'-'+rings;
    if(rings<=8){
      const points=await run({...opt,returnRays:true,rayDetail:'intercepts'});
      assert.deepEqual(metrics(points.result),metrics(b));
      write(c.id+'-'+key,points);
    }
    samples.push({key,mode,rings,pointCount:b.pointCount,blocked:b.blocked,
      requestSha256:trial.conditions.requestSha256,metrics:metrics(b),request:q});
  }
  inputs.push({id:c.id,configurationId,name,...design,samples});
  process.stderr.write(c.id+' '+name+' '+design.limit+' '+design.edgeMm+' mm\n');
}
write('inputs',{model:basename(file),documentSha256,configurations,
  jointRequestSha256:joint?.conditions.requestSha256,originZMm:Number(origin),inputs});
