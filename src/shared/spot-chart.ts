// Spot charts use the original field setting (before image-height aiming).
export function spotFieldTitle(row: Record<string, any>, index: number): string {
  const id = Number(row.id ?? row.objectId);
  const name = 'Field ' + (Number.isInteger(id) && id > 0 ? id : index + 1);
  const type = String(row.position ?? row.objectType ?? '').toLowerCase().replace(/[\s_-]/g, '');
  const angle = type === 'angle' || type === 'point';
  const image = type === 'imageheight' || type === 'imageheigth';
  const kind = angle ? 'Field Angle' : image ? 'Image Height' : 'Object Height';
  const x = row.xHeightAngle ?? row.objectXHeightAngle ?? row.xAngle ?? row.x ?? row.X;
  const y = row.yHeightAngle ?? row.objectYHeightAngle ?? row.yAngle ?? row.y ?? row.Y ?? row.angle;
  if (x == null && y == null) return name;
  const format = (n: number) => String(Math.abs(n) < 0.001 ? Number(n.toPrecision(3)) : Number(n.toFixed(3)));
  const a = Number(x ?? 0), b = Number(y ?? 0);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return name;
  const value = a === 0 ? format(b) : 'X ' + format(a) + ' / Y ' + format(b);
  return name + ' · ' + kind + ' ' + value + (angle ? '°' : ' mm');
}

export const spotDot = { size: 2, symbol: 'dot', opacity: 0.85 };

// Reserve space in pixels for the heading, both sets of ticks and the units.
// Pick the arrangement with the largest square plots. Scroll below the minimum.
export function spotGrid(width: number, height: number, count: number, top: number) {
  const left = 68, right = 20, above = 28, below = 49, minSide = 118;
  const maxColumns = Math.max(1, Math.min(count, Math.floor(width / (minSide + left + right))));
  let columns = 1, rows = count, best = 0;
  for (let n = 1; n <= maxColumns; n++) {
    const lines = Math.ceil(count / n);
    const size = Math.min(width / n - left - right, Math.max(minSide, (height - top) / lines - above - below));
    if (size > best || (size === best && lines < rows)) {
      columns = n;
      rows = lines;
      best = size;
    }
  }
  const minHeight = Math.ceil(top + rows * (minSide + above + below));
  const w = width / columns, h = (Math.max(minHeight, height) - top) / rows;
  return {
    minHeight,
    rect: (i: number) => ({
      left: (i % columns) * w + left, top: top + Math.floor(i / columns) * h + above,
      width: Math.max(1, w - left - right), height: h - above - below,
    }),
  };
}

// Rounding down ensures labels on both sides of zero even for small plots.
export function spotTickStep(span: number, pixels: number) {
  const halfSteps = Math.min(5, Math.max(1, Math.floor(pixels / 120)));
  const max = span / (2 * halfSteps);
  const unit = 10 ** Math.floor(Math.log10(max));
  return ([5, 2.5, 2, 1].find(v => v * unit <= max) ?? 1) * unit;
}
