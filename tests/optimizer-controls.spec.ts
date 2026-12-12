import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ locale:'ja-JP' });
test('the optimizer keeps the summary under progress and all actions together',async({page},info)=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'triplet.json'}),model);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const iframe=page.locator('iframe[src*="coopt_optimize_window"]');
  const frame=iframe.contentFrame();
  const buttons=frame.locator('.optimize-progress-actions button');
  await expect(buttons).toHaveText(['実行','停止','途中結果の書き出し']);
  const values=frame.locator('.optimize-progress-metric');
  await expect(values.locator('span')).toHaveText(['反復回数','評価値','最良値','採択／棄却']);
  const bounds=()=>frame.locator('.optimize-progress-page').evaluate(el=>{
    const bottom=el.querySelector('[role="progressbar"]')!.getBoundingClientRect().bottom;
    const summary=el.querySelector('.optimize-progress-metrics')!.getBoundingClientRect();
    const buttons=Array.from(el.querySelectorAll('.optimize-progress-actions button'),b=>b.getBoundingClientRect());
    return {under:summary.top>bottom && summary.top-bottom<24 && summary.bottom<buttons[0].top,
      inline:buttons.every((b,i)=>b.top===buttons[0].top && b.right<=el.clientWidth && (!i||b.left-buttons[i-1].right<=10))};
  });
  await expect.poll(bounds).toEqual({under:true,inline:true});
  await iframe.screenshot({path:info.outputPath('normal.png')});
  await iframe.evaluate(el=>el.style.width='340px');
  await expect.poll(()=>frame.locator('body').evaluate(el=>el.clientWidth)).toBeLessThanOrEqual(340);
  expect(await bounds()).toEqual({under:true,inline:true});
  await iframe.screenshot({path:info.outputPath('narrow.png')});
  await page.evaluate(() => {
    const w = window as any;
    w.__cooptInitMeritFunctionEditor();
    w._initialTable = w.meritFunctionEditor.table;
  });
  await buttons.nth(0).click();
  await expect(buttons.nth(1)).toBeEnabled({timeout:15000});
  await expect(buttons.nth(2)).toBeDisabled();
  await buttons.nth(1).click();
  await expect(buttons.nth(0)).toBeEnabled({timeout:30000});
  await expect(buttons.nth(2)).toBeEnabled();
  expect(await page.evaluate(() => {
    const w = window as any;
    for (let i=0; i<5; i++) w.__cooptInitMeritFunctionEditor();
    return !!w._initialTable && w._initialTable===w.meritFunctionEditor.table;
  })).toBe(true);
});