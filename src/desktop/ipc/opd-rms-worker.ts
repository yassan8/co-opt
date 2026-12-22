import { preloadRustRayTracingWasm } from '../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

// One prepared field per message. Only the scalar and its reference metadata
// cross back to the UI. Keep optical failures distinct from startup failures.
self.onmessage = async ({ data: request }) => {
  let ready = false;
  try {
    const rust = await preloadRustRayTracingWasm();
    if (!rust?.run_opd_scalar_wasm_json) throw Error('Scalar OPD kernel unavailable');
    ready = true;
    const result = rust.run_opd_scalar_wasm_json(request);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: String(error), ready });
  }
};
