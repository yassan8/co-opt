import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('history arrows undo one lens edit per click and stay in sync with Edit and shortcuts', async ({page}, info) => {
  await page.addInitScript(() => {
    // BrowserContext init scripts also run inside sandboxed external frames.
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('coopt.ui.language', 'ja');
  });
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function');
  const model = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json', 'utf8'));
  await page.evaluate(data => window.__loadAllDataObjectIntoApp(data, {filename:'triplet.json'}), model);
  const menu = page.getByRole('menubar');
  const arrows = menu.locator('.app-shell__history');
  const undo = arrows.getByRole('button', {name:'元に戻す'});
  const redo = arrows.getByRole('button', {name:'やり直す'});
  await expect(arrows.locator('svg')).toHaveCount(2);
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  const cell = page.locator('.di-lens-body table:visible tbody tr').nth(1).locator('[data-column="Thickness (mm)"]');
  const edit = async (value: string) => {
    await cell.focus();
    await cell.press('F2');
    const input = cell.getByRole('textbox');
    await input.fill(value);
    await input.press('Enter');
    await expect(cell).toHaveText(value);
  };
  await expect(cell).toHaveText('5');
  await edit('6');
  await edit('7');
  await undo.click();
  await expect(cell).toHaveText('6');
  await expect(redo).toBeEnabled();
  await menu.screenshot({path:info.outputPath('arrows.png')});
  await undo.click();
  await expect(cell).toHaveText('5');
  await expect(undo).toBeDisabled();
  await redo.click();
  await expect(cell).toHaveText('6');
  await menu.getByRole('button',{name:'編集',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'やり直す'}).click();
  await expect(cell).toHaveText('7');
  await expect(redo).toBeDisabled();
  await page.keyboard.press('Control+z');
  await expect(cell).toHaveText('6');
  await expect(redo).toBeEnabled();
  await edit('8');
  await expect(redo).toBeDisabled();
  await undo.click();
  await expect(cell).toHaveText('6');
});

test('both arrows stay together on narrow screens and have keyboard labels in dark mode', async ({page}, info) => {
  await page.addInitScript(() => {
    // BrowserContext init scripts also run inside sandboxed external frames.
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('coopt.ui.language','en');
    localStorage.setItem('coopt.darkMode','true');
  });
  await page.goto('./',{waitUntil:'domcontentloaded'});
  const menu = page.getByRole('menubar');
  const pair = menu.locator('.app-shell__history');
  await expect(pair.getByRole('button',{name:'Undo'})).toHaveAttribute('title', /Ctrl\+Z/);
  await expect(pair.getByRole('button',{name:'Redo'})).toHaveAttribute('title', /Ctrl\+Y/);
  for (const width of [800, 501, 360, 320]) {
    await page.setViewportSize({width,height:600});
    await expect(pair).toBeInViewport({ratio:1});
    const [a,b] = await pair.getByRole('button').evaluateAll(elements => elements.map(el => {
      const {x,y,width,height} = el.getBoundingClientRect();
      return {x,y,width,height};
    }));
    expect(a.y).toBe(b.y);
    expect(a.x+a.width).toBeLessThanOrEqual(b.x);
    expect(Math.min(a.height,a.width,b.height,b.width)).toBeGreaterThanOrEqual(24);
    await menu.screenshot({path:info.outputPath('dark-'+width+'.png')});
  }
});
