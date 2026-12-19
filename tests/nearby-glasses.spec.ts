import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { exportProject } from './lens-sheet-helpers';

test.use({locale:'ja-JP'});

const filename = 'Double Gauss F2 Reference Start.json';
const prescription = () => JSON.parse(readFileSync('Examples/'+filename,'utf8'));
const load = (page: Page, data: any) => page.evaluate(({data,filename})=>
  window.__loadAllDataObjectIntoApp(data,{filename}),{data,filename});
const row = (page: Page) => page.evaluate(()=>(window as any).loadSystemConfigurations()
  .configurations[0].opticalSubsystems[0].rows[1]);

async function start(page:Page) {
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await load(page,prescription());
}

async function desktop(page: Page) {
  await start(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const material=lens.getByRole('gridcell',{name:'S1 媒質',exact:true});
  await expect(material).toContainText('1.613');
  const dialog=page.locator('dialog.lens-cell-properties');
  const input=dialog.locator('.lens-material-value input');
  const abbe=dialog.getByLabel('アッベ数 νd');
  const apply=dialog.getByRole('button',{name:'適用',exact:true});
  const picker=page.locator('dialog.lens-glass-picker');
  const open=()=>dialog.getByRole('button',{name:/ガラスエディタ/}).click();
  return {lens,material,dialog,input,abbe,apply,picker,open};
}

test('Abbe-only edits, clear, direct typing, validation, undo and project reload keep the effective medium',async({page})=>{
  const {material,dialog,input,abbe,apply,picker,open}=await desktop(page);
  const efl=()=>page.evaluate(async()=>{
    const a=(window as any);
    const items=[1,2,3].map(id=>({id,configId:'1',operand:'EFL',op:'=',target:50,weight:1,enabled:true,wavelengthScope:String(id)}));
    return (await a.__cooptEvaluateCommittedRequirements(items)).map((x:any)=>Number(x.current));
  });
  const editMaterial=async(text:string)=>{
    await material.press('F2');
    const list=material.getByRole('combobox');
    await list.fill(text);
    await list.press('Enter');
  };
  const base=await efl();
  expect(base.every(Number.isFinite)).toBe(true);
  await material.dblclick();
  await expect(input).toHaveValue('1.613');
  await expect(abbe).toHaveValue('59.3');
  await abbe.fill('0');
  await apply.click();
  await expect(dialog.getByRole('alert')).toContainText('アッベ数');
  expect((await row(page)).abbe).toBe(59.3);
  await abbe.fill('30');
  await apply.click();
  await expect(material).toHaveText('1.613 / 30');
  expect(await row(page)).toMatchObject({material:'1.613',abbe:30,rindex:1.613});
  expect(Math.abs((await efl())[0]-base[0])).toBeGreaterThan(.01);
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect(material).toHaveText('1.613 / 59.3');
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect(material).toHaveText('1.613 / 30');
  await editMaterial('1.6');
  await expect(material).toHaveText('1.6 / 30');
  const saved=await exportProject(page);
  expect(saved.configurations.configurations[0].opticalSubsystems[0].rows[1]).toMatchObject({material:'1.6',rindex:1.6,abbe:30});
  await load(page,prescription());
  await load(page,saved);
  await material.dblclick();
  await expect(abbe).toHaveValue('30');
  await abbe.fill('');
  await open();
  await expect(picker.getByRole('checkbox',{name:'nd の近い順'})).toBeChecked();
  await expect(picker.locator('.gc-reference')).toContainText('未指定');
  await expect(picker.locator('.gc-scroll thead')).not.toContainText('Δνd');
  await page.keyboard.press('Escape');
  await apply.click();
  expect((await row(page)).abbe).toBeUndefined();
  await editMaterial('N-BK7');
  expect((await row(page)).rindex).toBeUndefined();
  await editMaterial('1.615');
  await material.dblclick();
  await expect(abbe).toHaveValue('');
  await abbe.fill('58.05');
  await apply.click();
  expect(await row(page)).toMatchObject({rindex:1.615,abbe:58.05});
});

test('numeric and named references rank glasses with signed differences and only commit after Apply',async({page})=>{
  const {material,dialog,input,abbe,apply,picker,open}=await desktop(page);
  await material.dblclick();
  await open();
  const first=picker.locator('.gc-scroll tbody tr').first();
  await expect(first.locator('td')).toHaveText(['K-PSK200','SUMITA','1.613053','58.98','+0.000053','−0.32']);
  await expect(picker.getByRole('checkbox',{name:'近い順'})).toBeChecked();
  await picker.getByLabel('メーカー',{exact:true}).selectOption('OHARA');
  await expect(first.locator('td').first()).toHaveText('BSM7');
  await picker.getByRole('checkbox',{name:'近い順'}).uncheck();
  await expect(picker.locator('.gc-scroll thead')).not.toContainText('Δnd');
  await picker.getByRole('checkbox',{name:'近い順'}).check();
  await first.dblclick();
  await expect(input).toHaveValue('BSM7');
  await expect(abbe).toHaveCount(0);
  await dialog.getByRole('button',{name:'キャンセル'}).click();
  await expect(material).toHaveText('1.613 / 59.3');
  await material.dblclick();
  await input.fill('1.5168');
  await abbe.fill('64.1673');
  await open();
  await expect(picker.locator('.gc-reference')).toContainText('1.516800');
  await expect(first.locator('td').first()).toHaveText('N-BK7');
  await first.getByRole('button').press('Enter');
  await expect(input).toHaveValue('N-BK7');
  await apply.click();
  await expect(material).toHaveText('N-BK7');
  const active=await row(page);
  for (const k of ['rindex','abbe','vd']) expect(active[k]).toBeUndefined();
  await material.press('v');
  await material.dblclick();
  await open();
  await expect(picker.locator('.gc-reference')).toContainText('N-BK7');
  await expect(picker.locator('.gc-reference')).toContainText('64.17');
  await expect(first.locator('td').first()).toHaveText('N-BK7HT');
  await picker.getByRole('button',{name:'選択した硝材を使う'}).click();
  await apply.click();
  await expect(material).toHaveText('N-BK7HT');
  await expect(material).toHaveAttribute('data-control','V');
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect(material).toHaveText('N-BK7');
});

test('the movable glass editor follows the LDE selection and opens an unapplied draft',async({page})=>{
  const {lens,material,dialog,input,apply}=await desktop(page);
  await material.click();
  await lens.getByRole('button',{name:'ガラスエディタ',exact:true}).click();
  const mdi=page.locator('#mdi-aux-glass-editor');
  const ref=mdi.locator('.gc-reference');
  await expect(ref).toContainText('S1');
  await expect(ref).toContainText('59.30');
  await mdi.getByRole('button',{name:'S1 の媒質に…'}).click();
  await expect(input).toHaveValue('K-PSK200');
  expect((await row(page)).abbe).toBe(59.3);
  await dialog.getByRole('button',{name:'キャンセル'}).click();
  await mdi.locator('.gc-scroll tbody tr').first().dblclick();
  await apply.click();
  await expect(material).toHaveText('K-PSK200');
  await expect(ref).toContainText('K-PSK200');
  await lens.getByLabel('選択面',{exact:true}).selectOption('4',{force:true});
  await expect(ref).toContainText('S4');
  await expect(ref).toContainText('37.20');
});

test.describe('phone',()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:390,height:844},locale:'en-US'});
  test('numeric values and the focused catalog fit a touch viewport',async({page})=>{
    await start(page);
    const material=page.locator('.phone-lens-sheet tbody tr').nth(1).locator('[data-field=material]');
    await material.tap();
    const dialog=page.locator('dialog.lens-cell-properties');
    await expect(dialog.getByLabel('Abbe number νd')).toHaveValue('59.3');
    await dialog.getByRole('button',{name:/Glass editor/}).tap();
    const picker=page.locator('dialog.lens-glass-picker');
    await expect(picker.locator('.gc-reference')).toContainText('59.30');
    const box=(await picker.boundingBox())!;
    expect(box.x+box.width).toBeLessThanOrEqual(390);
    expect(await picker.locator('.glass-catalog').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
    expect(await picker.locator('.gc-scroll').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
    await picker.getByRole('button',{name:'Use selected glass'}).tap();
    await dialog.getByRole('button',{name:'Apply changes'}).tap();
    await expect(material).toContainText('K-PSK200');
  });
});
