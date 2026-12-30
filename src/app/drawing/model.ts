import {drawingInputs,type LensDrawings,type SurfaceSpec,type SheetFields} from '../../../data/lens-drawings';
import {asphereDefinitions, type Asphere} from './asphere';
import {displaySurfaceNumber, surfaceIdentity, type RowSubsystem} from '../../../data/optical-subsystems';
import {surfaceSagRequest} from '../../analysis/surface-model.mjs';
import {runSurfaceWorker} from '../../analysis/surface-worker-client.mjs';
import type {Engine} from '../../shared/execution';

type Row = Record<string,any>;
export type Text = (ja:string, en:string)=>string;
export type Lens = {id:string; surfaceIds:string[]; start:number; end:number; numbers:number[]; rows:Row[]; materials:string[]};
export type Section = {s:number; radius:number; clear:number; kind:string; rotational:boolean; z:number[]; definitions?:Asphere[]};
export type Drawing = {faces:Section[]; y:number[]; materials:string[]; vertices:number[]; diameter:number;
  thickness:number[]; backend:Engine; workers?:number};
export type Options = SheetFields & {thickness:string[]; faces:SurfaceSpec[]};

const glass = (r:Row) => {
  const name = String(r?.material??'').trim();
  return !name || /^(air|vacuum|mirror|stop|sto|object|image|null|none|aperturestop|reflect|coord(?:inate)? break)$/i.test(name)
    || /reflect|mirror|coordinate|grating/i.test([r.surfType,r.interaction,r.opticalRole].join(' ')) ? '' : name;
};

// The material *following* a surface belongs to the element on its right.
// Only a shared boundary joins two parts. A zero air gap is still an air gap.
export function lensChoices(group:RowSubsystem):Lens[] {
  const result:Lens[]=[], rows=group.rows;
  function add(start:number,end:number) {
    const selected=rows.slice(start,end+1), surfaceIds=selected.map(surfaceIdentity);
    result.push({start,end,rows:selected,materials:selected.slice(0,-1).map(glass),
      numbers:selected.map((_,i)=>displaySurfaceNumber(group,start+i)),surfaceIds,id:JSON.stringify(surfaceIds)});
  }
  for(let i=1;i<rows.length-1;){
    if(!glass(rows[i])){i++;continue;}
    const first=i;
    while(i<rows.length-1&&glass(rows[i]))i++;
    if(i-first>1)add(first,i);
    for(let j=first;j<i;j++)add(j,j+1);
  }
  return result;
}

export const faceSpan=({numbers:n}:Lens)=>`S${n[0]}-S${n[n.length-1]}`;
export const drawingOptions=(lens:Lens,data?:LensDrawings):Options=>drawingInputs(data,lens.surfaceIds,{
  od:'',odTol:'',title:'',no:faceSpan(lens),revision:'',remark:'',cement:'',parts:lens.materials.length>1,equations:true,materialQuality:'',stress:'',inclusions:'',striae:'',
},lens.rows.map(r=>({radiusTolerance:'',bevel:'',coating:r.physical?.film?.name || (typeof r.coating==='string'?r.coating:''),form:'',centre:'',defects:''})));
export const value=(mm:number)=>Number.isFinite(mm)?(Math.abs(mm)>999999||Math.abs(mm)>0&&Math.abs(mm)<.0001
  ?mm.toExponential(5):Number(mm.toFixed(6)).toString()):'∞';
export const dia=(lens:Lens)=>2*Math.max(...lens.rows.map(r=>Number(r.__cooptActualSemidia??r.semidia)));
const hasTilt=(r:Row)=>[...['X','Y','Z'].flatMap(a=>['tilt'+a,'decenter'+a].map(k=>r[k]??r.parameters?.[k]??0)),
  ...(r.pose?.originMm??[]),...(r.pose?.anglesRad??[])].some(v=>Number(v)!==0);

