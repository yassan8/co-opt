import { asphereFamily, lensFields, lensValue, surfaceIdentity, type LensField } from '../data/configuration-lens-values';
import { cellControl } from '../data/lens-cell-controls';
import type { RowSubsystem } from '../data/optical-subsystems';
import { optimizeSystemOneIterationWasm } from '../rust-wasm/ts/optimization/optimizer-wasm-bridge';

import type { Configuration } from '../data/table-configuration';
import { glassCandidates } from './glass-candidates';

export function subsystemGlasses(config:Configuration,group:RowSubsystem) {
  return group.rows.flatMap((row,index)=>{
    if(cellControl(row,'material')?.mode!=='V') return [];
    const value=String(lensValue(row,'material')).trim();
    return [{index,value,group,candidates:glassCandidates(config,value,row)}];
  });
}

export function subsystemVariables(group:RowSubsystem) {
  return group.rows.flatMap((row,index)=>lensFields.filter(field=>field!=='material' && cellControl(row,field)?.mode==='V').map(field=>({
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
  onGlassAccepted?:(changes:{groupId:string;index:number;value:string}[])=>void;
}
export async function minimizeLensResiduals(initial:number[],evaluate:(x:number[],materials:string[])=>Promise<number[]>|number[],delta:number,signal?:AbortSignal,options:LensFitOptions={},glasses:ReturnType<typeof subsystemGlasses>=[]) {
  let selected=glasses.map(v=>v.candidates[0]);
  const sample=async(x:number[],materials=selected)=>{
    signal?.throwIfAborted();
    const residual=await evaluate(x,materials);
    const score=squared(residual);
    if(!Number.isFinite(score)) throw Error('設計要件の評価値が有限ではありません。');
    return {x,residual,score,materials};
  };
  let current=await sample(initial);
  const before=current.score;
  const maxIterations=Number.isFinite(options.maxIterations)?Math.max(1,Math.floor(options.maxIterations!)):40;
  options.onIteration?.(0,before);
  // Compare catalog choices one surface at a time, keeping names outside the numeric Jacobian.
  for(const [i,{candidates}] of glasses.entries()){
    for(const name of candidates.slice(1)){
      if(current.score<=1e-16) break;
      const trialMaterials=selected.slice();
      trialMaterials[i]=name;
      try {
        const trial=await sample(initial,trialMaterials);
        if(trial.score<current.score) {
          current=trial;
          selected=trialMaterials;
        }
      } catch {signal?.throwIfAborted();} // Some candidates cannot trace the requested fields.
      await new Promise<void>(done=>setTimeout(done,0));
    }
    // Report only the winner for this surface. The last evaluated candidate
    // may have lost, so take the names from the retained solution.
    if(options.onGlassAccepted && selected[i]!==candidates[0]) {
      signal?.throwIfAborted();
      options.onGlassAccepted(glasses.flatMap((v,j)=>selected[j]===v.value ? [] :
        [{groupId:v.group.id,index:v.index,value:selected[j]}]));
      await new Promise<void>(done=>setTimeout(done,0));
    }
  }
  if(glasses.length) options.onIteration?.(initial.length ? 0 : 1,current.score);
  for(let iteration=0;initial.length && iteration<maxIterations && current.score>1e-16;iteration++){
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
