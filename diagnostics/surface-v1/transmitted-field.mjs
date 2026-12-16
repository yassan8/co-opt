// Meridional off-axis check. No model-specific surface IDs or dimensions.
// Solve for the centre ray on the saved stop before placing the entrance disk.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';

const [file,folder,nm,field='2',origin='-10']=process.argv.slice(2);
const fieldNumber=Number(field),originZMm=Number(origin);
assert.ok(file&&folder&&Number(nm)>0&&Number.isInteger(fieldNumber)&&fieldNumber>1&&Number.isFinite(originZMm));
const model=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const info=await runSavedAnalysis({op:'inspect',model});
const {configurations}=info;
const run=conditions=>runSavedAnalysis({op:'surface',model,conditions});
const write=(id,data)=>writeFileSync(join(folder,id+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
mkdirSync(folder);
const inputs=[];
let documentSha256;
const settings=[
  ['fixed-3',3,16],['transmitted-3',3,16],['fixed-8',8,36],
  ['transmitted-8',8,36],['transmitted-8s',8,36,'squaredRadius'],
  ['fixed-12',12,52],['transmitted-12',12,52],['fixed-24',24,100],['transmitted-16',16,68]
];
for(const [i,c] of configurations.entries()){
  const wavelengthNm=c.wavelengthsNm.find(v=>Math.abs(v-Number(nm))<1e-9);
  assert.ok(c.fieldCount>=fieldNumber&&wavelengthNm>0&&c.entrancePupilDiameterMm>0);
  const common={op:'traceWithJacobian',configurationId:c.configurationId,fieldNumber,wavelengthNm,
    wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']},
    spotReference:'chief',includeReference:true,gradient:{mode:'valueOnly'}};
  const anchor=await run({...common,originZMm,pupilRule:{domain:'stop',rings:1,spokes:8},returnRays:true});
  const q=anchor.conditions.resolved;
  const {launchMm,incident}=anchor.result.chief.events[0];
  assert.equal(q.field.kind,'imageHeight');
  assert.ok(q.field.xyMm[0]===0&&q.field.xyMm[1]!==0&&launchMm[0]===0&&incident[0]===0);
  const pupilPose={originMm:launchMm,anglesRad:[0,0,0]};
  const field={...q.field,initialSlopes:incident.slice(0,2).map(x=>x/incident[2])};
  const id='c'+(i+1),samples=[];
  let convergence,allAzimuths;
  for(const [key,rings,spokes,variable='radius'] of settings){
    const mode=key.split('-')[0],clip=mode==='transmitted';
    const pupilRule={domain:'entrance',rings,spokes,innerRatio:0,phaseRad:0,boundary:mode,
      ...(clip?{radialVariable:variable,radialScan:16}:{})};
    const conditions={...common,pupilPose,field,pupilRule,returnRays:false};
    const test=await run(conditions);
    documentSha256??=test.model.documentSha256;
    assert.match(documentSha256,/^[0-9a-f]{64}$/);
    assert.equal(test.model.documentSha256,documentSha256);
    const b=test.result,edge=b.pupilBoundary;
    assert.equal(b.failed,0);
    assert.equal(b.auxiliaryCount,1);
    assert.equal(b.pointCount,rings*spokes,'This reference needs one interval on every spoke');
    assert.equal(test.conditions.resolved.pupilRadiusMm,c.entrancePupilDiameterMm/2);
    const metrics={spotRmsUm:b.spotRmsUm,waveRms:b.waveRms,throughput:b.throughput};
    const measure=!['transmitted-8s','transmitted-16'].includes(key);
    if(clip){
      assert.equal(edge.rotationalSymmetry,false);
      assert.equal(edge.integrationTraces+edge.reflectedNodes,b.pointCount);
      assert.equal(b.blocked,0);
      assert.ok(Math.abs(b.throughput-edge.clearFraction)<1e-12);
    }
    if(key==='transmitted-12'){
      // Selecting a ray disables reflected paths. Compare with full tracing.
      const slow=(await run({...conditions,traceRayIds:[0]})).result;
      assert.equal(slow.pupilBoundary.integrationTraces,b.pointCount);
      allAzimuths={};
      for(const k of Object.keys(metrics)){
        allAzimuths[k]=slow[k];
        assert.ok(Math.abs(b[k]-slow[k])<1e-9);
      }
      convergence=(await run({...conditions,op:'checkConvergence'})).result.convergence;
      assert.equal(convergence.status,'converged');
    }
    if(rings<=12){
      const details=await run({...conditions,returnRays:true,rayDetail:'intercepts'});
      assert.equal(details.result.waveRms,b.waveRms);
      write(id+'-'+key,details);
    }
    const diagnostic=clip?{probes:edge.probes,limitingSurfaceIds:edge.limitingSurfaceIds,
      arcCount:edge.arcCount,integrationTraces:edge.integrationTraces,reflectedNodes:edge.reflectedNodes,
      outerRangeMm:edge.outerRangeMm,rotatedNodes:edge.rotatedNodes}:{};
    samples.push({key,mode,rings,spokes,measure,pointCount:b.pointCount,blocked:b.blocked,...diagnostic,
      requestSha256:test.conditions.requestSha256,metrics,request:test.conditions.resolved});
    process.stderr.write([id,key,b.spotRmsUm,b.waveRms,b.throughput].join(' ')+'\n');
  }
  inputs.push({id,configurationId:c.configurationId,name:c.configurationName,
    radiusMm:c.entrancePupilDiameterMm/2,wavelengthNm,stopSurfaceId:q.stopSurfaceId,
    anchorSha256:anchor.conditions.requestSha256,field,pupilPose,convergence,allAzimuths,samples});
}
write('inputs',{model:basename(file),documentSha256,configurations,fieldNumber,originZMm,inputs});
