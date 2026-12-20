import { lensLimits } from '../data/lens-constraints';
import { prepareSeries, type TrialContext, type Dimensions } from './trial-series.ts';
import { paraxialLimitKeys, focusGapIndex } from './spot-jacobian';
import { dimensionOperations, limitCode, primaryMetricKeys, requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels';

type Limit = { req: any; scenarioId?: string; scenarioWeight?: number };
type Request = {
  variables: { id: string; key: string }[];
  config: string;
  project: (x: number[]) => Record<string, any[]> | null;
  limits: Limit[];
  measure: (req: any, rows: any[]) => Record<string, number> | null;
  distortion: (req:any, rows:any[]) => Promise<number>;
  dimensions?:(rows:any[])=>Dimensions|null;
  series?: TrialContext;
};

/** Local first-order diagnostic, not a lower bound on a redesigned train.
 * At fixed geometry and glass the paraxial entrance pupil scales with
 * stop radius. Suppress this advice for ambiguous stops and pupils. */
export function stopRadiusHint(rows:any[]|undefined, measured:number, target:number) {
  if (!rows || !/^inf(inity)?$/i.test(String(rows[0]?.thickness))
      || !(measured>0 && target>0) || !Number.isFinite(measured+target)
      || rows.some(r=>r.shape || !['','circle','circular'].includes(String(r.apertureShape??'').toLowerCase()))
      || rows.filter(r=>r['object type']==='Stop').length!==1) return;
  const surface=rows.findIndex(r=>r['object type']==='Stop');
  const stop=rows[surface], control=stop.lensCellControls?.semidia?.mode??'F';
  if (control!=='V' && control!=='F') return;
  const current=Number(stop.semidia);
  const radius=current*measured/target;
  if (!(radius>0) || !Number.isFinite(radius) || Math.abs(radius-current)<1e-8) return;
  const limits=lensLimits(stop,'semidia');
  if (control==='F') return {surface,target,radius,kind:'fixed',value:current};
  if (limits?.max!=null && radius>limits.max) return {surface,target,radius,kind:'max',value:limits.max};
  if (limits?.min!=null && radius<limits.min) return {surface,target,radius,kind:'min',value:limits.min};
}

// Feasibility restoration can try dozens of small displacements per step.
// A fixed, direct set of cells needs only one private prescription and one
// call to the usual Rust paraxial kernel per wavelength at each trial point.
export function prepareTrialLimits(x: number[], {variables,config,project,limits,measure,distortion,dimensions,series}: Request) {
  const dimension = (key:string) => Object.prototype.hasOwnProperty.call(dimensionOperations,key);
  const hasDimensions = limits.some(({req}) => dimension(req.operand));
  if (!limits.length || limits.some(({req,scenarioId,scenarioWeight}) =>
    !!scenarioId || !req.enabled || (!primaryMetricKeys.includes(req.operand) && req.operand!=='DIST'
      && !(dimensions && dimension(req.operand)))
    || !['=','<=','>='].includes(req.op)
    || (req.configId && String(req.configId)!==config)
    || Number(req.weight ?? 1) <= 0 || Number(scenarioWeight ?? 1) <= 0
    || (!dimension(req.operand) && !!String(req.param2??'').trim())
    || [req.param3,req.param4,req.param5].some(p => String(p ?? '').trim())
    || String(req.param1 ?? '').toUpperCase() === 'ALL_WEIGHTED')) return null;
  const source = project(x)?.[config];
  if (!source) return null;
  const focus=focusGapIndex(source);
  if (source.some((row,i) =>
      !['spherical','standard','sphere'].includes(String(row.surfType || row.type || 'Spherical').toLowerCase())
      || Object.entries(row.lensCellControls ?? {}).some(([key,c]:[string,any]) => c?.mode && !['F','V'].includes(c.mode)
        && !(i===focus && key==='thickness') && !(key==='semidia' && c.mode==='A')))) return null;
  // Only paraxial power, pupil and effective focal length are independent
  // of the final gap. When DIST is present project the *whole* prescription
  // at every probe so the chief ray lands on the solved image plane.
  const useProjection = limits.some(({req}) => !['EFL','FNO_IMG','ENPD'].includes(req.operand));
  // Reprojected probes do not write lens cells and require no inverse mapping.
  const keys = useProjection ? [] : paraxialLimitKeys(variables, x, source, config, project);
  if (!keys) return null;
  const rows = source.map(row=>({...row}));
  const cells = keys.map((key,i)=>({row:rows[Math.floor(key/3)], key:variables[i].key}));
  const inputs = limits.map(({req,scenarioWeight})=>({
    geometry:dimension(req.operand),
    req:{...req,configId:config}, wl:String(req.param1 ?? ''),
    weight:Number(req.weight ?? 1)*Number(scenarioWeight ?? 1),
    target:Number(req.target ?? 0), tol:Math.max(0,Number(req.tol ?? 0)),
  }));
  const failed=(reason:string)=>{series?.count('trialMiss'+reason);return null;};
  const direct = async (values: number[], includeResiduals=false, glassSeed=false) => {
    if (values.length !== x.length || !values.every(Number.isFinite)) return null;
    const data = useProjection ? project(values)?.[config] : rows;
    if (!data) return failed('Projection');
    if (!useProjection) for (let i=0;i<cells.length;i++) cells[i].row[cells[i].key]=values[i];
    const edges = new Map<string,number>();
    const spectra = new Map<string,Record<string,number>>();
    const packed:Dimensions|null|undefined = hasDimensions ? dimensions?.(data) : {data:new Float64Array(),select:()=>null};
    if (!packed) return failed('Dimensions');
    const items=new Float64Array(inputs.length*10);
    for (const [i,{req,wl,weight,target,tol,geometry}] of inputs.entries()) {
      let value:number;
      const selection=geometry ? packed.select(req) : null;
      if (geometry) {
        if(!selection) return null;
        value=Number(selection.maximum);
      } else if (req.operand==='DIST') {
        value=edges.get(wl) ?? await distortion(req,data);
        // An untraceable chief ray invalidates this correction. An empty
        // residual vector stops the projection. Null requests the full
        // evaluator for unsupported or singular prescriptions.
        if (Number.isNaN(value)) return [];
        if (!Number.isFinite(value) || Math.abs(value)>=1e9) return failed('Field');
        edges.set(wl,value);
      } else {
        const metrics = spectra.get(wl) ?? measure(req,data);
        if (!metrics) {
          // A clipped aperture step can land on the open lower bound
          // (the smallest positive float). If even its inverse overflows
          // the pupil has collapsed. Backtrack this trial; no fallback
          // ray fan can recover a finite F-number at that pupil.
          const stop=data.find(row=>row['object type']==='Stop');
          const diameter=2*Number(stop?.semidia);
          if (diameter>0 && !Number.isFinite(1/diameter) && inputs.some(q=>q.req.operand==='FNO_IMG')) {
            series?.count('kktCollapsedPupils');
            return [];
          }
          return failed('Power');
        }
        spectra.set(wl,metrics);
        value=metrics[req.operand];
      }
      items.set([selection?.op ?? -1,value,limitCode(req.op),target,tol,weight,1,
        selection?.start??0,selection?.end??0,selection?.height??0],10*i);
    }
    const kernel=requirementWasm();
    const result=kernel?.requirement_probes?.(packed.data,items);
    // A power-preserving radius can put an element rim outside the real
    // sag domain. Only a glass seed may backtrack its radius here. The
    // ordinary stop solve still needs the full evaluator for recovery.
    // Check the geometry only on failure, with the same Rust kernel and
    // height as the probe. Missing kernels or mappings remain unsupported.
    if (glassSeed && result?.length===0 && packed.elements?.length && kernel?.requirement_geometry) {
      for (let i=0; i<items.length; i+=10) {
        if (items[i]!==dimensionOperations.ALL_EDGE_ELEMENT) continue;
        const rim=kernel.requirement_geometry(packed.data,items[i],items[i+7],items[i+8],!!items[i+1],items[i+9]);
        if (Number.isNaN(rim)) {
          series?.count('glassInvalidEdgeSeeds');
          return [];
        }
      }
    }
    if (!result || result.length<=inputs.length) return failed('Constraint');
    usedRequirementKernel('probes');
    return Array.from(includeResiduals ? result : result.subarray(inputs.length));
  };
  const mapping=series && useProjection ? paraxialLimitKeys(variables,x,source,config,project)
    : series?.includePowerOnly ? keys : null;
  const dims=mapping && dimensions?.(source);
  let batch=series && mapping && dims && prepareSeries(series,source,dims,mapping,focus,inputs,limitCode);
  if (series && !mapping) series.count('trialMissVariableMap');
  else if (series && !dims) series.count('trialMissShapes');
  let checked=false;
  const evaluate=async (values:number[],all=false,glassSeed=false)=>{
    if (!batch) return direct(values,all,glassSeed);
    if (!checked) {
      // Gate the batch with both residuals and signed limits from the
      // ordinary path. The caller checks the latter against a full trace.
      const observed=await direct(values,true,glassSeed);
      if (observed?.length===0) return [];
      const proposed=batch([values],true)?.[0];
      if(!proposed || !observed || observed.length!==proposed.length ||
          observed.some((v,i)=>!Number.isFinite(v) || Math.abs(v-proposed[i])>1e-10+1e-12*Math.abs(v))) {
        batch=null;
        series?.count('rustTrialMismatches');
      }
      checked=true;
      return all || !observed ? observed : observed.slice(inputs.length);
    }
    const fast=batch([values],all)?.[0];
    return fast ?? direct(values,all,glassSeed);
  };
  evaluate.batch=(points:number[][],all=false,edges=false)=>checked && batch ? batch(points,all,edges) : null;
  evaluate.restore=(...args:Parameters<import('./trial-series').Restoration>)=>
    checked && batch ? batch.restore(...args) : undefined;
  evaluate.stopSeed=(point:number[],scales:number[],margin?:number)=>
    checked && batch ? batch.stopSeed(point,scales,margin) : undefined;
  return evaluate;
}
