import {surfaceConditions,surfaceMemberConditions} from './operation-schema.mjs';
import {ANALYSIS_API_VERSION,sha256Text,canonical,prescriptionIdentity} from './saved-design-wavefront.ts';
import {surfaceSource,resolveSurfaceRequest,mergePupilRule} from './surface-model.mjs';
import {isSurfaceModel,surfaceOperations,physicalOperations} from './surface-contract.mjs';
import {invokeSurface,serialize} from './surface-kernel.mjs';
export {invokeSurface};

const setOps=['inspectSystem','traceWithJacobian','optimize','applyParameters','checkConvergence'];
const calculationKeys=['gradient','optimization','updates'];
function savedMembers(raw) {
  const keys=['version','op','configurationSet','sharedParameters',...calculationKeys];
  if(!setOps.includes(raw.op) || Object.keys(raw).some(k=>!keys.includes(k)))
    throw new Error('Invalid standalone configurationSet header');
  const members=raw.configurationSet;
  if(!Array.isArray(members)||members.length<2||members.length>64)
    throw new Error('Expected 2..64 saved configurations');
  const labels=new Set();
  for(const item of members) {
    const {id,configurationId,design}=item??{};
    if(!id || typeof id!=='string' || labels.has(id) || configurationId==null ||
        Object.keys(item).some(k=>!['id','configurationId','design'].includes(k)) ||
        (!Number.isSafeInteger(configurationId) && !(typeof configurationId==='string' && configurationId.trim())) ||
        design?.version!==1 || design.op!=='traceWithJacobian' || !Array.isArray(design.surfaces) ||
        ['configurationSet','sharedParameters',...calculationKeys].some(k=>Object.hasOwn(design,k)))
      throw new Error('Invalid saved surface configuration / '+id);
    labels.add(id);
  }
  return members;
}
async function describe({configurationId,raw,configurationKey}) {
  const prescriptionSha256=await sha256Text(canonical(raw));
  return {configurationId,...(configurationKey?{configurationKey}:{}),prescriptionSha256,
    surfaceCount:raw.surfaces?.length??(raw.shape?1:0),fieldCount:raw.fields?.length??(raw.surfaces?1:0),
    wavelengthsNm:raw.spectrum?.map(s=>s.wavelengthNm)??(raw.wavelengthNm?[raw.wavelengthNm]:[]),
    entrancePupilDiameterMm:raw.pupilRule?.domain!=='stop' && raw.pupilRadiusMm?2*raw.pupilRadiusMm:null,
    savedReferenceSphereRadiusMm:raw.wavefront?.reference?.kind==='sphere'?raw.wavefront.reference.radiusMm??null:null,
    surfaceV1:{version:raw.version,surfaceIds:raw.surfaces?.map(s=>s.surfaceId)??[raw.surfaceId].filter(Boolean),
      pupilRule:raw.pupilRule,operations:surfaceOperations}};
}
export async function inspectSurfaceDesign(model,identity) {
  const source=surfaceSource(model);
  const sources=Object.hasOwn(source.raw,'configurationSet')?savedMembers(source.raw).map(m=>({
    configurationId:m.configurationId,configurationKey:m.id,raw:m.design
  })):[source];
  return {apiVersion:ANALYSIS_API_VERSION,...identity,configurations:await Promise.all(sources.map(describe))};
}
function checkReference(q) {
  if(q.samplingTarget && !['spot','opd-rms','throughput','surface'].includes(q.samplingTarget))
    throw Object.assign(new Error('UNSUPPORTED_SAMPLING / '+q.samplingTarget),{code:'UNSUPPORTED_SAMPLING'});
  if(q.samplingTarget==='opd-rms' && !q.wavefront && !q.spectrum?.every(line=>line.wavefront))
    throw new Error('REFERENCE_UNAVAILABLE / Specify the wavefront reference and removal terms');
}
function hashSource(source) {
  return source.raw?sha256Text(canonical(source.raw)):prescriptionIdentity(source.config).then(p=>p.prescriptionSha256);
}
async function single(model,requested) {
  const source=surfaceSource(model,requested.configurationId);
  const request=await resolveSurfaceRequest(source,requested);
  checkReference(request);
  return {request,configurationId:source.configurationId,prescriptionSha256:await hashSource(source)};
}

