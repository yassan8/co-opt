import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { saveSurfaceProject } from '../src/analysis/surface-contract.mjs';
import { selectPrescription } from '../src/analysis/surface-presets.mjs';
import { contour, type SagGrid } from '../src/app/sag-plot';
import { editCell } from './lens-sheet-helpers';

test.use({locale:'ja-JP',viewport:{width:1500,height:930}});
const cooke=()=>JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
async function load(page:Page,project=cooke()) {
  await page.goto('./');
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady&&typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(q=>window.__loadAllDataObjectIntoApp(q,{filename:'cooke-sag.json'}),project);
}
async function activate(page:Page,name:string) {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
}
const panel=(page:Page)=>page.locator('[data-mdi-window-id="analysis-sag"]');

test('contours interpolate measured cells, split a saddle and stop at masked samples',()=>{
  function lines(z:(number|null)[]) {
    const paths:number[][][]=[];
    contour({sagMm:z,gridSize:2} as SagGrid,0,(a,b)=>paths.push([a,b]));
    return paths;
  }
  expect(lines([2,2,2,2])).toEqual([]);
  expect(lines([-1,1,-1,1])).toEqual([[[.5,0],[.5,1]]]);
  expect(lines([1,-1,-1,1])).toEqual([[[.5,0],[.5,1]],[[1,.5],[0,.5]]]);
  expect(lines([-1,2,2,-1])[0][0][0]).toBe(1);
  expect(lines([1,-1,null,1])).toEqual([]);
});

test('SAG contours, centre sections and CSV share physical NURBS samples',async({page},info)=>{
  const doc=cooke();
  const face=doc.configurations.configurations[0].opticalSubsystems[0].rows[1];
  selectPrescription(face,1,'NURBS H');
  face.shape.base.c=1/23;
  face.shape.deformations[0].points[2][2][0]=0.65;
  await load(page,saveSurfaceProject(doc));
  await activate(page,'面のSAG');
  const win=panel(page);
  const output=win.locator('output');
  const grid=win.getByRole('combobox',{name:'格子'});
  const center=0.65*(15/32)**2,rim=23-Math.sqrt(23**2-81);
  await expect(win.locator('[data-coopt-compute]')).toHaveAttribute('data-rust-wasm','true');
  await expect(win.locator('[data-coopt-compute]')).toHaveAttribute('data-web-workers','1');
  await expect(win.locator('.sag-trace .sag-profile')).toHaveCount(2);
  await expect(output).toContainText('SAG '+Number(center.toPrecision(10)));
  await expect(win.locator('.sag-values')).toContainText('3209');
  await expect(win.locator('canvas')).toBeVisible();
  await expect.poll(()=>win.locator('canvas').evaluate(el=>{
    const c=el as HTMLCanvasElement;
    return c.getContext('2d')!.getImageData(480,480,1,1).data[3];
  })).toBe(255);
  await win.screenshot({path:info.outputPath('sag-map.png')});
  const map=win.getByRole('group',{name:/SAG等高線図/});
  await map.press('ArrowUp');
  await expect(output).toContainText('Y 0.28125');
  await win.getByRole('button',{name:'断面データ'}).click();
  const first=win.locator('tbody tr').first().locator('td');
  expect(Number(await first.nth(1).getAttribute('title'))).toBeCloseTo(rim,10);
  expect(Number(await first.nth(3).getAttribute('title'))).toBeCloseTo(rim,10);
  expect(Number(await win.locator('tbody tr').nth(32).locator('td').nth(1).getAttribute('title'))).toBeCloseTo(center,10);
  await win.screenshot({path:info.outputPath('sag-numbers.png')});
  const download=page.waitForEvent('download');
  await win.getByRole('button',{name:'全格子CSV'}).click();
  await (await download).saveAs(info.outputPath('sag-map.csv'));
  const lines=readFileSync(info.outputPath('sag-map.csv'),'utf8').trim().split(/\r?\n/);
  expect(lines).toHaveLength(65**2+1);
  expect(lines[1]).toContain(',-9,-9,,outside,');
  expect(Number(lines[32*65+33].split(',')[3])).toBeCloseTo(center,10);
  const saved=await page.evaluate(async()=>(await (window as any).coopt.run({op:'save'})).results[0].data);
  writeFileSync(info.outputPath('sag-cooke.json'),JSON.stringify(saved,null,2));
  await grid.selectOption('257');
  await grid.selectOption('33');
  await expect(win.locator('tbody tr')).toHaveCount(33);
  await expect(win.locator('.sag-values')).toContainText('797');
  await win.getByRole('button',{name:'グラフ'}).click();
  await page.setViewportSize({width:570,height:755});
  await expect.poll(()=>win.evaluate(el=>el.getBoundingClientRect().right)).toBeLessThanOrEqual(571);
  await expect.poll(()=>win.locator('.surface-sag').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await win.screenshot({path:info.outputPath('sag-narrow.png')});
});

test('SAG follows LDE edits, handles flat faces, keeps the sign and never reuses another face',async({page})=>{
  await load(page);
  await activate(page,'光学系編集');
  const first=page.getByRole('gridcell',{name:'S1 曲率半径 (mm)',exact:true}).first();
  await first.click();
  await page.getByRole('button',{name:'解析',exact:true}).click();
  await page.getByRole('button',{name:'面のSAG',exact:true}).click();
  const win=panel(page);
  const fields=win.locator('.sag-values b');
  await expect(fields.nth(2)).toHaveText('0 mm');
  await activate(page,'光学系編集');
  await editCell(first,'-23');
  await expect(fields.first()).toHaveText('-1.833989511 mm');
  await activate(page,'面のSAG');
  await win.getByRole('checkbox',{name:'LDEに追従'}).check();
  await expect(win.locator('select').first().locator('option:checked')).toContainText('S2');
  await expect(fields.first()).toHaveText('0 mm');
  await win.locator('select').first().selectOption({index:0});
  await expect(fields.first()).toHaveText('-1.833989511 mm');
});

test.describe('SAG on a phone',()=>{
  test.use({locale:'en-US',isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
  test('dark theme, partial surface and touch navigation preserve valid values',async({page},info)=>{
    await page.context().addInitScript(()=>{
      if(window!==window.top||!/^https?:$/.test(location.protocol))return;
      localStorage.setItem('coopt.ui.language','en');
      localStorage.setItem('coopt.darkMode','true');
    });
    const project=cooke();
    const row=project.configurations.configurations[0].opticalSubsystems[0].rows[1];
    delete row.configurationLensValues[':radius'];
    row.radius=7;
    await load(page,project);
    await page.locator('.phone-nav select').selectOption('analysis-sag');
    const win=panel(page);
    await expect(win.getByText('Surface sag',{exact:true}).first()).toBeVisible();
    await expect(win.locator('[data-execution]')).toHaveAttribute('data-execution','partial');
    await expect(win.getByRole('alert')).toContainText('Undefined inside aperture');
    await expect(win.locator('output')).toContainText('SAG 0 mm');
    await win.locator('canvas').evaluate(c=>c.scrollIntoView({block:'nearest'}));
    await expect.poll(()=>win.locator('.surface-sag').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath('sag-phone.png')});
    await win.getByRole('button',{name:'Sections',exact:true}).tap();
    await expect(win.locator('tbody tr').first().locator('td').nth(1)).toHaveText('—');
    await win.locator('select').first().selectOption({index:1});
    await expect(win.locator('[data-execution]')).toHaveAttribute('data-execution','completed');
    await expect(win.getByRole('alert')).toHaveCount(0);
    await expect(win.locator('tbody tr').first().locator('td').nth(1)).toHaveText('0');
  });
});
