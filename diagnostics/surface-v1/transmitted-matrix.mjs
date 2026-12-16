// Resolve the same stop-chief launch used by the settings tab, one field at
// a time. The independent reference consumes inputs only, never co-opt hits.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';
import {surfaceSource,resolveSurfaceRequest} from '../../src/analysis/surface-model.mjs';
import {centerEntrance} from '../../src/analysis/surface-entrance.mjs';
import {invokeSurface} from '../../src/analysis/surface-v1.mjs';

const [file,folder,nm,z='-10']=process.argv.slice(2);
const originZMm=Number(z);
assert.ok(file&&folder&&Number(nm)>0&&Number.isFinite(originZMm));
const model=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const info=await runSavedAnalysis({op:'inspect',model});
const {configurations}=info;
const cases=[];
for(const [i,c] of configurations.entries()){
  const wavelengthNm=c.wavelengthsNm.find(v=>Math.abs(v-Number(nm))<1e-9);
  assert.ok(c.fieldCount>0&&wavelengthNm>0&&c.entrancePupilDiameterMm>0);
  const src=surfaceSource(model,c.configurationId);
  const anchor=await resolveSurfaceRequest(src,{op:'traceLayout',wavelengthNm,originZMm,
    pupilRule:{domain:'stop'},layoutFields:[],layoutPoints:[],layoutFaces:[]});
  assert.ok(anchor.stopSurfaceId);
  for(let f=1;f<=c.fieldCount;++f){
    const s=await centerEntrance(src.config,src.rows,{version:1,editor:{},fieldNumber:f,wavelengthNm,originZMm,
      pupilRule:{domain:'entrance',rings:12,spokes:52,radialVariable:'radius',boundary:'transmitted'},
      wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']}},invokeSurface);
    const request=await resolveSurfaceRequest(src,{...s,op:'traceWithJacobian',gradient:{mode:'valueOnly'}});
    assert.ok(request.field.kind==='imageHeight'&&request.field.xyMm[0]===0);
    cases.push({id:'c'+(i+1)+'-f'+f,configurationId:c.configurationId,fieldNumber:f,
      stopSurfaceId:anchor.stopSurfaceId,request});
  }
}
const {sha256Text,canonical}=await import('../../src/analysis/saved-design-wavefront.ts');
const doc={model:basename(file),documentSha256:await sha256Text(canonical(model)),configurations,cases};
assert.match(doc.documentSha256,/^[0-9a-f]{64}$/);
mkdirSync(folder);
writeFileSync(join(folder,'inputs.json'),JSON.stringify(doc,null,2)+'\n',{flag:'wx'});
