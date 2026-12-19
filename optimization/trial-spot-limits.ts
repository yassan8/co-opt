import { prepareTrialLimits } from './trial-limits';
import { differenceRows, isRmsSpot, partitionJacobianRows, spotJacobian } from './spot-jacobian';
import type { OptimizerSpotPool } from './optimizer-spot-pool';
import { limitCode, requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels';

type Request = Parameters<typeof prepareTrialLimits>[1];
type SpotContext = {
  editor: any;
  pool: () => OptimizerSpotPool | null;
  autoDiff: boolean;
  checkpoint: () => Promise<void>;
  count: (key: string, n?: number) => void;
};
export type TrialLimits = NonNullable<ReturnType<typeof prepareTrialLimits>> & {
  linearize?: (x:number[], steps:number[], signed:number[]) => Promise<number[][] | null>;
};

// Only for a single directly projected configuration with fixed apertures.
// A scalar correction may need many columns. Never re-trace all the pupils
// in each column merely to differentiate focal length or an edge thickness.
export function prepareSpotLimits(x:number[], request:Request, ctx:SpotContext):TrialLimits | null {
  const {limits, variables, project, config} = request;
  const spots = limits.filter(({req})=>isRmsSpot(req));
  const other = limits.filter(({req})=>!isRmsSpot(req));
  if (!spots.length || spots.some(({req,scenarioId,scenarioWeight})=>scenarioId || !req.enabled
      || (req.configId && String(req.configId)!==config)
      || !(Number(req.weight??1)>0 && Number(scenarioWeight??1)>0))) return null;
  const scalar = prepareTrialLimits(x,{...request,limits:other});
  if (other.length && !scalar) return null;
  const operands = spots.map(({req})=>({...req,configId:config}));
  const groups = [spots.map(item=>({item}))];
  const mask = partitionJacobianRows(limits,()=>true);
  const rows = project(x)?.[config];
  if (!rows || operands.some(req=>!ctx.editor.usesSurfaceSpot?.(rows,req))) return null;
  const packed = Float64Array.from(spots.flatMap(({req,scenarioWeight})=>[
    -1,0,limitCode(req.op),Number(req.target??0),Number(req.tol??0),
    Number(req.weight??1)*Number(scenarioWeight??1),1,0,0,0,
  ]));
  // The nominal vector serves only the immediately following derivative.
  // It must match the actual point and every signed residual, not a rounded key.
  let nominal: {point:number[]; values:number[]} | undefined;
  const evaluate = async (point:number[], all=false) => {
    nominal=undefined;
    if (point.length!==x.length || !point.every(Number.isFinite)) return null;
    const base = scalar ? await scalar(point,true) : [];
    if (!base || (scalar && !base.length)) return base;
    const candidateRows=project(point)?.[config];
    if (!candidateRows) return null;
    const measured = await ctx.editor.calculateSpotSizeBatchViaNativeAsync(operands,
      {candidateRows,spotPool:ctx.pool()});
    if (measured?.length!==spots.length ||
        !measured.every((v:number)=>Number.isFinite(v) && v>=0 && v<1e8)) return null;
    measured.forEach((v:number,i:number)=>{packed[10*i+1]=v;});
    const result=requirementWasm()?.requirement_probes?.(new Float64Array(),packed);
    if (!result || result.length+base.length!==mask.length || !result.every(Number.isFinite)) return null;
    usedRequirementKernel('probes');
    ctx.count('kktSpotLimitTrials');
    let s=0, f=0;
    const values=mask.map(spot=>spot ? result[s++] : base[f++]);
    if (s!==result.length || f!==base.length) return null;
    if (ctx.autoDiff) nominal={point:point.slice(),values};
    return all ? values : values.slice(limits.length);
  };
  const linearize = async (point:number[], steps:number[], signed:number[]) => {
    const reference=nominal;
    nominal=undefined;
    if (!reference || reference.point.length!==point.length || !point.every((v,i)=>v===reference.point[i])
        || signed.length!==mask.length-limits.length
        || !signed.every((v,i)=>v===reference.values[i+limits.length])) return null;
    const ad=await spotJacobian({vars:variables,x:point,config,project,items:spots,groups,
      pool:ctx.pool(),editor:ctx.editor,checkpoint:ctx.checkpoint,limit:()=>true,steps:()=>steps,
      r0:reference.values.filter((_,i)=>mask[i])});
    if (!ad.jacobian) return null;
    const fd=scalar ? await differenceRows(point,steps,reference.values.filter((_,i)=>!mask[i]),
      async p=>(await scalar(p,true))??[], async points=>scalar.batch(points,true)) : [];
    if (!fd || ad.jacobian.length+fd.length!==mask.length) return null;
    let s=0, f=0;
    const rows=mask.map(spot=>spot ? ad.jacobian![s++] : fd[f++]);
    ctx.count('kktSpotLimitLinearizations');
    return rows.slice(limits.length);
  };
  return Object.assign(evaluate,{batch:()=>null,restore:()=>undefined,stopSeed:()=>undefined,linearize});
}
