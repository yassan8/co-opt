import { calculateSurfaceOrigins, solveImageHeightFans, traceAimedFanPaths, scanApertureSpokes } from './ray-tracing';
import { getRefractiveIndex } from './ray-paraxial';
import { getRustRayTracingWasmSync } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm';
import { defaultRule, isStopRow, stopRadius } from '../../src/analysis/surface-contract.mjs';
import { launch, resolveSequentialRequest } from '../../src/analysis/surface-model.mjs';
import { invokeSurfaceSync } from '../../src/analysis/surface-kernel.mjs';
import { lensApertureShape } from '../../data/lens-aperture';
import type { Configuration } from '../../data/table-configuration';

type Rows = Configuration['opticalSystem'];
type Point = {x:number; y:number; z:number};
type Ray = {pos:Point; dir:Point; wavelength:number};
type Fan = {chief:Ray; field:number; finite:boolean; angle:number};
type Spoke = {fan:Fan; angle:number; lo:number; hi:number};
type Peak = {mm:number; spoke:Spoke};
const xyz = ([x,y,z]:number[]):Point => ({x,y,z});
const norm = (x:number,y:number,z:number):Point => {
  const length=Math.hypot(x,y,z);
  return {x:x/length,y:y/length,z:z/length};
};
const centred = (rows:Rows) => rows.every(r => !r.shape && !r.pose &&
  !/toric|coord/i.test(r.surfType) && lensApertureShape(r)==='circular' &&
  !['decenterX','decenterY','decenterZ','tiltX','tiltY','tiltZ'].some(k=>Number(r[k]??r.parameters?.[k]??0)!==0));

function chiefs(rows:Rows, objects:Configuration['object'], wavelength:number, stop:number, symmetric:boolean):Fan[] {
  const fields=objects.map((_,i)=>launch({object:objects},rows,i+1));
  const z=-Math.max(10,2*Number(stopRadius(rows[stop])));
  // The rotationally symmetric solver finds both the direction and launch
  // height from the requested image height and the physical stop centre.
  if (symmetric && fields.every(f=>f.kind==='imageHeight')) {
    const heights=fields.map(f=>Math.hypot(...f.xyMm));
    const values=solveImageHeightFans(rows,wavelength,new Float64Array(heights),stop,z);
    if (values && Array.from(values).every(Number.isFinite)) {
      return fields.map((f,field)=>{
        const angle=Math.atan2(f.xyMm[0],f.xyMm[1]);
        const x=Math.sin(angle),y=Math.cos(angle);
        const origin=values[3*field], slope=values[3*field+1];
        const chief={pos:{x:x*origin,y:y*origin,z},dir:norm(x*slope,y*slope,1),wavelength};
        return {chief,field,finite:false,angle};
      });
    }
  }

  const request=resolveSequentialRequest({config:{object:objects},rows},{
    version:1,op:'traceLayout',field:fields[0],layoutFields:fields,layoutFaces:[],layoutPoints:[[0,0]],
    wavelengthNm:wavelength*1000,pupilRule:{...defaultRule,domain:'stop'},
  },getRefractiveIndex);
  // A negative prescription gap explicitly permits a signed intersection
  // at the *next* surface, as in the sequential spot kernel.
  request.surfaces.forEach((s,i)=>{
    if (i && request.surfaces[i-1].gapMm < 0 && !s.range) s.range=[-1e5,1e5];
  });
  const {result}=invokeSurfaceSync(request,getRustRayTracingWasmSync());
  return fields.map((f,field)=>{
    const ray=result.rays.find(r=>r.field===field);
    if (!ray) throw Error('主光線が通りません（視野 '+(field+1)+'、'+Number((wavelength*1000).toFixed(4))+' nm）。');
    const pos=xyz(ray.points[0]),dir=xyz(ray.incident);
    const finite=f.kind==='object';
    if (finite) pos.z+=Number(rows[0].thickness);
    return {chief:{pos,dir,wavelength},field,finite,angle:Math.atan2(dir.x,dir.y)};
  });
}

