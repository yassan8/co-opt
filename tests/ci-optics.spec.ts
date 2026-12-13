import { test, expect, type Page } from '@playwright/test';
import { inputs, verifyMtf, verifyWave, waveCases } from '../diagnostics/ci/references.mjs';

const networkFailures = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }, info) => {
  if (!info.project.name.startsWith('desktop-offline-')) return;
  const failures: string[] = [];
  networkFailures.set(page, failures);
  const origin = new URL(info.project.use.baseURL!).origin;
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) failures.push(response.status() + ' ' + response.url());
  });
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
      failures.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
});
test.afterEach(async ({ page }, info) => {
  if (!info.project.name.startsWith('desktop-offline-')) return;
  expect(networkFailures.get(page)).toEqual([]);
  await expect(page.locator('#react-root')).not.toBeEmpty();
});

test('production Web MTF agrees with the reviewed CLI series', async ({ page }) => {
  await page.goto('./', { waitUntil:'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).coopt?.run === 'function');
  const response = await page.evaluate(async request =>
    (window as any).coopt.run({op:'mtf', ...request}), inputs());
  expect(response.ok, response.error).toBe(true);
  expect(verifyMtf(response.results[0].data).comparedValues).toBe(96);
});

test('saved-model API returns the expected wavefront and conditions for each field', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).coopt?.run === 'function');
  const { model } = inputs();
  const conditions = waveCases.map(row => row.conditions);
  const response = await page.evaluate(async request => (window as any).coopt.run(request), {
    steps: [{ op: 'inspect', model }, { op: 'wavefront-rms', model, conditions }],
  });
  expect(response.ok, response.error).toBe(true);
  expect(response.results[0].data.configurations.length).toBe(model.configurations.configurations.length);
  const results = response.results[1].data.results;
  expect(results).toHaveLength(waveCases.length);
  for (const [index, row] of results.entries()) {
    expect(row.rms.unit).toBe('waves');
    expect(row.conditions.field).toBe(conditions[index].field);
    expect(row.conditions.referenceSphere.mode).toBe('exit-pupil');
    expect(row.conditions.removedTerms).toEqual([]);
    verifyWave(row.rms.value, row.samples.valid, waveCases[index]);
  }
});
