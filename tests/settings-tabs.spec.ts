import { expect, test } from '@playwright/test';
import { expandedTriplet } from './expanded-triplet';

test.use({locale: 'ja-JP'});

test('settings tabs and row height update existing editor tables without changing their data', async ({page}) => {
  page.on('dialog', dialog => dialog.accept());
  await page.goto('./', {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(data => window.__loadAllDataObjectIntoApp(data, {filename:'triplet.json'}), expandedTriplet());
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact:true });
  for (const name of ['光源スペクトル', '視野', '評価・制約']) {
    if (await nav.isVisible()) await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
  }

  const lens = page.locator('#design-intent-container .lens-sheet table').first();
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^干渉縞解析/}).click();
  const plane = page.frameLocator('iframe[src*="coherent-interferometer"]').locator('.plane-paths');
  const planeHeader = await plane.locator('thead').boundingBox();
  const planeInput = plane.locator('input[type=number]').first();
  const value = await planeInput.inputValue();
  const rows = [
    lens.locator('tbody tr').nth(1),
    plane.locator('tbody tr').first(),
    ...['光源スペクトル','視野','評価・制約'].map(name => page.getByRole('grid', {name,exact:true}).locator('tbody tr').first()),
  ];
  const measure = async () => Promise.all(rows.map(row => row.evaluate(el => Math.round(el.getBoundingClientRect().height))));
  const before = await measure();
  const original = await lens.textContent();
  const header = await lens.locator('thead').boundingBox();
  const open = () => page.getByRole('menubar').getByRole('button',{name:'設定', exact:true}).click();
  await open();
  const frame = page.frameLocator('iframe[data-coopt-window="settings"]');
  const tabs = frame.getByRole('tab');
  await expect(tabs).toHaveText(['表示', '計算', '瞳のガウス求積', '波面・OPD', 'ガラスマップ']);
  const height = frame.getByRole('spinbutton',{name:'行の高さ (px)'});
  await expect(height).toHaveValue('');
  for (const px of [20, 27, 72, 48]) {
    await height.fill(String(px));
    await expect.poll(measure).toEqual(rows.map(() => px));
  }
  await height.fill('999');
  await height.blur();
  await expect(height).toHaveValue('48');
  expect((await lens.locator('thead').boundingBox())!.height).toEqual(header!.height);
  expect((await plane.locator('thead').boundingBox())!.height).toEqual(planeHeader!.height);
  await expect(planeInput).toHaveValue(value);
  expect(await lens.textContent()).toBe(original);
  await tabs.first().press('ArrowRight');
  await expect(frame.getByRole('tabpanel',{name:'計算'})).toBeVisible();
  await tabs.nth(1).press('ArrowRight');
  await expect(frame.getByRole('tabpanel',{name:'瞳のガウス求積'})).toBeVisible();
  await tabs.nth(2).press('ArrowRight');
  await expect(frame.locator('input[name="opd-reference-mode"]').first()).toBeVisible();
  await tabs.nth(3).press('End');
  await expect(frame.getByRole('checkbox',{name:'SCHOTT'})).toBeVisible();
  await tabs.last().press('Home');
  await expect(height).toHaveValue('48');
  await height.fill('');
  await expect.poll(measure).toEqual(before);
  await height.fill('32');
  await expect.poll(measure).toEqual(rows.map(() => 32));

  await page.reload({waitUntil:'domcontentloaded'});
  await open();
  await expect(height).toHaveValue('32');
  await expect.poll(() => rows[0].evaluate(el => el.getBoundingClientRect().height)).toBe(32);
  await height.fill('');
  await expect(page.locator('html')).not.toHaveAttribute('data-editor-row-height', '');
});
