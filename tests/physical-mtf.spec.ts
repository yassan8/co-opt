import { expect, test, type Frame } from '@playwright/test';

test.use({ locale: 'ja-JP' });

test('NIKKOR wide: the two diffraction MTF windows share aim, pupil and complex spectrum', async ({ page }) => {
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
  const open = async (id: string, name: RegExp) => {
    await bar.getByRole('button', { name: '解析', exact: true }).click();
    await menu.getByRole('button', { name }).first().click();
    const iframe = page.locator(`iframe[src*="coopt_analysis=${id}"]`).first();
    const frame = (await (await iframe.elementHandle())!.contentFrame())!;
    await frame.waitForSelector('button[data-coopt-action="calculate"]');
    await frame.evaluate(() => {
      (window as any).__cooptAnalysisReceive = (_: string, v: any) => (window as any).measured = v;
    });
    return frame;
  };
  const run = async (frame: Frame) => {
    await frame.evaluate(() => (window as any).measured = null);
    await frame.locator('button[data-coopt-action="calculate"]').click();
    await frame.waitForFunction(() => (window as any).measured || document.querySelector('.analysis-window-error'));
    expect(await frame.locator('.analysis-window-error').allTextContents()).toEqual([]);
    return frame.evaluate(() => (window as any).measured);
  };
  const field = await open('field-mtf', /^視野別MTF/);
  await expect(field.locator('input[type=number]').nth(4)).toHaveValue('21.633');
  const scan = await run(field);
  expect(scan.backend).toBe('rust-physical-pupil');
  expect(scan.points).toHaveLength(21);
  expect(scan.spectrum).toHaveLength(3);
  for (const [i,p] of scan.points.entries()) {
    expect(Math.abs(p.referenceHit[1] - 21.633*i/20)).toBeLessThan(1e-6);
    expect(p.lines.every((l: any) => l.hits/l.samples > 0.5)).toBe(true);
  }
  const edge = scan.points[20];
  expect(edge.object[1]).toBeCloseTo(38.478, 3);
  expect(Math.abs(edge.lines[0].chief[1] - edge.lines[2].chief[1])).toBeGreaterThan(0.02);
  expect(edge.tangential[0]).toBeLessThan(Math.min(...edge.lines.map((l: any) => l.mtf[0][0])));
  // An unreachable height must not leave a stale chart or generate zero MTF.
  await field.locator('.analysis-window-options summary').click();
  await field.locator('input[type=number]').nth(4).fill('1000');
  await field.locator('.analysis-window-options summary').click();
  const show = field.locator('button[data-coopt-action="calculate"]');
  await show.click();
  await expect(field.locator('.analysis-window-error')).toBeVisible();
  await expect(show).toBeEnabled();
  const freq = await open('mtf', /^MTF(?:\s|$)/);
  for (const i of [0,7]) {
    await freq.locator('select').nth(1).selectOption(String(i));
    const curve = await run(freq);
    for (const axis of ['tangential','sagittal']) {
      expect(curve.points[0][axis][0]).toBeCloseTo(1, 8);
      for (const [k,f] of scan.frequencies.entries()) {
        expect(curve.points[0][axis][curve.frequencies.indexOf(f)]).toBeCloseTo(scan.points[i ? 20 : 0][axis][k], 9);
      }
    }
  }
  await freq.locator('select').nth(0).selectOption('0.5875618');
  const mono = await run(freq);
  expect(mono.points[0].tangential[2]).toBeCloseTo(edge.lines[1].mtf[0][0], 8);
});
