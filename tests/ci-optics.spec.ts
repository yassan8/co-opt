import { test, expect } from '@playwright/test';
import { inputs, verifyMtf } from '../diagnostics/ci/references.mjs';

test('production Web MTF agrees with the reviewed CLI series', async ({ page }) => {
  await page.goto('./', { waitUntil:'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).coopt?.run === 'function');
  const response = await page.evaluate(async request =>
    (window as any).coopt.run({op:'mtf', ...request}), inputs());
  expect(response.ok, response.error).toBe(true);
  expect(verifyMtf(response.results[0].data).comparedValues).toBe(96);
});
