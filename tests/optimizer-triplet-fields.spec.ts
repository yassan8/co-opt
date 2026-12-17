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
  await page.locator('.win-tree-leaf').filter({ hasText: /^評価・制約$/ }).click();
  await page.waitForFunction(() => (window as any).systemRequirementsEditor?.getData?.().length === 27);
  const iter = frame.locator('input[type=number]').first();
  await iter.fill('4');
  await iter.press('Tab');
  await run.press('Enter');
  await expect(frame.locator('.optimize-progress-status')).toHaveText('完了', { timeout: 65_000 });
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

for (const method of ['kkt-sqp', 'kkt', 'kkt-sqp with glass', 'kkt-sqp with glass from all N-BK7']) test(`${method} optimize the eight-field sample and compare the accepted score with a fresh evaluation`, async ({ page }) => {
  test.setTimeout(150_000);
  page.on('dialog', d => d.accept());
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  const menu = page.getByRole('menu');
  const top = page.getByRole('menubar');
  await top.getByRole('button', { name: 'ファイル', exact: true }).click();
  await menu.getByRole('button', { name: /^サンプル/ }).click();
  await menu.getByRole('button', { name: 'Cooke Triplet Start.json', exact: true }).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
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
  const varyGlass = method.includes('with glass');
  const allBk7 = method.endsWith('all N-BK7');
  if (varyGlass) {
    await page.locator('.win-tree-leaf').filter({ hasText: /^光学系編集$/ }).click();
    const lens = page.getByRole('region', { name:'レンズデータエディタ', exact:true });
    for (const i of [1,3,6]) {
      const material = lens.getByRole('gridcell', { name:'S'+i+' 媒質', exact:true });
      await material.press('v');
      await expect(material).toHaveAttribute('data-control','V');
    }
    if (allBk7) {
      const center = lens.getByRole('gridcell', { name:'S3 媒質', exact:true });
      await center.press('F2');
      await center.locator('input').fill('N-BK7');
      await center.locator('input').press('Enter');
      for (const i of [1,3,6]) {
        const cell = lens.getByRole('gridcell', { name:'S'+i+' 媒質', exact:true });
        await expect(cell).toHaveText('N-BK7');
        await expect(cell).toHaveAttribute('data-control','V');
      }
      // Sample the rendered cell during the run. A final update on save would
      // otherwise mask a missing preview for the last material sweep.
      await lens.evaluate(editor => {
        const seen = { accepted: [] as string[], displayed: [] as string[] };
        (window as any).glassPreview = seen;
        const observer = new MutationObserver(() => {
          const cell = editor.querySelector('[role="gridcell"][aria-label="S3 媒質"][aria-readonly="true"]');
          const name = cell?.textContent?.trim();
          if (name && name !== seen.displayed.at(-1)) seen.displayed.push(name);
        });
        window.addEventListener('coopt:optimizer-lens-preview', (event:any) => {
          const { phase, configurations } = event.detail;
          if (phase === 'start') observer.observe(editor, { childList:true, characterData:true, subtree:true });
          if (phase === 'accepted') seen.accepted.push(configurations[0].opticalSubsystems[0].rows[3].material);
          if (phase === 'end') observer.disconnect();
        });
      });
    }
  }
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({ hasText: /^評価・制約$/ }).click();
  await page.waitForFunction(() => (window as any).systemRequirementsEditor?.getData().length === 4);
  await top.getByRole('button', { name: '最適化', exact: true }).click();
  const frame = page.frameLocator('iframe[src*="coopt_optimize_window"]');
  await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
  await expect(frame.locator('input[type=number]').first()).toHaveValue('10');
  if (allBk7) await frame.getByRole('checkbox', { name: /採択したステップ/ }).uncheck();
  if (method === 'kkt') {
    await frame.locator('.optimize-progress-field select').first().selectOption('kkt');
    await expect(frame.getByLabel('必須制約をALで守る')).toBeChecked();
  }
  await frame.locator('button[data-coopt-action=calculate]').press('Enter');
  await expect(frame.locator('.optimize-progress-status')).toHaveText('完了', { timeout: 115_000 });
  if (varyGlass) {
    const trials = await frame.locator('body').evaluate(el =>
      (el.ownerDocument.defaultView as any).OptimizationMVP.getLastProfile().counts.kktGlassEvaluations);
    expect(trials).toBeGreaterThanOrEqual(3);
    console.log({trials});
  }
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
  if (varyGlass) {
    const rows = saved.configurations.configurations[0].opticalSubsystems[0].rows;
    for (const i of [1,3,6]) expect(rows[i].lensCellControls.material.mode).toBe('V');
    if (allBk7) {
      expect(rows[3].material).not.toBe('N-BK7');
      const seen = await page.evaluate(() => (window as any).glassPreview);
      expect(seen.displayed).toContain(rows[3].material);
      expect(seen.accepted).toEqual(expect.arrayContaining(seen.displayed));
    }
    console.log({score,rms,materials:[1,3,6].map(i=>rows[i].material),
      constraints:evaluated.req.filter((r:any)=>r.sqpRole==='constraint').map((r:any)=>[r.operand,r.current,r.status])});
  }
  expect(rms).toBeCloseTo(objectives[0].current, 4);
  const total = evaluated.req.reduce((s:number,r:any)=>s+Number(r._contribution),0);
  expect(score).toBeCloseTo(total,5);
  expect(rms).toBeLessThan(40);
  expect(Math.max(...spots.map((r: any) => r.current))).toBeLessThan(70);
  for (const r of evaluated.req.filter((r: any) => r.sqpRole === 'constraint')) expect(r.status).toBe('OK');
});
