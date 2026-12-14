import {lastKernelEngine} from '../desktop/ipc/kernel-runtime';
import '../../data/glass.ts';
import type { GhostAccumulator } from '../../rust-wasm/pkg/surface_origins.js';
import { ensureSurfaceOriginsModuleLoaded } from '../../rust-wasm/ts/surface-origins-loader';
import {ghostPasses} from '../../analysis/ghost-passes';

self.onmessage = async ({data}) => {
  try {
    const kernel = await ensureSurfaceOriginsModuleLoaded();
    if (!kernel?.GhostAccumulator) throw Error('Ghost tracing kernel unavailable');
    await kernel.default();
    await ghostPasses(data, request=>new kernel.GhostAccumulator(request) as GhostAccumulator, event=>{
      if(event.report) {
        self.postMessage({...event,engine:lastKernelEngine()}, {transfer:[event.report.map.buffer]});
      } else self.postMessage(event);
    });
  } catch(error) {
    self.postMessage({error:error instanceof Error ? error.message : String(error)});
  }
};