function sectionInfo(row:Row, index:number, t:Text) {
  const q=surfaceSagRequest(row,index,65);
  const a=q.aperture, shape=q.shape, b=shape.base;
  if(a.kind!=='circular'||a.centerMm.some(Number)||a.innerRadiusMm||hasTilt(row)
     ||/mirror|reflect|grating|coordinate/i.test([row.surfType,row.material,row.interaction,row.opticalRole].join(' '))){
    throw Error(t('中心のそろった円形開口の屈折面を選んでください。','Select centered circular refracting surfaces.'));
  }
  const basic=b?.kind==='conic'||b?.kind==='plane';
  const asphere=/^(aspheric even|aspheric odd|qcon)$/i.test(String(row.surfType)) ||
    shape.kind!=='graph'||!basic||b.k||shape.deformations?.some(d=>d.terms?.some(term=>term.a)||!d.terms);
  const rotational=shape.kind==='graph'&&(basic||b?.kind==='multiZone')&&
    (shape.deformations??[]).every(d=>d.kind==='radial'||d.kind==='qcon'||d.terms?.every(term=>!term.a));
  const curvature=b?.kind==='plane'?0:b?.kind==='multiZone'?b.zones[0].c:b?.c;
  const radius=curvature===undefined?NaN:curvature===0?Infinity:1/curvature;
  return {q,rotational,clear:2*a.outerRadiusMm,radius,kind:asphere?String(b?.kind==='multiZone'?'Multi-zone':row.surfType||'Asphere'):''};
}

export async function makeDrawing(lens:Lens, od:string, signal:AbortSignal,t:Text):Promise<Drawing> {
  if(lens.materials.length>5)throw Error(t('一組の接合は5枚までです。各単体の図も選択できます。','Select a single lens or up to five cemented elements.'));
  const info=lens.rows.map((r,i)=>{
    try{return sectionInfo(r,lens.start+i,t);}
    catch(e){throw Error('S'+lens.numbers[i]+' / '+(e as Error).message);}
  });
  const diameter=od.trim()?Number(od):Math.max(...info.map(f=>f.clear));
  if(!Number.isFinite(diameter)||diameter<=0||info.some(f=>f.clear>diameter+1e-9))
    throw Error(t('外径には最大の有効径以上の数値を入力してください。','The outside diameter must cover every clear aperture.'));
  const vertices=[0],thickness=lens.rows.slice(0,-1).map((r,i)=>{
    const d=Number(r.thickness);
    if(!(d>0&&Number.isFinite(d)))throw Error(`S${lens.numbers[i]} / `+t('正の中心厚が必要です。','Expected positive center thickness.'));
    vertices.push(vertices[i]+d);
    return d;
  });

  // Shared ordinates allow pointwise interference checks. Cluster samples
  // at the rim and insert all clear boundaries and multi-zone joins exactly.
  const half=diameter/2, heights=new Set<number>([0,half,-half]);
  for(let i=1;i<512;i++) {
    const h=half*Math.sin(i*Math.PI/1024);
    heights.add(h); heights.add(-h);
  }
  const definitions=info.map(f=>f.kind?asphereDefinitions(f.q.shape,f.clear/2,half):[]);
  for(const list of definitions)for(const def of list)for(const h of def.heights){
    heights.add(h); heights.add(-h);
  }
  for(const f of info) {
    for(const h of [f.clear/2,...(f.q.shape.base?.zones??[]).map(z=>z.innerMm)]){
      if(h>=0&&h<=half){heights.add(h);heights.add(-h);}
    }
  }
  const y=[...heights].sort((a,b)=>a-b),faces:Section[]=[];
  let backend:Engine, workers:number;
  for(const [i,{q,rotational,clear,kind,radius}] of info.entries()){
    const s=lens.numbers[i];
    try {
      const answer=await runSurfaceWorker({...q,aperture:{kind:'circular',outerRadiusMm:half},sectionYMm:y},signal);
      const z=answer.result.sagMm as number[];
      if(z.length!==y.length||z.some(v=>!Number.isFinite(v))||answer.result.xMm!==0)
        throw Error(t('断面が未定義です。計算エンジンの版も確認してください。','Invalid section. Check the calculation engine version.'));
      if(Math.abs(z[y.indexOf(0)])>1e-8)throw Error(t('頂点が基準面からずれている面には未対応です。','The surface vertex must lie on its reference plane.'));
      const prev=faces[i-1];
      if(prev&&z.some((v,j)=>v+thickness[i-1]<=prev.z[j]))
        throw Error(t('指定した外径内で隣の面と交差または接触します。','Adjacent surfaces meet or cross inside the requested diameter.'));
      faces.push({s,radius,clear,kind,rotational,z,definitions:definitions[i]});
      backend=answer.backend;workers=answer.webWorkersObserved;
    }catch(e){throw Error('S'+s+' / '+(e as Error).message);}
  }
  return {faces,vertices,thickness,y,diameter,materials:lens.materials,backend,workers};
}
