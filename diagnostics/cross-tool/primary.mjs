import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as core from '../../rust-wasm/pkg/surface_origins.js';
import { paraxialAtInfinity } from '../../src/analysis/normalized-rays.mjs';
import { diffractionMtf, edgeMetrics, pupilField, wavefrontRms } from '../../src/analysis/normalized-wavefront.mjs';
import { cases, lensRows, instance } from './coopt.mjs';

export const spec = JSON.parse(readFileSync(new URL('primary.json', import.meta.url), 'utf8'));
export function runPrimary(full=false) {
  const systems = {};
  for (const [id,c] of Object.entries(cases.systems)) {
    const { rows,image } = lensRows(id, c.primary);
    const pupil = paraxialAtInfinity(core,rows,c.stop,c);
    const fields = c.fields.map(a => pupilField(core, [...rows,image], pupil, a, c.waves[c.primary], c.obscurationRadius));
    const edge = edgeMetrics(fields.at(-1),pupil,c.fields.at(-1),spec.focusDelta);
    const wave = {}, illuminated = {};
    let fringe;
    for (const n of full ? spec.waveRings : spec.waveRings.slice(0,1)) {
      illuminated[n] = [];
      wave[n] = fields.map((field,i) => {
        const result = wavefrontRms(field,n,n === spec.fringe37Rings && i === fields.length-1);
        if (result.fringe) fringe = result.fringe;
        illuminated[n].push(result.illuminated);
        return result.metrics;
      });
    }
    const result = {edge, fringe, wave, illuminated};
    const freq = spec.frequenciesLpMm[id];
    if (freq.length) {
      if (image.radius !== 'Infinity') throw Error('MTF comparison requires a plane image');
      for (const [key,p] of [['fftDefault',64],['fftExplicit',spec.fftPupil]]) {
        const values = fields.flatMap((f,i) => diffractionMtf(core,instance,f,c.fields[i],freq,p,spec.fftGrid));
        result[key] = { pupil:p, grid:spec.fftGrid, values };
      }
    }
    systems[id] = result;
  }
  return systems;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const systems = runPrimary(process.argv.includes('--full'));
  writeFileSync(process.argv[2],JSON.stringify({systems},null,2)+'\n',{ flag:'wx' });
  for (const [id,s] of Object.entries(systems)) console.log(id,s.wave[128].map(x=>x[2]));
}
