import {expect,type Page} from '@playwright/test';

export async function load(page:Page,file:any) {
  await page.evaluate(f=>window.__loadAllDataObjectIntoApp(f,{filename:'stock.json'}),file);
}
export async function open(page:Page,file:any) {
  page.on('dialog',d=>d.accept());
  await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.getWASMSystem?.()?.isWASMReady && !!window.__loadAllDataObjectIntoApp);
  await load(page,file);
}
export async function groupPanel(page: Page) {
  const pane=page.locator('.discrete-groups');
  if (await pane.isVisible()) return pane;
  const button=page.getByRole('button',{name:'離散変数グループ',exact:true});
  if (!await button.isVisible()) {
    const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if (await nav.isVisible()) await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  }
  await button.click();
  await expect(pane).toBeVisible();
  return pane;
}
