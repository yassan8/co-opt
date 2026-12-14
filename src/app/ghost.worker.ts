import {lastKernelEngine} from '../desktop/ipc/kernel-runtime';
import '../../data/glass.ts';
import type { GhostAccumulator } from '../../rust-wasm/pkg/surface_origins.js';
import { ensureSurfaceOriginsModuleLoaded } from '../../rust-wasm/ts/surface-origins-loader';

self.onmessage = async ({data}) => {
  let session: GhostAccumulator | undefined;
  try {
    const kernel = await ensureSurfaceOriginsModuleLoaded();
    if (!kernel?.GhostAccumulator) throw Error('Ghost tracing kernel unavailable');
    await kernel.default();
    const {passes=1,...request}=data;
    if(!Number.isSafeInteger(passes) || passes<0) throw Error('Invalid ghost settings.');
    session=new kernel.GhostAccumulator(JSON.stringify(request)) as GhostAccumulator;
    let lastProgress=-Infinity, lastFrame=-Infinity;
    // A zero target runs until the owner terminates the worker. No exposure
    // is displayed until all wavelengths for that pass have been integrated.
    for(let completed=0;passes===0 || completed<passes;){
      // Large partitioned jobs revisit earlier passes to retain exact ranks.
      // Double the batch size so cumulative work stays linear.
      const end=session.partitioned() ? Math.min(passes || Infinity,completed*2) : completed+1;
      session.advance_to(end,(done:number,total:number,estimated:boolean)=>{
        const now=performance.now();
        if(now-lastProgress<75 && !(end===passes && done===total)) return;
        lastProgress=now;
        self.postMessage({progress:{done,total,estimated,pass:end,passes,completed}});
      });
      completed=end;
      const final=end===passes;
      const now=performance.now();
      if(!final && now-lastFrame<100 && ![1,2,4,16,64].includes(end)) continue;
      lastFrame=now;
      const report=session.snapshot();
      self.postMessage({report,final,engine:lastKernelEngine()}, {transfer:[report.map.buffer]});
    }
  } catch(error) {
    self.postMessage({error:error instanceof Error ? error.message : String(error)});
  } finally {
    session?.free();
  }
};
