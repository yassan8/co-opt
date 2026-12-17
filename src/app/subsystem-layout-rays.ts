import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Vector3 } from 'three';
import { compileSubsystemPaths } from '../../analysis/subsystem-interferometer';
import { buildInterferometerTrace, interferometerIndex } from '../../analysis/interferometer-prescription-trace';
import { generateRayLaunchCoordinates, type RayLaunchPattern } from '../../analysis/port-routed-trace';
import { getActiveAnalysisSetId, type Configuration } from '../../data/table-configuration';
import { displayColour, readPalette } from '../shared/optical-palette';
import { subsystemColors, type OpticalSubsystem } from '../../data/optical-subsystems';

export interface LayoutRaySampling { count:number; pattern:RayLaunchPattern }

export function layoutRayInputs(config:Configuration) {
  const source=config.sourceSets?.find(s=>s.id===getActiveAnalysisSetId('source',config))?.rows ?? config.source ?? [];
  const fields=config.fieldSets?.find(s=>s.id===getActiveAnalysisSetId('field',config))?.rows ?? config.object ?? [];
  const primary=source.find(s=>s.primary===true || String(s.primary).toLowerCase().includes('primary')) ?? source[0];
  // The editor fills row IDs and default flags after the first layout draw.
  // Only the coordinates and field mode affect the launch of enabled rays.
  const launchFields = fields.length ? fields.filter(f => f.enabled !== false).map(f => ({
    position: f.position ?? 'Angle',
    xHeightAngle: Number(f.xHeightAngle ?? 0),
    yHeightAngle: Number(f.yHeightAngle ?? 0),
  })) : [{position:'Angle',xHeightAngle:0,yHeightAngle:0}];
  return {wavelengthNm:Number(primary?.wavelength??0.5875618)*1000, fields:launchFields,
    diameter:Number(config.systemData?.entrancePupilDiameterMm)||0,air:config.scanAirIndex??config.interferometerPrescription?.airIndex};
}

/** World-space ray segments belong to the subsystem traversed, even when the boundary surface is shared. */
export function buildSubsystemRays(config:Configuration, groups:OpticalSubsystem[], sampling:LayoutRaySampling) {
  const result=new Group();
  result.name='coopt-subsystem-rays';
  const {wavelengthNm,fields,diameter,air}=layoutRayInputs(config);
  const index=interferometerIndex(air);
  const buckets=new Map(groups.filter(g=>g.visible).map(g=>[g.id,{positions:[] as number[],seen:new Set<string>()}]));
  const paths=compileSubsystemPaths(config);
  let launched=0,reached=0;
  for(const {route,segmentOwners,groupIds} of paths){
    if(route.surfaces.length<2) continue;
    const tracer=buildInterferometerTrace(route,wavelengthNm,index);
    const [input,next]=tracer.surfaces;
    const radius=diameter>0?diameter/2:Math.min(input.semix,input.semiy);
    if(!Number.isFinite(radius)) throw Error('Specify a finite entrance pupil to draw subsystem rays.');
    const samples=generateRayLaunchCoordinates(sampling.count,sampling.pattern,groupIds[0]);
    for(const field of fields){
      const x=Number(field.xHeightAngle??0),y=Number(field.yHeightAngle??0);
      const angular=(field.position??'Angle')==='Angle';
      if(field.position==='ImageHeight' && (x!==0 || y!==0)) throw Error('Image-height aiming is unavailable for connected layout rays.');
      const angleDirection=new Vector3(Math.tan(x*Math.PI/180),Math.tan(y*Math.PI/180),1).transformDirection(input.frame);
      for(const {gx,gy} of samples){
        const pupil=new Vector3(gx*Math.min(radius,input.semix),gy*Math.min(radius,input.semiy),0);
        const start=(angular?pupil.clone():new Vector3(x,y,0)).applyMatrix4(input.frame);
        const direction=angular?angleDirection:pupil.clone().applyMatrix4(next.frame).sub(start).normalize();
        if(!direction.lengthSq()) continue;
        launched++;
        let previous=start;
        const hit=tracer.trace(input.id,tracer.surfaces[tracer.surfaces.length-1].id,start,direction,undefined,false,(i,point)=>{
          const bucket=buckets.get(segmentOwners[i]);
          if(bucket && previous.distanceToSquared(point)>1e-24){
            const segment=[previous.x,previous.y,previous.z,point.x,point.y,point.z];
            const key=segment.join(',');
            if(!bucket.seen.has(key)){bucket.seen.add(key);bucket.positions.push(...segment);}
          }
          previous=point;
        });
        if(hit) reached++;
      }
    }
  }
  for(const [i,g] of groups.entries()){
    const positions=buckets.get(g.id)?.positions;
    if(!positions?.length) continue;
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
    const original=subsystemColors[i%subsystemColors.length];
    const um=wavelengthNm/1000;
    const color=displayColour(readPalette('layout'),i,um) ?? original;
    const lines=new LineSegments(geometry,new LineBasicMaterial({color}));
    lines.name=g.name;lines.userData={type:'subsystemRays',groupId:g.id,opticalPalette:{slot:i,um,original}};
    result.add(lines);
  }
  result.userData={wavelengthNm,launched,reached,routeCount:paths.length};
  return result;
}
