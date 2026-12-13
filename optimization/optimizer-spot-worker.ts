import '../data/glass.ts';
import type { OpticalJob, SpotJob, SpotReply } from './optimizer-spot-pool.ts';

const scope = globalThis as any;
scope.window = scope;
scope.__cooptOptimizerIsRunning = true;
scope.__cooptMeritFastMode = { enabled: true, imageHeightAngleSeeds: new Map() };
const ready = (async () => {
  const [renderer, trace, wasm] = await Promise.all([
    import('../optical/ray-renderer.ts'),
    import('../raytracing/core/ray-tracing.ts'),
    import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts'),
  ]);
  const api = await wasm.preloadRustRayTracingWasm();
  if (!api?.optimizer_spots) throw new Error('Spot kernel unavailable');
  return { renderer, trace, kernel: api.optimizer_spots };
})();

async function evaluate({ rows, objects, count, rings, wavelength, pattern = 'annular' }: SpotJob) {
  const { renderer, trace, kernel } = await ready;
  const p = trace.prepareOptimizerSpotSurfaces(rows, wavelength);
  if (!p) throw new Error('Unsupported optical surfaces');
  let stop = -1;
  const fields: number[] = [];
  for (const object of objects) {
    renderer.generateRayStartPointsForObject(object, rows, count, null, {
      conjugateType: 'infinite', annularRingCount: rings, targetSurfaceIndex: rows.length - 1,
      useChiefRayAnalysis: false, forceHighFieldChiefRayAnalysis: false, chiefRaySolveMode: 'legacy',
      aimThroughStop: false, allowStopBasedOriginSolve: false, wavelengthUm: wavelength, pupilScale: 1,
      pattern, disableCrossExtent: true, originSolveTraceBackend: 'rust',
      onOptimizerLaunch: (basis, index) => {
        stop = index;
        fields.push(...basis);
      },
    });
  }
  if (fields.length !== objects.length * 25) throw new Error('Unsupported pupil launch');
  if (stop !== p.stop) throw new Error('Inconsistent stop selection');
  const metrics = kernel(pattern === 'grid', new Float64Array(fields), count, rings, stop, p.stopOnly, wavelength,
    p.rowMeta, p.rowParams, p.rowOrigins, p.rowInvRots, p.rowRots);
  if (metrics.length !== objects.length * 3 || !metrics.every(Number.isFinite)) throw new Error('Incomplete spot metrics');
  return metrics;
}

let queue = Promise.resolve();
scope.onmessage = ({ data }: MessageEvent<{ id: number; job: OpticalJob }>) => {
  queue = queue.then(async () => {
    const reply: SpotReply = { id: data.id };
    try {
      if ('transverse' in data.job) {
        await ready;
        const { runNativeTransverseRmsBatch } = await import('../src/desktop/ipc/client.ts');
        const { results } = await runNativeTransverseRmsBatch({ items: data.job.transverse });
        reply.metrics = Float64Array.from(results, result => result.rmsUm ?? NaN);
      } else {
        reply.metrics = await evaluate(data.job);
        reply.seeds = Array.from(scope.__cooptMeritFastMode.imageHeightAngleSeeds);
      }
    } catch (error) { reply.error = String(error); }
    scope.postMessage(reply);
  });
};
