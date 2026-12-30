// Convert existing sequential rows only for an explicit surface-v1 request.
// Saving or inspecting an old prescription never migrates its coefficients.
import { fieldPosition } from '../../data/field-position.ts';
import { primaryPrescriptionRows } from '../../data/optical-subsystems.ts';
import { apertureHalfSize, lensApertureShape } from '../../data/lens-aperture.ts';
import { coefficientOrder, higherTermsKey } from '../../optical/asphere-polynomial.ts';
import { resolveQconScale } from '../../optical/qcon-basis.ts';
import { selectDesignConfiguration } from './configurations.mjs';

import {surfaceVersion,isSurfaceModel,physicalOperations,defaultRule,surfaceKey,newShape,assertSurfaceReader,checkSurfaceRow,isStopRow,stopIndices,stopRadius} from './surface-contract.mjs';

function fail(id,msg) {throw new Error('Surface '+id+' / '+msg);}
const number=(value,key,id)=>{
  if (value==null || String(value).trim()==='' || !Number.isFinite(Number(value))) fail(id,'Invalid '+key);
  return Number(value);
};
const num=(v,k,id)=>v==null||String(v).trim()==='' ? 0 : number(v,k,id);
const infinity=x=>/^[+\-]?(inf(inity)?|∞)$/i.test(String(x??'').trim());
function curvature(r,id) {
  if (infinity(r) || r==null || r==='') return 0;
  const value=number(r,'radius',id);
  return value===0 ? 0 : 1/value;
}
export function projectSurfaceShape(row,i=0) {
  const id=surfaceKey(row,i);
  const type=String(row.surfType||'Spherical').trim().toLowerCase();
  if (newShape(row)) {
    checkSurfaceRow(row,i);
    return structuredClone(row.shape);
  }
  const c=curvature(row.radius,id),k=num(row.conic,'conic',id);
  const graph={version:1,kind:'graph',base:{kind:'conic',c,k},deformations:[]};
  if (type==='spherical'||type==='standard'||type==='plane') {
    if (type==='plane') graph.base={kind:'plane'};
    return graph;
  }
  if (type==='toric') {
    graph.base={kind:'legacyToric',cx:curvature(row.radiusX,id),cy:curvature(row.radiusY??row.radius,id),k,
      axisDeg:num(row.axis,'axis',id)};
    return graph;
  }
  if (type==='qcon') {
    const L=resolveQconScale(row,Math.abs(Number(row.radius))||1);
    if (!(L>0&&Number.isFinite(L))) fail(id,'Invalid Qcon normalization');
    const count=num(row.qconTermCount??row.termCount??row.qconTerms,'Qcon term count',id);
    const terms=Array.from({length:count>0?Math.min(10,Math.trunc(count)):10},
      (_,n)=>({n,a:num(row['coef'+(n+1)],'Qcon coefficient',id)}));
    graph.deformations.push({id:'original',kind:'qcon',L,terms});
    const offset=num(row.qconOffset??row.qcon_offset??row.offset,'Qcon offset',id);
    if (offset!==0) graph.deformations.push({id:'offset',kind:'xy',Lx:L,Ly:L,terms:[{i:0,j:0,a:offset}]});
    return graph;
  }
  if (type==='aspheric even'||type==='aspheric odd') {
    const family=type.endsWith('odd')?'odd':'even';
    const terms=[];
    for (let slot=family==='even'?0:1;slot<=10;slot++) {
      const key='coef'+slot;
      if (row[key]!=null) terms.push({p:coefficientOrder(family,slot),a:num(row[key],key,id)});
    }
    for (const [key,value] of Object.entries(row[higherTermsKey(family)]??{})) {
      const p=Number(key);
      if (!Number.isInteger(p)||p<=coefficientOrder(family,10)||p>30||p%2!==Number(family==='odd')) fail(id,'Unsupported radial order '+key);
      terms.push({p,a:number(value,'higher-order coefficient',id)});
    }
    if (terms.length) graph.deformations.push({id:'original',kind:'radial',terms});
    return graph;
  }
  fail(id,'UNSUPPORTED_SHAPE '+type);
}
function placement(row,id){
  if(row.pose!=null) return structuredClone(row.pose);
  const v=key=>num(row[key]??row.parameters?.[key],key,id);
  const originMm=['X','Y','Z'].map(k=>v('decenter'+k));
  const anglesRad=['X','Y','Z'].map(k=>v('tilt'+k)*Math.PI/180);
  if (anglesRad.some(Boolean) && !['','0','xyz'].includes(String(row.order??'').trim().toLowerCase())) fail(id,'Unsupported transform order');
  return {originMm,anglesRad};
}
function aperture(row,id){
  if (lensApertureShape(row)!=='circular') fail(id,'Only circular physical apertures are supported in surface v1');
  const limit=row.__cooptActualSemidia??row.semidia;
  const command=row.__commandStop?row.__commandStopSemidia:null;
  const radius=command==null?limit:infinity(limit)||limit==null||limit===''?command:
    Math.min(number(command,'stop radius',id),number(limit,'semi-diameter',id));
  if (radius==null||radius===''||infinity(radius)) return;
  const outerRadiusMm=number(radius,'semi-diameter',id);
  if (outerRadiusMm<=0) fail(id,'Specify a positive clear radius or INF');
  return {outerRadiusMm,innerRadiusMm:num(row.innerRadiusMm,'inner radius',id),
    centerMm:row.apertureCenterMm??[0,0]};
}
// A SAG request uses the physical clear aperture, without edge flats or ray
// coordinates. Rows and standalone shapes share this operation in the Rust core.
export function surfaceSagRequest(row,index,gridSize=65) {
  const surfaceId=surfaceKey(row,index);
  const kind=lensApertureShape(row);
  const centerMm=row.apertureCenterMm??[0,0];
  const innerRadiusMm=num(row.innerRadiusMm,'inner radius',surfaceId);
  const shape=projectSurfaceShape(row,index);
  const aperture=kind==='circular'?{
    kind,outerRadiusMm:apertureForSag(row,surfaceId),centerMm,innerRadiusMm,
  }:{
    kind:kind==='elliptical'?kind:'rectangular',centerMm,innerRadiusMm,
    halfSizeMm:['semiX','semiY'].map(axis=>number(apertureHalfSize(row,axis),axis,surfaceId)),
  };
  return {op:'sagMap',version:1,surfaceId,shape,gridSize,aperture};
}

