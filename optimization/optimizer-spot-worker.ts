import {lastKernelEngine} from '../src/desktop/ipc/kernel-runtime';
import '../data/glass.ts';
import { packSurfaceSpot, surfaceSpotResult } from '../src/analysis/surface-spot.mjs';
import { prepareSpotLaunch, spotStride } from './spot-launch.ts';
import type { OpticalJob, SpotJob, SpotReply } from './optimizer-spot-pool.ts';

const scope = globalThis as any;
scope.window = scope;
scope.__cooptOptimizerIsRunning = true;
scope.__cooptMeritFastMode = { enabled: true, imageHeightAngleSeeds: new Map() };
const ready = import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts')
  .then(wasm => wasm.preloadRustRayTracingWasm());

// A resolved surface request needs only the Rust API. Load the legacy
// renderer and launch helpers on first use by a conventional spot job.
async function evaluate(job: SpotJob) {
  const [renderer, trace, api] = await Promise.all([
    import('../optical/ray-renderer.ts'),
    import('../raytracing/core/ray-tracing.ts'),
    ready,
  ]);
  if (!api?.optimizer_spots) throw new Error('Spot kernel unavailable');
  const kernel = api.optimizer_spots, ad = api.optimizer_spots_with_jacobian;
  const { p, fields } = prepareSpotLaunch(job,renderer,trace);
  const args = [job.pattern === 'grid', fields, job.count, job.rings, p.stop, p.stopOnly, job.wavelength,
    p.rowMeta, p.rowParams, p.rowOrigins, p.rowInvRots, p.rowRots] as const;
  const metrics = job.gradientKeys?.length
    ? ad?.(...args, Int32Array.from(job.gradientKeys))
    : kernel(...args);
  if (!metrics || metrics.length !== job.objects.length * spotStride(job) || !metrics.every(Number.isFinite)) {
    throw new Error('Incomplete spot metrics');
  }
  return metrics;
}

let queue = Promise.resolve();
scope.onmessage = ({ data }: MessageEvent<{ id: number; job: OpticalJob }>) => {
  queue = queue.then(async () => {
    const reply: SpotReply = { id: data.id };
    try {
      if ('surfaceRequest' in data.job) {
        const {surfaceRequest,metric}=data.job;
        reply.metrics=packSurfaceSpot(data.job,surfaceSpotResult(surfaceRequest,metric,await ready));
      } else if ('transverse' in data.job) {
        await ready;
        const { runNativeTransverseRmsBatch } = await import('../src/desktop/ipc/client.ts');
        const { results } = await runNativeTransverseRmsBatch({ items: data.job.transverse });
        reply.metrics = Float64Array.from(results, result => result.rmsUm ?? NaN);
      } else {
        reply.metrics = await evaluate(data.job);
        reply.seeds = Array.from(scope.__cooptMeritFastMode.imageHeightAngleSeeds);
      }
    } catch (error) {
      reply.error = String(error);
      if ('surfaceRequest' in data.job) reply.diagnostic = (error as SpotReply)?.diagnostic;
    }
    reply.engine=lastKernelEngine();
    scope.postMessage(reply);
  });
};
