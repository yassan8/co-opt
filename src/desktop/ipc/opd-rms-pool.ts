import { opticalWasmWorkerLimit, opticalWorkersEnabled } from '../../shared/optical-worker-mode';
import { preloadRustRayTracingWasm } from '../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

type Job = {
  json: string;
  pixels: number;
  signal?: AbortSignal;
  resolve: (value: any) => void;
  reject: (error: unknown) => void;
};
const waiting: Job[] = [];
const spare: Worker[] = [];
const responded = new Set<Worker>();
let active = 0;
let pixels = 0;
let unavailable = false;
let idle: ReturnType<typeof setTimeout> | undefined;

export function rmsWorkerLimit() {
  if (unavailable || !opticalWorkersEnabled()) return 0;
  return Math.min(opticalWasmWorkerLimit(4), Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
}

function release() {
  for (const worker of spare) worker.terminate();
  spare.length = 0;
}

async function inline(job: Job) {
  const rust = await preloadRustRayTracingWasm();
  job.signal?.throwIfAborted();
  if (!rust?.run_opd_scalar_wasm_json) throw Error('Scalar OPD kernel unavailable');
  return rust.run_opd_scalar_wasm_json(job.json);
}

// One active request per worker. Terminating a superseded sweep also
// interrupts the synchronous WASM call, including a large single field.
function start(worker: Worker, job: Job) {
  if (!active) responded.clear();
  active++;
  pixels += job.pixels;
  const abort = () => finish(false, job.signal?.reason);
  const timer = setTimeout(() => finish(false, Error('Wavefront RMS worker timeout')), 240000);
  function finish(keep: boolean, error?: unknown, result?: any) {
    clearTimeout(timer);
    job.signal?.removeEventListener('abort', abort);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    if (keep && !unavailable) spare.push(worker);
    else worker.terminate();
    if (error != null) job.reject(error);
    else if (result) {
      responded.add(worker);
      job.resolve({ ...result, webWorkersObserved: responded.size });
    } else {
      // Only a missing worker or failed module load retries on this page.
      unavailable = true;
      release();
      job.resolve(inline(job));
    }
    active--;
    if (!active) responded.clear();
    pixels -= job.pixels;
    dispatch();
  }
  job.signal?.addEventListener('abort', abort, { once: true });
  worker.onmessage = ({ data }) => {
    if (data?.result) finish(true, undefined, data.result);
    else if (data?.ready === false) finish(false);
    else finish(true, Error(data?.error || 'Invalid wavefront RMS response'));
  };
  worker.onerror = e => { e.preventDefault(); finish(false); };
  worker.onmessageerror = () => finish(false, Error('Unreadable wavefront RMS response'));
  try { worker.postMessage(job.json); } catch { finish(false); }
}

function dispatch() {
  clearTimeout(idle);
  const limit = rmsWorkerLimit();
  while (waiting.length) {
    const job = waiting[0];
    if (job.signal?.aborted) {
      waiting.shift();
      job.reject(job.signal.reason);
      continue;
    }
    if (!limit) {
      waiting.shift();
      job.resolve(inline(job));
      continue;
    }
    // Up to four ordinary grids or one maximum-size grid at a time.
    if (active >= limit || (active && pixels + job.pixels > 2049 ** 2)) break;
    waiting.shift();
    try {
      start(spare.pop() ?? new Worker(new URL('./opd-rms-worker.ts', import.meta.url), { type: 'module' }), job);
    } catch {
      unavailable = true;
      release();
      job.resolve(inline(job));
      dispatch();
      return;
    }
  }
  if (!active && spare.length) idle = setTimeout(release, 15000);
}

// A status-bar sweep and a newly opened table can request the same large
// fields. Reuse only exact prepared requests for background display, never
// solver trials. Limit both the number of fields and the size of their keys.
const recent = new Map<string, any>();
let characters = 0;
// The Node replay harness provides a storage-only window without DOM events.
globalThis.window?.addEventListener?.('coopt:project-replacing', () => {
  recent.clear();
  characters = 0;
  release();
});

export async function webScalarOpd(request: { gridSize: number }, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const json = JSON.stringify(request);
  const reusable = !!signal && request.gridSize >= 64 && json.length <= 500_000;
  if (reusable && recent.has(json)) return { ...recent.get(json), webWorkersObserved: 0 };
  const result = await new Promise<any>((resolve, reject) => {
    waiting.push({ json, signal, pixels: request.gridSize ** 2, resolve, reject });
    dispatch();
  });
  signal?.throwIfAborted();
  if (reusable && !recent.has(json) && result?.hitCount > 0 && Number.isFinite(result.rmsWaves)) {
    while (recent.size >= 64 || characters + json.length > 4_000_000) {
      const key = recent.keys().next().value!;
      characters -= key.length;
      recent.delete(key);
    }
    recent.set(json, { ...result });
    characters += json.length;
  }
  return result;
}
