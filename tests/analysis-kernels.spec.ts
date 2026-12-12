import { test, expect } from '@playwright/test';

test('broadband camera pairs identical pupils by frequency and group; analysis kernels agree with scalar results', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async () => {
    const moduleAt = (path: string) => import(new URL(path, document.baseURI).href);
    const { preloadRustRayTracingWasm, synthesizeDetectorLinearOpdCameraRaster,
      prepareMultiFieldPsfImage, calculateMultiFieldPsfOpdRmsUm, sensitivityContributionFractions
    } = await moduleAt('tests/analysis-kernel-fixture.ts');
    const api = await preloadRustRayTracingWasm();
    const sample = (routeId: string, wavelengthNm: number, phase = 0, coherenceGroupId = 'g') => ({
      routeId, wavelengthNm, frequencyHz: 299792458e9 / wavelengthNm,
      coatingPhaseRad: phase, coherenceGroupId, opticalPathLengthMm: 10,
      fieldRe: 1, fieldIm: 0, pixelX: 0, pixelY: 0,
      detectorDelaySlopeMmPerMm: 0.002, lineIndex: 0, sourceId: 'a',
    });
    const fields = [
      sample('r', 460), sample('r', 640), sample('r', 460, 1, 'other'),
      sample('m', 460), sample('m', 640, Math.PI), sample('m', 640, 0, 'unpaired'),
    ];
    const camera = (spectralFields: any[]) => synthesizeDetectorLinearOpdCameraRaster({
      spectralFields, measurementRouteId: 'm', referenceRouteId: 'r',
      detector: { pixelCountX: 1, pixelCountY: 301, pixelPitchUm: 5, exposureTimeS: 0.01 },
      cameraXMin: 0, cameraXMax: 0, integratePixelResponse: true,
    });
    const psf = [[1, 0, 0.2], [0.4, 0.1, 0]];
    const compute = () => ({
      camera: camera(fields),
      image: prepareMultiFieldPsfImage(psf, null, 'pseudo', true),
      rms: calculateMultiFieldPsfOpdRmsUm(psf, [[1, 1, 0], [1, 0, 0]]),
      contribution: sensitivityContributionFractions([{ parameterId: 'a', impact: 3 }, { parameterId: 'b', impact: 4 }]),
    });
    const names = ['accumulate_fringe_modes', 'analysis_moments', 'sensitivity_rss', 'intensity_rgba'];
    const calls = new Set<string>();
    const original = names.map(name => api[name]);
    names.forEach((name, i) => { api[name] = (...args: any[]) => { calls.add(name); return original[i](...args); }; });
    const native = compute();
    const first = camera([fields[0], fields[3]]);
    const second = camera([fields[1], fields[4]]);

    const scalar = (() => {
      try { names.forEach(name => { api[name] = undefined; }); return compute(); }
      finally { names.forEach((name, i) => { api[name] = original[i]; }); }
    })();
    const error = (a: ArrayLike<number>, b: ArrayLike<number>) =>
      Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i]) / Math.max(1, Math.abs(v))));
    return {
      loaded: names.every(name => calls.has(name)) && typeof api.project_scan_band === 'function',
      pairs: native.camera.pairedSampleCount, modes: native.camera.spectralModeCount,
      sum: error(native.camera.powerWPerPixel, first.powerWPerPixel.map((v: number, i: number) => v + second.powerWPerPixel[i])),
      power: error(native.camera.powerWPerPixel, scalar.camera.powerWPerPixel),
      electrons: error(native.camera.electronsPerPixel, scalar.camera.electronsPerPixel),
      color: error(native.image.rgba, scalar.image.rgba),
      center: [native.image.intensityCenter, scalar.image.intensityCenter],
      rms: native.rms - scalar.rms,
      rss: [native.contribution, scalar.contribution],
    };
  });
  expect(result.loaded).toBe(true);
  expect(result.pairs).toBe(2);
  expect(result.modes).toBe(2);
  for (const diff of [result.power, result.electrons, result.sum, Math.abs(result.rms)]) expect(diff).toBeLessThan(1e-11);
  expect(result.color).toBe(0);
  expect(result.center[0]).toEqual(result.center[1]);
  expect(result.rss[0]).toEqual(result.rss[1]);
});