function apertureForSag(row,id) {
  const radius=aperture(row,id)?.outerRadiusMm;
  if(!(radius>0)) fail(id,'Specify a finite clear radius / 有限の開口半径を設定してください。');
  return radius;
}

function sagFromRows(rows,request) {
  const i=request.surfaceId!=null?rows.findIndex((s,j)=>surfaceKey(s,j)===request.surfaceId):request.surfaceIndex;
  if(!Number.isInteger(i)||i<=0||i>=rows.length) throw new Error('Select a surface by surfaceId or surfaceIndex');
  return surfaceSagRequest(rows[i],i,request.gridSize);
}

export function launch(config,rows,fieldIndex){
  const row=config.object?.[fieldIndex-1];
  if (!row||row.enabled===false) throw new Error('Choose a saved, enabled, 1-based field number');
  const x=num(row.xHeightAngle,'field X',fieldIndex),y=num(row.yHeightAngle,'field Y',fieldIndex);
  const d=rows[0].thickness;
  const kind=fieldPosition(row.position);
  if (kind==='ImageHeight'&&(infinity(d)||d==null||d==='')) return {kind:'imageHeight',xyMm:[x,y]};
  if (kind==='Angle') {
    if (!infinity(d)&&Number(d)>0) throw new Error('Specify a finite object coordinate for this angle field');
    return {kind:'parallel',direction:[Math.tan(x*Math.PI/180),Math.tan(y*Math.PI/180),1]};
  }
  if (kind==='Rectangle'){
    const z=number(d,'finite object distance',0);
    if (!(z>0)) throw new Error('Expected object before first vertex');
    return {kind:'object',objectMm:[x,y,-z]};
  }
  throw new Error('Unsupported saved field. Specify an explicit field definition for surface v1.');
}
const localOps=['compileShape','evalXY','evalUV','intersect','localGeometry','manufacturing'];
function target(rows,request,key='surfaceId'){
  const i=request[key]!=null?rows.findIndex((r,i)=>surfaceKey(r,i)===request[key]):request.surfaceIndex;
  if (!(Number.isInteger(i)&&i>0&&i<rows.length-1)) throw new Error('Select an intermediate surface by '+key+' or surfaceIndex');
  const r=rows[i],surfaceId=surfaceKey(r,i);
  return {surfaceId,shape:projectSurfaceShape(r,i),pose:placement(r,surfaceId)};
}
export function mergePupilRule(saved,override){
  const base={...saved};
  if (override?.boundary==='fixed') {
    delete base.radialScan;
    delete base.radialVariable;
  }
  if (override?.rings!=null && override?.spokes==null && override.rings!==base.rings) delete base.spokes;
  return {...base,...override};
}

