// A diagnostic fan, independent of quadrature. Reproduce the same stop
// coordinates for every checked field. The comparison program re-aims them.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {basename} from 'node:path';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';
import {surfaceSource,resolveSurfaceRequest,launch} from '../../src/analysis/surface-model.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';
import {sha256Text,canonical} from '../../src/analysis/saved-design-wavefront.ts';

const [file,output,nm,z='-10']=process.argv.slice(2);
const originZMm=Number(z);
assert.ok(file&&output&&Number(nm)>0&&Number.isFinite(originZMm));
const model=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const {configurations}=await runSavedAnalysis({op:'inspect',model});
const cases=[];
const layoutPoints=[[0,0],[0,.5],[0,-.5],[0,.99],[0,-.99],[.99,0],[-.99,0]];
for(const c of configurations){
  const wavelengthNm=c.wavelengthsNm.find(v=>Math.abs(v-Number(nm))<1e-9);
  assert.ok(c.fieldCount>0&&wavelengthNm>0);
  const src=surfaceSource(model,c.configurationId);
  const layoutFields=Array.from({length:c.fieldCount},(_,i)=>launch(src.config,src.rows,i+1));
  const request=await resolveSurfaceRequest(src,{op:'traceLayout',wavelengthNm,originZMm,
    pupilRule:{domain:'stop'},field:layoutFields[0],layoutFields,layoutPoints,layoutFaces:[]});
  const {result,backend}=await invokeSurface(request);
  assert.deepEqual(result.diagnostics,[]);
  assert.equal(result.blockedRays.length,result.blocked);
  assert.equal(result.rays.length+result.blocked,layoutFields.length*layoutPoints.length);
  cases.push({configurationId:c.configurationId,backend,request,result});
}
writeFileSync(output,JSON.stringify({model:basename(file),documentSha256:await sha256Text(canonical(model)),
  configurations,cases},null,2)+'\n',{flag:'wx'});
