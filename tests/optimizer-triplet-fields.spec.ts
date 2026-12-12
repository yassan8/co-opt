import { expect, test } from '@playwright/test';
import { expandedTriplet } from './expanded-triplet';
import { exportProject } from './lens-sheet-helpers';

test.use({ locale: 'ja-JP' });

test('an open optimizer cannot reuse stale fields or overwrite the new ones', async ({ page }) => {
  test.setTimeout(100_000);
  const triplet = expandedTriplet();
  const previous = structuredClone(triplet);
  const config = previous.configurations.configurations[0];
  config.name = 'Previous';
  config.object = previous.object = config.fieldSets[0].rows =
    [previous.object[0], { ...previous.object[1], yHeightAngle: 21.6 }];
  previous.configurations.optimizationRules.runSettings.grid = 8;
  previous.source[0].wavelength = config.sourceSets[0].rows[0].wavelength = 0.475;

  page.on('dialog', dialog => dialog.accept());
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  const load = (model: any) => page.evaluate(data =>
    window.__loadAllDataObjectIntoApp(data, { filename: 'triplet.json' }), model);
  await load(previous);
  await page.getByRole('menubar').getByRole('button', { name: '最適化', exact: true }).click();
  const frame = page.frameLocator('iframe[src*="coopt_optimize_window"]');
  const grid = frame.locator('select[data-coopt-optimize-grid]');
  await expect(grid).toHaveValue('8');
  const run = frame.locator('button[data-coopt-action=calculate]');
  // This fixture deliberately retains references to missing fields.
  await run.press('Enter');
  await expect(frame.locator('body')).toContainText('視野 3 がありません');
  await load(triplet);
  await expect(grid).toHaveValue('32');
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
  if (await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({ hasText: /^設計要件$/ }).click();
  await page.waitForFunction(() => (window as any).systemRequirementsEditor?.getData?.().length === 27);
  const iter = frame.locator('input[type=number]').first();
  await iter.fill('4');
  await iter.press('Tab');
  await run.press('Enter');
  await expect(frame.locator('.optimize-progress-status')).toHaveText(/done/i, { timeout: 65_000 });
  // Cross the 5-second autosave interval with the original child frame still open.
  await page.waitForTimeout(5500);
  const saved = await exportProject(page);
  const final = saved.configurations.configurations[0];
  for (const fields of [saved.object, final.object, final.fieldSets[0].rows]) {
    expect(fields.map((r: any) => r.yHeightAngle)).toEqual(triplet.object.map((r: any) => r.yHeightAngle));
  }
  expect(final.sourceSets[0].rows.map((r: any) => r.wavelength)).toEqual(triplet.source.map((r: any) => r.wavelength));
  const spots = saved.systemRequirements.filter((r: any) => r.operand === 'SPOT_SIZE_ANNULAR');
  expect(spots).toHaveLength(24);
  expect(new Set(spots.map((r: any) => r.fieldScope + '/' + r.wavelengthScope)).size).toBe(24);
  for (const row of spots) {
    expect(row.current).toBeGreaterThan(0);
    expect(row.current).toBeLessThan(500);
  }
  await load(saved);
  await expect.poll(() => page.evaluate(() => (window as any).tableObject.getData().length)).toBe(8);
});

for (const method of ['kkt-sqp', 'kkt']) test(`${method} optimize the unmodified eight-field sample and compare the accepted score with a fresh evaluation`, async ({ page }) => {
  test.setTimeout(150_000);
  page.on('dialog', d => d.accept());
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  const menu = page.getByRole('menu');
  const top = page.getByRole('menubar');
  await top.getByRole('button', { name: 'ファイル', exact: true }).click();
  await menu.getByRole('button', { name: /^サンプル/ }).click();
  await menu.getByRole('button', { name: 'Cooke Triplet Start.json', exact: true }).click();
  await page.waitForFunction(() => (window as any).getActiveConfiguration?.().name.includes('トリプレット'));
  const expected = await page.evaluate(() => {
    const w = window as any;
    const heights = () => w.tableObject.getData().map((r: any) => r.yHeightAngle);
    w.acceptedHeights = [];
    window.addEventListener('coopt:optimizer-lens-preview', (event: any) => {
      if (event.detail.phase === 'accepted') w.acceptedHeights.push(heights());
    });
    return heights();
  });
  expect(expected).toHaveLength(8);
  expect(expected[7]).toBe(21.633);
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
  if (await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({ hasText: /^設計要件$/ }).click();
  await page.waitForFunction(() => (window as any).systemRequirementsEditor?.getData().length === 4);
  await top.getByRole('button', { name: '最適化', exact: true }).click();
  const frame = page.frameLocator('iframe[src*="coopt_optimize_window"]');
  await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
  await expect(frame.locator('input[type=number]').first()).toHaveValue('10');
  if (method === 'kkt') {
    await frame.locator('.optimize-progress-field select').first().selectOption('kkt');
    await expect(frame.getByLabel('設計要件の必須制約をALで守る')).toBeChecked();
  }
  await frame.locator('button[data-coopt-action=calculate]').press('Enter');
  await expect(frame.locator('.optimize-progress-status')).toHaveText(/done/i, { timeout: 115_000 });
  const accepted = await page.evaluate(() => (window as any).acceptedHeights);
  expect(accepted.length).toBeGreaterThan(0);
  for (const heights of accepted) expect(heights).toEqual(expected);
  const score = Number((await frame.locator('body').innerText()).match(/評価値\s*([0-9.]+)/)?.[1]);
  const saved = await exportProject(page);
  expect(saved.configurations.configurations[0].fieldSets[0].rows.map((r: any) => r.yHeightAngle)).toEqual(expected);
  const evaluated = await page.evaluate(async model => {
    const w = window as any;
    await w.__loadAllDataObjectIntoApp(model, { filename: 'optimized.json' });
    await w.systemRequirementsEditor.evaluateAndUpdateNow({ reason: 'reopen' });
    return { heights: w.tableObject.getData().map((r: any) => r.yHeightAngle), req: w.systemRequirementsEditor.getData(),
      cells:w.systemRequirementsEditor.getConditionResult(3).cells };
  }, saved);
  expect(evaluated.heights).toEqual(expected);
  const objectives = evaluated.req.filter((r: any) => r.sqpRole === 'objective');
  expect(objectives).toMatchObject([{operand:'SPOT_SIZE_ANNULAR',fieldScope:'ALL',wavelengthScope:'ALL'}]);
  const spots = evaluated.cells;
  expect(spots).toHaveLength(24);
  const rms = Math.sqrt(spots.reduce((s: number, r: any) => s + r.current ** 2, 0) / spots.length);
  expect(rms).toBeCloseTo(objectives[0].current, 4);
  expect(rms).toBeCloseTo(score, 2);
  expect(rms).toBeLessThan(40);
  expect(Math.max(...spots.map((r: any) => r.current))).toBeLessThan(70);
  for (const r of evaluated.req.filter((r: any) => r.sqpRole === 'constraint')) expect(r.status).toBe('OK');
});
