import { opticalWasmWorkerLimit, opticalWorkersEnabled } from '../../shared/optical-worker-mode.ts';
import type { PreparedPsfLine } from './psf-spectrum';

// Independent WASM instances, no shared memory or cross-origin isolation.
// Reuse them across the mosaic, then release the WASM heaps. Each slot runs
// its own queue. Concurrent popups can submit jobs without mixing results.
const slots: Worker[] = [];
const jobs = new Map<number, {
  resolve:(value: any)=>void;
  reject:(error:Error)=>void;
  timer: ReturnType<typeof setTimeout>;
}>();
let nextId = 0;
let unavailable = false;
let release: ReturnType<typeof setTimeout> | undefined;

function dispose(disable = false) {
  clearTimeout(release);
  if (disable) unavailable = true;
  for (const worker of slots) worker.terminate();
  slots.length = 0;
  for (const { resolve, timer } of jobs.values()) {
    clearTimeout(timer);
    resolve(null);
  }
  jobs.clear();
}

export function psfWorkerLimit() {
  if (unavailable || !opticalWorkersEnabled()) return 0;
  return Math.min(opticalWasmWorkerLimit(3),Math.max(1,(navigator.hardwareConcurrency || 2)-1));
}

function newSlot(index: number) {
  const worker = new Worker(new URL('./psf-worker.ts', import.meta.url), { type:'module' });
  worker.onerror = e => { e.preventDefault(); dispose(true); };
  worker.onmessageerror = () => dispose(true);
  worker.onmessage = ({data: {id, error, ready, frame, width, data}}) => {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    clearTimeout(job.timer);
    if (!jobs.size) release = setTimeout(()=>dispose(),30000);
    if (error) {
      // A resource load failure can use the same main-thread WASM module.
      // Propagate every optical failure once the module has started.
      if (ready) job.reject(new Error(error));
      else { job.resolve(null); dispose(true); }
      return;
    }
    if (!frame?.execution || !Number.isInteger(width) || width<1 || width>2048 ||
        !(data instanceof Float64Array) || data.length!==width*width) {
      job.reject(new Error('Malformed PSF worker result'));
      return;
    }
    frame.execution.webWorker = index+1;
    frame.psfData = Array.from({length:width},(_,i)=>data.subarray(i*width,(i+1)*width));
    job.resolve(frame);
  };
  slots.push(worker);
  return worker;
}

export function runPsfWorker(line: PreparedPsfLine, index: number) {
  if (!psfWorkerLimit()) return null;
  clearTimeout(release);
  return new Promise<any>((resolve,reject)=>{
    const id = ++nextId;
    try {
      const worker = slots[index] ?? newSlot(index);
      const timer = setTimeout(()=>{
        jobs.delete(id);
        reject(new Error('Spectral PSF worker timeout'));
        dispose(true);
      },240000);
      jobs.set(id,{resolve,reject,timer});
      worker.postMessage({id,job:line});
    } catch {
      dispose(true);
      resolve(null);
    }
  });
}
