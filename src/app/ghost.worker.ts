import init, { trace_ghosts } from '../../rust-wasm/pkg/surface_origins.js';

self.onmessage = async ({data}) => {
  try {
    await init();
    const report = trace_ghosts(JSON.stringify(data));
    self.postMessage({report}, {transfer:[report.map.buffer]});
  } catch(error) {
    self.postMessage({error:error instanceof Error ? error.message : String(error)});
  }
};
