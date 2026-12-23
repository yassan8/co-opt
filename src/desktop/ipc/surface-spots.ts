import type { SpotTrial, SurfaceJob } from '../../../optimization/optimizer-spot-pool';
import { currentExecution } from '../../shared/execution';
import { readSurfaceAnswer, serialize } from '../../analysis/surface-kernel.mjs';
import { readSurfaceSpot, packSurfaceSpot } from '../../analysis/surface-spot.mjs';
import { invokeOptics } from './optical-invoke';
import { rayArguments, type RayPreference } from './ray-backend';

type Response = {backend:string; answers:unknown[]; rayonWorkersObserved:number;
  accelerator?:'cubecl-cuda'|'cuda-oxide'; gpuAimedRays?:number; gpuTracedRays?:number; gpuDifferentiatedRays?:number; kernelMs?:number};
type Timing = {accelerator?:Response['accelerator']; prepareMs:number; kernelMs:number; waitMs:number; gpuAimedRays:number; gpuTracedRays:number; gpuDifferentiatedRays:number};
type Pending = {
  job: SurfaceJob;
  trial?: SpotTrial;
  resolve: (result:Float64Array) => void;
  reject: (error:unknown) => void;
};

// The editor submits the individual fields in Promise.all. Keep a batch local
// to one optimizer. Up to 24 ordinary fields can share one dispatch and
// the same GPU train per wavelength. Large ray fans retain the limit of 8.
export function nativeSurfaceSpots(
  closed:()=>boolean, observed:(workers:number,timing:Timing)=>void, gpuAiming?:RayPreference,
  count?:(name:'nativeSpotRequests'|'nativeSpotSubmittedFields'|'nativeSpotFailedBatches'|'nativeSpotFailedKernelMs', value:number)=>void,
) {
  let queue: Pending[] = [];

  async function flush(owner:ReturnType<typeof currentExecution>) {
    const group = queue;
    queue = [];
    try {
      const limit=group.every(({job})=>Number(job.surfaceRequest.rayCount)<=4096)?24:8;
      for (let i=0; i<group.length; i+=limit) {
        if (closed()) throw new Error('Spot pool closed');
        // One evaluation may have rejected its Promise.all while the
        // remaining wavelength blocks are still queued. Never submit those
        // blocks to Rayon/CUDA or suppress a different trial in the same queue.
        const items = group.slice(i,i+limit).filter(({trial,reject}) => {
          if (!trial?.error) return true;
          trial.skipped();
          reject(trial.error);
          return false;
        });
        if (!items.length) continue;
        const start=performance.now();
        const requests=items.map(({job})=>serialize(job.surfaceRequest));
        // Count dispatches even if all fields in the reply fail. Keep those
        // separate from successful backend and accelerator receipts.
        count?.('nativeSpotRequests',1);
        count?.('nativeSpotSubmittedFields',items.length);
        const prepared=performance.now();
        const result = await invokeOptics<Response>('run_optimizer_surface_spots', {requests,...rayArguments(gpuAiming)});
        const received=performance.now();
        if (closed()) throw new Error('Spot pool closed');
        const {backend,answers,rayonWorkersObserved:workers} = result;
        // One wide field can run on multiple Rayon workers.
        const totalRays=items.reduce((n,{job})=>n+(Number(job.surfaceRequest.rayCount)||0),0);
        // Rayon can execute a single small item on the caller. A one-ray
        // chief check then has an answer but no pool participant. Wide jobs
        // split at 256 rays. Never count the calling thread as a worker.
        const serial=items.length===1 && totalRays>0 && totalRays<256 && !result.gpuAimedRays;
        if (backend!=='native-rust-surface-spot-rayon' || !Array.isArray(answers)
            || answers.length!==items.length || !Number.isInteger(workers) || workers<(serial?0:1) || workers>Math.max(items.length,totalRays))
          throw new Error('Invalid native surface spot batch');
        const gpuAimedRays=result.gpuAimedRays??0;
        if (!Number.isSafeInteger(gpuAimedRays) || gpuAimedRays<0 || gpuAimedRays>totalRays ||
            (gpuAimedRays>0)!==(result.accelerator==='cubecl-cuda' || result.accelerator==='cuda-oxide')) throw Error('Invalid pupil predictor receipt');
        const {gpuTracedRays=0, gpuDifferentiatedRays=0}=result;
        const differentiable=items.reduce((n,{job:{surfaceRequest:q}})=>n+(q.gradient?Number(q.rayCount):0),0);
        if (![gpuTracedRays,gpuDifferentiatedRays].every(n=>Number.isSafeInteger(n) && n>=0)
            || gpuTracedRays>gpuAimedRays || gpuDifferentiatedRays>gpuTracedRays
            || gpuDifferentiatedRays>differentiable || ((gpuAiming===false || gpuAiming==='cpu') && gpuAimedRays>0))
          throw Error('Invalid GPU trace receipt');
        const kernelMs=result.kernelMs??0;
        if (!Number.isFinite(kernelMs) || kernelMs<0) throw Error('Invalid trace duration');
        // A failed chief at one field must not mark its neighbours as FAIL.
        // Promise.all still rejects a failed trial in the optimizer.
        const values = items.map(({job,reject,trial},j)=>{
          try {
            const response = readSurfaceAnswer(answers[j],backend);
            return packSurfaceSpot(job,readSurfaceSpot(job.surfaceRequest,job.metric,response));
          } catch (error) {
            if (trial && error instanceof Error) trial.error ??= error;
            reject(error);
            return null;
          }
        });
        if (!values.some(Boolean)) {
          count?.('nativeSpotFailedBatches',1);
          count?.('nativeSpotFailedKernelMs',kernelMs);
          continue;
        }
        observed(workers,{accelerator:result.accelerator,gpuAimedRays,gpuTracedRays,gpuDifferentiatedRays,prepareMs:prepared-start,kernelMs,waitMs:Math.max(0,received-prepared-kernelMs)});
        if (gpuAimedRays) owner?.response(gpuDifferentiatedRays ? 'Spot derivatives' : gpuTracedRays ? 'Spot tracing' : 'Pupil aiming',
          {backend,accelerator:result.accelerator});
        owner?.response(items[0].job.surfaceRequest.gradient ? 'Spot derivatives' : 'Spot tracing',
          {backend,rayonWorkersObserved:workers});
        items.forEach(({resolve},j)=>{ if (values[j]) resolve(values[j]); });
      }
    } catch (error) {
      // Keep AIM_FAILED and its ray id intact for the optimizer's trial retry.
      for (const item of group) item.reject(error);
    }
  }

  return (job:SurfaceJob, trial?:SpotTrial) => new Promise<Float64Array>((resolve,reject) => {
    if (!queue.length) {
      const owner = currentExecution();
      queueMicrotask(()=>flush(owner));
    }
    queue.push({job,trial,resolve,reject});
  });
}
