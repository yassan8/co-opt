// Freeze the actual common spot and AD requests before a native benchmark.
// The saved file can include a private prescription. Keep it outside the repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import '../../tools/local/model.mjs';
import {surfaceSpotRequest} from '../../src/analysis/surface-spot.mjs';
import {getRefractiveIndex} from '../../raytracing/core/ray-paraxial.ts';
import {preloadRustRayTracingWasm} from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

const [file,...models]=process.argv.slice(2);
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
  for(const pattern of ['annular','grid'])for(const rayCount of [1024,4096])for(const ad of [false,true]){
    const requests=[],expected=[];
    for(const wavelength of waves) for(const objectRow of objects){
      const q=surfaceSpotRequest(rows,{objectRow,wavelength,pattern,ringCount:10,rayCount,
        targetSurfaceIndex:rows.length-1,metric:'rms'},getRefractiveIndex);
      if(ad) {
        const variables=q.surfaces.flatMap(s=>s.surfaceId===q.stopSurfaceId?['pupil.radius']:
          s.shape.base.c?[s.surfaceId+'.base.c']:[]);
        q.gradient={mode:'adRequired',variables};
        if(variables.length<=16)q.rayNormal=true;
      }
      const r=kernel.surface_v1_wasm_json(JSON.stringify(q));
      assert.ok(r.ok,JSON.stringify(r.error));
      requests.push(q);
      expected.push(r);
    }
    samples.push({name:path.basename(model),pattern,rayCount,ad,requests,expected});
    console.log(path.basename(model),pattern,rayCount,ad,requests.length);
  }
}
fs.writeFileSync(file,JSON.stringify(samples),{flag:'wx'});
