/** Identical annular/grid ray budget for diagram requests and SQP worker jobs. */
export function webSpotRayCount(requested: number): number {
  if (!Number.isInteger(requested)) return 501;
  if (!Number.isSafeInteger(requested)) throw new RangeError('Invalid ray count');
  return Math.max(1, requested);
}

type AnnularSampler = (rays: number, radius: number, rings: number) => ArrayLike<number>;

/** Keep the chief ray and the edge of the pupil at every usable ray budget. */
export function annularPupil(
  rays: number,
  radius: number,
  requestedRings: number,
  sample?: AnnularSampler,
) {
  if (rays <= 0) return [];
  const rings = Math.min(Math.max(1, Math.floor(requestedRings) || 1), Math.max(1, Math.floor((rays-1)/4)));
  const flat = sample?.(rays, radius, rings);
  if (flat && flat.length === 2*rays) {
    return Array.from({length:rays}, (_, i) => ({offsetU: flat[2*i], offsetV: flat[2*i+1]}));
  }
  // During application startup the Rust bindings may not yet be ready.
  const offsets = [{offsetU:0, offsetV:0}];
  let left = rays-1;
  for (let j=0; j<rings && left>0; ++j) {
    const n = Math.floor(left / (rings-j));
    const step = 2*Math.PI/n, r = (radius/rings)*(j+1);
    for (let i=0; i<n; ++i) {
      const angle = (j%2 ? step/2 : 0) + i*step;
      offsets.push({offsetU:r*Math.cos(angle), offsetV:r*Math.sin(angle)});
    }
    left -= n;
  }
  return offsets;
}
