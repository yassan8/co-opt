import {isPhaseOperand} from '../data/connected-operand-definitions';
import {phaseMerit} from './phase-difference';
import { Vector3, type Matrix4 } from 'three';
import type { Configuration } from '../data/table-configuration';
import { connectedSubsystems, opticalSubsystems, scanInputSignature, type OpticalSubsystem } from '../data/optical-subsystems';
import { subsystemGeometry } from '../data/subsystem-geometry';
import { resolvePickups } from '../data/lens-cell-controls';
import { calculateFocalLength, requirementCardinal } from '../raytracing/core/ray-paraxial';
import { requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels';
import { connectedScanRequest } from './subsystem-interferometer';
import type { MeridionalScanRequest } from './meridional-camera-scan';

/** Restrict every evaluation (and its mutable variables) to a single connected component. */
export function connectedComponent(config:Configuration, anchor=''):Configuration {
  const groups=opticalSubsystems(config), edges=connectedSubsystems(config);
  const byId=new Map(groups.map(g=>[g.id,g]));
  if(byId.size!==groups.length || edges.some(e=>!byId.has(e.from)||!byId.has(e.to))) throw Error('接続端の光学系を確認してください。');
  const members=new Set(edges.flatMap(e=>[e.from,e.to]));
  const matches=anchor && byId.has(anchor)?[byId.get(anchor)!]:groups.filter(g=>anchor?g.name===anchor:members.has(g.id)).slice(0,anchor?undefined:1);
  if(matches.length!==1 || !members.has(matches[0].id)) throw Error('接続されている光学系を名前または ID で指定してください。');
  const ids=new Set([matches[0].id]);
  for(const id of ids) for(const e of edges) {
    if(e.from===id) ids.add(e.to);
    if(e.to===id) ids.add(e.from);
  }
  if(!anchor && ids.size!==members.size) throw Error('複数の接続があります。評価・制約の Component を指定してください。');
  const links=edges.filter(e=>ids.has(e.from));
  if(new Set(links.map(e=>JSON.stringify([e.from,e.to]))).size!==links.length) throw Error('同じ光学系間に重複した接続があります。');
  const aligned=links.filter(e=>e.align).map(e=>e.to);
  if(new Set(aligned).size!==aligned.length) throw Error('配置の基準にする入射側の光学系は一つだけ選択してください。');
  const ordered:string[]=[], remaining=new Set(ids);
  while(remaining.size){
    const roots=[...remaining].filter(id=>!links.some(e=>e.to===id && remaining.has(e.from)));
    if(!roots.length) throw Error('接続が循環しています。');
    roots.forEach(id=>{remaining.delete(id);ordered.push(id);});
  }
  return {...config,subsystemRouting:'explicit',subsystemConnections:links,opticalSubsystems:ordered.map(id=>byId.get(id)!)};
}

const vertex=(m:Matrix4)=>new Vector3().setFromMatrixPosition(m);
function geometryValue(config:Configuration,operand:string,wave:string|number|undefined) {
  const groups=config.opticalSubsystems!, edges=config.subsystemConnections!;
  const geometry=subsystemGeometry(config,groups);
  function frames(group:OpticalSubsystem) {
    if(group.source==='route') return geometry.routeFaces.get(group.id)!.map(face=>face.frame);
    const pose=geometry.resolveFrames(group)!.pose;
    return geometry.rowOrigins.get(group.id)!.map(origin=>geometry.rowFrame(origin).premultiply(pose));
  }
  const end=new Map<string,{length:number;point:Vector3}>();
  const lengthKernel = operand === 'CONNECTED_LENGTH' ? requirementWasm()?.requirement_connected_length : null;
  const layout:number[] = [];
  const order = new Map(groups.map((g,i)=>[g.id,i]));
  const prescription:Configuration['opticalSystem']=[];
  const points:Vector3[]=[];
  let axis:Vector3|undefined, origin:Vector3|undefined;
  for(const group of groups){
    const faces=frames(group);
    if(!faces.length) throw Error('面のない光学系があります。');
    const entry=vertex(faces[0]);
    const incoming=edges.filter(e=>e.to===group.id);
    if (lengthKernel) {
      layout.push(faces.length, incoming.length);
      for(const face of faces) {const p = vertex(face); layout.push(p.x,p.y,p.z);}
      for(const e of incoming) layout.push(order.get(e.from)!, Number(!!e.sharedSurface));
      continue;
    }
    let length=0;
    for(const e of incoming){
      const upstream=end.get(e.from)!;
      const separation=entry.distanceTo(upstream.point);
      if(e.sharedSurface && separation>1e-6) throw Error('共有面の頂点が一致しません。');
      length=Math.max(length,upstream.length+separation);
    }
    let previous=entry;
    for(const frame of faces){const p=vertex(frame);length+=p.distanceTo(previous);previous=p;}
    end.set(group.id,{length,point:previous});
    if(operand!=='CONNECTED_EFL') continue;
    if(group.source!=='rows' || incoming.length>1 || edges.filter(e=>e.from===group.id).length>1 || incoming.some(e=>e.interaction==='reflect'))
      throw Error('接続 EFL は同軸の透過 LDE 光学系を直列に接続して評価します。');
    for(const [i,row] of group.rows.entries()){
      const p=vertex(faces[i]), normal=new Vector3(0,0,1).transformDirection(faces[i]);
      axis??=normal;origin??=p;
      if(normal.distanceTo(axis)>1e-8 || p.clone().sub(origin).cross(axis).length()>1e-6 ||
        row.interaction==='reflect' || String(row.material).toUpperCase()==='MIRROR' || row.surfType==='Toric' || Number(row.diffractionOrder))
        throw Error('接続 EFL の対象は回転対称な同軸透過系です。');
      const role=String(row['object type']??'').toLowerCase();
      if(role==='object'||role==='image'||/coord/i.test(row.surfType)) continue;
      if(i===0 && incoming[0]?.sharedSurface){
        const owner=groups.find(g=>g.id===incoming[0].from)!;
        if(owner.source==='rows' && !/^(object|image)$/i.test(owner.rows[owner.rows.length-1]?.['object type']??''))
          throw Error('接続 EFL の共有屈折面は片側を物体面または像面にしてください。');
      }
      prescription.push({...row});points.push(p);
    }
  }
  if (lengthKernel) {
    const length = lengthKernel(Float64Array.from(layout));
    if (!Number.isFinite(length)) throw Error('共有面の頂点または光学系の接続順を確認してください。');
    usedRequirementKernel('CONNECTED_LENGTH');
    return length;
  }
  if(operand==='CONNECTED_LENGTH') return Math.max(...[...end.values()].map(v=>v.length));
  if(!prescription.length) throw Error('接続内に評価する屈折面がありません。');
  prescription.forEach((row,i)=>{
    const gap=i+1===points.length?0:points[i+1].clone().sub(points[i]).dot(axis!);
    if(gap < -1e-7) throw Error('接続 EFL の面順序を確認してください。');
    row.thickness=Math.max(0,gap);
  });
  const source=config.source?.find(r=>/^(true|1|yes|primary|primary wavelength)$/i.test(String(r.primary)))??config.source?.[0];
  const wavelength=wave==null||String(wave).trim()===''?Number(source?.wavelength??0.5875618):Number(wave)/1000;
  if(!(wavelength>0 && Number.isFinite(wavelength))) throw Error('評価波長を確認してください。');
  const rows = [{'object type':'Object',thickness:'INF'},...prescription,{'object type':'Image'}];
  const cardinal = requirementCardinal(rows, wavelength);
  if (cardinal) usedRequirementKernel('CONNECTED_EFL');
  const result = cardinal?.effectiveFocalLengthMm ?? calculateFocalLength(rows,wavelength);
  if(typeof result!=='number'||!Number.isFinite(result)) throw Error('接続 EFL を計算できません。');
  return result;
}

export interface ScanMetric { gapUm:number; fringeRmsDn:number; profileRmsUm:number|null }
export type ScanEvaluator=(request:MeridionalScanRequest)=>Promise<ScanMetric[]>;
export type ConnectedOperand={operand:string;param1?:string;param2?:string|number;param3?:string|number;param4?:string|number;param5?:string|number};
export function connectedEvaluation(config:Configuration,runScan:ScanEvaluator,selectedId?:string){
  const phases=new Map<string,number>();
  const components=new Map<string,Configuration>(), scans=new Map<string,Promise<ScanMetric[]>>();
  return async (row:ConnectedOperand)=>{
    const anchor=String(row.param1??'').trim();
    if(!components.has(anchor)){
      const component=connectedComponent(config,anchor);
      component.opticalSubsystems=structuredClone(component.opticalSubsystems);
      resolvePickups(component);
      components.set(anchor,component);
    }
    const component=components.get(anchor)!;
    if(selectedId && !component.opticalSubsystems!.some(g=>g.id===selectedId)) throw Error('評価・制約が選択した接続系の外を参照しています。');
    if(isPhaseOperand(row.operand)){
      const kernel=requirementWasm()??await (await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm')).preloadRustRayTracingWasm();
      return phaseMerit(component,row,kernel,phases);
    }
    if(row.operand==='CONNECTED_LENGTH'||row.operand==='CONNECTED_EFL') return geometryValue(component,row.operand,row.param2);
    if(row.operand!=='FRINGE_RMS_DN' && row.operand!=='PROFILE_RMS_UM') throw Error('未対応の接続系評価項目: '+row.operand);
    const id=component.opticalSubsystems![0].id;
    const gap=Number(row.param2);
    if(!(gap>0) || !(component.meridionalScanSettings?.gapsUm??[10,20,30,40]).includes(gap)) throw Error('走査設定にある谷幅 (µm) を指定してください。');
    if(!scans.has(id)) scans.set(id,runScan(connectedScanRequest(component)));
    const result=(await scans.get(id)!).find(r=>r.gapUm===gap);
    const value=row.operand==='FRINGE_RMS_DN'?result?.fringeRmsDn:result?.profileRmsUm;
    if(value==null||!Number.isFinite(value)) throw Error('走査の全位置で断面を復元できません。校正範囲・検出信号を確認してください。');
    return value;
  };
}

export function connectedInputSignature(config:Configuration){
  return JSON.stringify([scanInputSignature(config),config.source]);
}