// Resolve only saved configurations. Neither JSON conditions nor a subrequest
// may replace the model being analysed. Each saved field and glass table is
// resolved separately. Rust is responsible for all parameter links.
async function joint(model,requested,raw,signal) {
  const {configurationSet,configurationId,sharedParameters,op}=requested;
  const common={...requested};
  for(const key of ['version','configurationId','configurationSet','sharedParameters','op',...calculationKeys])delete common[key];
  if(!setOps.includes(op) || configurationId!=null || (raw && configurationSet))
    throw new Error('Choose one configuration or a configurationSet for a joint system operation');
  const members=raw?savedMembers(raw):configurationSet;
  const request={version:1,op,configurationSet:[],sharedParameters:sharedParameters??raw?.sharedParameters??[]};
  for(const key of calculationKeys) {
    const value=requested[key]??raw?.[key];
    if(value!==undefined)request[key]=value;
  }
  const configurations=[];
  for(const member of members) {
    signal?.throwIfAborted();
    const {id,configurationId:memberId}=member;
    const source=raw?{raw:member.design,saved:member.design,configurationId:memberId}:surfaceSource(model,memberId);
    const local=raw?{}:surfaceMemberConditions.parse(member.conditions??{});
    if(local.samplingTarget && common.samplingTarget && local.samplingTarget!==common.samplingTarget)
      throw new Error('Conflicting sampling targets / '+id);
    const conditions={...common,...local,op:'traceWithJacobian'};
    if(local.pupilRule) conditions.pupilRule=mergePupilRule(common.pupilRule,local.pupilRule);
    const design=await resolveSurfaceRequest(source,conditions);
    for(const k of calculationKeys)delete design[k];
    checkReference(design);
    request.configurationSet.push({id,configurationId:source.configurationId,design});
    configurations.push({id,configurationId:source.configurationId,prescriptionSha256:await hashSource(source)});
  }
  return {request,configurationId:'set',configurations,prescriptionSha256:await sha256Text(canonical(configurations))};
}
export async function runSavedSurface(model,conditions,identity={},signal,execute=invokeSurface) {
  const requested=surfaceConditions.parse(conditions);
  const raw=isSurfaceModel(model)?surfaceSource(model).raw:null;
  const savedSet=raw && Object.hasOwn(raw,'configurationSet');
  if(requested.configurationSet && raw) throw new Error('Use saved project configurations for configurationSet');
  if(requested.sharedParameters && !savedSet && !requested.configurationSet)throw new Error('Shared parameters require configurationSet');
  const {request,...source}=savedSet || requested.configurationSet?
    await joint(model,requested,raw,signal):await single(model,requested);
  const resolved=JSON.parse(serialize(request));
  const [requestSha256,documentSha256]=await Promise.all([
    sha256Text(canonical(resolved)),
    identity.documentSha256??sha256Text(canonical(model))]);
  const {result,backend}=await execute(resolved,signal);
  const physical=physicalOperations.includes(requested.op);
  const accelerated=result?.waveMap?.engines?.some(e=>e.maxAuditError!=null);
  const gpuMap=result?.angleMap?.engine?.maxAuditError!=null;
  const precision=accelerated?'FP64 + audited FP32 field sum':gpuMap?'FP64 + audited FP32 film map':'FP64';
  const units=physical?{length:'mm',angle:'deg',wavelength:'nm',thickness:'nm',relief:'µm',
    power:'mW',irradiance:'W/m²',spot:'µm',frequency:'lp/mm',phase:'deg'}:
    {length:'mm',angle:'rad',wavelength:'nm',spot:'µm',opd:'waves',...(requested.op==='zonePower'?{power:'D'}:{})};
  return {apiVersion:ANALYSIS_API_VERSION,model:{...identity,documentSha256,...source,
      id:'sha256:'+source.prescriptionSha256+'/configuration:'+source.configurationId},
    conditions:{version:1,op:requested.op,requested,resolved,requestSha256,backend,precision,units},result};
}
