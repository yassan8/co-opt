import { opticalWorkersEnabled } from '../shared/optical-worker-mode.ts';
import { calculateFieldMtf, prepareFieldMtf } from '../../evaluation/field-mtf-batch.mjs';

async function mtfInputs(step, activeModel, signal) {
  if (step.example === undefined) return {model:step.model ?? activeModel(), conditions:step.conditions};
  if (step.example !== 'z28-400' || step.model || step.conditions) {
    throw Error('Expected z28-400 example or explicit model and conditions');
  }
  const read = async name => {
    const url = import.meta.env.BASE_URL + 'examples/mtf-comparison/' + name + '.json';
    const response = await fetch(url, {signal});
    if (!response.ok) throw Error('Failed to load ' + name + ': ' + response.status);
    return response.json();
  };
  const [model, conditions] = await Promise.all([read('model'),read('conditions')]);
  return {model, conditions};
}

export async function runFieldMtf(step, activeModel, timeoutMs, {onMtfProgress, signal} = {}) {
  const abort = new AbortController();
  const cancel = () => abort.abort(new Error('MTF calculation cancelled'));
  const timer = setTimeout(() => abort.abort(new Error('Field MTF timed out')), timeoutMs);
  const workers = [];
  signal?.addEventListener('abort', cancel, {once:true});
  try {
    if (signal?.aborted) cancel();
    abort.signal.throwIfAborted();
    onMtfProgress?.({completed:0,total:0});
    const {model, conditions} = await mtfInputs(step, activeModel, abort.signal);
    const configs = prepareFieldMtf(model, conditions);
    const fields = [];
    for (let configIndex = 0; configIndex < configs.length; configIndex++) {
      for (const {grid, imageHeightsMm} of conditions.sampling) {
        for (const imageHeightMm of imageHeightsMm) {
          fields.push({index:fields.length, configIndex, grid, imageHeightMm});
        }
      }
    }
    // Each worker owns its WASM heap. Use one for large grids and leave a core for the UI.
    const maxGrid = Math.max(...conditions.sampling.map(s => s.grid));
    const workerCount = Math.max(1, Math.min(fields.length, (navigator.hardwareConcurrency || 2) - 1,
      Math.floor(4 * 257 ** 2 / maxGrid ** 2), 4));
    const byField = new Array(fields.length);
    let completed = 0;
    onMtfProgress?.({completed,total:fields.length});
    if (!opticalWorkersEnabled()) {
      const { preloadRustRayTracingWasm } = await import('../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
      const rust = await preloadRustRayTracingWasm();
      if (!rust?.run_native_opd_map_wasm_json) throw Error('Field MTF requires the Rust/WASM OPD evaluator');
      for (const {index, configIndex, grid, imageHeightMm} of fields) {
        await new Promise(resolve => setTimeout(resolve, 0));
        abort.signal.throwIfAborted();
        byField[index] = calculateFieldMtf(configs[configIndex], conditions, grid, imageHeightMm, rust.run_native_opd_map_wasm_json);
        onMtfProgress?.({completed:++completed,total:fields.length});
      }
    } else await new Promise((resolve, reject) => {
      abort.signal.throwIfAborted();
      abort.signal.addEventListener('abort', () => reject(abort.signal.reason), {once:true});
      for (let lane = 0; lane < workerCount; lane++) {
        const worker = new Worker(new URL('./field-mtf.worker.mjs', import.meta.url), {type:'module'});
        workers.push(worker);
        worker.onerror = event => reject(new Error(event.message || 'MTF worker failed'));
        worker.onmessageerror = () => reject(new Error('Unreadable field MTF response'));
        worker.onmessage = ({data}) => {
          if (data.error) { reject(new Error(data.error)); return; }
          byField[data.index] = data.records;
          completed++;
          onMtfProgress?.({completed,total:fields.length});
          if (completed === fields.length) resolve();
        };
        worker.postMessage({configs,conditions,fields:fields.filter(f => f.index % workerCount === lane)});
      }
    });
    return {
      schemaVersion:1, fieldConvention:'rectilinear image height, y field, atan(h/f)',
      wavelengthUnit:'um (spectral lines), nm (choice)', conditions,
      resolvedSpectra:configs.map(c => ({configurationId:c.id,spectra:c.spectra})),
      records:byField.flat(),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    for (const worker of workers) worker.terminate();
    onMtfProgress?.(null);
  }
}
