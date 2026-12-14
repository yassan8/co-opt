import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as wasm from '../../rust-wasm/pkg/surface_origins.js';

// Fixed entrance frames isolate the optical kernels from the path-dependent
// optimizer and its warm starts. Use the same central rays and aperture limits.
export const spotRequests = JSON.parse(readFileSync(new URL('cooke-spot-frames.json', import.meta.url))).requests;

export function verifySpotKernels(results) {
  assert.equal(results.length, spotRequests.length);
  wasm.initSync({ module: readFileSync(new URL('../../rust-wasm/pkg/surface_origins_bg.wasm', import.meta.url)) });
  let fields = 0, maxRmsUm = 0, maxAbsoluteDelta = 0;
  for (const [index,r] of spotRequests.entries()) {
    const result = results[index];
    const floats = values => Float64Array.from(values);
    const params = Float64Array.from(r.params,
      (x,i) => x ?? ([0,12,17].includes(i % 24) ? Infinity : NaN));
    const ref = wasm.optimizer_spots_with_jacobian(
      r.grid, floats(r.fields), r.count, r.rings, r.stop, r.stopOnly, r.wavelength, Int32Array.from(r.meta),
      params, floats(r.positions), floats(r.inv), floats(r.rotations), Int32Array.from(r.keys));
    const stride = 7 + 4*r.keys.length;
    assert.equal(result.backend, 'native-rust-spot-rayon');
    assert.ok(result.rayonWorkersObserved > 0 && result.rayonWorkersObserved <= result.jobs);
    assert.equal(result.jobs, 8);
    assert.equal(ref.length, 8 * stride);
    assert.equal(result.values.length, ref.length);
    for (const [j,current] of result.values.entries()) {
      const pos = j % stride;
      assert.ok(Number.isFinite(current));
      const delta = Math.abs(current-ref[j]);
      if (pos === 0 || pos === stride-1) assert.equal(current, ref[j], 'ray count or off-target count');
      if (pos === 1) { fields++; maxRmsUm = Math.max(maxRmsUm,delta); }
      assert.ok(delta <= 1e-7 + 1e-9 * Math.abs(ref[j]),
        'spot IPC/WASM mismatch at wavelength ' + r.wavelength + ', element ' + j);
      maxAbsoluteDelta = Math.max(maxAbsoluteDelta, delta);
    }
  }
  assert.equal(fields,24);
  return { fields, maxRmsUm, maxAbsoluteDelta };
}
