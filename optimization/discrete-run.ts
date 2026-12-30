import type { SystemConfiguration } from '../data/table-configuration';
import { primaryTraceRows } from '../data/optical-subsystems';
import { groupDomain, materialize, outsideVariableBounds, pinnedProblem, refreshGroupOptics } from './discrete-domain';
import { alternativeCount, exhaustiveAlternatives, groupSearchSettings, pointAt, probeRows,
  screenAlternatives, seededProbes, restartCost, type Assessment, type Point, type Probe, type Proposal } from './discrete-search';
import { requirementRole } from './sqp-spot-objective';
import { requirementTableScore } from './requirement-score';
import { withMeritContext } from './merit-context';

type Model=SystemConfiguration;
type Options=Record<string,any>;
type Measurement=Assessment & {rows:any[]; unmet:string[]};
type Trial={
  pass:number; point:Point; phase:'initial'|'probe'|'exchange'|'fit'|'round'|'final';
  round?:number; winningRound?:number; minima?:number; start?:unknown; penalty?:number;
  score?:number; feasible?:boolean; unmet?:string[]; values?:number[]; error?:string;
  estimate?:number; iterations?:number; termination?:string; accepted?:boolean;
};
type Winner={point:Point;model:Model;measured:Measurement};
type Solver=(options:Options)=>Promise<any>;
const active=(model:Model)=>model.configurations.find(c=>String(c.id)===String(model.activeConfigId))!;

// The existing solver runs in the optimizer frame. Its normal persistence
// entry point updates only this frame's private copy during a group trial.
let trial=false;
function install(model:Model) {
  window.__cooptSystemConfig=model;
  window.__cooptPreferRuntimeSystemConfig=true;
  window.__cooptDisablePersistedTableFallback=true;
  for (const k of ['__cooptPrescriptionOverride','__cooptAssemblyOverride','__cooptOpticalSystemRowsOverride',
    '__cooptScenarioOverride']) delete window[k];
}
export function storeGroupTrial(model:Model) {
  if (!trial) return false;
  install(structuredClone(model));
  return true;
}
const trialKeys=['__cooptSystemConfig','__cooptPreferRuntimeSystemConfig','__cooptDisablePersistedTableFallback',
  '__cooptPrescriptionOverride','__cooptAssemblyOverride','__cooptOpticalSystemRowsOverride','__cooptScenarioOverride',
  '__cooptOpticalSystemByConfigId','__cooptDeferDerivedUiUntil','__cooptLastRequirementsEval','__cooptSpotSizeDebugByReqRowId'];
export async function withTrialModel<T>(model:Model,fn:()=>Promise<T>):Promise<T> {
  // A completed global round is measured inside its private solver frame.
  // Restore its pinned context before continuing with the next start.
  const parent=trial;
  const saved=trialKeys.map(k=>({k,present:Object.prototype.hasOwnProperty.call(window,k),value:window[k]}));
  try {
    trial=true;
    install(structuredClone(model));
    return await fn();
  } finally {
    trial=parent;
    for (const {k,present,value} of saved) {
      if (present) window[k]=value; else delete window[k];
    }
  }
}

function enabled(row:any) {
  return row && row.rowType!=='memo' && (row.enabled??true) && String(row.operand??'').trim() && Number(row.weight??1)>0;
}

// Deliberately discard cached measurements, including table results left by
// the fast inner solver. Score the saved fields, wavelengths, pupils and math.
async function measure(model:Model,original:any[]):Promise<Measurement> {
  refreshGroupOptics(model);
  const fresh=original.map(r=>({...r,current:null,status:'Pending',score:null,_violation:null,_contribution:null}));
  // Acquire the shared merit context before pinning the trial, as in verifyFit.
  // Display refreshes may cancel their own reads but must never cancel this one.
  const evaluated:any[]=await withMeritContext(()=>withTrialModel(model,()=>
    window.__cooptEvaluateCommittedRequirements(fresh,false,true)));
  const rows=evaluated.filter(enabled);
  if (!rows.length || rows.length!==original.filter(enabled).length) throw Error('Incomplete evaluation');
  const {score}=requirementTableScore(evaluated);
  const unmet:string[]=[];
  let violation=0;
  const readings=rows.map(r=>{
    const value=Number(r.current);
    if (r.current==null || r.current==='' || !Number.isFinite(value) || !Number.isFinite(r._violation) ||
        !Number.isFinite(r._contribution) || !['OK','NG'].includes(r.status))
      throw Error('評価失敗 / Evaluation failed '+r.id+' '+r.operand);
    const hard=requirementRole(r)==='constraint';
    if (hard && r._violation>0) {
      unmet.push(String(r.id)+' '+r.operand);
      violation+=r._violation;
    }
    return {value,hard,op:r.op,weight:Number(r.weight??1),target:Number(r.target??0),tol:Number(r.tol??0)};
  });
  if (model.configurations.some(outsideVariableBounds)) {unmet.push('V');violation+=1;}
  if (!Number.isFinite(score)) throw Error('Invalid requirement score');
  return {rows:evaluated,readings,score,unmet,violation,feasible:unmet.length===0};
}

