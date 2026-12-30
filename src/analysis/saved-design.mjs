import { waveConditions, spotConditions, mtfConditions } from './operation-schema.mjs';
import { surfaceAction } from './operation-schema.mjs';
import { openSurfaceProject, physicalOperations, isSurfaceModel, checkSurfaceRow, assertSurfaceReader } from './surface-contract.mjs';
import { primaryTraceRows } from '../../data/optical-subsystems.ts';
import { designConfigurations, selectDesignConfiguration } from './configurations.mjs';
import { runFieldMtf } from '../commands/field-mtf-job.mjs';
import { ANALYSIS_API_VERSION, analyzeSavedDesignWavefront, inspectSavedDesign } from './saved-design-wavefront.ts';

// All entry points supply a document, never a path or access to a live editor.
export async function runSavedAnalysis({ op, model, conditions }, identity = {}, options = {}) {
  options.signal?.throwIfAborted();
  model=openSurfaceProject(model);
  if (op === 'inspect') {
    if (conditions !== undefined) throw new Error('inspect takes no analysis conditions.');
    if (isSurfaceModel(model)) return (await import('./surface-v1.mjs')).inspectSurfaceDesign(model,identity);
    return inspectSavedDesign(model, identity);
  }
  assertSurfaceReader(model);
  if ((op==='analyze'||op==='optimize') && conditions?.surfaceV1!==undefined) {
    conditions=surfaceAction(op,conditions);
    op='surface';
  }
  if (op==='surface') {
    const {runSavedSurface}=await import('./surface-v1.mjs');
    let execute;
    if(options.nativeCall && physicalOperations.includes(conditions?.op)){
      const {readSurfaceAnswer}=await import('./surface-kernel.mjs');
      execute=async(request,signal)=>{
        signal?.throwIfAborted();
        const answer=await options.nativeCall({op:'physical',request});
        signal?.throwIfAborted();
        return readSurfaceAnswer(answer,'native-rust');
      };
    }
    return runSavedSurface(model,conditions,identity,options.signal,execute);
  }
  if (isSurfaceModel(model)) throw new Error('UNSUPPORTED_SHAPE / Select the surface operation for a v1 design');
  const guard=id=>{
    const config=selectDesignConfiguration(model,id);
    (primaryTraceRows(config)??config.opticalSystem)?.forEach(checkSurfaceRow);
  };
  if (op === 'calculate') {
    guard(conditions?.configurationId);
    const { runSavedCalculator } = await import('./saved-calculator.mjs');
    return runSavedCalculator(model, conditions, identity, options.signal);
  }
  if (op === 'spot-rms') {
    const entries=spotConditions.parse(Array.isArray(conditions)?conditions:[conditions]);
    for (const c of entries) guard(c.configurationId);
    const {savedSpots}=await import('./saved-spots.mjs');
    return savedSpots(model,entries,identity,options);
  }
  if (op === 'wavefront-rms') {
    const entries = waveConditions.parse(Array.isArray(conditions) ? conditions : [conditions]);
    const results = [];
    const evaluate = async condition => {
      options.signal?.throwIfAborted();
      guard(condition.configurationId);
      return analyzeSavedDesignWavefront(model, condition, identity, options.nativeCall);
    };
    if (options.nativeCall) results.push(...await Promise.all(entries.map(evaluate)));
    else for (const condition of entries) results.push(await evaluate(condition));
    return { apiVersion: ANALYSIS_API_VERSION, results };
  }
  if (op === 'mtf') {
    const parsed = mtfConditions.parse(conditions);
    for (const c of parsed.configurations) guard(c.id);
    const configurations = designConfigurations(model);
    const job = { conditions: parsed, model: { configurations: { configurations } } };
    const result = await runFieldMtf(job, undefined, options.timeoutMs ?? 3600000, options);
    return { ...result, apiVersion: ANALYSIS_API_VERSION, model: await inspectSavedDesign(model, identity) };
  }
  throw new Error('Unknown analysis operation: ' + op);
}
