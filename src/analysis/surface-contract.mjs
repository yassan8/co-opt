export const surfaceVersion = 1;
export const surfaceTag = 'Freeform v1';
export const defaultRule = Object.freeze({version:1,kind:'gaussDisk',rings:3,innerRatio:0,phaseRad:0,
  normalization:'mean',domain:'entrance',illumination:'uniform'});
export const surfaceOperations = ['capabilities','compileShape','evalXY','evalUV','sagMap','zonePower','rayCoordinate','intersect','localGeometry','manufacturing','thickness',
  'samplePupil','reduceMetrics','inspectSystem','traceWithJacobian','checkConvergence','applyParameters','optimize'];
export const isSurfaceModel = m => !!m && typeof m==='object' && (m.kind==='co-opt.surface' ||
  (m.version!=null && (Array.isArray(m.surfaces)||m.op && surfaceOperations.includes(m.op)) && !m.configurations));
export const newShape = row => !!row && (row.shape != null || row.surfType===surfaceTag);
export const surfaceKey = (row,i) => String(row.surfaceId ?? row.configurationSurfaceId ?? ('S'+(row.id??i)));
const fail=(id,msg)=>{throw new Error('Surface '+id+' / '+msg)};
export function requireLegacy(rows, op) {
  const i=Array.isArray(rows)?rows.findIndex(newShape):-1;
  if (i>=0) fail(surfaceKey(rows[i],i), 'UNSUPPORTED_SHAPE — '+op+' cannot evaluate versioned surfaces. Use surface v1.');
}

export function checkSurfaceRow(row,i) {
  if (!newShape(row)) return;
  const id=surfaceKey(row,i);
  if (row.shape?.version!==1 || !['graph','nurbsPatch'].includes(row.shape.kind)) fail(id,'UNSUPPORTED_SHAPE_VERSION');
  if (row.surfType && row.surfType!==surfaceTag) fail(id,'Conflicting surface type and shape');
  const conflict=Object.keys(row).find(k=>/^(coef\d+|conic|axis|radiusX|radiusY|qconOffset)$/i.test(k)
    && row[k]!=null && String(row[k]).trim() && Number(row[k])!==0);
  if(conflict || Object.keys(row.higherEven??{}).length || Object.keys(row.higherOdd??{}).length)
    fail(id,'Conflicting legacy and v1 coefficients'+(conflict?' / '+conflict:''));
}
export const isStopRow=r=>!!r&&(/^stop$/i.test(String(r['object type']??'').trim())||r.stop===true||r.__commandStop===true);
export const stopRadius=r=>r?.__commandStop?r.__commandStopSemidia??r.semidia:r?.semidia;
export function assertSurfaceReader(document) {
  const required=document?.readerRequirements?.surface;
  if (required!=null && required!==surfaceVersion) throw new Error('UNSUPPORTED_SHAPE_VERSION / Reader requires surface '+required);
}
export function surfaceMetadata(rows, settings) {
  if (!Array.isArray(rows)||(!rows.some(newShape) && !settings)) return {};
  return {surfaceV1:{version:surfaceVersion,surfaceIds:rows.map(surfaceKey),settings,
    shapes:rows.flatMap((row,i)=>newShape(row)?[{id:surfaceKey(row,i),version:row.shape?.version,kind:row.shape?.kind}]:[])}};
}

// The envelope prevents older readers from finding a conventional lens
// prescription and silently treating a freeform as a sphere.
export function openSurfaceProject(document) {
  assertSurfaceReader(document);
  if (document?.kind!=='co-opt.surface-project') return document;
  if (document.version!==1 || document.readerRequirements?.surface!==1 || !document.project?.configurations)
    throw new Error('UNSUPPORTED_SHAPE_VERSION / Invalid surface project envelope');
  assertSurfaceReader(document.project);
  checkSurfaces(document.project);
  return document.project;
}
export function requiresSurfaceReader(project) {
  const configs=project?.configurations?.configurations??[];
  return configs.some(config=>config.surfaceV1 || config.opticalSystem?.some(newShape) ||
    config.opticalSubsystems?.some(group=>group.surfaceV1 || group.rows?.some(newShape)));
}
export function saveSurfaceProject(project) {
  if (!requiresSurfaceReader(project)) return project;
  return {kind:'co-opt.surface-project',version:surfaceVersion,readerRequirements:{surface:surfaceVersion},project};
}
export function checkSurfaces(project) {
  for (const config of project?.configurations?.configurations??[]) {
    if (config.surfaceV1 && config.surfaceV1.version!==1) throw new Error('UNSUPPORTED_API_VERSION / surfaceV1');
    if(Array.isArray(config.opticalSystem)) config.opticalSystem.forEach(checkSurfaceRow);
    for (const group of config.opticalSubsystems??[]) {
      if (group.surfaceV1 && group.surfaceV1.version!==1) throw new Error('UNSUPPORTED_API_VERSION / surfaceV1');
      if (!Array.isArray(group.rows)) continue;
      group.rows.forEach(checkSurfaceRow);
    }
  }
}