function progressData(winner:Winner) {
  const {model,measured}=winner;
  return {requirementScore:measured.score,feasible:measured.feasible,
    requirementSnapshots:measured.rows.filter(enabled).map(r=>({id:r.id,configId:r.configId,operand:r.operand,
      current:r.current,ok:true,amount:r._violation,contribution:r._contribution})),
    acceptedSystemConfig:model,rows:primaryTraceRows(active(model))??active(model).opticalSystem};
}

function message(e:unknown) {return (e instanceof Error?e.message:String(e)).slice(0,420);}

let searching=false;
export function groupSearchInProgress() {return searching;}
export async function runDiscreteSearch(initial:Model,options:Options,solve:Solver) {
  if (searching) throw Error('Group search already running');
  searching=true;
  try {return await search(initial,options,solve);}
  finally {searching=false;}
}

async function search(initial:Model,options:Options,solve:Solver) {
  const started=performance.now();
  const method=String(options.method??'kkt-sqp').toLowerCase();
  const mode=method==='global-search'?'multistart':['global-sqp','global-al','global-lm'].includes(method)?'escape':null;
  if (!mode && !['kkt-sqp','kkt','slsqp'].includes(method))
    throw Error('離散変数グループには KKT-SQP / SLSQP / AL + Gauss-Newton またはその探索手法を指定してください。');
  const searchSeed=Number(options.searchSeed??0)>>>0;
  const width=Number(options.escapeFunctionWidth)>0?Number(options.escapeFunctionWidth):0.75;
  const height=Number(options.escapeFunctionHeight)>0?Number(options.escapeFunctionHeight):4;
  if (typeof window.__cooptEvaluateCommittedRequirements!=='function')
    throw Error('評価・制約の計算を初期化できません。 / Requirements evaluator unavailable');
  const original=structuredClone(options.systemRequirementsRows??initial.systemRequirements);
  if (!Array.isArray(original) || !original.some(enabled)) throw Error('評価・制約を指定してください。 / No requirements');
  const settings=groupSearchSettings(active(initial).discreteSearch);
  const iterations=settings.iterations??options.maxIterations??10;
  const axes=groupDomain(initial);
  const sizes=axes.map(a=>a.candidates.length);
  const count=alternativeCount(sizes,settings.maxChanges);
  const enumerating=settings.strategy==='exhaustive';
  if (enumerating && count>settings.maxCandidates)
    throw Error('全列挙に必要な候補数 / Exhaustive search requires maxCandidates ≥ '+count);
  const variables=pinnedProblem(initial,axes).variables;
  if (iterations && method==='slsqp' && variables.some(v=>v.key==='material'))
    throw Error('SLSQP では表外のガラス変数を固定するか、候補表に含めてください。 / Ungrouped glass V');
  let best:Winner|undefined;
  let first:Measurement|undefined;
  const centers:Point[]=[];
  let pivot:Winner|undefined, pivotCost=Infinity, escapeScale=1;
  const trials:Trial[]=[];
  let fits=0,localIterations=0,passes=0,comparisons=0;
  let lastYield=started,timeout=false;
  const stop=()=>{
    if (performance.now()-started>=300000) timeout=true;
    return timeout || !!options.shouldStop?.();
  };
  const limit=settings.passes*(1+Math.min(count,settings.maxCandidates));
  const tick=async ()=>{
    if (performance.now()-lastYield>=30) {
      await new Promise(resolve=>setTimeout(resolve,0));
      lastYield=performance.now();
    }
    return !stop();
  };
  const trialStatus=(point:Point)=>axes.map((a,i)=>a.id+' · '+a.candidates[point[i]]).join(' / ');
  const progress=async (t:Trial,chosen?:Winner)=>{
    await options.onProgress?.({phase:chosen?'accept':'reject',method:'group',iter:comparisons,accepted:!!chosen,
      groupProgress:{limit,point:trialStatus(t.point),pass:t.pass,phase:t.phase,comparisons,score:t.score},
      ...(chosen?progressData(chosen):{})});
  };
  const record=async (model:Model,t:Trial)=>{
    let m:Measurement;
    try {m=await measure(model,original);}
    catch(e) {t.error=message(e);trials.push(t);return;}
    Object.assign(t,{score:m.score,feasible:m.feasible,unmet:m.unmet,values:m.readings.map(r=>r.value)});
    trials.push(t);
    if (mode && m.feasible && passes<settings.passes) {
      const cost=restartCost(mode,m.score,t.point,centers,width,escapeScale,searchSeed);
      if (cost<pivotCost || (cost===pivotCost && pivot && m.score<pivot.measured.score)) {
        pivotCost=cost;
        pivot={point:t.point,model,measured:m};
      }
    }
    if (m.feasible && (!best || m.score<best.measured.score)) {
      t.accepted=true;
      best={model,point:t.point,measured:m};
      await progress(t,best);
    }
    return m;
  };
  const fit=async (input:Model,point:Point)=>{
    if (!iterations || !variables.length || !await tick()) return;
    const {inner,restore}=pinnedProblem(input,axes);
    const cfg=active(inner);
    const t:Trial={pass:passes,point,phase:'fit'};
    fits++;
    let result:any;
    let drift:unknown;
    const inspectRound=async (roundResult:any,round:Partial<Trial>)=>{
      if (stop()) throw Error('stopped');
      if (!roundResult.systemConfigSnapshot) throw Error('Missing group round snapshot');
      let candidate:Model;
      try {candidate=restore(roundResult.systemConfigSnapshot);}
      catch(e) {drift=e;throw e;}
      const trial:Trial={...round,pass:passes,point,phase:'round'};
      const checked=await record(candidate,trial);
      if (!checked) throw Error(trial.error);
      return checked;
    };
    try {
      result=await withTrialModel(inner,()=>solve({...options,
        __groupFit:true,__groupRound:mode?inspectRound:undefined,escapeSnapshotResetOnRun:false,
        ...(mode==='multistart'?{searchSeed}:{}),
        method,maxIterations:iterations,kktRequirementsAsConstraints:true,
        opticalSystemRows:primaryTraceRows(cfg)??cfg.opticalSystem,
        sourceRows:cfg.source,objectRows:cfg.object,systemRequirementsRows:structuredClone(original),
        activeConfigId:inner.activeConfigId,systemConfigSnapshot:inner,
        kktCoupledQconMultiStart:false,shouldStop:stop,
        onProgress:undefined,
      }));
    } catch (e) {
      if (drift) throw drift;
      t.error=message(e);trials.push(t);return;
    }
    if (mode) {
      t.winningRound=result?.winningRound;
      t.minima=result?.escapeMinimaCount;
    }
    t.iterations=result?.iterations??0;
    t.termination=result?.termination;
    localIterations+=t.iterations;
    if (!result?.ok || !result.systemConfigSnapshot || result.aborted || stop()) {
      t.error=message(result?.reason??(stop()?'stopped':'No candidate returned'));
      trials.push(t);return;
    }
    // A changed group cell is an integrity failure, never a failed line search.
    const candidate=restore(result.systemConfigSnapshot);
    await record(candidate,t);
  };

  let point=axes.map(a=>a.start);
  let seed=initial;
  for(let pass=0;pass<settings.passes && await tick();pass++) {
    passes=pass+1;
    const start=point;
    centers.push(start);
    pivot=undefined;
    pivotCost=Infinity;
    const base=materialize(seed,axes,start);
    const t:Trial={pass:passes,point:start,phase:'initial'};
    comparisons++;
    const reference=await record(base,t);
    if (!pass) first=reference;
    escapeScale=Math.max(1,height*Math.abs(reference?.score??best?.measured.score??1));
    if (!t.accepted) await progress(t);
    await fit(base,start);
    if (stop()) break;
    const batches:Probe[][]=[];
    if (!enumerating) {
      for (const [axis,size] of sizes.entries()) {
        const batch:Probe[]=[];
        const sample=mode==='multistart'?seededProbes(size,start[axis],settings.probes,searchSeed,axis,pass):
          probeRows(size,start[axis],settings.probes,pass);
        for (const row of sample) {
          if (!await tick()) break;
          const x=start.slice(); x[axis]=row;
          const test:Trial={pass:passes,phase:'probe',point:x};
          const probe:Probe={axis,row};
          batch.push(probe);
          let model:Model;
          try {model=materialize(seed,axes,x);}
          catch(e){test.error=message(e);trials.push(test);continue;}
          probe.result=await record(model,test);
          if (!test.accepted) await progress(test);
        }
        batches.push(batch);
        if (stop()) break;
      }
    }
    if (stop()) break;
    const proposals:Proposal[]=enumerating?exhaustiveAlternatives(sizes,start,settings):
      screenAlternatives(reference,batches,settings);
    for(const proposal of proposals) {
      if (!await tick()) break;
      const x=pointAt(start,proposal);
      comparisons++;
      const test:Trial={pass:passes,phase:'exchange',point:x,estimate:proposal.estimate};
      let input:Model;
      try {input=materialize(seed,axes,x);}
      catch(e){test.error=message(e);trials.push(test);continue;}
      // A probe with exactly one exchange has already measured this point
      // using the same continuous starting vector and saved pupil.
      const probed=!enumerating && proposal.changes.length===1;
      if (!probed) await record(input,test);
      if (!test.accepted) await progress(test);
      await fit(input,x);
    }
    // A restart may depart from a local minimum. It must never replace
    // the incumbent unless the original feasible merit actually improves.
    const next:Winner|undefined=mode?pivot:best;
    if (!next || next.point.every((v,i)=>v===start[i])) {
      if (!enumerating && sizes.some(size=>size>settings.probes+1)) continue;
      break;
    }
    point=next.point;
    seed=next.model;
  }

  const aborted=stop();
  if (!best && !first && !aborted)
    throw Error(trials.find(t=>t.error)?.error??'No measurable group candidate');
  // Never replace the original by an infeasible candidate. Do not run a
  // fresh trace after a stop. Only a previously remeasured winner may survive.
  const output=structuredClone(best?.model??initial);
  let result=best?.measured;
  if (!aborted && best) {
    const fresh=await measure(output,original);
    if (!fresh.feasible || Math.abs(fresh.score-best.measured.score)>1e-8*Math.max(1,Math.abs(best.measured.score)))
      throw Error('最良候補の再評価が一致しません。 / Inconsistent final group evaluation');
    result=fresh;
    trials.push({phase:'final',point:best.point,pass:passes,feasible:true,score:fresh.score,
      values:fresh.readings.map(r=>r.value)});
  }
  if (result) output.systemRequirements=result.rows;
  const report={
    method,settings:{...settings,iterations},passes,comparisons,fits,localIterations,centers,
    ...(mode?{mode,rounds:trials.filter(t=>t.phase==='round').length,
      ...(mode==='multistart'?{searchSeed,searchSpan:options.searchSpan}:{width,height})}:{}),
    failedFits:trials.filter(t=>t.phase==='fit' && t.error).length,
    failedMeasurements:trials.filter(t=>t.phase!=='fit' && t.error).length,
    probes:trials.filter(t=>t.phase==='probe').length,possiblePerPass:count,
    axes:axes.map(({configId,id,candidates,values})=>({configId,id,candidates,scalar:!!values})),
    best:best?.point??null,selection:best?.point.map((v,i)=>axes[i].candidates[v])??null,
    feasible:!!best,aborted,timeout,elapsedMs:performance.now()-started,
    status:timeout?'time-limit':aborted?'cancelled':best?'completed':'infeasible',
    score:result?.score??null,initialScore:first?.score??null,trials,
  };
  return {
    ok:true,method,iterations:comparisons,variables:variables.length+axes.length,aborted,
    feasible:!!best,termination:timeout?'time-limit':aborted?'stopped':best?'group-search-complete':'no-feasible-step',
    unmetOperands:best?[]:first?.unmet,best:report.score,rawRequirementScore:report.score,
    systemConfigSnapshot:output,opticalSystemRowsSnapshot:primaryTraceRows(active(output))??active(output).opticalSystem,
    discrete:report,
  };
}
