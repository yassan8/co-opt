import init, { run_native_opd_map_wasm_json } from '../../rust-wasm/pkg/surface_origins.js';
import { calculateFieldMtf } from '../../evaluation/field-mtf-batch.mjs';

self.onmessage = async ({data: {configs, conditions, fields}}) => {
  try {
    await init();
    for (const {index, configIndex, grid, imageHeightMm} of fields) {
      const records = calculateFieldMtf(configs[configIndex], conditions, grid, imageHeightMm, run_native_opd_map_wasm_json);
      self.postMessage({index, records});
    }
  } catch (error) {
    self.postMessage({error: String(error?.message ?? error)});
  }
};
