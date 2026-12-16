import { connectedComponent, connectedEvaluation, type ConnectedOperand, type ScanEvaluator } from '../analysis/connected-requirements';
import { computeRequirementViolation } from '../analysis/tolerance-study';
import { resolvePickups, setEffectiveGlass, setEffectiveNumber } from '../data/lens-cell-controls';
import type { Configuration } from '../data/table-configuration';
import { minimizeLensResiduals, subsystemGlasses, subsystemVariables, variableScale, type LensFitOptions } from './lens-variables';

type Requirement=ConnectedOperand & {op?:string;target:string|number;weight?:number|string;tol?:string|number};
export async function fitConnectedSystem(config:Configuration,groupId:string,rows:Requirement[],scan:ScanEvaluator,
  onEvaluation?:(count:number)=>void, signal?:AbortSignal, options?:LensFitOptions){
  const candidate=connectedComponent(config,groupId);
  candidate.opticalSubsystems=structuredClone(candidate.opticalSubsystems!);
  if(!rows.length) throw Error('評価・制約に接続系の目標を追加してください。');
  for(const row of rows){
    const component=connectedComponent(config,String(row.param1??'').trim());
    if(!component.opticalSubsystems!.some(g=>g.id===groupId)) throw Error('評価・制約が選択した接続系の外を参照しています。');
  }
  const variables=candidate.opticalSubsystems.flatMap(group=>group.source==='rows'?subsystemVariables(group).map(v=>({
    ...v,group,scale:variableScale(group.rows[v.index],v.field,v.value),
  })):[]);
  const glasses=candidate.opticalSubsystems.flatMap(group=>group.source==='rows'?subsystemGlasses(candidate,group):[]);
  if(!variables.length && !glasses.length) throw Error('接続内の LDE で可変にするセルを V に設定してください。');
  const observations=new Map<string,number[]>();
  let count=0;
  const initial=variables.map(v=>v.value/v.scale);
  const residual=async (x:number[],materials:string[])=>{
    const key=JSON.stringify([x,materials]);
    let values=observations.get(key);
    if(!values){
      count++;
      onEvaluation?.(count);
      variables.forEach((v,i)=>setEffectiveNumber(v.group.rows[v.index],v.field,x[i]*v.scale));
      glasses.forEach((v,i)=>setEffectiveGlass(v.group.rows[v.index],materials[i]));
      resolvePickups(candidate);
      const evaluate=connectedEvaluation(candidate,scan,groupId);
      values=[];
      for(const row of rows) values.push(await evaluate(row));
      observations.set(key,values);
    }
    return rows.map((row,i)=>Math.sign(values[i]-Number(row.target))*Math.sqrt(Number(row.weight??1))*
      computeRequirementViolation(row.op,values[i],row.target,row.tol));
  };
  const fit=await minimizeLensResiduals(initial,residual,1e-4,signal,options,glasses);
  return {before:fit.before,score:fit.score,initialValues:observations.get(JSON.stringify([initial,glasses.map(v=>v.value)]))!,
    values:observations.get(JSON.stringify([fit.x,fit.materials]))!,evaluations:count,systems:candidate.opticalSubsystems.map(g=>g.name),
    glassChanges:glasses.map((v,i)=>({groupId:v.group.id,index:v.index,value:fit.materials[i],original:v.value})),
    changes:variables.map((v,i)=>({groupId:v.group.id,index:v.index,field:v.field,value:fit.x[i]*v.scale}))};
}
