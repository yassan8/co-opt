import type { SurfaceJob } from '../../../optimization/optimizer-spot-pool';
import { currentExecution } from '../../shared/execution';
import { readSurfaceAnswer, serialize } from '../../analysis/surface-kernel.mjs';
import { readSurfaceSpot, packSurfaceSpot } from '../../analysis/surface-spot.mjs';
import { invokeOptics } from './optical-invoke';

type Response = {backend:string; answers:unknown[]; rayonWorkersObserved:number};
type Pending = {
  job: SurfaceJob;
  resolve: (result:Float64Array) => void;
  reject: (error:unknown) => void;
};

// The editor submits the individual fields in Promise.all. Keep a batch local
// to one optimizer, cap it at 8 independent traces per IPC call, and yield
// between calls so that cancelling a step also stops its queued columns.
export function nativeSurfaceSpots(closed:()=>boolean, observed:(workers:number)=>void) {
  let queue: Pending[] = [];

  async function flush(owner:ReturnType<typeof currentExecution>) {
    const group = queue;
    queue = [];
    try {
      for (let i=0; i<group.length; i+=8) {
        if (closed()) throw new Error('Spot pool closed');
        const items = group.slice(i,i+8);
        const result = await invokeOptics<Response>('run_optimizer_surface_spots', {
          requests: items.map(({job})=>serialize(job.surfaceRequest)),
        });
        if (closed()) throw new Error('Spot pool closed');
        const {backend,answers,rayonWorkersObserved:workers} = result;
        if (backend!=='native-rust-surface-spot-rayon' || !Array.isArray(answers)
            || answers.length!==items.length || !Number.isInteger(workers) || workers<1 || workers>items.length)
          throw new Error('Invalid native surface spot batch');
        const values = items.map(({job},j) => {
          const response = readSurfaceAnswer(answers[j],backend);
          return packSurfaceSpot(job,readSurfaceSpot(job.surfaceRequest,job.metric,response));
        });
        observed(workers);
        owner?.response(items[0].job.surfaceRequest.gradient ? 'Spot derivatives' : 'Spot tracing',result);
        items.forEach((item,j)=>item.resolve(values[j]));
      }
    } catch (error) {
      // Keep AIM_FAILED and its ray id intact for the optimizer's trial retry.
      for (const item of group) item.reject(error);
    }
  }

  return (job:SurfaceJob) => new Promise<Float64Array>((resolve,reject) => {
    if (!queue.length) {
      const owner = currentExecution();
      queueMicrotask(()=>flush(owner));
    }
    queue.push({job,resolve,reject});
  });
}
