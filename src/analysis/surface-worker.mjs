import {invokeSurface} from './surface-kernel.mjs';
self.onmessage=async ({data})=>{
  try {
    // One dedicated worker per solve. No progress handler is installed on
    // a page, a CLI client or any of the shared analytical workers.
    if(data.request.op==='optimize')self.cooptSurfaceIteration=(iterations,accepted,cost,best)=>
      self.postMessage({progress:{iterations,accepted,cost,best}});
    const response=await invokeSurface(data.request);
    if (response.backend!==data.expected) throw new Error('Unexpected kernel '+response.backend);
    self.postMessage(response);
  } catch (e) {
    self.postMessage({error:String(e.message??e),diagnostic:e.diagnostic});
  }
};
