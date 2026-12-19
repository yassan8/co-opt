import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({locale:'ja-JP'});

test('Double Gauss v0.1.1 A switch, fixed stop, bulk update, undo and reopening', async ({page})=>{
  const filename='Double Gauss Optimization Start.json';
  const model=JSON.parse(readFileSync('tests/fixtures/double-gauss-v011.json','utf8'));
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const load=(data:any)=>page.evaluate(({data,filename})=>window.__loadAllDataObjectIntoApp(data,{filename}),{data,filename});
  await load(model);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count())await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const radius=(i:number)=>lens.locator('[data-subsystem-surface="'+i+'"] [data-column="Clear radius (mm)"]');
  const s1=radius(1),stop=radius(6),all=lens.locator('td[data-control=A]');
  const originalStop=await stop.innerText();
  await s1.click();
  await page.keyboard.down('a');
  await page.keyboard.down('a');
  await page.keyboard.up('a');
  await expect(s1).toHaveAttribute('data-control','A');
  await expect(s1).toHaveAttribute('aria-readonly','true');
  const last=await s1.innerText();
  await s1.press('Shift+a');
  await expect(s1).not.toHaveAttribute('data-control','A');
  await expect(s1).toHaveText(last);
  for(const i of [0,6,12]){
    await radius(i).press('a');
    await expect(radius(i)).not.toHaveAttribute('data-control','A');
  }
  await s1.press('Shift+F2');
  const dialog=page.locator('dialog.lens-cell-properties');
  await dialog.getByRole('radio',{name:/自動開口/}).check();
  await dialog.getByRole('checkbox',{name:/全レンズ/}).check();
  await dialog.getByRole('button',{name:'適用',exact:true}).click();
  await expect(all).toHaveCount(10);
  await expect(stop).toHaveText(originalStop);
  const read=()=>all.allTextContents();
  const r=await read();
  expect(r.every(v=>Number(v)>0)).toBeTruthy();
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect(all).toHaveCount(0);
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect.poll(read).toEqual(r);
  const project=await page.evaluate(()=>(window as any).getActiveConfiguration());
  const rows=project.opticalSubsystems.find((g:any)=>g.id==='sequential').rows;
  // Older prescriptions move V bounds to the independent constraints on load.
  const original=model.configurations.configurations[0].opticalSubsystems[0].rows[6];
  const {min,max,...control}=original.lensCellControls.semidia;
  expect(rows[6].lensCellControls?.semidia).toEqual(control);
  expect(rows[6].lensConstraints?.semidia).toEqual(original.lensConstraints?.semidia ??
    (min==null && max==null ? undefined : {min,max}));
  model.configurations.configurations[0]=project;
  await load(model);
  await expect.poll(read).toEqual(r);
  const autoState=()=>page.evaluate(()=>{
    const active=(window as any).getActiveConfiguration().opticalSubsystems.find((g:any)=>g.id==='sequential');
    return active.rows.filter((s:any)=>s.lensCellControls?.semidia?.mode==='A')
      .map((s:any)=>[s.semidia,s.lensCellControls.semidia.issue??null]);
  });
  const expected=await autoState();
  expect(expected).toHaveLength(10);
  expect(expected.every(([,issue])=>issue===null)).toBe(true);
  await page.getByRole('menubar').getByRole('button',{name:/^(最適化|Optimize)$/}).click();
  await expect(page.frameLocator('iframe[data-coopt-window="optimize"]').locator('[data-coopt-optimize-method]')).toBeVisible();
  expect(await autoState()).toEqual(expected);
});
