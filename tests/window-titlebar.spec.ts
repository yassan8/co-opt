import { expect, test, type Locator } from '@playwright/test';

async function verifyTitlebar(bar: Locator, names: string[]) {
  const controls = bar.getByRole('button');
  await expect(controls).toHaveCount(names.length);
  const title = (await bar.locator('.win-mdi-title').boundingBox())!;
  const frame = (await bar.boundingBox())!;
  let previousRight = title.x + title.width;
  for (const [index, name] of names.entries()) {
    const button = controls.nth(index);
    await expect(button).toHaveAccessibleName(name);
    await expect(button).toHaveAttribute('title', name);
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThan(previousRight);
    previousRight = box.x + box.width;
    const glyph = (await button.locator('svg path').boundingBox())!;
    expect(Math.abs((glyph.y + glyph.height / 2) - (box.y + box.height / 2))).toBeLessThan(0.5);
    expect(Math.abs((glyph.x + glyph.width / 2) - (box.x + box.width / 2))).toBeLessThan(0.5);
    expect(box.height).toBe(30);
  }
  expect(title.x - frame.x).toBeLessThan(15);
  expect(frame.x + frame.width - previousRight).toBeLessThan(15);
}

for (const locale of ['en-US', 'ja-JP']) {
  test.describe(locale, () => {
    test.use({ locale, viewport: { width: 1340, height: 900 } });
    test('window actions preserve content, bounds and keyboard access', async ({ page }) => {
      const ja = locale === 'ja-JP';
      const collapse = ja ? 'ウィンドウを折りたたむ' : 'Collapse window';
      const expand = ja ? 'ウィンドウを展開する' : 'Expand window';
      const maximize = ja ? 'ウィンドウを最大化' : 'Maximize window';
      const restore = ja ? '元のサイズに戻す' : 'Restore window size';
      const close = ja ? '閉じる' : 'Close';
      const names = [collapse, maximize, close];
      await page.goto('./');
      await page.getByRole('button', { name: ja ? '設定' : 'Settings', exact: true }).click();
      const win = page.locator('.win-mdi-window').filter({ has: page.locator('iframe[src*="coopt_settings_window"]') });
      const bar = win.locator('.win-mdi-titlebar');
      const action = (name: string) => bar.getByRole('button', { name, exact: true });
      const settings = win.frameLocator('iframe');
      const toggle = settings.getByRole('checkbox', { name: ja ? 'ダークモードを使う' : 'Enable Dark Mode' });
      await expect(toggle).toBeVisible();
      const documentStart = await settings.locator('html').evaluate(el => el.ownerDocument.defaultView!.performance.timeOrigin);
      const original = await win.boundingBox();
      for (const dark of [false, true]) {
        await toggle.setChecked(dark);
        await expect(page.locator('html')).toHaveClass(dark ? /dark-mode/ : /^(?!.*dark-mode)/);
        await verifyTitlebar(bar, names);
        await action(collapse).focus();
        await action(collapse).press('Space');
        await expect(action(expand)).toHaveAttribute('aria-expanded', 'false');
        await expect(win.locator('iframe')).toBeHidden();
        expect((await win.boundingBox())!.height - (await bar.boundingBox())!.height).toBeLessThanOrEqual(2);
        await action(expand).press('Enter');
        await expect(toggle).toBeVisible();
        expect(await settings.locator('html').evaluate(el => el.ownerDocument.defaultView!.performance.timeOrigin)).toBe(documentStart);
        expect(await win.boundingBox()).toEqual(original);
        await action(maximize).click();
        await expect(win).toHaveClass(/is-maximized/);
        await action(collapse).click();
        await action(restore).click();
        await expect(toggle).toBeVisible();
        expect(await win.boundingBox()).toEqual(original);
      }
      await action(close).click();
      await expect(win).toHaveCount(0);

      await page.getByRole('button', { name: ja ? 'ナビゲーターを開く' : 'Open navigator' }).click();
      const group = page.locator('.win-tree-group-label', { hasText: ja ? '作業領域' : 'Workspace' });
      if (!(await group.evaluate(el => el.classList.contains('is-open')))) await group.click();
      const leaf = (name: string) => page.locator('.win-tree-leaf').getByText(name, { exact: true })
        .or(page.locator('.win-tree-leaf').filter({ hasText: new RegExp('^' + name + '$') })).first();
      await leaf(ja ? '光学系編集' : 'Design Intent').click();
      await page.getByRole('button',{name:ja?'構成比較':'Configuration comparison',exact:true}).click();
      const editor = page.locator('.win-mdi-window--configuration');
      await verifyTitlebar(editor.locator('.win-mdi-titlebar'), names);
      await editor.getByRole('button', { name: collapse, exact: true }).click();
      await editor.getByRole('button', { name: maximize, exact: true }).click();
      await expect(editor.locator('.win-mdi-content')).toBeVisible();
      await editor.getByRole('button', { name: restore, exact: true }).click();
      await editor.getByRole('button', { name: close, exact: true }).click();
      await expect(editor).toHaveCount(0);
      const consoleName = ja ? 'システムコンソール' : 'System Console';
      await page.getByRole('button', { name: ja ? 'ナビゲーターを開く' : 'Open navigator' }).click();
      await leaf(consoleName).click();
      const consoleBar = page.locator('.win-mdi-titlebar').filter({ has: page.getByText(consoleName, { exact: true }) });
      await verifyTitlebar(consoleBar, [collapse, maximize]);
    });
  });
}
