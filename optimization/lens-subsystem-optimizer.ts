import { isConnectedOperand } from '../data/connected-operand-definitions';
import { resolvePickups, setEffectiveGlass, setEffectiveNumber } from '../data/lens-cell-controls';
import type { RowSubsystem } from '../data/optical-subsystems';
import { loadSystemConfigurations, type Configuration, type SystemConfiguration } from '../data/table-configuration';
import { commitSubsystemChange, lensProjectRevision } from '../src/app/configuration-lens-session';
import { computeRequirementViolation } from '../analysis/tolerance-study';
import { uiText } from '../src/shared/ui-language';
import { preloadOptimizerWasmBridge } from '../rust-wasm/ts/optimization/optimizer-wasm-bridge';
import { minimizeLensResiduals, subsystemGlasses, subsystemVariables, variableScale, type LensFitOptions } from './lens-variables';
import { connectedInputSignature } from '../analysis/connected-requirements';
import { fitConnectedSystem } from './connected-lens-fit';
import { scanInWorker } from '../src/app/connected-scan-evaluator';

export {subsystemVariables} from './lens-variables';
const supported=new Set(['FL','EFL','BFL','IMD','TSL','PP1','PP2','SPOT_SIZE_RECT','SPOT_SIZE_ANNULAR','SPOT_SIZE_CURRENT']);
let running=false;
function requirements(project:SystemConfiguration,config:Configuration,connected=false) {
  const rows=project.systemRequirements.filter(r=>r.enabled!==false && r.rowType!=='memo' && !r.analysisMonitor && r.operand &&
    Number(r.weight??1)>0 && (!String(r.configId??'').trim() || [String(config.id),config.name].includes(String(r.configId))));
  if(!rows.length) throw Error('選択した構成の設計要件に目標値を設定してください。');
  for(const r of rows) {
    if(connected ? !isConnectedOperand(r.operand) : !supported.has(r.operand))
      throw Error((connected?'接続系の評価に未対応の設計要件: ':'この光学系の単独評価に未対応の設計要件: ')+r.operand);
    if(r.target==null || String(r.target).trim()==='' || !Number.isFinite(Number(r.target))) throw Error('設計要件の目標値を確認してください。');
    if(!Number.isFinite(Number(r.weight??1)) || !Number.isFinite(Number(r.tol??0)) || Number(r.tol??0)<0) throw Error('設計要件の重みと許容差を確認してください。');
  }
  return rows;
}
function opticalInputs(project:SystemConfiguration,config:Configuration,group:RowSubsystem) {
  return JSON.stringify([project.activeConfigId,group,config.source,config.object,config.sourceSets,config.fieldSets,config.systemData,
    requirements(project,config).map(({current,status,score,_violation,_contribution,_lensEvaluationRevision,...spec})=>spec)]);
}
export async function optimizeLensSubsystem(groupId:string,progress?:(message:string)=>void,signal?:AbortSignal,options?:LensFitOptions) {
  if(running) throw Error('光学系の最適化を実行中です。');
  running=true;
  try {
    const project=loadSystemConfigurations();
    const config=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
    const group=config?.opticalSubsystems?.find(g=>g.id===groupId);
    if(!config || group?.source!=='rows' || config.metadata?.locked) throw Error('編集可能なLDE光学系を選択してください。');
    const variables=subsystemVariables(group);
    const glasses=subsystemGlasses(config,group);
    if(!variables.length && !glasses.length) throw Error('対象の光学系に V がありません。');
    const liveRows=window.systemRequirementsEditor?.getData?.();
    if(Array.isArray(liveRows)) project.systemRequirements=structuredClone(liveRows);
    const reqs=requirements(project,config);
    const signature=opticalInputs(project,config,group), revision=lensProjectRevision();
    const editor=window.meritFunctionEditor;
    if(!editor || !await preloadOptimizerWasmBridge()) throw Error('評価関数または最適化エンジンを初期化できません。');
    // Every evaluation has its own prescription and metric cache, including finite-difference trials.
    const candidate={...config,opticalSubsystems:[structuredClone(group)]};
    const work=candidate.opticalSubsystems[0];
    const scope=Object.create(editor);
    scope.getOpticalSystemDataByConfigId=()=>work.rows;
    scope.calculateSpotSizeUm=(op,rows,options)=>editor.calculateSpotSizeUm.call(scope,op,rows,{...options,forceOpticalSystemData:true,useUiTables:false});
    const tables=editor.getConfigTablesByConfigId(config.id,{preferConfigTables:true});
    scope.getConfigTablesByConfigId=()=>tables;
    const terms=reqs.map(row=>{
      const operand={...row,configId:config.id};
      return {row,operands:window.systemRequirementsEditor?._buildScopedOperandObjects?.(row,operand)??[operand]};
    });
    const scales=variables.map(v=>variableScale(group.rows[v.index],v.field,v.value));
    const initial=variables.map((v,i)=>v.value/scales[i]);
    let evaluations=0;
    let lastYield=0;
    async function residual(vector:number[],materials:string[]) {
      progress?.(uiText("Evaluation")+" "+(++evaluations));
      variables.forEach((v,i)=>setEffectiveNumber(work.rows[v.index],v.field,vector[i]*scales[i]));
      glasses.forEach((v,i)=>setEffectiveGlass(work.rows[v.index],materials[i]));
      resolvePickups(candidate);
      scope._runtimeCache=new Map();
      const values:number[]=[];
      for(const {row,operands} of terms){
        let worst=0;
        if(!operands.length) throw Error('設計要件の評価条件が空です。');
        for(const op of operands) {
          if(performance.now()-lastYield>=32){
            await new Promise<void>(resolve=>setTimeout(resolve,0));
            lastYield=performance.now();
          }
          signal?.throwIfAborted();
          const current=scope.calculateOperandValue(op);
          if(!Number.isFinite(current) || row.operand.startsWith('SPOT_SIZE_') && (current>=1e9 || window.__cooptLastSpotSizeDebug?.ok===false))
            throw Error('設計要件を評価できません: '+row.operand);
          const error=Math.sign(current-Number(row.target))*computeRequirementViolation(row.op,current,row.target,row.tol);
          if(Math.abs(error)>Math.abs(worst)) worst=error;
        }
        values.push(worst*Math.sqrt(Number(row.weight??1)));
      }
      return values;
    }
    const {before,score,x,materials}=await minimizeLensResiduals(initial,residual,1e-5,signal,options,glasses);
    signal?.throwIfAborted();
    commitSubsystemChange(live=>{
      const active=live.configurations.find(c=>String(c.id)===String(live.activeConfigId));
      const next=active?.opticalSubsystems?.find(g=>g.id===groupId);
      if(!active || next?.source!=='rows' || active.metadata?.locked || revision!==lensProjectRevision() || opticalInputs(live,active,next)!==signature)
        throw Error('最適化中に設計条件が変更されました。再実行してください。');
      if(score>=before) return;
      glasses.forEach((v,i)=>{
        if(v.value!==materials[i]) setEffectiveGlass(next.rows[v.index],materials[i]);
      });
      variables.forEach((v,i)=>{
        const value=x[i]*scales[i];
        if(v.value!==value) setEffectiveNumber(next.rows[v.index],v.field,value);
      });
    },'Optimize lens subsystem');
    return group.name+' · V '+(variables.length+glasses.length)+' · '+uiText('Weighted squared error')+' · '+before.toPrecision(5)+' → '+score.toPrecision(5)+(before===score && score>1e-16?'（改善なし）':'');
  } finally {running=false;}
}

