import { asphereFamily, lensFields, lensValue, surfaceIdentity, type LensField } from '../data/configuration-lens-values';
import { cellControl } from '../data/lens-cell-controls';
import type { RowSubsystem } from '../data/optical-subsystems';
import { optimizeSystemOneIterationWasm } from '../rust-wasm/ts/optimization/optimizer-wasm-bridge';

export function subsystemVariables(group:RowSubsystem) {
  return group.rows.flatMap((row,index)=>lensFields.filter(field=>cellControl(row,field)?.mode==='V').map(field=>({
    index,field,value:Number(lensValue(row,field)),surface:surfaceIdentity(row),
  })));
}
export function variableScale(row:RowSubsystem['rows'][number],field:LensField,value:number) {
  if(!field.startsWith('coef')) return Math.max(1,Math.abs(value));
  const power=2*Number(field.slice(4))+(asphereFamily(row)==='odd'?1:2);
  return Math.max(Math.abs(value),Math.pow(Math.max(1,Number(row.semidia)||1),-power),1e-20);
}
const squared=(r:number[])=>r.reduce((sum,value)=>sum+value*value,0);
export interface LensFitOptions {
  maxIterations?:number;
  onIteration?:(completed:number,score:number)=>void;
}
export async function minimizeLensResiduals(initial:number[],evaluate:(x:number[])=>Promise<number[]>|number[],delta:number,signal?:AbortSignal,options:LensFitOptions={}) {
  const sample=async(x:number[])=>{
    signal?.throwIfAborted();
    const residual=await evaluate(x);
    const score=squared(residual);
    if(!Number.isFinite(score)) throw Error('設計要件の評価値が有限ではありません。');
    return {x,residual,score};
  };
  let current=await sample(initial);
  const before=current.score;
  const maxIterations=Number.isFinite(options.maxIterations)?Math.max(1,Math.floor(options.maxIterations!)):40;
  options.onIteration?.(0,before);
  for(let iteration=0;iteration<maxIterations && current.score>1e-16;iteration++){
    const {x,residual,score}=current;
    const steps=x.map(v=>Math.max(1,Math.abs(v))*delta),trials:number[][]=[];
    let best=current;
    for(const [j,h] of steps.entries()){
      const perturb=(amount:number)=>x.map((v,k)=>j===k?v+amount:v);
      let trial;
      try {trial=await sample(perturb(h));}
      catch (error) {
        signal?.throwIfAborted();
        try {trial=await sample(perturb(-h));steps[j]=-h;}
        catch {signal?.throwIfAborted();throw error;}
      }
      trials.push(trial.residual);
      if(trial.score<best.score) best=trial;
      if(best.score<=1e-16) break;
    }
    if(best.score>1e-16){
      const step=optimizeSystemOneIterationWasm({x,steps,residual0:residual,residualsPerturbed:trials,damping:1e-6,trustRegionRadius:2});
      if(!step?.ok) throw Error('最適化ステップを計算できません: '+(step?.status??'WASM'));
      for(let fraction=1;fraction>=1/128;fraction/=2){
        const next=x.map((v,j)=>v+fraction*(step.xNext[j]-v));
        if(next.every((v,i)=>v===x[i])) break;
        try {
          const trial=await sample(next);
          if(trial.score<best.score) best=trial;
          if(trial.score<score) break;
        } catch {signal?.throwIfAborted();}
      }
    }
    options.onIteration?.(iteration+1,best.score);
    if(best===current) break;
    current=best;
    await new Promise<void>(done=>setTimeout(done,0));
  }
  signal?.throwIfAborted();
  return {before,...current};
}