// Parameterize the incident bundle, not the plotted layout rays. Its
// transmitted boundary can lie inside the nominal stop (e.g. TIR). The stop
// and every manual aperture are tested on *each* complete path by Rust.
function offset(spoke:Spoke, r:number, objectDistance:number):Ray {
  const {chief,finite}=spoke.fan;
  const {pos,dir,wavelength}=chief;
  const x=r*Math.sin(spoke.angle),y=r*Math.cos(spoke.angle);
  if (!finite) return {pos:{x:pos.x+x,y:pos.y+y,z:pos.z},dir,wavelength};
  const distance=objectDistance/dir.z;
  return {pos,dir:norm(dir.x*distance+x,dir.y*distance+y,objectDistance),wavelength};
}

export type ApertureResult = {
  radiiMm:number[]; fieldCount:number; wavelengthCount:number; transmitted:number; traced:number;
  maxChiefErrorMm:number; maxStopHeightMm:number;
};

/** Radius in the local vertex plane of each requested LDE surface. A fresh
 * snapshot masks the old automatic radii only. Never feed a previous bound
 * back as a physical vignette, and never publish partial fields. */
export function traceClearRadii(rows:Rows, objects:Configuration['object'], wavelengths:number[], auto:number[]):ApertureResult {
  const image=rows.length-1,stop=rows.findIndex(isStopRow);
  const radius=Number(stopRadius(rows[stop]));
  if (stop<=0 || stop>=image || rows.filter(isStopRow).length!==1 ||
      !(radius>0 && Number.isFinite(radius)) || lensApertureShape(rows[stop])!=='circular')
    throw Error('半径を指定した円形のストップ面が1面必要です。');
  if (!objects?.length || !wavelengths.length || wavelengths.some(w=>!(w>0 && Number.isFinite(w))))
    throw Error('有効な視野と波長を指定してください。');
  if (!auto.length || auto.some(i=>!(i>0 && i<image) || i===stop || lensApertureShape(rows[i])!=='circular'))
    throw Error('自動開口はストップ以外の円形レンズ面で指定してください。');
  const work=rows.map((row,i)=>auto.includes(i)
    ? {...row,semidia:'INF',__cooptActualSemidia:undefined,aperture:undefined} : {...row});
  const frames=calculateSurfaceOrigins(work,false);
  const localRadius=(p:Point,i:number)=>{
    const {origin:o,inverseRotationMatrix:m}=frames[i];
    const x=p.x-o.x,y=p.y-o.y,z=p.z-o.z;
    return Math.hypot(m[0][0]*x+m[0][1]*y+m[0][2]*z,m[1][0]*x+m[1][1]*y+m[1][2]*z);
  };
  const symmetric=centred(work);
  const report:ApertureResult={radiiMm:rows.map(()=>0),fieldCount:objects.length,wavelengthCount:wavelengths.length,
    traced:0,transmitted:0,maxChiefErrorMm:0,maxStopHeightMm:0};
  const objectDistance=Number(rows[0].thickness);
  const peaks=new Map<number,Peak>();
  const trace=(spokes:Spoke[],sample:(s:Spoke)=>number,decision?:(s:Spoke,r:number,passed:boolean)=>void)=>{
    for(let start=0;start<spokes.length;start+=4096) {
      const batch=spokes.slice(start,start+4096);
      const distances=batch.map(sample);
      const rays=batch.map((s,i)=>offset(s,distances[i],objectDistance));
      if (rays.length===1) rays.push(rays[0]);
      const paths=traceAimedFanPaths(work,rays,image);
      if (!paths) throw Error('この光学系では自動開口の一括光線追跡を利用できません。');
      report.traced+=batch.length;
      batch.forEach((spoke,j)=>{
        const path=paths[j];
        decision?.(spoke,distances[j],!!path);
        if (!path) return;
        report.transmitted++;
        const h=localRadius(path[stop],stop);
        if (!Number.isFinite(h) || h>radius+1e-7) throw Error('絞りの通過位置を確認できません。');
        if (!distances[j]) {
          if (h>1e-6) throw Error('視野 '+(spoke.fan.field+1)+' の主光線が絞り中心を通りません。');
          report.maxChiefErrorMm=Math.max(report.maxChiefErrorMm,h);
        }
        report.maxStopHeightMm=Math.max(report.maxStopHeightMm,h);
        for(const i of auto) {
          const mm=localRadius(path[i],i);
          if (!Number.isFinite(mm)) throw Error('S'+i+' の光線高さを取得できません。');
          if (mm>(peaks.get(i)?.mm??0)) peaks.set(i,{mm,spoke});
        }
      });
    }
  };
  const scan=(spokes:Spoke[])=>{
    // Centred parallel pencils share a vertex frame. Keep the full-path
    // implementation below for finite objects, poses and unsupported rows.
    if (symmetric && spokes.length && spokes.length<=4096 && !spokes.some(s=>s.fan.finite)) {
      const rays = new Float64Array(spokes.length*8);
      for (const [k,{fan,angle}] of spokes.entries()) {
        const {pos,dir} = fan.chief;
        rays.set([pos.x,pos.y,pos.z,dir.x,dir.y,dir.z,Math.sin(angle),Math.cos(angle)],8*k);
      }
      const hits = scanApertureSpokes(work,spokes[0].fan.chief.wavelength,rays,stop,radius);
      if (hits) {
        // The original search visits every azimuth at each bisection.
        // On ties preserve that order for the next angular refinement.
        const order = new Map<number,number>();
        for (const [k,spoke] of spokes.entries()) {
          const p=k*image*2;
          report.traced+=hits[p];
          report.transmitted+=hits[p+1];
          report.maxStopHeightMm=Math.max(report.maxStopHeightMm,hits[p+2*stop]);
          for (const i of auto) {
            const mm=hits[p+2*i], sample=hits[p+2*i+1], previous=peaks.get(i)?.mm??0;
            if (mm>previous || (mm===previous && sample<(order.get(i)??-1))) {
              peaks.set(i,{mm,spoke});
              order.set(i,sample);
            }
          }
        }
        return;
      }
    }
    let outside=spokes;
    for(let grow=0;outside.length && grow<16;grow++){
      const more:Spoke[]=[];
      trace(outside,s=>s.hi,(s,r,passed)=>{if(passed){s.lo=r;s.hi=2*r;more.push(s);}});
      outside=more;
    }
    if(outside.length)throw Error('通過瞳の外周を特定できません。');
    for(let n=0;n<24;n++)trace(spokes,s=>(s.lo+s.hi)/2,(s,r,passed)=>{if(passed)s.lo=r;else s.hi=r;});
    for(const fraction of [0.25,0.5,0.75])trace(spokes,s=>fraction*s.lo);
  };
  const ray=(fan:Fan,angle:number):Spoke=>({fan,angle,lo:0,hi:radius*2});
  for (const wavelength of wavelengths) {
    peaks.clear();
    const fans=chiefs(work,objects,wavelength,stop,symmetric);
    trace(fans.map(f=>ray(f,f.angle)),()=>0,(s,_,passed)=>{
      if(!passed) throw Error('主光線が通りません（視野 '+(s.fan.field+1)+'、'+Number((wavelength*1000).toFixed(4))+' nm）。');
    });
    // A meridional plane bisects a rotationally symmetric bundle. Refine
    // the largest observed footprint for each surface, including skew rays.
    let step=Math.PI/24;
    const spokes=fans.flatMap(f=>Array.from({length:symmetric?25:48},(_,k)=>ray(f,f.angle+step*k)));
    scan(spokes);
    for(let pass=0;pass<4;pass++) {
      step/=8;
      const nearby=new Map<string,Spoke>();
      for(const {spoke:{fan,angle}} of peaks.values()) for(let j=-7;j<=7;j++){
        if (!j) continue;
        const a=angle+step*j;
        if (symmetric && (a<fan.angle || a>fan.angle+Math.PI)) continue;
        nearby.set(fan.field+':'+a,ray(fan,a));
      }
      if (!nearby.size) break;
      scan([...nearby.values()]);
    }
    for (const i of auto) {
      const r=peaks.get(i)?.mm;
      if (!(r>0)) throw Error('S'+i+' の開口半径が求まりません。');
      // Round outwards to 1 µm so a serialized radius cannot clip its rim ray.
      report.radiiMm[i]=Math.max(report.radiiMm[i],Math.ceil(r*1000 - 1e-8)/1000);
    }
  }
  return report;
}
