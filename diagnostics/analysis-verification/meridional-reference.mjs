// Independent meridional reference for the spherical retrofocus fixture.
// Shoot *backwards* from the centre of its stop. The production solver
// starts in object space and searches for a ray that passes through the stop.
export function meridionalReference(rows, wavelength, fieldDeg) {
  const stop = rows.findIndex(row => row['object type'] === 'Stop');
  const z = [0, 0];
  for (let i = 1; i < rows.length; ++i) z.push(z[i] + Number(rows[i].thickness));
  // Index data in this saved prescription use nd/Vd, in micrometres.
  const d = 0.5875618, f = 0.4861327, c = 0.6562725;
  const index = rows.map(row => {
    const nd = Number(row.rindex);
    if (!nd) return 1;
    const half = (nd - 1) / (2 * Number(row.abbe));
    if (wavelength === d) return nd;
    if (wavelength === c) return nd - half;
    if (wavelength < f) return nd + half * (1/wavelength**2 - 1/d**2) / (1/f**2 - 1/d**2);
    throw new Error('Unknown reference wavelength');
  });
  function path(tilt, step) {
    let y = 0, axial = z[stop], angle = tilt;
    const clipped = [];
    for (let i = stop + step; i > 0 && i < rows.length; i += step) {
      const row = rows[i], radius = Number(row.radius);
      const dz = z[i] - axial, a = Math.cos(angle), b = Math.sin(angle);
      let distance = dz / a;
      if (Number.isFinite(radius)) {
        const h = (dz + radius)*b + y*a;
        distance = (dz + radius)*a - y*b - Math.sign(radius)*Math.sqrt(radius*radius - h*h);
      }
      axial += distance * a;
      y += distance * b;
      if (Math.abs(y) > Number(row.semidia)) clipped.push(i);
      const normal = Number.isFinite(radius) ? -Math.asin(y / radius) : 0;
      const ratio = step < 0 ? index[i] / index[i-1] : index[i-1] / index[i];
      angle = normal + Math.asin(ratio * Math.sin(angle - normal));
    }
    return { angle, y, clipped };
  }
  const target = fieldDeg * Math.PI / 180;
  let low = 0, high = 0.01;
  while (high < 1.55 && path(high, -1).angle < target) high += 0.01;
  for (let k = 0; k < 60; ++k) {
    const mid = (low + high) / 2;
    if (path(mid, -1).angle < target) low = mid; else high = mid;
  }
  const object = path(high, -1), image = path(high, 1);
  if (!(Math.abs(object.angle - target) < 1e-10 && Number.isFinite(image.y))) {
    throw new Error(`No reference ray at ${fieldDeg} degrees`);
  }
  return { imageY: image.y, clipped: [...object.clipped, ...image.clipped] };
}

// Linear ray transfer at the saved d-line indices, using reduced angle n*u.
export function paraxialFocalLength(rows) {
  let y = 1, reducedAngle = 0, n = 1;
  for (const row of rows.slice(1)) {
    const next = Number(row.rindex) || 1, radius = Number(row.radius);
    if (Number.isFinite(radius)) reducedAngle -= (next - n) * y / radius;
    y += Number(row.thickness) * reducedAngle / next;
    n = next;
  }
  return -1 / reducedAngle;
}

export function clearFourthSurface(rows) {
  if (Number(rows[4].semidia) !== 0.35) throw new Error('Unexpected aperture at surface 4');
  const copy = structuredClone(rows);
  copy[4].semidia = copy[4].__cooptExplicitApertureSemidia = 0.36;
  return copy;
}