export function surfaceSource(model, configurationId) {
  assertSurfaceReader(model);
  if (isSurfaceModel(model)) {
    const raw=model.kind==='co-opt.surface'?model.design:model;
    if (model.version!==1 || raw?.version!==1) throw new Error('UNSUPPORTED_API_VERSION / Expected a v1 surface design');
    const id=model.configurationId??1;
    if (configurationId!=null && String(configurationId)!==String(id)) throw new Error('Unknown surface configuration');
    return {raw,configurationId:id,saved:raw};
  }
  const config=selectDesignConfiguration(model,configurationId);
  const group=config.opticalSubsystems?.find(g=>g.id==='sequential');
  if (group?.source && group.source!=='rows') throw new Error('Only a sequential prescription can be evaluated');
  const rows=primaryPrescriptionRows(config)??config.opticalSystem;
  if (!Array.isArray(rows)||rows.length<3) throw new Error('Expected object, intermediate surfaces and detector');
  const saved=group?.surfaceV1??config.surfaceV1;
  if (saved && saved.version!==surfaceVersion) throw new Error('UNSUPPORTED_API_VERSION / surfaceV1');
  return {config,rows,group,configurationId:config.id,saved:saved??{}};
}
export function primaryWavelengthNm(config) {
  const source=config?.source??config?.sourceSets?.find(s=>s.id==='source-default')?.rows??config?.sourceSets?.[0]?.rows??[];
  const chosen=source.find(row=>/^(true|1|yes|primary|primary wavelength)$/i.test(String(row.primary??'').trim()) && row.enabled!==false)??source.find(row=>row.enabled!==false);
  return chosen?1000*Number(chosen.wavelength):undefined;
}
function action(r,id) {
  const k=String(r.interaction??'').trim().toLowerCase();
  if (k && !['pass','reflect','refract','reflection','transmit','transmission'].includes(k))
    fail(id,'Unsupported interaction '+r.interaction);
  if (isMirror(r)) return 'reflect';
  if (k==='pass') return 'pass';
  // A separate Stop row carries no material transition. A stop flag on
  // an existing lens surface must retain its power and refractive index.
  if (!k && /^stop$/i.test(String(r['object type']??'').trim())
      && /^(|AIR|STOP|STO|APERTURESTOP|NULL)$/i.test(String(r.material??'').trim())) return 'pass';
  return 'refract';
}
export function isMirror(r) {
  return /^mirror$/i.test(String(r.material??'').trim()) || /^reflect(ion)?$/i.test(String(r.interaction??r.opticalRole??'').trim());
}
function gap(row,id) {
  return num(row.__cooptActualThickness??row.thickness,'spacing in mm',id);
}
function absoluteFace(rows,id) {
  const face=target(rows,{surfaceId:id});
  const i=rows.findIndex((r,j)=>surfaceKey(r,j)===id);
  const pose=face.pose;
  pose.originMm??=[0,0,0];
  pose.originMm[2]+=rows.slice(1,i).reduce((z,r,j)=>z+gap(r,surfaceKey(r,j+1)),0);
  return face;
}
function pickLocal(raw,q) {
  if (!raw.surfaces) return q;
  const item=q.surfaceId!=null ? raw.surfaces.find(s=>s.surfaceId===q.surfaceId):
    raw.surfaces[(q.surfaceIndex??(raw.surfaces.length===1?1:0))-1];
  if (!item) throw new Error('Specify a valid surfaceId or 1-based surfaceIndex');
  const index=raw.surfaces.indexOf(item);
  const incident=raw.surfaces.slice(0,index).reduce((n,s)=>s.nOut??n,raw.nIn??1);
  return {nIn:incident,...item,...q,surfaceId:item.surfaceId,shape:item.shape};
}
function expand(saved,override) {
  const q={version:1,...saved,...override,pupilRule:mergePupilRule({...defaultRule,...saved.pupilRule},override.pupilRule)};
  if (override.pupilRule?.domain && override.pupilRule.domain!==saved.pupilRule?.domain) {
    for (const k of ['stopSurfaceId','stopCenterMm','pupilRadiusMm']) if (!(k in override)) delete q[k];
  }
  // A calibrated launch belongs to one field and wavelength. Retain
  // its solved image-height seed when that same field is requested again.
  const calibrated=saved.editor?.centerFromStop===true&&!!saved.pupilPose;
  const retainCenter=calibrated && (override.fieldNumber==null||override.fieldNumber===saved.fieldNumber)
    && (override.wavelengthNm==null||override.wavelengthNm===saved.wavelengthNm)
    && !override.fields && !override.field && !override.spectrum
    && override.originZMm==null && !override.pupilPose && q.pupilRule.domain==='entrance';
  if(calibrated&&!retainCenter){
    if(!override.pupilPose)delete q.pupilPose;
    if(!override.field)delete q.field;
  }
  if (override.fieldNumber!=null || override.field!=null) {
    if (!override.fields) delete q.fields;
    if (!override.field&&!retainCenter) delete q.field;
  }
  if (override.wavelengthNm!=null && !override.spectrum) {
    delete q.spectrum;
    if (q.wavefront?.reference?.kind==='sphere' && override.wavelengthNm!==saved.wavelengthNm && !override.wavefront)
      throw new Error('REFERENCE_UNAVAILABLE / Specify the sphere for this wavelength');
  }
  if(q.wavefront===null) delete q.wavefront;
  for(const k of ['configurationId','editor','variables']) delete q[k];
  return q;
}
function rawThickness(raw,q) {
  if (!raw.surfaces) return q;
  const face=id=>{
    let z=0;
    for(const f of raw.surfaces) {
      if (f.surfaceId===id) {
        const originMm=[...(f.pose?.originMm??[0,0,0])];
        originMm[2]+=z;
        return {surfaceId:id,shape:f.shape,pose:{...f.pose,originMm}};
      }
      z+=f.gapMm??0;
    }
    throw new Error('Unknown thickness surface '+id);
  };
  return {...q,front:face(q.frontId),back:face(q.backId)};
}
// Resolve both saved snapshots and live trials with exactly the same physical
// stop. An entrance-pupil estimate must never be substituted for its radius.
export function resolveRealRay({config,rows},conditions,getRefractiveIndex) {
  const diameter=conditions.op==='entrancePupilDiameter';
  const {fieldNumber=1,surfaceIndex,stopXY,wavelengthNm,gradient}=conditions;
  if (diameter) {
    if (!infinity(rows[0]?.thickness)) throw Error('ENPD_REAL requires an object at infinity / 無限遠の物体が必要です。');
  } else {
    if (!Number.isInteger(surfaceIndex)||surfaceIndex<1||surfaceIndex>=rows.length)
      throw Error('Select a real-ray surface from S1 through the image');
    if (!Number.isInteger(fieldNumber)||fieldNumber<1) throw Error('Choose an enabled field');
    if (!Array.isArray(stopXY)||stopXY.length!==2||!stopXY.every(Number.isFinite)||
        Math.hypot(...stopXY)>1+2*Number.EPSILON) throw Error('Invalid normalized stop coordinates');
  }
  const stops=stopIndices(rows).filter(i=>i>0 && i<rows.length-1);
  if (stops.length!==1) throw Error('Specify exactly one physical stop / 絞り面を1面指定してください。');
  const stop=rows[stops[0]],stopSurfaceId=surfaceKey(stop,stops[0]);
  const ap=aperture(stop,stopSurfaceId);
  if (!ap) throw Error('Specify a finite physical stop radius / 絞り面の開口半径を指定してください。');
  return resolveSequentialRequest({config,rows},{
    version:1,wavelengthNm,gradient,
    ...(diameter ? {op:'entrancePupilDiameter',field:{kind:'parallel',direction:[0,0,1]}}
      : {op:'rayCoordinate',fieldNumber,surfaceIndex,stopXY}),
    stopSurfaceId,stopCenterMm:ap.centerMm,pupilRadiusMm:ap.outerRadiusMm,
    pupilRule:{...defaultRule,domain:'stop'},
  },getRefractiveIndex);
}

