import type { Configuration } from '../data/table-configuration';
import { connectedSubsystems, opticalSubsystems, type OpticalSubsystem, type SubsystemConnection } from '../data/optical-subsystems';
import { subsystemGeometry } from '../data/subsystem-geometry';
import { resolveOptalixLayout, type OptalixInterferometerPrescription } from '../import-export/optalix-interferometer';
import type { MeridionalScanRequest } from './meridional-camera-scan';

import { apertureHalfSize, lensApertureShape } from '../data/lens-aperture';

type Design = OptalixInterferometerPrescription;
type Face = Design['routes'][number]['surfaces'][number];

function connectedPaths(groups: OpticalSubsystem[], edges: SubsystemConnection[], twoArms: boolean) {
  const byId = new Map(groups.map(g => [g.id,g]));
  if (byId.size !== groups.length || edges.some(e => !byId.has(e.from) || !byId.has(e.to))) throw Error('A subsystem connection has an invalid endpoint.');
  const pairs = edges.map(edge => JSON.stringify([edge.from, edge.to]));
  if (new Set(pairs).size !== pairs.length) throw Error('Duplicate subsystem connection.');
  const roots = groups.filter(g => !edges.some(e => e.to === g.id));
  const sinks = groups.filter(g => !edges.some(e => e.from === g.id));
  if (twoArms && (roots.length !== 1 || sinks.length !== 1)) throw Error('Connect one common entrance and one camera exit through both arms.');
  const paths: OpticalSubsystem[][] = [];
  function visit(g: OpticalSubsystem, prefix: OpticalSubsystem[]) {
    if (prefix.includes(g)) throw Error('A subsystem connection contains a cycle.');
    if (twoArms && paths.length > 2) throw Error('The scan needs two finite paths from the entrance to the camera.');
    const path = [...prefix,g];
    const next = edges.filter(edge => edge.from === g.id);
    if (!next.length) paths.push(path);
    for (const edge of next) visit(byId.get(edge.to)!,path);
  }
  roots.forEach(root=>visit(root,[]));
  if (twoArms && paths.length !== 2 || groups.some(g => !paths.some(p => p.includes(g)))) throw Error('Connect both interferometer arms to the same camera. Every subsystem must belong to a path.');
  return paths;
}

function sequentialFace(row: Configuration['opticalSystem'][number], worldFrame: number[]): Face {
  const type = String(row.surfType || 'Spherical');
  if (!/^(spherical|toric|coord(?:inate)?[ -]?(?:break|trans(?:form)?)|standard|plane)$/i.test(type) || Number(row.conic || 0) !== 0 ||
      Array.from({length:10},(_,i)=>Number(row['coef'+(i+1)]||0)).some(v=>v!==0) && !/coord/i.test(type)) {
    throw Error('Unsupported surface in broadband slit propagation: '+type+' ('+(row.comment || row.id)+')');
  }
  const curvature=(radius:unknown) => {
    if (radius==null || radius==='' || /^(inf(inity)?|∞)$/i.test(String(radius))) return 0;
    const n=Number(radius);
    if(!Number.isFinite(n)) throw Error('Invalid surface radius: '+radius);
    return n===0?0:1/n;
  };
  const toric=type==='Toric', mirror=row.opticalRole==='sample'||row.interaction==='reflect'||String(row.material).toUpperCase()==='MIRROR' && row.interaction!=='transmit';
  const aperture=(v:unknown)=>v==null||v===''?Infinity:Number(v);
  const shape=lensApertureShape(row);
  const x=aperture(shape==='circular'?row.semidia:apertureHalfSize(row,'semiX')), y=aperture(shape==='circular'?row.semidia:apertureHalfSize(row,'semiY'));
  if(!(x>0&&y>0)) throw Error('A clear semi-aperture must be positive.');
  const prescription=['SUT '+(toric?'AD':'SD')+(mirror?'M':''),'CUY '+curvature(toric?row.radiusY??row.radius:row.radius),
    'CUX '+curvature(toric?row.radiusX??row.radius:row.radius),'GLA '+(String(row.material).toUpperCase()==='MIRROR'?'AIR':(row.material||'AIR')),
    'REX '+x,'REY '+y,'APT '+(shape==='rectangular'||shape==='square'?'REC':'CIR'),'ROLE '+(row.opticalRole||'surface'),'HOR '+(row.diffractionOrder||0),'GRY '+(row.groovesPerMm||0)];
  return {id:0,label:row.comment||'',prescription,overrides:[],worldFrame};
}

