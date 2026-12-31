// Strict adapter for saved, centered, monochromatic prescriptions. This path
// must reject unsupported inputs before the offline workspace is imported.
// Both hosts pass JSON values, including snapshots from another window.
function same(a,b) {
  if (Object.is(a,b)) return true;
  if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && same(a[k],b[k]));
}
import { resolveRealRay } from './surface-model.mjs';

function check(ok, description) {
  if (!ok) throw Error('Direct SLSQP: unsupported or inconsistent ' + description);
}
const indexOf = r => r.material === 'AIR' ? 1 : Number(r.material);
const finite = Number.isFinite;
const keys = new Set(['id','object type','surfType','material','radius','thickness','apertureShape',
  'configurationSurfaceId','conic','semidia','comment','lensCellControls','lensConstraints']);

function variables(rows) {
  const vars = [];
  for (const [i,r] of rows.entries()) {
    const end = !i || i === rows.length-1;
    check(r.id === i && Object.keys(r).every(k => keys.has(k)) &&
      (i === 0 ? r['object type'] === 'Object' && r.thickness === 'INF' :
        finite(r.thickness) && r.thickness >= 0 && (end ? r['object type'] === 'Image' && !r.thickness :
          ['', 'Stop'].includes(r['object type']))) &&
      r.surfType === 'Spherical' && !r.conic && r.apertureShape === 'Circular' &&
      finite(r.semidia) && r.semidia > 0 && (r.radius === 'INF' || (finite(r.radius) && r.radius !== 0)) &&
      (end || r['object type'] === 'Stop' ? r.material === 'AIR' && r.radius === 'INF' :
        finite(indexOf(r)) && indexOf(r) >= 1), 'surface ' + i);
    for (const [key, cell] of Object.entries(r.lensCellControls ?? {})) {
      const {min,max} = r.lensConstraints?.[key] ?? {};
      check(!end && ['semidia','radius','thickness'].includes(key) && cell.mode === 'V' &&
        Object.keys(cell).every(k => ['mode','scale'].includes(k)) &&
        [cell.scale,r[key],min,max].every(finite) && cell.scale > 0 &&
        min <= r[key] && r[key] <= max && min < max &&
        (key === 'radius' ? min * max > 0 : key === 'thickness' ? min >= 0 : min > 0),
        'variable S' + i + ' ' + key);
      vars.push({i,key,min,max,scale:cell.scale});
    }
  }
  check(vars.length && vars.length <= 256,'number of variables');
  return vars;
}

function requirements(model, rows, grid, id) {
  const { object, systemRequirements: table } = model;
  const rays = [], fields = new Set();
  const ray = q => rays.push(resolveRealRay({config:model, rows},q,indexOf))-1;
  let objectives = 0;
  const rules = table.map((row,i) => {
    const {operand:kind, param1:a, param2:b, param3:c, param4:d, param5:e,
      weight, target, tol, op, sqpRole} = row;
    const objective = sqpRole === 'objective';
    const scope = kind === 'REAY' ? [String(d),'1'] : ['DEFAULT','PRIMARY'];
    const label = 'requirement ' + (i+1) + ' (' + kind + ')';
    check((row.fieldScope ?? scope[0]) === scope[0] && (row.wavelengthScope ?? scope[1]) === scope[1] &&
      row.enabled === true && row.id === i+1 && String(row.configId) === String(id) &&
      [weight,target,tol].every(finite) && tol >= 0 && weight > 0 &&
      (objective ? op === '=' : sqpRole === 'constraint' && ['<=','>='].includes(op)), label);
    if (objective) objectives++;
    const rule = {kind, weight, target, tol, op};
    switch (kind) {
      case 'REAY':
        check(+e === 1 && [a,b,c,d].every(v=>v != null && v !== '' && finite(+v)), label);
        rule.ray = ray({surfaceIndex:+a, stopXY:[+b,+c], fieldNumber:+d});
        break;
      case 'ENPD_REAL':
        check(+a === 1 && !b && !c && !d && !e, label);
        rule.ray = ray({op:'entrancePupilDiameter'});
        break;
      case 'REQMATH':
        check([a,c].every(v => Number.isInteger(+v) && +v >= 1 && +v <= i) &&
          ['*','/','+','-'].includes(b) && !d && !e, label);
        Object.assign(rule,{left:+a-1,right:+c-1,operator:b});
        break;
      case 'EFL': check(!a && !b && (!c || c === 'Y') && !d && !e, label); break;
      case 'HFOV': case 'TSL': check(!a && !b && !c && !d && !e, label); break;
      case 'THIC': case 'ALL_EDGE_ELEMENT': case 'ALL_EDGE_AIR':
        check(a === 'MIN' && !b && !c && !d && !e, label); break;
      case 'DIST_AT': check(+a === 1 && !b && +c === 1 && !d && !e, label); break;
      case 'OPD_RMS_WAVES':
        check(+a === 1 && Number.isInteger(+b) && object[+b-1] && +c === grid && !d && !e, label);
        fields.add(+b-1);
        rule.field = +b-1;
        break;
      default: check(false,label);
    }
    return rule;
  });
  check(objectives && fields.size <= 64 && rays.length <= 64, 'objective or batch size');
  return {rules,rays,fields:[...fields]};
}