// Resolve a snapshot. All ray aiming, sag, moments, derivatives and SQP are
// performed by the shared Rust entry point, including during UI previews.
export async function resolveSurfaceRequest(source,conditions) {
  const {config,raw,saved,rows}=source;
  if ((conditions.coLight!=null||conditions.baffleScan!=null) && conditions.op!=='lightTrace') throw Error('Use lightTrace for coLight conditions');
  if (physicalOperations.includes(conditions.op)) {
    if (raw) return {...raw,...conditions,version:1};
    if (conditions.op!=='physicalTrace' && conditions.op!=='lightTrace' && conditions.surfaceIndex==null && conditions.surfaceId==null)
      return {version:1,...conditions};
    const {getRefractiveIndex}=await import('../../raytracing/core/ray-paraxial.ts');
    return resolvePhysicalRequest(source,conditions,getRefractiveIndex);
  }
  if (conditions.op==='rayCoordinate'||conditions.op==='entrancePupilDiameter') {
    const allowed=['op','version','configurationId','wavelengthNm','gradient'];
    if (conditions.op==='rayCoordinate') allowed.push('fieldNumber','surfaceIndex','stopXY');
    if(raw || Object.keys(conditions).some(k=>!allowed.includes(k)))
      throw Error(conditions.op+' requires a sequential configuration and valid ray conditions');
    const {getRefractiveIndex}=await import('../../raytracing/core/ray-paraxial.ts');
    return resolveRealRay(source,conditions,getRefractiveIndex);
  }
  if (conditions.op==='zonePower') {
    const controls=['op','version','surfaceId','surfaceIndex','powerMode','powerReference','zoneId','innerMm','outerMm',
      'rings','profileSamples','pointTarget','launchZMm','fit','wavelengthNm','gradient','configurationId'];
    if(Object.keys(conditions).some(k=>!controls.includes(k)))throw Error('zonePower requires an axial, monochromatic input.');
    const {configurationId,...request}=conditions;
    if(request.surfaceId!=null && request.surfaceIndex!=null)throw Error('Specify a single power surface.');
    const q={version:1,...request};
    if(raw) {
      if(conditions.wavelengthNm!=null && conditions.wavelengthNm!==raw.wavelengthNm)throw Error('The fixed indices belong to another wavelength.');
      const plane=['image','defocus'].includes(q.powerMode);
      return {...q,surfaces:raw.surfaces,nIn:raw.nIn,wavelengthNm:raw.wavelengthNm,
        ...(plane && raw.detectorPose?{detectorPose:raw.detectorPose}:{}),
        ...(plane && raw.detectorZMm!=null?{detectorZMm:raw.detectorZMm}:{})};
    }
    const {getRefractiveIndex}=await import('../../raytracing/core/ray-paraxial.ts');
    return resolveSequentialRequest(source,q,getRefractiveIndex);
  }
  const q=expand(saved,conditions);
  if (['capabilities','reduceMetrics'].includes(q.op)) return q;
  if (q.op==='sagMap') {
    const section=q.sectionYMm===undefined?{}:{sectionYMm:q.sectionYMm};
    if (!raw) return {...sagFromRows(rows,q),...section};
    const {surfaceId,shape,aperture,radiusMm,gridSize}=pickLocal(raw,q);
    return {op:q.op,version:1,surfaceId,shape,aperture,radiusMm,gridSize,...section};
  }
  if (q.op==='samplePupil') {
    if(q.radiusMm==null) q.radiusMm=q.pupilRadiusMm;
    if (q.pupilRule.domain==='stop') {
      const selected=rows?.find((r,i)=>q.stopSurfaceId?surfaceKey(r,i)===q.stopSurfaceId:isStopRow(r));
      const stop=raw?.surfaces?.find(f=>f.surfaceId===q.stopSurfaceId);
      q.centerMm??=q.stopCenterMm??selected?.apertureCenterMm??stop?.aperture?.centerMm;
      q.radiusMm??=Number(stopRadius(selected)??stop?.aperture?.outerRadiusMm);
      if(!(q.radiusMm>0))throw new Error('INVALID_SAMPLING / Specify a stop radius');
    } else if (q.radiusMm==null && config?.systemData?.entrancePupilDiameterMm>0)
      q.radiusMm=Number(config.systemData.entrancePupilDiameterMm)/2;
    return q;
  }
  if (raw) {
    if (localOps.includes(q.op)) return pickLocal(raw,q);
    if (q.op==='thickness') return rawThickness(raw,q);
    if (conditions.fieldNumber!=null) throw new Error('Use field or fields for a standalone prescription');
    if (conditions.wavelengthNm!=null && conditions.wavelengthNm!==raw.wavelengthNm && !conditions.spectrum)
      throw new Error('Use spectrum with explicit wavelength-specific indices on a fixed-index model');
    return q;
  }
  if (q.op==='thickness') return {...q,front:absoluteFace(rows,q.frontId),back:absoluteFace(rows,q.backId)};
  if (localOps.includes(q.op) && q.op!=='intersect') return {...q,...target(rows,q)};
  const { getRefractiveIndex }=await import('../../raytracing/core/ray-paraxial.ts');
  return resolveSequentialRequest(source,q,getRefractiveIndex);
}