export async function optimizeConnectedLenses(groupId:string,progress?:(message:string)=>void,signal?:AbortSignal,options?:LensFitOptions) {
  if(running) throw Error('光学系の最適化を実行中です。');
  running=true;
  try {
    const project=loadSystemConfigurations(),revision=lensProjectRevision();
    const config=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
    if(!config || config.metadata?.locked) throw Error('編集可能な構成を選択してください。');
    const liveRows=window.systemRequirementsEditor?.getData?.();
    if(Array.isArray(liveRows)) project.systemRequirements=structuredClone(liveRows);
    const rows=requirements(project,config,true);
    const signature=(c:Configuration,spec:typeof rows)=>JSON.stringify([connectedInputSignature(c),c.opticalSubsystems,
      spec.map(r=>[r.id,r.operand,r.configId,r.param1,r.param2,r.op,r.target,r.tol,r.weight])]);
    const original=signature(config,rows);
    if(!await preloadOptimizerWasmBridge()) throw Error('最適化エンジンを初期化できません。');
    let count=0;
    const output=(detail='')=>progress?.('接続系を評価中 '+count+detail);
    const result=await fitConnectedSystem(config,groupId,rows,scanInWorker((done,total)=>output(' · '+done+'/'+total+' 波長'),signal),
      i=>{count=i;output();},signal,options);
    signal?.throwIfAborted();
    commitSubsystemChange(live=>{
      const active=live.configurations.find(c=>String(c.id)===String(live.activeConfigId));
      if(!active || String(active.id)!==String(config.id) || active.metadata?.locked || revision!==lensProjectRevision()
        || signature(active,requirements(live,active,true))!==original) throw Error('最適化中に設計条件が変更されました。再実行してください。');
      if(result.score>=result.before) return;
      for(const change of result.glassChanges) {
        const group=active.opticalSubsystems!.find(g=>g.id===change.groupId)!;
        if(group.source==='rows' && change.value!==change.original) setEffectiveGlass(group.rows[change.index],change.value);
      }
      for(const change of result.changes) {
        const group=active.opticalSubsystems!.find(g=>g.id===change.groupId)!;
        if(group.source==='rows') setEffectiveNumber(group.rows[change.index],change.field,change.value);
      }
    },'Optimize connected optical systems');
    return result.systems.join(' / ')+' · V '+(result.changes.length+result.glassChanges.length)+' · '+uiText('Weighted squared error')+' · '+
      result.before.toPrecision(5)+' → '+result.score.toPrecision(5)+(result.score===result.before && result.score>1e-16?'（改善なし）':'');
  } finally {running=false;}
}