export async function directOptimize(model, identity, input, call) {
  const {method,configurationId,grid,maxIterations,timeoutMs=120000} = input;
  check(method === 'slsqp' && input.inequalityConstraints && maxIterations && grid >= 32 &&
    !input.autoDiff && !input.rankGlass && Object.keys(input).every(k =>
      ['method','configurationId','grid','maxIterations','timeoutMs','inequalityConstraints',
       'autoDiff','rankGlass','includeModel','detail'].includes(k)), 'optimization settings');
  const all = model.configurations?.configurations, cfg = all?.[0];
  check(all?.length === 1 && String(configurationId) === String(cfg.id) &&
    cfg.opticalSubsystems?.length === 1 && !cfg.opticalSurfaces?.length && !cfg.designConnections?.length &&
    !cfg.lensSectionInputs?.length && !cfg.portRoutes?.length && !cfg.routeSets?.length &&
    !cfg.meritFunction?.length && !model.meritFunction?.length && !cfg.metadata?.locked &&
    (!model.configurations.systemRequirements || same(model.configurations.systemRequirements,model.systemRequirements)) &&
    same(cfg.systemRequirements,model.systemRequirements) && cfg.systemRequirements?.length <= 4096 &&
    cfg.systemData?.opdReferenceMode === 'real-exit-pupil' && !cfg.systemData.referenceFocalLength &&
    !cfg.systemData.imageSpace, 'configuration or reference mode');
  const {source,object} = model;
  check(source?.length === 1 && source[0].enabled !== false && finite(source[0].wavelength) &&
    source[0].wavelength > 0 && cfg.sourceSets?.length && cfg.sourceSets.every(set=>same(set.rows,source)) &&
    cfg.fieldSets?.length && cfg.fieldSets.every(set=>same(set.rows,object)) && same(cfg.object,object) &&
    object?.length > 0 && object.every(f => f.enabled && f.position === 'Angle' && f.xHeightAngle === 0 &&
      finite(f.yHeightAngle) && f.yHeightAngle === f.angle && f.angle >= 0 && f.angle < 90), 'fields or source');
  const {rows,positionMm,rotationDeg} = cfg.opticalSubsystems[0];
  check([positionMm,rotationDeg].every(v=>!v || same(v,[0,0,0])) &&
    Object.keys(model.configurations.optimizationRules ?? {}).every(k=>k === 'runSettings') &&
    (!model.systemData?.opdReferenceMode || model.systemData.opdReferenceMode === 'real-exit-pupil') &&
    rows.every(r=>r.configurationSurfaceId) && new Set(rows.map(r=>r.configurationSurfaceId)).size === rows.length,
    'placement, references or surface identifiers');
  check(rows.length >= 4 && rows.length <= 4096 && rows.filter(r=>r['object type']==='Stop').length === 1,'stop');
  const vars = variables(rows);
  const spec = requirements(model,rows,grid,cfg.id);
  const {point,readings,score,objective,stats,pupilDiameter,receipt} = await call({
    op:'slsqp.direct',vars,...spec,grid,limit:maxIterations,timeoutMs,source,object,
    rows:rows.map(r => ({...r,__cooptResolvedRindex:indexOf(r)})),
  });
  check(point?.length === vars.length && readings?.length === spec.rules.length &&
    point.every(finite) && readings.every(v=>finite(v.current)), 'native response');
  const result = {method,iterations:stats.iteration,variables:vars.length,aborted:false,
    requirements:readings.length,score,best:score,objective,slsqp:stats,converged:stats.mode===0,
    compute:{device:receipt.metalRays?'CPU+GPU':'CPU',engines:receipt.metalRays?['Rust','Metal']:['Rust'],
      nativeSolves:receipt.steps,nativeBatches:receipt.batches,rayonWorkers:receipt.workers,
      gpuDifferentiatedRays:receipt.metalRays??0,derivatives:receipt}};
  const output = {apiVersion:1,model:identity,conditions:input,session:{runtime:'native-rust',browser:null},
    result:{responses:[{result}]}};
  if (input.includeModel) {
    for (const [j,{i,key}] of vars.entries()) rows[i][key] = point[j];
    cfg.systemData.entrancePupilDiameterMm = pupilDiameter;
    delete cfg.systemData.paraxialWorkingFNumber;
    model.systemData = {...cfg.systemData};
    for (const table of [cfg.systemRequirements,model.systemRequirements])
      table.forEach((r,i) => {
        delete r._lensEvaluationRevision;
        Object.assign(r,readings[i],{score:null});
      });
    if (model.configurations.systemRequirements)
      model.configurations.systemRequirements = structuredClone(model.systemRequirements);
    output.optimizedModel = model;
  }
  return output;
}