// Variable selection belongs to the design, not to the optical transfer
// function. All physical parameters, including live fitted values, pass through.
function traceEffects(e){
  if(!e?.fit)return e;
  const {fit,...effects}=e;
  return effects;
}
// In a synchronous merit evaluation the catalog and kernel are already
// loaded. Resolve the live candidate rows through exactly the same adapter.
export function resolveSequentialRequest({config,rows},q,getRefractiveIndex) {
  const wavelengthNm=q.wavelengthNm??q.spectrum?.[0]?.wavelengthNm??primaryWavelengthNm(config);
  if (!(wavelengthNm>0)) throw new Error('Specify a wavelength in nm');
  const indices=nm=>{
    const at=row=>number(getRefractiveIndex(row,nm/1000),'refractive index',row.id);
    const entries=[['nIn',at(rows[0])]];
    for(let i=1;i<rows.length-1;i++) {
      const r=rows[i];
      if (action(r,surfaceKey(r,i))==='refract') entries.push([surfaceKey(r,i),at(r)]);
    }
    return Object.fromEntries(entries);
  };
  const media=indices(wavelengthNm);
  const surfaces=rows.slice(1,-1).map((r,j)=>{
    const i=j+1,surfaceId=surfaceKey(r,i);
    const interaction=action(r,surfaceId);
    return {surfaceId,shape:projectSurfaceShape(r,i),pose:placement(r,surfaceId),
      interaction,...(interaction==='refract'?{nOut:media[surfaceId]}:{}),gapMm:gap(r,surfaceId),
      aperture:aperture(r,surfaceId),transmission:r.transmission,range:r.range,physical:traceEffects(r.physical)};
  });
  if (q.op==='zonePower') {
    const request={...q,nIn:media.nIn,wavelengthNm,surfaces};
    if (!['image','defocus'].includes(q.powerMode))return request;
    if (config?.systemData?.imageSpace==='afocal') throw Error('A finite image plane is required');
    return {...request,detectorPose:flatDetector(rows)};
  }
  if (q.op==='intersect') return pickLocal({surfaces,nIn:media.nIn},q);
  if (q.pupilRule.domain==='stop') {
    const i=rows.findIndex(isStopRow);
    if (q.stopSurfaceId==null && i>0) q.stopSurfaceId=surfaceKey(rows[i],i);
    const stop=rows.find((r,i)=>surfaceKey(r,i)===q.stopSurfaceId);
    if (q.pupilRadiusMm==null && stop) q.pupilRadiusMm=number(stopRadius(stop),'stop radius',q.stopSurfaceId);
  } else if (q.pupilRadiusMm==null && config.systemData?.entrancePupilDiameterMm>0)
    q.pupilRadiusMm=Number(config.systemData.entrancePupilDiameterMm)/2;
  if (!(q.pupilRadiusMm>0)) throw new Error('Specify a positive pupilRadiusMm for this measure');
  if (!q.fields) q.field??=launch(config,rows,q.fieldNumber??1);
  if (q.spectrum) q.spectrum=q.spectrum.map(line=>({...line,indices:line.indices??indices(line.wavelengthNm)}));
  if (!q.pupilPose && q.originZMm==null) {
    const axial=f=>f?.kind==='parallel'?f.direction?.slice(0,2).every(x=>x===0):
      f?.kind==='imageHeight'&&f.xyMm?.every(x=>x===0);
    if (q.pupilRule.domain!=='stop' && !(q.fields?q.fields.every(f=>axial(f.field)):axial(q.field)))
      throw new Error('Specify the entrance sampling plane originZMm or use stop aiming');
    q.originZMm=-Math.max(10,2*q.pupilRadiusMm);
  }
  const detectorPose=flatDetector(rows,q.detectorPose);
  if (q.detectorZMm!=null && !q.detectorPose) detectorPose.originMm[2]=q.detectorZMm;
  return {...q,nIn:media.nIn,wavelengthNm,surfaces,detectorPose};
}
// Adapter only. Indices are resolved against the live glass catalogue on
// every candidate. No optical calculation lives in the UI or CLI.
export function physicalFace(source,q) {
  const {rows}=source;
  const i=q.surfaceId!=null?rows.findIndex((r,i)=>surfaceKey(r,i)===q.surfaceId):q.surfaceIndex;
  if (!Number.isInteger(i)||i<=0||i>=rows.length-1) throw Error('Choose an intermediate optical surface');
  const row=rows[i];
  return {i,row,id:surfaceKey(row,i)};
}
export function physicalIndices(source,i,nm,lookup) {
  const {rows}=source;
  const at=r=>number(lookup(r,nm/1000),'refractive index',r.id);
  let nIn=at(rows[0]);
  for(let j=1;j<i;j++) if (action(rows[j],surfaceKey(rows[j],j))==='refract') nIn=at(rows[j]);
  const row=rows[i], interaction=action(row,surfaceKey(row,i));
  return {nIn,nOut:interaction==='refract'?at(row):nIn,interaction};
}
export function physicalSpectrum(config,options={}) {
  const source=config?.source??config?.sourceSets?.find(s=>s.id==='source-default')?.rows??config?.sourceSets?.[0]?.rows??[];
  if (options.spectralMode==='source') {
    const lines=source.filter(r=>r.enabled!==false).map(row=>({
      wavelengthNm:1000*number(row.wavelength,'wavelength',row.id),weight:number(row.weight??1,'weight',row.id)
    }));
    if (!lines.some(r=>r.weight>0)||lines.some(r=>r.weight<0)) throw Error('The source spectrum has no positive power or includes negative weights');
    return lines.filter(r=>r.weight>0);
  }
  const nm=options.spectralMode==='single'?options.wavelengthNm:primaryWavelengthNm(config);
  if (!(nm>0))throw Error('Specify a wavelength (nm)');
  return [{wavelengthNm:nm,weight:1}];
}
export function supportsWaveImage(e={}) {
  return !e.mode||e.mode==='pupil'||e.mode==='projection'||
    (e.angular==='parallel'&&['gaussian','disk','rectangle'].includes(e.profile));
}

