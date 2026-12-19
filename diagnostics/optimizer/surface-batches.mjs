// Freeze the actual common spot and AD requests before a native benchmark.
// The saved file can include a private prescription. Keep it outside the repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import '../../tools/local/model.mjs';
import {surfaceSpotRequest} from '../../src/analysis/surface-spot.mjs';
import {getRefractiveIndex} from '../../raytracing/core/ray-paraxial.ts';
import {preloadRustRayTracingWasm} from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

const [file,...args]=process.argv.slice(2);
const mixed=args.includes('--mixed');
const wide=args.includes('--wide');
const models=args.filter(a=>a!=='--mixed' && a!=='--wide');
assert.ok(file,'Provide a new JSON file');
if(!models.length)models.push('Examples/Double Gauss F2 Reference Start.json','Examples/Cooke Triplet Start.json');
const kernel=await preloadRustRayTracingWasm();
const samples=[];
for(const model of models) {
  const project=JSON.parse(fs.readFileSync(model,'utf8').replace(/^\uFEFF/,''));
  const design=project.configurations.configurations[0];
  const rows=design.opticalSubsystems[0].rows;
  const objects=design.fieldSets[0].rows;
  const waves=design.sourceSets[0].rows.map(row=>+row.wavelength);
  // Extra column checks use an odd ring population and a direction perturbation
  // perpendicular to a symmetry plane. They exercise cancelling terms of
  // the normal matrix as well as index and spacing derivatives.
  const cases=[];
  if(wide) {
    // Use the double Gauss or another model with at least 32 coordinates.
    for(const parallel of [false,true])for(const columns of [17,21,32])
      cases.push({pattern:'annular',rayCount:515,ad:true,columns,parallel});
  } else if(mixed) {
    for(const parallel of [false,true])for(const columns of [1,2,4,10,16])
      cases.push({pattern:'annular',rayCount:515,ad:true,columns,parallel});
  } else {
    for(const pattern of ['annular','grid'])for(const rayCount of [1024,4096])for(const ad of [false,true])
      cases.push({pattern,rayCount,ad});
  }
  for(const {pattern,rayCount,ad,columns,parallel} of cases) {
    const requests=[],expected=[];
    for(const wavelength of waves) for(const [i,objectRow] of objects.entries()){
      const q=surfaceSpotRequest(rows,{objectRow,wavelength,pattern,ringCount:10,rayCount,
        targetSurfaceIndex:rows.length-1,metric:'rms'},getRefractiveIndex);
      if (columns) {
        if(parallel)q.field={kind:'parallel',direction:[0.003,0.24*i/Math.max(1,objects.length-1),1]};
        const refractions=q.surfaces.filter(s=>s.interaction==='refract');
        const indices=refractions.map(s=>s.surfaceId+'.nOut');
        const gaps=q.surfaces.filter(s=>Number.isFinite(s.gapMm)).map(s=>s.surfaceId+'.gap');
        const curves=refractions.filter(s=>s.shape.base.c).map(s=>s.surfaceId+'.base.c');
        const field=q.field.kind==='imageHeight'?'field.image.y':'field.direction.y';
        const variables=[...new Set([indices[0],indices.at(-1),gaps[1],'nIn','pupil.radius',gaps.at(-1),
          curves[0],field,...indices,...gaps,...curves].filter(Boolean))].slice(0,columns);
        assert.equal(variables.length,columns);
        q.gradient={mode:'adRequired',variables};
        if(columns<=16)q.rayNormal=true;
      } else if(ad) {
        const variables=q.surfaces.flatMap(s=>s.surfaceId===q.stopSurfaceId?['pupil.radius']:
          s.shape.base.c?[s.surfaceId+'.base.c']:[]);
        q.gradient={mode:'adRequired',variables};
        if(variables.length<=16)q.rayNormal=true;
      }
      const r=kernel.surface_v1_wasm_json(JSON.stringify(q));
      assert.ok(r.ok,JSON.stringify(r.error));
      if(columns){
        const values=r.result.rows[0].derivatives;
        assert.equal(values.length,columns);
        assert.ok(values.every(Number.isFinite));
        if(columns<=16)assert.equal(r.result.rayNormal.length,columns*(columns+1)/2);
        else assert.equal(r.result.rayNormal,undefined);
      }
      requests.push(q);
      expected.push(r);
    }
    const name=path.basename(model)+(columns?`/${parallel?'parallel':'design'}/${columns}`:'');
    samples.push({name,pattern,rayCount,ad,requests,expected});
    console.log(name,pattern,rayCount,ad,requests.length);
  }
}
fs.writeFileSync(file,JSON.stringify(samples),{flag:'wx'});
