import init, { run_native_opd_map_wasm_json } from '../../rust-wasm/pkg/surface_origins.js';
import { fieldMtfBatch } from '../../evaluation/field-mtf-batch.mjs';

self.onmessage = async ({data: {model, conditions}}) => {
  try {
    await init();
    self.postMessage({ok: true, data: fieldMtfBatch(model, conditions, run_native_opd_map_wasm_json)});
  } catch (error) {
    self.postMessage({ok: false, error: String(error?.message ?? error)});
  }
};
