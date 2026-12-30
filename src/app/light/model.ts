import type {Data} from '../../ui/components/SurfaceControls';
import type {SurfaceData} from '../physical/model';
import {surfaceSource} from '../../analysis/surface-model.mjs';
import {openSurfaceProject} from '../../analysis/surface-contract.mjs';
import {designConfigurations} from '../../analysis/configurations.mjs';
import examples from './examples.json';

export type Finish={reflectance:number;diffuseFraction?:number};
export type Tube=Finish & {startMm:number;endMm:number;entranceRadiusMm:number;exitRadiusMm:number};
export type Baffle=Partial<Finish>&{zMm:number;radiusMm:number};
export type Housing={version:number;barrel:Tube;baffles:Baffle[];maxInteractions?:number;minRelativePower?:number;seed?:number};
export type Grid={start:number;end:number;inner:number;outer:number;maxDirectLossPp:number};
export type Mode='straight'|'tapered';
export function example(mode:Mode):Housing{return structuredClone(examples[mode]);}
export function complete(h:Housing):Housing{
  if(!h?.barrel||h.version!==1||!Array.isArray(h.baffles??[])||(h.baffles??[]).some(r=>!r||typeof r!=='object'))
    throw Error('co-light v1 · 鏡筒の設定を確認してください。 / Check the saved housing.');
  return {maxInteractions:12,minRelativePower:1e-10,seed:0,...h,barrel:{diffuseFraction:0,...h.barrel},
    baffles:(h.baffles??[]).map(r=>({reflectance:0,diffuseFraction:0,...r}))};
}
const round=(n:number)=>Number(n.toPrecision(9));
export const wall=(b:Tube,z:number)=>b.entranceRadiusMm+(b.exitRadiusMm-b.entranceRadiusMm)*(z-b.startMm)/(b.endMm-b.startMm);
export function newPlate(h:Housing):Baffle{
  const b=h.barrel;
  const z=[b.startMm,...h.baffles.map(r=>r.zMm).sort((a,b)=>a-b),b.endMm];
  let k=0;
  for(let i=1;i<z.length-1;i++)if(z[i+1]-z[i]>z[k+1]-z[k])k=i;
  const zMm=round((z[k]+z[k+1])/2);
  return {zMm,radiusMm:round(0.9*wall(b,zMm)),reflectance:0,diffuseFraction:0};
}
// A starting geometry is an editable proposal. Only a saved coLight
// envelope or an explicit user action adds mechanics to a design.
export function initial(source:SurfaceData,led=false):Housing {
  const saved=source.config.physicalOptics?.coLight;
  if(saved!=null)return complete(saved);
  if(led)return example('tapered');
  const row=source.rows[source.rows.length-2];
  const length=Number(row?.thickness);
  const L=length>0&&Number.isFinite(length)?length:10;
  const r=Number(row?.semidia);
  const R=r>0&&Number.isFinite(r)?r:5;
  const h:Housing={version:1,barrel:{startMm:round(0.05*L),endMm:round(0.95*L),entranceRadiusMm:R,exitRadiusMm:R,
    reflectance:0.05,diffuseFraction:0},baffles:[],maxInteractions:12,minRelativePower:1e-10,seed:17};
  h.baffles.push(newPlate(h));
  return h;
}
export function startingGrid(h:Housing):Grid{
  const b=h.barrel,r=h.baffles[0]??newPlate(h),d=(b.endMm-b.startMm)/10;
  const span=Math.min(d,Math.min(b.endMm-r.zMm,r.zMm-b.startMm)*0.8);
  const size=r.radiusMm>0?r.radiusMm:wall(b,r.zMm)*0.9;
  const dr=Math.min(size/5,Math.pow(10,Math.floor(Math.log10(size)))*0.2);
  return {start:round(r.zMm-span),end:round(r.zMm+span),inner:round(size-dr),outer:round(size+dr),maxDirectLossPp:0.01};
}
export function scanSettings(g:Grid){
  const range=(a:number,b:number,n:number)=>a===b?[a]:Array.from({length:n+1},(_,i)=>round(a+(b-a)*i/n));
  return {positionsMm:range(g.start,g.end,8),radiiMm:range(g.inner,g.outer,40),maxDirectLossPp:g.maxDirectLossPp};
}
export function readDocument(model:Data,id?:string){
  const source=surfaceSource(model,id);
  if(!source.config||!source.rows)throw Error('co-opt の逐次設計を選択してください。 / Select a sequential co-opt design.');
  const configs=designConfigurations(model);
  const saved=source.config.physicalOptics?.coLight;
  if(saved!=null)complete(saved);
  return {source:source as SurfaceData,configs};
}
export function copyWithHousing(model:Data,id:string|number,h:Housing){
  const doc=structuredClone(model);
  const project=openSurfaceProject(doc);
  const set=project.configurations;
  const items=Array.isArray(set)?set:set?.configurations??[project];
  const config=items.find((c:Data)=>String(c.id??1)===String(id));
  if(!config)throw Error('Unknown configuration');
  config.physicalOptics={version:1,...config.physicalOptics,coLight:structuredClone(h)};
  return doc;
}
export const csvColumns=['inputMw','toHousingMw','upstreamLossMw','receivedMw','directMw','strayMw','scatteredStrayMw',
  'efficiency','directEfficiency','strayEfficiency','strayFraction','wallAbsorbedMw','baffleAbsorbedMw','entranceBlockedMw',
  'returnedMw','outsideSensorMw','truncatedMw','balanceErrorMw','directCount','strayCount','wallHits','baffleHits'];
export function summaryRows(report:Data){
  return [['case','wavelengthNm','launchedAllLines',...csvColumns,'roiUniformity','roiCV'],...report.cases.flatMap((c:Data)=>
    [c,...c.spectrum].map((row:Data)=>[c.id,row.wavelengthNm??'all',report.launched,...csvColumns.map(k=>row[k]),row.sensor?.uniformity,row.sensor?.coefficientOfVariation]))];
}
export function binRows(c:Data){
  const s=c.sensor;
  return [['xMm','yMm','totalWm2','directWm2','strayWm2'],...c.maps.total.map((v:number,i:number)=>[
    ((i%s.binsX+.5)/s.binsX-.5)*s.widthMm,(.5-(Math.floor(i/s.binsX)+.5)/s.binsY)*s.heightMm,
    v,c.maps.direct[i],c.maps.stray[i]])];
}
