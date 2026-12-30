import {desktopKernels} from '../desktop/ipc/kernel-runtime.ts';
import {invokeSurface} from './surface-kernel.mjs';

// Dedicated worker per job. No earlier field, coefficient or acceptance set
// can survive a request. The Tauri dev bridge exists only on the main thread.
export function runSurfaceWorker(request,signal,onProgress=undefined) {
  signal?.throwIfAborted();
  if (desktopKernels() && location.hostname==='127.0.0.1') return invokeSurface(request,signal);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./surface-worker.mjs',import.meta.url),{type:'module',name:'co-opt-surface-v1'});
    const dispose=()=>{
      worker.terminate();
      signal?.removeEventListener('abort',abort);
    };
    const abort=()=>{dispose();reject(signal.reason);};
    signal?.addEventListener('abort',abort,{once:true});
    worker.onmessage=({data})=>{
      if(data.progress){onProgress?.(data.progress);return;}
      dispose();
      if (data.error) reject(Object.assign(new Error(data.error),{diagnostic:data.diagnostic}));
      else resolve(['sagMap','zonePower','physicalTrace','lightTrace','physicalProfile','diffractionOrders','filmSpectrum','filmDesign'].includes(request.op)?{...data,webWorkersObserved:1}:data);
    };
    worker.onerror=e=>{dispose();reject(new Error(e.message||'Surface worker failed'));};
    try {worker.postMessage({request,expected:desktopKernels()?'native-rust':'rust-wasm'});}
    catch(e) {dispose();reject(e);}
  });
}
