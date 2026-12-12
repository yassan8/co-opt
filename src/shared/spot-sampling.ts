/** Identical annular/grid ray budget for diagram requests and SQP worker jobs. */
export function webSpotRayCount(requested: number): number {
  if (!Number.isInteger(requested)) return 501;
  if (!Number.isSafeInteger(requested)) throw new RangeError('Invalid ray count');
  return Math.max(1, requested);
}
