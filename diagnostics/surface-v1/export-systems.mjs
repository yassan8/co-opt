// Inspect conventionally saved examples before evaluating them. Use the same
// coordinates and a fixed image plane for the independent Optiland replay.
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import '../../tools/local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';

if (!process.argv[2]) throw Error('Provide a new local output directory');
const base=resolve(process.argv[2]);
if (existsSync(base)) throw Error('Choose a new directory for this comparison');
mkdirSync(base,{recursive:true});
for (const [id,count,domain,stop] of [
  ['US3834556',17,'entrance',9],['WO2023090050A1',40,'entrance',14],['JPA1981042208',24,'stop',14],
]) {
  const files=readdirSync('Examples').filter(f=>f.startsWith(id)&&f.endsWith('.json'));
  assert.equal(files.length,1);
  const model=JSON.parse(readFileSync(join('Examples',files[0]),'utf8').replace(/^\uFEFF/,''));
  const info=await runSavedAnalysis({op:'inspect',model});
  const c=info.configurations[0];
  assert.equal(String(c.configurationId),'1');
  assert.equal(c.surfaceCount,count);
  assert.equal(c.wavelengthsNm[1],.5875618*1000);
  assert.equal(c.fieldCount,8);
  const conditions={configurationId:1,fieldNumber:1,wavelengthNm:c.wavelengthsNm[1],
    pupilRule:{rings:3,domain},originZMm:-10,
    wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']},returnRays:true};
  const run=op=>runSavedAnalysis({op:'surface',model,conditions:{...conditions,...op}});
  const inspect=await run({op:'inspectSystem'});
  const q=inspect.conditions.resolved;
  assert.equal(q.surfaces[stop-1].interaction,'pass');
  assert.equal(q.pupilRadiusMm,domain==='entrance'?c.entrancePupilDiameterMm/2:12);
  assert.deepEqual(q.field,{kind:'imageHeight',xyMm:[0,0]});
  const variable=q.surfaces[0].surfaceId+'.base.c';
  assert.ok(inspect.result.parameters.some(p=>p.id===variable));
  const result=await run({op:'traceWithJacobian',gradient:{mode:'adRequired',variables:[variable]}});
  assert.equal(result.result.failed,0);
  assert.equal(result.result.pointCount,48);
  writeFileSync(join(base,'real-'+id+'.json'),JSON.stringify(result),{flag:'wx'});
  console.log(id,result.result.passed,result.result.spotRmsUm,result.result.waveRms);
}
