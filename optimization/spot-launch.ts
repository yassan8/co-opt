import type { SpotJob } from './optimizer-spot-pool.ts';

/** These frames are shared by the Web Worker and the Tauri command.
 * In particular the ImageHeight inverse solve and resolved n(λ) are identical. */
export function prepareSpotLaunch(
  {rows,objects,count,rings,wavelength,pattern='annular'}: SpotJob,
  renderer: typeof import('../optical/ray-renderer.ts'),
  trace: typeof import('../raytracing/core/ray-tracing.ts'),
) {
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
  return { p, fields: new Float64Array(fields) };
}

// count, rms, diameter, then the RMS gradient and 3 first-order value/gradient pairs, then off-target count.
export function spotStride(job: SpotJob) {
  return job.gradientKeys?.length ? 7+4*job.gradientKeys.length : 3;
}
