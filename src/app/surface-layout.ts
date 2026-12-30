import {layoutPupilOffsets, type LayoutPupilPattern} from '../../optical/layout-pupil';
import {isStopRow,usesSurfaceTrace,defaultRule} from '../analysis/surface-contract.mjs';
import {launch,primaryWavelengthNm,resolveSurfaceRequest,physicalSpectrum} from '../analysis/surface-model.mjs';
import {runSurfaceWorker} from '../analysis/surface-worker-client.mjs';
import {getSafeThickness} from '../../raytracing/core/ray-paraxial';
import {currentExecution} from '../shared/execution';

type Row=Record<string,any>;
type Vec=[number,number,number];
type Trace={field:number;point:number;points:Vec[];incident:Vec};
type Axis='YZ'|'XZ'|'BOTH';
type Draw={rows:Row[];rays:Row[];summary:Row};
const xyz=([x,y,z]:Vec)=>({x,y,z});
const saved=(c:Row)=>c?.opticalSubsystems?.find(g=>g.id==='sequential')?.surfaceV1??c?.surfaceV1;

export function layoutConfig(host:any,id?:unknown):Row {
  if(id!=null) {
    const system=host?.loadSystemConfigurations?.();
    const found=system?.configurations?.find(c=>String(c.id)===String(id));
    if(found)return found;
  }
  return host?.__cooptSurfaceSession?.active()??host?.getActiveConfiguration?.()??{};
}
export function layoutEmitter(config:Row) {
  const a=config?.physicalOptics;
  return a?.layoutRays===true&&['illumination','projection'].includes(a.emitter?.mode)?a:undefined;
}
export function layoutSettingsKey(host:any,rows:Row[]) {
  const c=layoutConfig(host);
  const settings=layoutEmitter(c);
  if(!settings&&!rows.some(usesSurfaceTrace))return '';
  return JSON.stringify([saved(c),c.systemData,c.source,c.sourceSets,settings]);
}
function samples(axis:Axis,count:number,pattern:LayoutPupilPattern){
  // Keep the display fan independent of the integration nodes and weights.
  // Inset the marginal ray to avoid rounding across an aperture boundary.
  const radius=1-1e-7;
  if(pattern!=='cross')return layoutPupilOffsets(pattern,count,radius).map(p=>[p.offsetU,p.offsetV]);
  const half=Math.floor(count/2),uv=[[0,0]];
  for(let i=1;i<=half;i++){
    const t=radius*i/half;
    if(axis!=='YZ')uv.push([t,0],[-t,0]);
    if(axis!=='XZ')uv.push([0,t],[0,-t]);
  }
  return uv;
}
function path({field,point,points,incident}:Trace,uv:number[][],objects:Row[],nm:number,rim=false) {
  const [u,v]=uv[point];
  const side=rim?'rim':!u&&!v?'chief':Math.abs(v)>=Math.abs(u)?v>0?'upper':'lower':u>0?'right':'left';
  const type=rim?'rim_reference':side==='chief'?'chief':side+'_marginal';
  const beamType=rim?'rim':side==='chief'?'chief':u?'horizontal':'vertical';
  const origin=xyz(points[0]),dir=xyz(incident),objectIndex=field;
  const target=objects[field]?.__cooptImageHeightTarget;
  return {success:true,type,side,beamType,objectIndex,rayPath:points.map(xyz),
    __cooptStopAxisCoord:rim?undefined:u||v,__cooptImageHeightExactRender:!!target,__cooptImageHeightTarget:target,
    originalRay:{type,beamType,side,objectIndex,origin,position:origin,pos:origin,dir,direction:dir,
      wavelength:nm/1000,planeCoords:rim?undefined:{u,v}}};
}
export async function traceSurfaceLayout(
  config:Row,rows:Row[],objects:Row[],axis:Axis,count:number,pattern:LayoutPupilPattern,skip:boolean,display={sagScale:1,reliefScale:1}
):Promise<Draw>{
  const owner=currentExecution();
  const s=saved(config)??{};
  // Picking a surface preset creates an entrance-area integration rule.
  // Its automatic plane is not a common pupil centre for off-axis fields.
  // Solve the stop and image-height constraints together, just as for a
  // spherical layout. Preserve explicitly positioned entrance planes.
  const hasStop=rows.some(isStopRow);
  const autoPlane=!s.pupilPose&&s.originZMm==null;
  const emitter=layoutEmitter(config);
  const byStop=!emitter&&hasStop&&(s.editor?.centerFromStop||
    (autoPlane&&s.pupilRule?.domain==='entrance'));
  const domain=emitter?'entrance':byStop?'stop':s.pupilRule?.domain??(hasStop?'stop':'entrance');
  const primary=primaryWavelengthNm(config);
  const wavelengths=emitter?physicalSpectrum(config,emitter):[];
  const nm=emitter?wavelengths.find(line=>Math.abs(line.wavelengthNm-primary)<1e-8)?.wavelengthNm??wavelengths[0].wavelengthNm:
    s.wavelengthNm??s.spectrum?.[0]?.wavelengthNm??primary;
  const object=emitter?[]:objects.map(row=>row.__cooptImageHeightTarget?
    {...row,position:'ImageHeight',xHeightAngle:row.__cooptImageHeightTarget.x,yHeightAngle:row.__cooptImageHeightTarget.y}:row);
  if(!object.length)object.push({position:'Angle',xHeightAngle:0,yHeightAngle:0});
  const fields=emitter?[]:object.map((_,i)=>launch({object},rows,i+1));
  const uv=skip?[]:samples(axis,Math.max(1,Math.floor(count)),pattern);
  const layoutFaces=rows.slice(1,-1).flatMap((r,i)=>usesSurfaceTrace(r)?[i]:[]);
  const pupilRadiusMm=byStop?undefined:s.pupilRadiusMm;
  const originZMm=domain==='entrance'&&autoPlane
    ? -Math.max(10,2*(pupilRadiusMm??Number(config.systemData?.entrancePupilDiameterMm)/2))
    : byStop ? s.pupilPose?.originMm?.[2]??s.originZMm : s.originZMm;
  const conditions={
    op:'traceLayout',field:fields[0],wavelengthNm:nm,pupilRule:{...defaultRule,domain},
    pupilPose:byStop?undefined:s.pupilPose,pupilRadiusMm,detectorPose:s.detectorPose,detectorZMm:s.detectorZMm,
    stopSurfaceId:s.stopSurfaceId,stopCenterMm:s.stopCenterMm,
    originZMm,layoutFields:fields,layoutPoints:uv,layoutFaces,layoutRimReference:domain==='stop',
  };
  // Use the actual projected source, detector and launch radius from the
  // radiometric request. Only the finite set of drawn directions differs.
  const data={config,rows,saved:{}};
  let request:Row;
  if(emitter){
    const q=await resolveSurfaceRequest(data,{op:'physicalTrace',wavelengthNm:nm,waveMap:null});
    request={...q,op:'traceLayout',layoutFields:[q.field],layoutPoints:uv,layoutFaces,
      layoutSource:{axis,emitter:q.emitter,sensor:q.sensor}};
  }else request=await resolveSurfaceRequest(data,conditions);
  const {result,backend}=await runSurfaceWorker(request) as {result:Row;backend:'native-rust'|'rust-wasm'};
  if(emitter&&!result.source)throw Error('Reload the current optical kernel / 計算モジュールを更新してください');
  const references:Trace[]=result.rimReferences??[];
  const rendered=rows.slice();
  if(emitter)rendered[0]={...rows[0],thickness:emitter.emitter.distanceMm};
  // Rust places the first vertex at z = 0. The layout renderer puts a
  // finite *object* at z = 0, then draws S1 one object distance farther.
  // Translate positions only, leaving axes and detector-local mm intact.
  const gap=getSafeThickness(rendered[0]);
  const vertexZ=Number.isFinite(gap)?gap:0;
  if(vertexZ!==0){
    const move=(p:Vec)=>{p[2]+=vertexZ;};
    for(const r of result.rays as Trace[])r.points.forEach(move);
    for(const r of references)r.points.forEach(move);
    result.source?.sensorCornersMm.forEach(move);
    result.source?.selected.forEach((p:Row)=>move(p.positionMm));
  }
  const rays=result.rays.map((r:Trace)=>path(r,uv,object,nm));
  for(const r of references)rays.push(path(r,uv,object,nm,true));
  if(!skip&&rays.length){
    if(!emitter)owner?.add({engine:backend,stage:'Ray aiming'});
    owner?.add({engine:backend,stage:'Ray tracing'});
  }
  if(result.diagnostics.length)owner?.mark(rays.length?'partial':'failed');
  for(const grid of result.meshes){
    const i=grid.face+1;
    rendered[i]={...rows[i],__cooptLayoutSag:{...grid,...display}};
  }
  const masks=new Map<string,number>();
  for(const ray of result.blockedRays??[]){
    if(ray.blockedAt)masks.set(ray.blockedAt,(masks.get(ray.blockedAt)??0)+1);
  }
  const summary={...display,source:result.source,hasRelief:result.meshes.some(g=>g.relief),
    unresolved:result.meshes.filter(g=>g.relief?.resolved===false).map(g=>g.face+1),
    blockedBySurface:Object.fromEntries(masks),engine:backend,domain,wavelengthNm:nm,vertexZ,originZMm:emitter?0:request.originZMm+vertexZ,
    attempted:result.attempted,passed:result.rays.length,blocked:result.blocked,failed:result.attempted-result.rays.length-result.blocked,
    rimFields:references.map(r=>object[r.field]?.id??r.field+1),
    diagnostics:result.diagnostics.slice(0,8),faces:layoutFaces.map(i=>i+1)};
  return {rows:rendered,rays,summary};
}
