import { opticalWasmWorkerLimit } from '../src/shared/optical-worker-mode.ts';
import { currentExecution } from '../src/shared/execution';
import {syncGlassWorker} from '../data/glass.ts';
import type { NativeTransverseRmsRequest } from '../src/shared/contracts/optics';

export type SurfaceJob = { includeCounts?: boolean; surfaceRequest: { rayCount:number; field?: { xyMm?: readonly number[] }; gradient?: { variables:string[] } }; metric:'rms'|'diameter' };
// One scope per candidate whose merit requires every field. Independent
// analyses and derivative retries do not share this cancellation signal.
export type SpotTrial = { error?: Error; skipped: () => void };
export type OpticalJob = SpotJob | SurfaceJob | { transverse: NativeTransverseRmsRequest[]; wavelength: number };

export type SpotJob = {
  rows: any[];
  objects: any[];
  wavelength: number;
  count: number;
  rings: number;
  pattern?: 'grid' | 'annular';
  gradientKeys?: number[];
};

type FieldAngle = { x: number; y: number };
// A proposed lens can lose a chief or force total reflection at a
// transmitting interface. Reject that whole trial, never just omit a ray.
export function rejectedSpotTrial(error: unknown): boolean {
  const code = (error as {diagnostic?: {code?: string}})?.diagnostic?.code;
  return code === 'AIM_FAILED' || code === 'REFERENCE_UNAVAILABLE' ||
    code === 'NO_HIT' || code === 'TOTAL_INTERNAL_REFLECTION';
}

export type SpotReply = { diagnostic?: {code: string; surfaceId?: string; rayId?: number; message?: string}; engine?:'native-rust'|'rust-wasm'; id: number; metrics?: Float64Array; error?: string; seeds?: [string, FieldAngle][] };

// Keep each wavelength on the same worker, in candidate order. This lets the
// ImageHeight solver reuse exactly the preceding chief angle for each field.
export class OptimizerSpotPool {
  private readonly lanes = new Map<number, Worker>();
  private readonly workers: Worker[] = [];
  private readonly participants = new Map<string, Set<Worker>>();
  private readonly pending = new Map<number, {
    resolve: (metrics: Float64Array) => void;
    reject: (e: Error) => void;
    derivative: boolean;
    queued: boolean;
    trial?: SpotTrial;
    timer: ReturnType<typeof setTimeout>;
    stage: string;
    owner: ReturnType<typeof currentExecution>;
  }>();
  private next = 0;
  private readonly limit: number;
  closed = false;

  constructor(private seeds: Map<string, FieldAngle>,
    readonly native?: (job: SpotJob | SurfaceJob, trial?: SpotTrial) => Promise<Float64Array>,
    maxWorkers = 6) {
    this.limit = Math.max(1, Math.min(native ? 6 : opticalWasmWorkerLimit(6), maxWorkers, (navigator.hardwareConcurrency || 4) - 1));
  }

  // Conventional spot jobs have wavelength-specific aiming state. Resolved
  // surface requests are independent. Start the larger fields first as an
  // estimate of aiming cost, then refill each free worker from the same queue.
  private readonly surfaces: {id:number; job:SurfaceJob; radius:number}[] = [];
  private readonly tracing = new Set<Worker>();
  private scheduled = false;

