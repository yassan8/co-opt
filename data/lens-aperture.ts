type ApertureRow = Record<string, any>;
export type ApertureField = 'semidia' | 'semiX' | 'semiY';
export const isApertureField = (key: string): key is ApertureField => key === 'semidia' || key === 'semiX' || key === 'semiY';

export function lensApertureShape(row: ApertureRow): 'circular' | 'elliptical' | 'rectangular' | 'square' {
  if (row.opticalRole === 'slit') return 'rectangular';
  const shape = String(row._apertureShape || row.apertureShape || row.ApertureShape || '').trim().toLowerCase();
  if (['square', 'sq'].includes(shape)) return 'square';
  if (['rectangular', 'rectangle', 'rect', 'rec'].includes(shape)) return 'rectangular';
  if (shape === 'elliptical' || shape === 'ellipse' || positive(row.semiX) || positive(row.semiY)) return 'elliptical';
  return 'circular';
}

export function apertureFieldApplies(row: ApertureRow, field: ApertureField) {
  const shape = lensApertureShape(row);
  if (field === 'semidia') return shape === 'circular';
  return shape === 'elliptical' || shape === 'rectangular' || (shape === 'square' && field === 'semiX');
}

function positive(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Rectangular dimensions in the prescription are half sizes; imported widths are full sizes. */
export function apertureHalfSize(row: ApertureRow, axis: 'semiX' | 'semiY') {
  const square = lensApertureShape(row) === 'square';
  const x = axis === 'semiX' || square;
  const width = positive(row._apertureWidth ?? row.apertureWidth ?? row.apertureX ?? row.apertureWidthMm);
  const height = positive(row._apertureHeight ?? row.apertureHeight ?? row.apertureY ?? row.apertureHeightMm);
  const full = x ? width ?? (square ? height : undefined) : height;
  return positive(row[x ? 'semiX' : 'semiY']) ?? (full === undefined ? undefined : full / 2)
    ?? positive(row.semidia) ?? positive(row.__cooptActualSemidia);
}

/** Both JS and WASM tracers read the full clear width and height from projected rows. */
export function projectLensAperture(row: ApertureRow) {
  const shape = lensApertureShape(row);
  if (shape === 'circular') return;
  const x = apertureHalfSize(row, 'semiX');
  const y = apertureHalfSize(row, 'semiY');
  row._apertureShape = shape;
  if (shape === 'elliptical') {
    if (x !== undefined) row.semiX = x;
    if (y !== undefined) row.semiY = y;
  }
  if (x !== undefined) row._apertureWidth = 2 * x;
  if (y !== undefined) row._apertureHeight = 2 * y;
}

/** Match axis_aperture::outside_circle for rounding at the closed rim. */
export function outsideCircularAperture(radius: number, limit: number): boolean {
  return radius > limit && radius - limit > 16 * Number.EPSILON * limit;
}
