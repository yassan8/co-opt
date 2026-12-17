import { test, expect } from '@playwright/test';
import { densityToLines } from '../analysis/plane-wave-signal';

test('nonuniform spectral density is weighted by wavelength interval', () => {
  expect(densityToLines([450, 470, 500].map(wavelengthNm => ({ wavelengthNm, powerWPerNm: 1 })))
    .map(line => line.weight)).toEqual([10, 25, 15]);
});

test('plane wave synthesis supports adding paths, group separation and cancellation', async ({ context, page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  const panel = await context.newPage();
  await panel.goto('./?coopt_analysis_window=1&coopt_analysis=coherent-interferometer', { waitUntil: 'domcontentloaded' });
  const form = panel.locator('.plane-signal');
  await expect(form).toBeVisible();
  await expect(panel.locator('.calibrated-scan, .broadband-settings, .coherent-signal-controls')).toHaveCount(0);
  await expect(form.locator('canvas')).toHaveCount(0);
  await panel.evaluate(() => {
    (window as any).__cooptAnalysisReceive = (_name: string, result: any) => {
      (window as any).signalProbe = [result.minimum, result.maximum];
    };
  });
  const check = async (expected: number) => {
    await panel.evaluate(() => { (window as any).signalProbe = null; });
    await form.locator('[data-coopt-action="calculate"]').click();
    await panel.waitForFunction(() => !!(window as any).signalProbe);
    const values = await panel.evaluate(() => (window as any).signalProbe);
    expect(values[0]).toBeCloseTo(expected, 10);
    expect(values[1]).toBeCloseTo(expected, 10);
  };
  const row = form.locator('tbody tr').nth(1);
  const fields = row.locator('input');
  await fields.nth(5).fill('0');
  await check(4);
  await fields.nth(4).fill('180');
  await check(0);
  await expect.poll(() => form.locator('canvas').evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[0])).toBe(0);
  await fields.nth(1).fill('B');
  await check(2);
  await form.locator('fieldset > .scan-bar').last().locator('button').click();
  await check(5);
  await fields.nth(1).fill('1');
  await fields.nth(4).fill('0');
  await check(9);
  await panel.close();
});