export function resolvePhysicalRequest(source,conditions,lookup) {
  const {config,rows}=source;
  const {op}=conditions;
  if (op!=='physicalTrace' && op!=='lightTrace') {
    const {i,row}=physicalFace(source,conditions);
    const fx=row.physical??{};
    if(op==='physicalProfile') return {
      ...surfaceSagRequest(row,i),diffraction:fx.diffraction,...conditions,op,version:1
    };
    if (op==='diffractionOrders') {
      const wavelengthNm=conditions.wavelengthNm??primaryWavelengthNm(config);
      return {version:1,diffraction:fx.diffraction,...physicalIndices(source,i,wavelengthNm,lookup),
        ...conditions,wavelengthNm};
    }
    const film=conditions.film??fx.film??{layers:[]};
    const samples=conditions.samples??physicalSpectrum(config,{spectralMode:'source'}).map(({wavelengthNm})=>({wavelengthNm}));
    return {version:1,...conditions,film,samples:samples.map(line=>{
      const {nIn,nOut,interaction}=physicalIndices(source,i,line.wavelengthNm,lookup);
      if (interaction==='reflect' && !film.backing && line.nOut==null)
        throw Error('Define a substrate for the reflective coating');
      if(interaction==='reflect'&&film.backing&&line.nOut==null)return {nIn,...line};
      return {nIn,nOut,kOut:0,...line};
    })};
  }
  const settings=config.physicalOptics??{};
  if(settings.version!=null&&settings.version!==1)throw Error('Unsupported physical optics settings version');
  const emitter={...settings.emitter,...conditions.emitter};
  const sensor={...settings.sensor,...conditions.sensor};
  const pupil=!emitter.mode||emitter.mode==='pupil';
  const sampleStop=pupil&&rows.some(isStopRow);
  const rule={...defaultRule,domain:sampleStop?'stop':'entrance',...conditions.pupilRule};
  const spectrum=conditions.spectrum??(conditions.wavelengthNm!=null?[{wavelengthNm:conditions.wavelengthNm}]:
    physicalSpectrum(config,{...settings,...conditions}));
  const fieldNumber=conditions.fieldNumber??settings.fieldNumber??1;
  const waveMap=conditions.waveMap===undefined?
    (supportsWaveImage(emitter)&&settings.includeWave?settings.waveMap??{}:undefined):conditions.waveMap;
  const q={version:1,op,fieldNumber,spectrum,emitter,sensor,pupilRule:rule,
    probe:conditions.probe??settings.probe??[0,0],summaryOnly:conditions.summaryOnly??false};
  if(op==='lightTrace') {
    if(conditions.waveMap!=null)throw Error('Use physicalTrace for wave propagation');
    q.coLight=conditions.coLight??settings.coLight;
    if(conditions.baffleScan!=null)q.baffleScan=conditions.baffleScan;
    if(!q.coLight)throw Error('Specify coLight barrel and baffles in the model or conditions');
  } else if(waveMap!=null)q.waveMap=waveMap;
  if(conditions.validateOnly===true)q.validateOnly=true;
  if(!pupil)q.field={kind:'parallel',direction:[0,0,1]};
  for(const key of ['field','pupilPose','originZMm','detectorPose','detectorZMm','stopSurfaceId','stopCenterMm','pupilRadiusMm'])
    if(conditions[key]!=null)q[key]=conditions[key];
  if(rule.domain==='stop') {
    const stop=rows.find((row,i)=>q.stopSurfaceId?surfaceKey(row,i)===q.stopSurfaceId:isStopRow(row));
    if(!stop)throw Error('Physical stop not found');
    q.stopCenterMm??=stop.apertureCenterMm??[0,0];
  }else{
    const first=Number(rows[1]?.__cooptActualSemidia??rows[1]?.semidia);
    const entrance=Number(config.systemData?.entrancePupilDiameterMm)/2;
    q.pupilRadiusMm??=settings.launchRadiusMm??(pupil&&entrance>0?entrance:first);
    if(!(q.pupilRadiusMm>0&&Number.isFinite(q.pupilRadiusMm)))throw Error('Set the launch radius in mm');
    if(!q.pupilPose) q.originZMm??=pupil?(settings.entranceZMm??-Math.max(10,2*q.pupilRadiusMm)):
      -Math.max(10,2*q.pupilRadiusMm);
  }
  return resolveSequentialRequest(source,q,lookup);
}

function flatDetector(rows,override) {
  const last=rows.at(-1);
  if (newShape(rows[0])) fail(surfaceKey(rows[0],0),'UNSUPPORTED_SHAPE / Object surface');
  if (newShape(last)||curvature(last.radius,last.id)!==0||
      !['','spherical','standard','plane'].includes(String(last.surfType??'').trim().toLowerCase()))
    fail(surfaceKey(last,rows.length-1),'UNSUPPORTED_SHAPE / Only planar detectors are supported');
  return override??placement(last,surfaceKey(last,rows.length-1));
}
