import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSavedInput } from '../diagnostics/analysis-verification/saved-input.mjs';

globalThis.addEventListener ??= () => {};
const { preloadRustRayTracingWasm } = await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
const { evaluateTransferWithTracer, mtfSpectrum } = await import('../evaluation/pupil-transfer.ts');

test('ImageHeight aiming uses chief-only probes and preserves full-pupil MTF', async () => {
  const config = parseSavedInput(await readFile('Examples/20260802_optimize_qcon_surf.json', 'utf8'));
  const wasm = await preloadRustRayTracingWasm();
  const source = config.source;
  const spectrum = mtfSpectrum(source, 'all');
  assert.equal(spectrum.length, 3);
  for (const field of [config.object[0], config.object.at(-1)]) {
    assert.equal(field.position.toLowerCase(), 'imageheight');
    const input = { rows: config.opticalSystem, source, field, spectrum,
      model: 'diffraction', sampling: 32, frequencies: [0, 10, 30] };
    let probes = 0, full = 0;
    const complete = [];
    const optimized = evaluateTransferWithTracer(input, json => {
      const result = wasm.run_native_opd_map_wasm_json(json);
      if (JSON.parse(json).pupilTransfer.chiefOnly) {
        assert.deepEqual(Object.keys(result), ['chief']);
        probes++;
      } else {
        assert.equal(result.axes.length, 2);
        complete.push({json, result});
        full++;
      }
      return result;
    });
    assert.ok(probes > 0);
    assert.equal(full, spectrum.length);
    const baseline = evaluateTransferWithTracer(input, json => {
      const request = JSON.parse(json);
      delete request.pupilTransfer.chiefOnly;
      return wasm.run_native_opd_map_wasm_json(JSON.stringify(request));
    });
    assert.deepEqual(optimized, baseline);
    // The intervening solves at the same stop and other wavelengths may
    // populate nearby launch seeds. Revisit the full spectra in reverse.
    for (const {json, result} of complete.reverse()) {
      assert.deepEqual(wasm.run_native_opd_map_wasm_json(json), result);
    }
  }
});
