// Run from the project root using node --import tsx. Source prescriptions
// stay local. A new file is required to keep the reference immutable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import '../../tools/local/model.mjs';
import {prepareSpotLaunch} from '../../optimization/spot-launch.ts';
import * as renderer from '../../optical/ray-renderer.ts';
import * as trace from '../../raytracing/core/ray-tracing.ts';
import {preloadRustRayTracingWasm} from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import * as kernel from '../../rust-wasm/pkg/surface_origins.js';

const [file,...models]=process.argv.slice(2);
assert.ok(file,'Provide a new JSON file');
if(!models.length)models.push('Examples/Double Gauss F2 Reference Start.json','Examples/Cooke Triplet Start.json');
await preloadRustRayTracingWasm();
const samples=[];
for(const model of models) {
  const project=JSON.parse(fs.readFileSync(model,'utf8').replace(/^\uFEFF/,''));
  const design=project.configurations.configurations[0];
  const rows=design.opticalSubsystems[0].rows;
  const objects=design.fieldSets[0].rows;
  for(const {wavelength} of design.sourceSets[0].rows) {
    for(const grid of [false,true])for(const count of [1024,4096]) {
      const rings=10;
      const {p,fields}=prepareSpotLaunch({rows,objects,count,rings,wavelength,pattern:grid?'grid':'annular'},renderer,trace);
      const keys=rows.flatMap((row,i)=>i===p.stop?[i*3+2]:i&&i<rows.length-1&&Number.isFinite(+row.radius)&&+row.radius!==0?[i*3]:[]);
      for(const variables of [[],keys]){
        const expected=kernel.optimizer_spots_with_jacobian(grid,fields,count,rings,p.stop,p.stopOnly,wavelength,p.rowMeta,
          p.rowParams,p.rowOrigins,p.rowInvRots,p.rowRots,Int32Array.from(variables));
        if(!variables.length)assert.equal(expected.length,objects.length*3);
        samples.push({name:path.basename(model),stop:p.stop,stopOnly:p.stopOnly,wavelength,fields:[...fields],
          meta:[...p.rowMeta],params:[...p.rowParams],positions:[...p.rowOrigins],inv:[...p.rowInvRots],rotations:[...p.rowRots],
          grid,count,rings,keys:variables,expected:[...expected]});
      }
    }
  }
}
fs.writeFileSync(file,JSON.stringify(samples),{flag:'wx'});
console.log('Packed batches',samples.length);