  private queueSurface(id: number, job: SurfaceJob) {
    const xy = job.surfaceRequest.field?.xyMm;
    const radius = xy ? Math.hypot(xy[0], xy[1]) : 0;
    this.surfaces.push({ id, job, radius });
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.surfaces.sort((a, b) => a.job.surfaceRequest.rayCount - b.job.surfaceRequest.rayCount
        || a.radius - b.radius || b.id - a.id);
      this.dispatchSurfaces();
    });
  }

  private dispatchSurfaces() {
    if (this.closed || this.scheduled) return;
    try {
      for (let slot = 0; this.surfaces.length && slot < this.limit; slot++) {
        const worker = this.worker(slot);
        if (this.tracing.has(worker)) continue;
        let next = this.surfaces.pop();
        while (next) {
          const waiting = this.pending.get(next.id);
          if (!waiting?.trial?.error) break;
          clearTimeout(waiting.timer);
          this.pending.delete(next.id);
          waiting.trial.skipped();
          waiting.reject(waiting.trial.error);
          next = this.surfaces.pop();
        }
        if (!next) return;
        const {id, job} = next;
        this.tracing.add(worker);
        worker.postMessage({id, job});
      }
    } catch (err) {
      this.dispose(String(err));
    }
  }

  private lane(wavelength: number) {
    const existing = this.lanes.get(wavelength);
    if (existing) return existing;
    const worker = this.worker(this.lanes.size % this.limit);
    this.lanes.set(wavelength, worker);
    return worker;
  }

  private worker(slot: number) {
    let worker = this.workers[slot];
    if (!worker) {
      worker = new Worker(new URL('./optimizer-spot-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<SpotReply>) => {
        const request = this.pending.get(data.id);
        if (!request) return;
        // Preserve the fail-closed contract for invalid value results. A failed
        // derivative may still be retried as a finite difference on this worker.
        if (!data.metrics && !request.derivative && !rejectedSpotTrial(data)) {
          return this.dispose(data.error || 'No spot result');
        }
        clearTimeout(request.timer);
        this.pending.delete(data.id);
        if (request.queued) this.tracing.delete(worker);
        if (!data.metrics) {
          const failure = Object.assign(new Error(data.error || 'No spot result'), {diagnostic: data.diagnostic});
          if (request.trial) request.trial.error ??= failure;
          request.reject(failure);
          if (request.queued) this.dispatchSurfaces();
          return;
        }
        if (request.queued) this.dispatchSurfaces();
        const completed = this.participants.get(request.stage) ?? new Set<Worker>();
        completed.add(worker);
        this.participants.set(request.stage, completed);
        request.owner?.add({stage: request.stage, engine: data.engine ?? 'rust-wasm', webWorkersObserved: completed.size});
        for (const [key, value] of data.seeds || []) this.seeds.set(key, value);
        request.resolve(data.metrics);
      };
      worker.onerror = (event) => this.dispose(event.message || 'Spot worker error');
      worker.onmessageerror = () => this.dispose('Invalid spot worker message');
      this.workers.push(worker);
    }
    return worker;
  }

  // A worker receives a snapshot. Keep the original order even for interleaved
  // wavelengths, repeated fields and different components of the same field.
  async transverse(items: NativeTransverseRmsRequest[]): Promise<number[]> {
    const groups = new Map<number, number[]>();
    items.forEach((item, index) => {
      const key = Number(item.wavelength);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(index);
    });
    const values = new Array<number>(items.length);
    await Promise.all(Array.from(groups, async ([wavelength, indices]) => {
      const metrics = await this.submit({ wavelength, transverse: indices.map(i => items[i]) });
      if (metrics.length !== indices.length || !metrics.every(Number.isFinite)) throw new Error('Incomplete transverse RMS');
      indices.forEach((index, j) => { values[index] = metrics[j]; });
    }));
    return values;
  }

  submit(job: OpticalJob, trial?: SpotTrial): Promise<Float64Array> {
    if (!this.closed && this.native && !('transverse' in job)) return this.native(job, trial);
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Spot pool closed'));
      const id = ++this.next;
      // Include earlier queued candidates. Large ray grids are intentionally
      // allowed to take longer, and the optimizer stop action still terminates the pool.
      const rays = 'transverse' in job ? job.transverse.reduce((n, row) => n + (row.rayCount ?? 51), 0)
        : 'surfaceRequest' in job ? job.surfaceRequest.rayCount : job.count * job.objects.length;
      const duration = (30000 + rays) * (this.pending.size + 1);
      const timer = setTimeout(() => this.dispose('Spot worker timeout'), Math.min(2147483647, duration));
      const derivative = 'surfaceRequest' in job ? !!job.surfaceRequest.gradient?.variables.length
        : 'gradientKeys' in job && !!job.gradientKeys?.length;
      const stage = 'transverse' in job ? 'Transverse aberration' : derivative ? 'Spot derivatives' : 'Spot tracing';
      // Keep a single-ray chief precheck on the direct, low-latency path.
      const queued = 'surfaceRequest' in job && rays > 1;
      this.pending.set(id, { resolve, reject, timer, stage, owner: currentExecution(), derivative, queued, trial });
      try {
        if (queued) return this.queueSurface(id, job);
        const worker = this.lane('surfaceRequest' in job ? -(id % this.limit + 1) : job.wavelength);
        if (!('surfaceRequest' in job)) syncGlassWorker(worker);
        worker.postMessage({ id, job });
      }
      catch (e) { this.dispose(String(e)); }
    });
  }

  dispose(reason = 'Optimization completed') {
    if (!this.closed && reason !== 'Optimization completed' && reason !== 'stop') {
      console.warn('[spot-fd] Serial retry:', reason);
    }
    this.closed = true;
    for (const worker of this.workers) worker.terminate();
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(reason));
    }
    this.pending.clear();
    this.surfaces.length = 0;
    this.tracing.clear();
    this.workers.length = 0;
    this.lanes.clear();
    this.participants.clear();
  }
}
