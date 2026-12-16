import { expect, test } from '@playwright/test';

test.use({ locale: 'ja-JP' });

test('Chromatic focus compares two physical through-focus sections with one common reference', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).getWASMSystem?.()?.isWASMReady);
  page.on('dialog', d => d.type() === 'confirm' ? d.accept() : d.dismiss());
  const bar = page.getByRole('menubar');
  const menu = page.getByRole('menu');
  await bar.getByRole('button', { name: 'ファイル', exact: true }).click();
  await menu.getByRole('button', { name: /^サンプル/ }).click();
  await menu.getByRole('button', { name: /NIKKOR.*28-400/ }).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
  await page.waitForFunction(() => (window as any).loadSystemConfigurations?.().configurations.some((c: any) => c.name.startsWith('Wide')));

  await bar.getByRole('button', {name:'解析', exact:true}).click();
  await menu.getByRole('button',{name:'色収差マップ',exact:true}).first().click();
  const host=page.locator('iframe[src*="coopt_analysis=chromatic-focus"]').first();
  const frame=(await (await host.elementHandle())!.contentFrame())!;
  const show=frame.locator('button[data-coopt-action="calculate"]');
  await expect(show).toHaveText('表示');
  await frame.evaluate(()=>{
    (window as any).__cooptAnalysisReceive=(_:string,v:any)=>{
      (window as any).last=v.points.map((p:any)=>({
        field:p.field, backend:p.backend,
        lines:p.lines.map(({width,height,intensity,...line}:any)=>{
          const peak=intensity.reduce((a:number,b:number)=>Math.max(a,b),0);
          return {...line, peakValue:peak, valid:width*height===intensity.length && peak>0 && peak<1.00001};
        }),
      }));
    };
  });
  await show.click();
  await expect(frame.locator('canvas')).toHaveCount(2,{timeout:20000});
  await expect(frame.getByRole('img', {name:'倍率色収差マップ'})).toBeVisible();
  await expect(frame.getByRole('img', {name:'軸上色収差マップ'})).toBeVisible();
  const plots = frame.locator('.ca-frame');
  await expect(plots.locator('.ca-y')).toHaveText(['像面上の位置 (µm)', '像面上の位置 (µm)']);
  for (const plot of await plots.all()) {
    const label = plot.locator('.ca-y');
    await expect(label).toHaveCSS('text-orientation', 'sideways');
    const bottomToTop = await label.evaluate(el => {
      const range = document.createRange();
      const text = el.firstChild!;
      range.setStart(text, 0);
      range.setEnd(text, 1);
      const first = range.getBoundingClientRect().top;
      range.setStart(text, text.textContent!.length - 1);
      range.setEnd(text, text.textContent!.length);
      return first > range.getBoundingClientRect().top;
    });
    expect(bottomToTop).toBe(true);
    const ticks = plot.locator('.ca-ytick');
    await expect(ticks).toHaveText(['60', '30', '0', '-30', '-60']);
    const box = (await label.boundingBox())!;
    const image = (await plot.locator('canvas').boundingBox())!;
    expect(box.x).toBeGreaterThan(image.x + image.width);
    expect(box.y + box.height / 2).toBeCloseTo(image.y + image.height / 2, 0);
  }
  const credit = frame.locator('footer.ca-credit');
  await expect(credit).toHaveText('Inspired by @OptSalamander');
  await expect(credit.getByRole('link',{name:'@OptSalamander'})).toHaveAttribute('href','https://x.com/OptSalamander');
  await expect(credit.getByRole('link')).toHaveCount(1);
  await expect(credit).toBeInViewport();
  const [edge,axis]=await frame.evaluate(()=>(window as any).last);
  expect(edge.backend).toBe('rust-focus-section');
  expect(edge.field[1]).toBeCloseTo(21.633*0.7,7);
  expect(axis.field[1]).toBe(0);
  for (const p of [edge,axis]) {
    expect(p.lines).toHaveLength(3);
    for (const line of p.lines) {
      expect(line.valid).toBe(true);
      expect(line.reference).toEqual(p.lines[0].reference);
      expect(line.hits).toBeGreaterThan(0);
    }
  }
  expect(edge.lines[1].peak[1]).toBeLessThan(-5);
  expect(edge.lines[2].peak[1]).toBeGreaterThan(5);
  expect(axis.lines.every((l:any)=>l.peak[1]===0)).toBe(true);
  expect(Math.abs(axis.lines[1].peak[0]-axis.lines[2].peak[0])).toBeGreaterThan(10);
  const numeric=frame.locator('input[type=number]');
  // A clipped peak is a useful measurement with a range warning.
  await numeric.nth(1).fill('0.001');
  await numeric.nth(2).fill('1');
  await show.click();
  await expect(frame.locator('[data-coopt-warning]').first()).toContainText('範囲を広げて', {timeout:20000});
  await expect(frame.locator('.analysis-window-error,[role="alert"]')).toHaveCount(0);
  await expect(frame.locator('canvas')).toHaveCount(2);
  await numeric.nth(1).fill('0.2');
  await numeric.nth(2).fill('60');
  await numeric.first().fill('101');
  await show.click();
  await expect(frame.getByRole('alert')).toContainText('100以下');
  await expect(frame.locator('canvas')).toHaveCount(0);
  // Simulate a just-opened frame whose own source table is not ready.
  await frame.evaluate(() => { (window as any).getSourceRows = () => []; });
  await numeric.first().fill('50');
  await show.click();
  await expect(frame.locator('canvas')).toHaveCount(2,{timeout:20000});
  expect(await frame.evaluate(()=>(window as any).last[0].field[1])).toBeCloseTo(21.633/2,7);
});
