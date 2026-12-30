// An explicit file transformation. Never called by MCP and never modifies
// either input. A new saved design is written only after Rust has evaluated
// the reference spectrum, the assigned surface and the source wavelengths.
import {writeFile} from 'node:fs/promises';
import {readJson} from '../local/model.mjs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';
import {surfaceSource,isMirror,primaryWavelengthNm} from '../../src/analysis/surface-model.mjs';
import {coatingGrid,exportFilmTransfer,readFilmTransfer,replaceStack,transferredStack,onLensSamples} from '../../data/coating-transfer.ts';

export async function applyCoating(values) {
  if(!values.model||!values.conditions||!/^s?[1-9]\d*$/i.test(values.surface??'')||!values.out?.toLowerCase().endsWith('.json')||
      values.format||values.engine||values.threads)throw Error(
    'apply-coating --model lens.json --surface S1 --conditions film.json [--configuration <id>] [--reverse] --out new.json');
  const {model}=await readJson(values.model);
  const file=await readJson(values.conditions);
  const input=readFilmTransfer(file.model);
  const source=surfaceSource(model,values.configuration);
  const {config,group,rows,configurationId}=source;
  const i=Number(values.surface.replace(/^s/i,''));
  if(!config||!rows?.[i]||i>=rows.length-1)throw Error('Specify an intermediate face of a sequential design.');
  if(config.metadata?.locked||group?.metadata?.locked)throw Error('Read-only configuration.');
  if(rows!==(group?.rows??config.opticalSystem))throw Error('Choose a base configuration with no scenario overrides.');
  const target=rows[i],mirror=isMirror(target);
  const film=transferredStack(input,mirror,!!values.reverse);
  const run=async conditions=>(await runSavedAnalysis({op:'surface',model,conditions:{...conditions,configurationId}})).result;
  const ref=await run(input);
  target.physical=replaceStack(target.physical,film);
  const confirmed=surfaceSource(model,configurationId).rows[i];
  if(confirmed.physical?.film!==film)throw Error('Unsupported saved lens format.');
  const installed=await run({op:'filmSpectrum',surfaceIndex:i,samples:onLensSamples(input)});
  await run({op:'physicalTrace',validateOnly:true});
  const nm=primaryWavelengthNm(config);
  const index=input.samples.reduce((k,r,j)=>Math.abs(r.wavelengthNm-nm)<Math.abs(input.samples[k].wavelengthNm-nm)?j:k,0);
  const r=ref.samples[index],s=installed.samples[index];
  const summary={configurationId,surfaceIndex:i,film:film.name,layers:film.layers.length,
    order:values.reverse?'reverse':'as-exported',substrate:mirror?'exported':'lens',
    referencePoints:ref.samples.length,wavelengthNm:s.wavelengthNm,angleDeg:s.angleDeg,
    referenceR:r.r,installedR:s.r,maxAbsDeltaR:Math.max(...ref.samples.map((v,j)=>Math.abs(v.r-installed.samples[j].r)))};
  await writeFile(values.out,JSON.stringify(model,null,2)+'\n',{flag:'wx'});
  return summary;
}

export async function exportCoating(values) {
  if(!values.model||!/^s?[1-9]\d*$/i.test(values.surface??'')||!values.out?.toLowerCase().endsWith('.json')||
      values.conditions||values.format||values.engine||values.threads)
    throw Error('export-coating --model lens.json --surface S1 [--configuration <id>] [--reverse] --out film.json');
  const {model}=await readJson(values.model);
  const {config,rows,configurationId}=surfaceSource(model,values.configuration);
  const i=Number(values.surface.replace(/^s/i,''));
  if(!config||!rows?.[i]||i>=rows.length-1)throw Error('Specify an intermediate face of a sequential design.');
  const film=rows[i].physical?.film;
  const samples=coatingGrid(config.physicalOptics?.filmDesign,film);
  const conditions={op:'filmSpectrum',configurationId,surfaceIndex:i,samples};
  const {result}=await runSavedAnalysis({op:'surface',model,conditions});
  const transfer=exportFilmTransfer(film,result.samples,isMirror(rows[i]),!!values.reverse);
  await writeFile(values.out,JSON.stringify(transfer,null,2)+'\n',{flag:'wx'});
  return {configurationId,surfaceIndex:i,layers:transfer.film.layers.length,
    order:values.reverse?'reverse':'as-traced',points:samples.length,startNm:samples[0].wavelengthNm,
    endNm:samples.at(-1).wavelengthNm,angleDeg:samples[0].angleDeg,nIn:transfer.samples[0].nIn};
}
