import {layoutPupilOffsets, type LayoutPupilPattern} from '../../optical/layout-pupil';
import {isStopRow,newShape,defaultRule} from '../analysis/surface-contract.mjs';
import {launch,primaryWavelengthNm,resolveSurfaceRequest} from '../analysis/surface-model.mjs';
import {runSurfaceWorker} from '../analysis/surface-worker-client.mjs';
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
export function layoutSettingsKey(host:any,rows:Row[]) {
  if(!rows.some(newShape))return '';
  const c=layoutConfig(host);
  return JSON.stringify([saved(c),c.systemData,c.source,c.sourceSets]);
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
  const target=objects[field].__cooptImageHeightTarget;
  return {success:true,type,side,beamType,objectIndex,rayPath:points.map(xyz),
    __cooptStopAxisCoord:rim?undefined:u||v,__cooptImageHeightExactRender:!!target,__cooptImageHeightTarget:target,
    originalRay:{type,beamType,side,objectIndex,origin,position:origin,pos:origin,dir,direction:dir,
      wavelength:nm/1000,planeCoords:rim?undefined:{u,v}}};
}
export async function traceSurfaceLayout(
  config:Row,rows:Row[],objects:Row[],axis:Axis,count:number,pattern:LayoutPupilPattern,skip:boolean
):Promise<Draw>{
  const owner=currentExecution();
  const s=saved(config)??{};
  // Picking a surface preset creates an entrance-area integration rule.
  // Its automatic plane is not a common pupil centre for off-axis fields.
  // Solve the stop and image-height constraints together, just as for a
  // spherical layout. Preserve explicitly positioned entrance planes.
  const hasStop=rows.some(isStopRow);
  const autoPlane=!s.pupilPose&&s.originZMm==null;
  const byStop=hasStop&&(s.editor?.centerFromStop||
    (autoPlane&&s.pupilRule?.domain==='entrance'));
  const domain=byStop?'stop':s.pupilRule?.domain??(hasStop?'stop':'entrance');
  const nm=s.wavelengthNm??s.spectrum?.[0]?.wavelengthNm??primaryWavelengthNm(config);
  const object=objects.map(row=>row.__cooptImageHeightTarget?
    {...row,position:'ImageHeight',xHeightAngle:row.__cooptImageHeightTarget.x,yHeightAngle:row.__cooptImageHeightTarget.y}:row);
  if(!object.length)object.push({position:'Angle',xHeightAngle:0,yHeightAngle:0});
  const fields=object.map((_,i)=>launch({object},rows,i+1));
  const uv=skip?[]:samples(axis,Math.max(1,Math.floor(count)),pattern);
  const layoutFaces=rows.slice(1,-1).flatMap((r,i)=>newShape(r)?[i]:[]);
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
  const request=await resolveSurfaceRequest({config,rows,saved:{}},conditions);
  const {result,backend}=await runSurfaceWorker(request) as {result:Row;backend:'native-rust'|'rust-wasm'};
  const references:Trace[]=result.rimReferences??[];
  const rays=result.rays.map((r:Trace)=>path(r,uv,object,nm));
  for(const r of references)rays.push(path(r,uv,object,nm,true));
  if(!skip&&rays.length){
    owner?.add({engine:backend,stage:'Ray aiming'});
    owner?.add({engine:backend,stage:'Ray tracing'});
  }
  if(result.diagnostics.length)owner?.mark(rays.length?'partial':'failed');
  const rendered=rows.slice();
  for(const grid of result.meshes){
    const i=grid.face+1;
    rendered[i]={...rows[i],__cooptLayoutSag:grid};
  }
  const masks=new Map<string,number>();
  for(const ray of result.blockedRays??[]){
    if(ray.blockedAt)masks.set(ray.blockedAt,(masks.get(ray.blockedAt)??0)+1);
  }
  const summary={blockedBySurface:Object.fromEntries(masks),engine:backend,domain,wavelengthNm:nm,originZMm:request.originZMm,
    attempted:result.attempted,passed:result.rays.length,blocked:result.blocked,failed:result.attempted-result.rays.length-result.blocked,
    rimFields:references.map(r=>object[r.field]?.id??r.field+1),
    diagnostics:result.diagnostics.slice(0,8),faces:layoutFaces.map(i=>i+1)};
  return {rows:rendered,rays,summary};
}
