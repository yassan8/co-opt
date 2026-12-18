import { paraxialLimitKeys, focusGapIndex } from './spot-jacobian';
import { rustScore } from '../rust-wasm/ts/requirement-kernels';

type Limit = { req: any; scenarioId?: string; scenarioWeight?: number };
type Request = {
  variables: { id: string; key: string }[];
  config: string;
  project: (x: number[]) => Record<string, any[]> | null;
  limits: Limit[];
  measure: (req: any, rows: any[]) => Record<string, number> | null;
  distortion: (req:any, rows:any[]) => Promise<number>;
};

// Feasibility restoration can try dozens of small displacements per step.
// A fixed, direct set of cells needs only one private prescription and one
// call to the usual Rust paraxial kernel per wavelength at each trial point.
export function prepareTrialLimits(x: number[], {variables,config,project,limits,measure,distortion}: Request) {
  if (!limits.length || limits.some(({req,scenarioId,scenarioWeight}) =>
    !!scenarioId || !req.enabled || !['EFL','FNO_IMG','ENPD','DIST'].includes(req.operand)
    || Number(req.weight ?? 1) <= 0 || Number(scenarioWeight ?? 1) <= 0
    || [req.param2,req.param3,req.param4].some(p => String(p ?? '').trim())
    || String(req.param1 ?? '').toUpperCase() === 'ALL_WEIGHTED')) return null;
  const source = project(x)?.[config];
  if (!source) return null;
  const focus=focusGapIndex(source);
  if (source.some((row,i) =>
      !['spherical','standard','sphere'].includes(String(row.surfType || row.type || 'Spherical').toLowerCase())
      || Object.entries(row.lensCellControls ?? {}).some(([key,c]:[string,any]) => c?.mode && !['F','V'].includes(c.mode)
        && !(i===focus && key==='thickness')))) return null;
  // Only paraxial power, pupil and effective focal length are independent
  // of the final gap. When DIST is present project the *whole* prescription
  // at every probe so the chief ray lands on the solved image plane.
  const traceDistortion = limits.some(({req}) => req.operand==='DIST');
  const keys = paraxialLimitKeys(variables, x, source, config, project);
  if (!keys) return null;
  const rows = source.map(row=>({...row}));
  const cells = keys.map((key,i)=>({row:rows[Math.floor(key/3)], key:variables[i].key}));
  const inputs = limits.map(({req,scenarioWeight})=>({
    req:{...req,configId:config}, wl:String(req.param1 ?? ''),
    weight:Number(req.weight ?? 1)*Number(scenarioWeight ?? 1),
    target:Number(req.target ?? 0), tol:Math.max(0,Number(req.tol ?? 0)),
  }));
  return async (values: number[]) => {
    if (values.length !== x.length || !values.every(Number.isFinite)) return null;
    const data = traceDistortion ? project(values)?.[config] : rows;
    if (!data) return null;
    if (!traceDistortion) for (let i=0;i<cells.length;i++) cells[i].row[cells[i].key]=values[i];
    const edges = new Map<string,number>();
    const spectra = new Map<string,Record<string,number>>();
    const residuals:number[] = [];
    for (const {req,wl,weight,target,tol} of inputs) {
      let value:number;
      if (req.operand==='DIST') {
        value=edges.get(wl) ?? await distortion(req,data);
        if (!Number.isFinite(value) || Math.abs(value)>=1e9) return null;
        edges.set(wl,value);
      } else {
        const metrics = spectra.get(wl) ?? measure(req,data);
        if (!metrics) return null;
        spectra.set(wl,metrics);
        value=metrics[req.operand];
      }
      const result = rustScore(value,req.op,target,tol,weight);
      if (!result?.constraints.every(Number.isFinite)) return null;
      for (const signed of result.constraints) residuals.push(Math.sqrt(weight)*signed);
    }
    return residuals;
  };
}
