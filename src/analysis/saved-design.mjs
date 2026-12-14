import { waveConditions, mtfConditions } from './operation-schema.mjs';
import { designConfigurations } from './configurations.mjs';
import { runFieldMtf } from '../commands/field-mtf-job.mjs';
import { ANALYSIS_API_VERSION, analyzeSavedDesignWavefront, inspectSavedDesign } from './saved-design-wavefront.ts';

// All entry points supply a document, never a path or access to a live editor.
export async function runSavedAnalysis({ op, model, conditions }, identity = {}, options = {}) {
  options.signal?.throwIfAborted();
  if (op === 'inspect') {
    if (conditions !== undefined) throw new Error('inspect takes no analysis conditions.');
    return inspectSavedDesign(model, identity);
  }
  if (op === 'calculate') {
    const { runSavedCalculator } = await import('./saved-calculator.mjs');
    return runSavedCalculator(model, conditions, identity, options.signal);
  }
  if (op === 'wavefront-rms') {
    const entries = waveConditions.parse(Array.isArray(conditions) ? conditions : [conditions]);
    const results = [];
    for (const condition of entries) {
      options.signal?.throwIfAborted();
      results.push(await analyzeSavedDesignWavefront(model, condition, identity));
    }
    return { apiVersion: ANALYSIS_API_VERSION, results };
  }
  if (op === 'mtf') {
    const parsed = mtfConditions.parse(conditions);
    const configurations = designConfigurations(model);
    const job = { conditions: parsed, model: { configurations: { configurations } } };
    const result = await runFieldMtf(job, undefined, options.timeoutMs ?? 3600000, options);
    return { ...result, apiVersion: ANALYSIS_API_VERSION, model: await inspectSavedDesign(model, identity) };
  }
  throw new Error('Unknown analysis operation: ' + op);
}
