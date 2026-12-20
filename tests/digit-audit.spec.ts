import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

test('digit audit groups actual radii and spacings without adding an optimization term',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('coopt.ui.language','ja'));
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const cfg=model.configurations.configurations[0];
  const rows=cfg.opticalSubsystems[0].rows;
  // Synthetic prescription. Only its decimal representation is being tested.
  for (const row of rows) delete row.lensCellControls;
  Object.assign(rows[1],{radius:18.4,thickness:3.9});
  Object.assign(rows[2],{radius:-26.7,thickness:0.5});
  Object.assign(rows[5],{radius:'INF',thickness:3.14592678});
  model.systemRequirements=[];
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).__cooptMainReady);
  await page.evaluate(doc=>(window as any).__loadAllDataObjectIntoApp(doc,{filename:'digit-audit.json'}),model);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.locator('#requirements-container details.window-action-menu summary').click();
  await page.getByRole('button',{name:'数字照合',exact:true}).click();
  const audit=page.locator('section.digit-audit');
  const first=audit.locator('tr[data-audit=lens]').first();
  await expect(first.locator('.digit-sequence')).toHaveText('1842673905');
  await expect(first).toHaveAttribute('data-error','false');
  await expect(audit.locator('tr[data-audit=stop] .digit-sequence')).toHaveText('0314592678');
  await first.locator('button').click();
  await audit.getByRole('checkbox',{name:'S2 面間隔'}).uncheck();
  const result=audit.locator('.digit-selected');
  await expect(result).toContainText('不適合');
  await expect(result).toContainText('不足 0, 5');
  await audit.getByRole('checkbox',{name:'S2 面間隔'}).check();
  await expect(result.locator('strong')).toHaveText('適合');
  await audit.getByRole('button',{name:/評価・制約/}).click();
  await expect(page.locator('#requirements-container')).toBeVisible();
  const stored=await page.evaluate(()=> (window as any).systemRequirementsEditor.getData());
  expect(stored).toHaveLength(0);
});
