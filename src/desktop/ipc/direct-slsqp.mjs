import { directOptimize } from '../../analysis/direct-slsqp.mjs';
import { invokeOptics } from './optical-invoke';

// Work on a detached snapshot. Only the normal Optimize result/Undo path
// commits it. A preflight refusal may use the general optimizer. Never retry
// an IPC failure, an infeasible solve or cancellation as a different method.
export async function desktopSlsqp(snapshot, settings, log, stopped) {
  const configurations=structuredClone(snapshot);
  const cfg=configurations?.configurations?.[0];
  if (!cfg || cfg.scenarios?.some(s=>Object.keys(s.overrides??{}).length) ||
      configurations.meritFunction?.length || cfg.opticalSubsystems?.[0]?.source!=='rows' ||
      cfg.opticalSubsystems[0].id!=='sequential') return;
  const {object,source,systemRequirements}=structuredClone(settings);
  configurations.systemRequirements=systemRequirements;
  cfg.systemRequirements=systemRequirements;
  cfg.object ??= object;
  const model={configurations,source,object,systemRequirements};
  let started=false;
  try {
    const out=await directOptimize(model,{},{
      method:'slsqp',inequalityConstraints:true,includeModel:true,
      configurationId:settings.configurationId,grid:settings.grid,maxIterations:settings.maxIterations,
    }, packet=>{
      if (stopped()) throw Error('Stopped');
      started=true;
      log('Native Rust SLSQP');
      return invokeOptics('run_direct_slsqp',{packet});
    });
    if (stopped()) throw Error('Stopped');
    const r=out.result.responses[0].result;
    if (cfg.opticalSystem) cfg.opticalSystem=structuredClone(cfg.opticalSubsystems[0].rows);
    const d=r.compute.derivatives;
    log(r.compute.engines.join(' + ')+' · '+d.probeBatches+' batches · '+d.metalRays+' Metal rays · '+d.metalPolicy);
    return {...r,ok:true,feasible:true,objectiveScore:r.objective,termination:r.slsqp.reason,
      systemConfigSnapshot:configurations,opticalSystemRowsSnapshot:cfg.opticalSubsystems[0].rows};
  } catch(e) {
    if (started || stopped()) throw e;
    log('General SLSQP · '+String(e));
  }
}
