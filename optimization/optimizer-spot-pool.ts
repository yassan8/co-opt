import { currentExecution } from '../src/shared/execution';
import {syncGlassWorker} from '../data/glass.ts';
import type { NativeTransverseRmsRequest } from '../src/shared/contracts/optics';

export type OpticalJob = SpotJob | { transverse: NativeTransverseRmsRequest[]; wavelength: number };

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
export type SpotReply = { engine?:'native-rust'|'rust-wasm'; id: number; metrics?: Float64Array; error?: string; seeds?: [string, FieldAngle][] };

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
    timer: ReturnType<typeof setTimeout>;
    stage: string;
    owner: ReturnType<typeof currentExecution>;
  }>();
  private next = 0;
  private readonly limit = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
  closed = false;

  constructor(private seeds: Map<string, FieldAngle>,
    readonly native?: (job: SpotJob) => Promise<Float64Array>) {}

  private lane(wavelength: number) {
    const existing = this.lanes.get(wavelength);
    if (existing) return existing;
    let worker = this.workers[this.lanes.size % this.limit];
    if (!worker) {
      worker = new Worker(new URL('./optimizer-spot-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<SpotReply>) => {
        const request = this.pending.get(data.id);
        if (!request) return;
        // Preserve the fail-closed contract for invalid value results. A failed
        // derivative may still be retried as a finite difference on this worker.
        if (!data.metrics && !request.derivative) return this.dispose(data.error || 'No spot result');
        clearTimeout(request.timer);
        this.pending.delete(data.id);
        if (!data.metrics) return request.reject(new Error(data.error || 'No spot result'));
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
    this.lanes.set(wavelength, worker);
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

  submit(job: OpticalJob): Promise<Float64Array> {
    if (!this.closed && this.native && !('transverse' in job)) return this.native(job);
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Spot pool closed'));
      const id = ++this.next;
      const worker = this.lane(job.wavelength);
      // Include earlier queued candidates. Large ray grids are intentionally
      // allowed to take longer, and the optimizer stop action still terminates the pool.
      const rays = 'transverse' in job ? job.transverse.reduce((n, row) => n + (row.rayCount ?? 51), 0)
        : job.count * job.objects.length;
      const duration = (30000 + rays) * (this.pending.size + 1);
      const timer = setTimeout(() => this.dispose('Spot worker timeout'), Math.min(2147483647, duration));
      const stage = 'transverse' in job ? 'Transverse aberration' : job.gradientKeys?.length ? 'Spot derivatives' : 'Spot tracing';
      this.pending.set(id, { resolve, reject, timer, stage, owner: currentExecution(),
        derivative: !('transverse' in job) && !!job.gradientKeys?.length });
      try { syncGlassWorker(worker); worker.postMessage({ id, job }); }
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
    this.workers.length = 0;
    this.lanes.clear();
  }
}