/** Walk the edited graph. The same surface frames drive the 3D layout and detector tracing. */
export function compileSubsystemPaths(config: Configuration, twoArms=false) {
  const groups=opticalSubsystems(config), edges=connectedSubsystems(config);
  const paths=connectedPaths(groups,edges,twoArms);
  const geometry=subsystemGeometry(config,groups);
  for (const e of edges.filter(e=>e.sharedSurface)) {
    const a=geometry.resolveFrames(groups.find(g=>g.id===e.from)!)!.exit.elements;
    const b=geometry.resolveFrames(groups.find(g=>g.id===e.to)!)!.entrance.elements;
    if (Math.hypot(a[12]-b[12],a[13]-b[13],a[14]-b[14])>1e-6) throw Error('Shared junction surfaces must have coincident vertices.');
  }
  const original=config.interferometerPrescription?.design;
  const layouts=new Map(groups.some(g=>g.source==='route') ? original?.routes.map(r=>[r.setting,resolveOptalixLayout(r)]) : []);
  return paths.map((path,ordinal)=>{
    const shared=(g:OpticalSubsystem)=>paths.some(other=>other!==path && other.includes(g));
    const branch=path.find(g=>g.source==='route' && !shared(g));
    const setting=branch?.source==='route'?branch.setting:undefined;
    const surfaces:Face[]=[];
    const segmentOwners:string[]=[];
    for (const [i,g] of path.entries()) {
      const prev=path[i-1], next=path[i+1];
      const incoming=prev && edges.find(e=>e.from===prev.id&&e.to===g.id);
      const outgoing=next && edges.find(e=>e.from===g.id&&e.to===next.id);
      let faces: Face[];
      if(g.source==='route'){
        const common=shared(g);
        const route=original?.routes.find(r=>r.setting===(common?setting??g.setting:g.setting));
        if(!route)throw Error('A linked prescription section is missing.');
        const layout=layouts.get(route.setting)!;
        faces=route.surfaces.flatMap((s,j)=>s.id<g.first||s.id>g.last?[]:[{...s,worldFrame:layout[j].frame.toArray()}]);
        // The arm owns the reflection/transmission and the frame at both shared junctions.
        if(common && prev?.source==='route' && prev.last===g.first) faces.shift();
        if(common && next?.source==='route' && next.first===g.last) faces.pop();
        if(!common && prev?.source==='route' && !shared(prev) && prev.last===g.first) faces.shift();
      }else{
        const origins=geometry.rowOrigins.get(g.id)!;
        const pose=geometry.resolveFrames(g)!.pose;
        const sharedEntrance=incoming?.sharedSurface, sharedExit=outgoing?.sharedSurface;
        const entersJoin=!!incoming&&edges.filter(e=>e.to===g.id).length>1;
        const leavesForJoin=!!outgoing&&edges.filter(e=>e.to===outgoing.to).length>1;
        faces=g.rows.flatMap((r,j)=>{
          const role=String(r['object type']||'').toLowerCase();
          const first=j===0, last=j===g.rows.length-1;
          // In a split or merge the arm's endpoint carries the appropriate
          // reflection/transmission. Trace the shared physical surface only once.
          if ((first && sharedEntrance && entersJoin) || (last && sharedExit && !leavesForJoin)) return [];
          const atEntrance=first && incoming && (sharedEntrance ? !entersJoin : entersJoin);
          const atExit=last && outgoing && (sharedExit ? leavesForJoin : !leavesForJoin);
          const action=atEntrance && incoming.interaction || atExit && outgoing.interaction;
          if(!action && ((prev&&first&&role==='object'&&!sharedEntrance)||(next&&last&&role==='image'&&!sharedExit)||/coord/i.test(r.surfType))) return [];
          const face=sequentialFace(action?{...r,interaction:action}:r,geometry.rowFrame(origins[j]).premultiply(pose).toArray());
          return [face];
        });
      }
      // A shared splitter is traced on the outgoing branch. Its incident segment belongs to the common input.
      const incidentOwner=incoming?.sharedSurface && edges.filter(e=>e.to===g.id).length===1 ||
        prev?.source==='route' && g.source==='route' && shared(prev) && prev.last===g.first;
      for(const [j,face] of faces.entries()){
        surfaces.push({...face,id:surfaces.length+1});
        segmentOwners.push(j===0 && incidentOwner && prev ? prev.id : g.id);
      }
    }
    if(twoArms && surfaces.length<3)throw Error('The connected path has too few optical surfaces.');
    return {route:{setting:ordinal+1,surfaces},segmentOwners,groupIds:path.map(g=>g.id)};
  });
}

export function compileSubsystemInterferometer(config:Configuration): Design {
  const routes=compileSubsystemPaths(config,true).map(path=>path.route);
  const detectorSurface=Math.max(...routes.map(r=>r.surfaces.length));
  for(const r of routes)r.surfaces[r.surfaces.length-1].id=detectorSurface;
  return {detectorSurface,routes};
}

export function connectedScanRequest(config: Configuration): MeridionalScanRequest {
  if (!config.importedSourceSpectrum?.length) throw Error('Load the source spectrum before calculating the scan.');
  const settings=config.meridionalScanSettings ?? {
    pixels:1280,pixelMm:.01,xUm:Array.from({length:128},(_,i)=>(i-63.5)*1.25),
    calibrationHeightsUm:Array.from({length:121},(_,i)=>(i-60)*.25),barWidthUm:20,barHeightUm:5,
    gapsUm:[10,20,30,40],exposureFullScale:4/9,diffractionWavelengthSamples:321,carrierWavelengthStepNm:.03125,
    pixelQuadrature:'8x4',cameraGain:'local',flatPropagation:'frequency',
  };
  return {...settings,design:compileSubsystemInterferometer(config),model:config.name,source:config.importedSourceSpectrum,
    airIndex:config.scanAirIndex ?? config.interferometerPrescription?.airIndex};
}
