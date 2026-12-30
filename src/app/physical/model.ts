import {type Data} from '../../ui/components/SurfaceControls';
import {resolvePhysicalRequest,physicalIndices,primaryWavelengthNm} from '../../analysis/surface-model.mjs';
import {runSurfaceWorker} from '../../analysis/surface-worker-client.mjs';
import {getRefractiveIndex} from '../../../raytracing/core/ray-paraxial';
import {type Evidence} from '../../shared/execution';
export type Draft={settings:Data;effects:(Data|null)[]};
export type Run={result:Data; step:Evidence; ms:number};
export type SurfaceData={config:Data;rows:Data[]};

export const filmDefaults={axis:'wavelength',start:400,end:700,minAngle:0,maxAngle:80,angleCount:81,mapEngine:'auto',count:121,angle:0,iterations:25,targets:[] as Data[]};
export function validFilmGrid(b:Data){
  const {count:nx,angleCount:ny,start,end,minAngle,maxAngle}=b;
  return Number.isInteger(nx)&&Number.isInteger(ny)&&nx>=2&&ny>=2&&nx<=2049&&ny<=1025&&nx*ny<=65536&&
    start>0&&end>start&&minAngle>=0&&maxAngle>minAngle&&maxAngle<90;
}
export const defaults={
  version:1,fieldNumber:1,spectralMode:'primary',probe:[0,0],includeWave:false,
  emitter:{mode:'pupil',powerMw:1,stokes:[1,0,0,0],samples:4096,
    profile:'point',angular:'lambertian',halfAngleDeg:10,widthMm:4,heightMm:3,distanceMm:50,
    xMm:0,yMm:0,tiltXDeg:0,tiltYDeg:0,pattern:'dots',columns:5,rows:3,patternValues:[]},
  sensor:{widthMm:12,heightMm:9,pixelsX:1200,pixelsY:900,binsX:64,binsY:48,shiftXMm:0,shiftYMm:0,
    defocusMm:0,tiltXDeg:0,tiltYDeg:0,rollDeg:0,acceptanceDeg:90,qe:0.65,qeCurve:[],fillFactor:1,
    exposureMs:1,fullWellE:30000,darkES:0.2,readNoiseE:2,bits:12,gainDnE:0.1,biasDn:0,roi:1,frequencyLpMm:10},
  waveMap:{engine:'auto',center:'probe',grid:65,widthUm:100,heightUm:100}
};
export const newPlate=()=>({axisDeg:0,parallel:1,perpendicular:0,retardanceDeg:0});
export {newDoe} from './diffraction';
export function makeDraft(config:Data,rows:Data[]):Draft{
  const a=config.physicalOptics??{};
  const settings={...defaults,wavelengthNm:primaryWavelengthNm(config)??550,...a,
    emitter:{...defaults.emitter,...a.emitter},sensor:{...defaults.sensor,...a.sensor},waveMap:{...defaults.waveMap,...a.waveMap}};
  return structuredClone({settings,effects:rows.map(r=>r.physical??null)});
}
export function withDraft(config:Data,rows:Data[],draft:Draft){
  return {config:{...config,physicalOptics:draft.settings},rows:rows.map((r,i)=>({...r,physical:draft.effects[i]??undefined}))};
}
export function surfacePair(source:SurfaceData,i:number,nm:number) {
  return physicalIndices(source,i,nm,getRefractiveIndex);
}
export function finite(values:unknown){
  JSON.stringify(values,(_,v)=>{
    if (typeof v==='number'&&!Number.isFinite(v))throw Error('数値を確認してください。 / Check the numeric fields.');
    return v;
  });
}
export async function run(source:SurfaceData,conditions:Data,signal:AbortSignal):Promise<Run>{
  const start=performance.now();
  const request=resolvePhysicalRequest(source,conditions,getRefractiveIndex);
  const r:any=await runSurfaceWorker(request,signal);
  signal.throwIfAborted();
  const device=r.result.angleMap?.engine?.backend??
    r.result.waveMap?.engines.find((line:Data)=>['metal','webgpu','vulkan'].includes(line.backend))?.backend;
  const computeDevice=({metal:'Metal',vulkan:'Vulkan',webgpu:'WebGPU'} as const)[device as 'metal'|'webgpu'|'vulkan'];
  const stage=({physicalTrace:'Ray tracing',lightTrace:'co-light',physicalProfile:'Surface sag',diffractionOrders:'Diffraction orders',
    filmDesign:'Film optimization',filmSpectrum:'Film spectrum'})[conditions.op]??conditions.op;
  return {result:r.result,ms:performance.now()-start,step:{stage,engine:r.backend,computeDevice,
    webWorkersObserved:r.webWorkersObserved,rayonWorkersObserved:r.result.angleMap?.rayonWorkers??r.result.rayonWorkers}};
}
export type PanelProps={
  source:SurfaceData;index:number;change:(fn:(d:Draft)=>void)=>void;
  changeFace:(patch:Data)=>void;wavelength:number;trace?:Data;
  launch:(busy:string,fn:(s:AbortSignal)=>Promise<Run|Run[]>)=>void;
  busy:boolean;alert:(msg:string)=>void;traceNow:()=>void;
};
export const fmt=(v:number|undefined,digits=6)=>typeof v==='number'&&Number.isFinite(v)?String(+v.toPrecision(digits)):'—';
export const percent=(v:number|undefined)=>typeof v==='number'&&Number.isFinite(v)?fmt(v*100,5)+'%':'—';
export const pair=(v?:number[])=>v?.map((x:number)=>fmt(x)).join(' × ')??'—';
export function saveCsv(name:string,rows:(string|number|null|undefined)[][]){
  const cell=(v:string|number|null|undefined)=>{
    if(typeof v!=='string')return String(v??'');
    const safe=/^\s*[=+@-]/.test(v)?"'"+v:v;
    return '"'+safe.replace(/"/g,'""')+'"';
  };
  const csv='\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=name+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}
export function numericRows(text:string,cols:number,max=1024){
  const lines=text.trim()?text.trim().split(/\r?\n/).filter(x=>x.trim()):[];
  if(lines.length>max)throw Error('行数の上限 / Row limit '+max);
  return lines.map((line,i)=>{
    const cells=line.trim().split(/[,;\t ]+/).map(Number);
    if(cells.length!==cols||!cells.every(Number.isFinite))throw Error('行 / row '+(i+1)+' · '+cols+' 列 / columns');
    return cells;
  });
}
