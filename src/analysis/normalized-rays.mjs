// Normalized entrance-pupil samples, in mm, for centered systems at infinity.
// The caller supplies the refractive index at each requested wavelength.
// Rays are traced by co-opt's production Rust/WASM prescription tracer.
export function paraxialAtInfinity(core, rows, stop, aperture) {
  let sign = 1, before = 1;
  const steps = Float64Array.from(rows.flatMap(row => {
    // Unfold each reflection for the propagation convention of requirement_paraxial.
    if (row.material === 'MIRROR') sign *= -1;
    const after = row.__cooptResolvedRindex * sign;
    const power = (after - before) / Number(row.radius);
    before = after;
    return [power, row.thickness * sign, Math.abs(after)];
  }));
  const solve = diameter => {
    const v = core.requirement_paraxial(steps, stop - 1, diameter, 0, 0);
    if (v.length !== 18 || !v.every(Number.isFinite)) throw new Error('Invalid paraxial solution');
    return v;
  };
  const unit = solve(1);
  const diameter = aperture.epd ?? Math.abs(unit[1]) / aperture.fno;
  if (!(diameter > 0 && Number.isFinite(diameter))) throw new Error('Aperture required');
  const stopDiameter = diameter / Math.abs(unit[11]);
  const v = solve(stopDiameter);
  const focalOffset = v[2] - rows.at(-1).thickness * sign;
  // EXPP in the requirements kernel refers to paraxial focus. Here the reference
  // is the prescribed image plane, including residual defocus.
  return {
    efl: v[1], epd: v[9], enpp: v[10], expd: v[7], expp: v[8] + focalOffset,
    fno: v[14], bfp: focalOffset, h2: focalOffset - v[1], stopDiameter,
  };
}

// Signed lens-unit Seidel sums (not the normalized polynomial coefficients).
export function dimensionalSeidel(profile, { epd, enpp }, fieldDeg, primary) {
  // Meridional paraxial marginal (h,u) and chief (b,v) rays, measured at each
  // vertex. Signed indices leave the global z axis fixed after a reflection.
  let h = epd / 2, u = 0, v = Math.tan(fieldDeg * Math.PI / 180), b = -enpp * v;
  const invariant = -h * v;
  let n = 1, dispersion = 0;
  const sums = [0, 0, 0, 0, 0];
  let axial = 0, lateral = 0;
  for (const row of profile) {
    const c = 1 / Number(row.radius), sign = Math.sign(n) * (row.material === 'MIRROR' ? -1 : 1);
    const m = sign * row.indices[primary];
    const d = sign * (row.indices[0] - row.indices.at(-1));
    const A = n * (u + c * h), B = n * (v + c * b);
    const U = A / m - c * h, V = B / m - c * b;
    const delta = h * (U / m - u / n);
    const conic = -(m - n) * (row.conic || 0) * c ** 3;
    sums[0] += A * A * delta + conic * h ** 4;
    sums[1] += A * B * delta + conic * b * h ** 3;
    sums[2] += B * B * delta + conic * b ** 2 * h ** 2;
    sums[3] += invariant ** 2 * c * (1 / m - 1 / n);
    sums[4] += A * B * b * (V / m - v / n) - invariant * (V ** 2 - v ** 2) + conic * h * b ** 3;
    const chromatic = h * (d / m - dispersion / n);
    axial += A * chromatic;
    lateral += B * chromatic;
    h += row.thickness * U;
    b += row.thickness * V;
    u = U;
    v = V;
    n = m;
    dispersion = d;
  }
  if (profile[0].indices.length > 1) sums.push(-axial / (n * u ** 2), lateral / (n * u));
  return sums;
}

export function launchPupilRays(core, rows, pupil, wl, samples) {
  const launch = new Float64Array(samples.length * 6);
  const start = -Math.max(5, pupil.epd);
  for (let i = 0; i < samples.length; i++) {
    const [deg, px, py] = samples[i];
    const a = deg * Math.PI / 180;
    launch.set([px * pupil.epd / 2, py * pupil.epd / 2 - (pupil.enpp - start) * Math.tan(a),
      start, 0, Math.sin(a), Math.cos(a)], i * 6);
  }
  const result = core.trace_sequential_group_with_rows_json(JSON.stringify(rows), launch, samples.length, wl, 1, 'front', 1);
  return samples.map((_, i) => {
    const v = result.subarray(8 * i, 8 * i + 8);
    if (v[0] !== 1 || !v.every(Number.isFinite)) throw new Error('Lost ray ' + i + ' at ' + wl + ' µm: ' + Array.from(v));
    return [v[2], v[3], v[5], v[6]];
  });
}

export function hexapolarPupil(rings) {
  if (!Number.isInteger(rings) || rings < 1 || rings > 256) throw new Error('Invalid hexapolar ring count');
  const points = [[0, 0]];
  for (let j = 1; j <= rings; j++) for (let k = 0; k < 6 * j; k++) {
    const a = k * Math.PI / (3 * j);
    points.push([j * Math.cos(a) / rings, j * Math.sin(a) / rings]);
  }
  return points;
}

export function spotRadii(hits, keep, center = hits[0]) {
  const [x0, y0] = center;
  let max = 0, sum = 0, count = 0;
  hits.forEach(([x, y], i) => {
    if (!keep[i]) return;
    const r = Math.hypot(x - x0, y - y0);
    max = Math.max(max, r);
    sum += r * r;
    count++;
  });
  if (!count) throw new Error('No transmitted spot rays');
  return [count, Math.sqrt(sum / count), max];
}
