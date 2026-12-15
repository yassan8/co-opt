import { readFileSync } from 'node:fs';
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

test('Wide field curvature follows image height in both aberration diagrams', async ({ page }) => {
  const filename = 'Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
  const model = JSON.parse(readFileSync(filename, 'utf8'));
  const wide = model.configurations.configurations.find(c => c.id === model.configurations.activeConfigId);
  expect(wide.name).toMatch(/^Wide/);
  expect(wide.object.at(-1)).toMatchObject({ position: 'ImageHeight', yHeightAngle: 21.633 });
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && (window as any).coopt?.version === 1);
  const [single, combined, dense, edge] = await page.evaluate(async model => {
    const reply = await (window as any).coopt.run({ model, timeoutMs: 120000, steps: [
      { op: 'analyze', name: 'astigmatism' },
      { op: 'analyze', name: 'integrated-aberration' },
      { op: 'analyze', name: 'astigmatism', options: [
        { target: { css: '#analysis-astig-point-count' }, value: 201 },
      ] },
    ] });
    if (!reply.ok) throw Error(reply.error);
    // The parent window performs the integrated calculation for the analysis iframe.
    // Check actual kernel receipts, including the calls that carry native worker counts.
    for (const {data} of reply.results.slice(0, 2)) {
      for (const stage of ['Ray aiming', 'Ray tracing']) {
        if (!data.execution.steps.some((s: any) => s.stage === stage && s.engine === 'rust-wasm')) {
          throw Error(stage + ' missing in ' + JSON.stringify(data.execution));
        }
      }
    }
    // Cropping the field range must not redefine the detector reference.
    const active = model.configurations.configurations.find(c => c.id === model.configurations.activeConfigId);
    model.object = active.object = active.fieldSets[0].rows = active.object.slice(-2);
    const cropped = await (window as any).coopt.run({ model, timeoutMs: 120000, steps: [
      { op: 'analyze', name: 'astigmatism', options: [
        { target: { css: '#analysis-astig-point-count' }, value: 2 },
      ] },
    ] });
    if (!cropped.ok) throw Error(cropped.error);
    return [...reply.results, ...cropped.results].map(({data}: any, i: number) => data.plots[0].data
      .filter((t: any) => i !== 1 || t.xaxis === 'x2')
      .map((t: any) => ({ x: t.x, y: t.y, dash: t.line.dash })));
  }, model);
  expect(single).toHaveLength(6);
  expect(combined).toHaveLength(6);
  expect(dense).toHaveLength(6);
  for (const [i, curve] of single.entries()) {
    // F, d and C, each with meridional and sagittal focus positions in mm.
    expect(curve.dash).toBe(i % 2 ? 'solid' : 'dash');
    expect(combined[i].dash).toBe(curve.dash);
    expect(curve.x).toHaveLength(51);
    expect(new Set(curve.x).size).toBe(curve.x.length);
    expect(combined[i].y).toEqual(curve.y);
    expect(edge[i].y).toHaveLength(2);
    expect(edge[i].y[0]).toBeCloseTo(18.542571429, 8);
    expect(edge[i].x[1]).toBeCloseTo(curve.x.at(-1), 8);
    expect(dense[i].x).toHaveLength(201);
    for (const [k, value] of curve.x.entries()) {
      expect(curve.y[k]).toBeCloseTo(k * 21.633 / 50, 10);
      expect(combined[i].x[k]).toBeCloseTo(value, 8);
      expect(dense[i].x[4 * k]).toBeCloseTo(value, 8);
    }
    const values: number[] = dense[i].x;
    expect(values.every(Number.isFinite)).toBe(true);
    const steps = values.slice(1).map((x, j) => Math.abs(x - values[j]));
    expect(Math.min(...steps)).toBeGreaterThan(1e-12);
    // Even after correcting the object angles, discrete bundle rescaling
    // caused a >0.1 mm step near 16.65 mm. The steep rim is outside this span.
    expect(Math.max(...steps.slice(140, 170))).toBeLessThan(0.012);
  }
  // Independent full paths: secant solve on actual detector height,
  // 34 rim bisections, 13 rays per semi-fan, then the least-squares
  // intersection relative to the d-line chief. Units are mm.
  for (const [index, m, s] of [[0, -0.10949988, -0.10949988], [100, -0.03045683, -0.11594715],
    [160, -0.07582470, -0.06274890], [198, -0.15838685, 0.05221013], [200, -0.04282962, 0.06353688]]) {
    expect(Math.abs(dense[2].x[index] - m)).toBeLessThan(1e-5);
    expect(Math.abs(dense[3].x[index] - s)).toBeLessThan(1e-5);
  }
});
