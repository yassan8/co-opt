// An angle at infinity specifies the direction. Solve the launch origin at
// the stop so the distance chosen to draw the object cannot clip the field.
export function isSpotAngle(row: unknown): boolean {
  if (!row || typeof row!=='object') return false;
  const field=row as Record<string,unknown>;
  return /angle/i.test(String(field.position ?? field.object ?? field.Object ?? field.objectType ?? ''));
}

export function aimInfiniteAngle(object: unknown, conjugate: unknown): boolean {
  return conjugate === 'infinite' && isSpotAngle(object);
}
