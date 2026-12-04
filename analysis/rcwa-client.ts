import { solveRcwaVerified, type RcwaInput, type RcwaResult } from './rcwa-grating.ts';
// One bounded worker, exact-key cache: never round incidence or wavelength for an accuracy claim.
let worker:Worker|undefined,serial=0;
const pending=new Map<number,{resolve:(v:RcwaResult)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
const cache=new Map<string,Promise<RcwaResult>>();
function failAll(message:string){worker?.terminate();worker=undefined;for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error(message));}pending.clear();cache.clear();}
export function rcwaInWorker(input:RcwaInput):Promise<RcwaResult> {
  const key=JSON.stringify(input),hit=cache.get(key);if(hit)return hit;
  if(pending.size>=64)return Promise.reject(new Error('RCWA worker queue is full; wait for the current calculation.'));
  const job=new Promise<RcwaResult>((resolve,reject)=>{
    if(typeof Worker==='undefined'){try{resolve(solveRcwaVerified(input));}catch(e){reject(e);}return;}
    if(!worker){
      worker=new Worker(new URL('./rcwa-worker.ts',import.meta.url),{type:'module'});
      worker.onmessage=e=>{const p=pending.get(e.data.id);if(!p)return;pending.delete(e.data.id);clearTimeout(p.timer);if(e.data.error)p.reject(new Error(e.data.error));else p.resolve(e.data.result);};
      worker.onerror=e=>failAll(`RCWA worker failed: ${e.message}`);
      worker.onmessageerror=()=>failAll('RCWA worker returned an unreadable result.');
    }
    const id=++serial,timer=setTimeout(()=>failAll('RCWA calculation exceeded 120 seconds. Reduce discretization or narrow the band; no approximate fallback was used.'),120000);
    pending.set(id,{resolve,reject,timer});
    try{worker.postMessage({id,input});}catch(e){pending.delete(id);clearTimeout(timer);reject(e);}
  });
  cache.set(key,job);if(cache.size>512)cache.delete(cache.keys().next().value!);
  job.catch(()=>cache.delete(key));return job;
}
export function disposeRcwaWorker(){failAll('RCWA calculation cancelled.');}
