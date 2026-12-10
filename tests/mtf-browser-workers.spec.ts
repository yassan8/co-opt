import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('Through-Focus MTF uses Web Workers when Rayon is unavailable and preserves both curves', async ({ page }) => {
  const design = JSON.parse(readFileSync(resolve('Examples/20260802_optimize_qcon_surf.json'), 'utf8'));
  const mtfWorkers: string[] = [];
  page.on('worker', worker => {
    if (worker.url().includes('tfmtf-wasm-worker')) mtfWorkers.push(worker.url());
  });
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  const { serial, parallel, hardware } = await page.evaluate(async project => {
    const host = window as any;
    await host.__loadAllDataObjectIntoApp(project, { filename: '20260802_optimize_qcon_surf.json' });
    host.__COOPT_MTF_ENABLE_RAYON = false;
    const input = { objectIndex: 1, wavelengths: [0.475, 0.55, 0.625], samplingSize: 32,
      defocusMinMm: -0.02, defocusMaxMm: 0.02, steps: 5, targetFrequencyLpmm: 20 };
    const NativeWorker = host.Worker;
    let serial;
    try {
      host.Worker = undefined;
      serial = await host.runDesktopNativeThroughFocusMtfForPopup(input);
    } finally {
      host.Worker = NativeWorker;
    }
    const parallel = await host.runDesktopNativeThroughFocusMtfForPopup(input);
    return { serial, parallel, hardware: navigator.hardwareConcurrency };
  }, design);

  expect(mtfWorkers.length).toBeGreaterThanOrEqual(Math.min(2, hardware || 1));
  expect(parallel.xAxis).toEqual(serial.xAxis);
  expect(parallel.xAxis).toHaveLength(5);
  expect(parallel.series.map((s: any) => s.wavelengthUm)).toEqual([0.475, 0.55, 0.625]);
  for (const [i, series] of parallel.series.entries()) {
    for (const axis of ['mtfSagittal', 'mtfTangential']) {
      expect(series[axis]).toHaveLength(5);
      series[axis].forEach((value: number, j: number) => {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeCloseTo(serial.series[i][axis][j], 7);
      });
    }
  }
});
