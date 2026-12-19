import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { surfaceIdentity } from '../data/optical-subsystems';

test.use({locale:'ja-JP'});

test('Double Gauss: selection follows the LDE in both sections and in 3D without retracing', async ({page}) => {
  const filename='Double Gauss Optimization Start.json';
  const data=JSON.parse(readFileSync('Examples/'+filename,'utf8'));
  const rows=data.configurations.configurations[0].opticalSubsystems[0].rows;
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(({data,filename})=>window.__loadAllDataObjectIntoApp(data,{filename}),{data,filename});
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  page.setDefaultTimeout(15000);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const row=(i:number)=>lens.locator('[data-subsystem-surface="'+i+'"]');
  await row(2).locator('[data-column="Radius (mm)"]').click();
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  const view=(await (await host.elementHandle())!.contentFrame())!;
  const outline=view.locator('.layout-selected-surface');
  const path=outline.locator('path').last();
  const section=async(axis:string)=>{
    await view.getByRole('button',{name:axis,exact:true}).evaluate(button=>button.click());
    await expect.poll(()=>view.evaluate(()=> {
      const w=window as any;
      return (w.scene??w.getScene?.())?.userData.renderSectionAxis??'3D';
    })).toBe(axis.replace('-',''));
  };
  const pick=async(i:number)=>{
    // The frontmost MDI window may cover the editor after opening the drawing.
    await row(i).locator('th').evaluate(th=>th.click());
    await expect(outline).toHaveAttribute('data-surface-id',surfaceIdentity(rows[i]));
  };
  const rays=()=>view.evaluate(()=>{
    const w=window as any,scene=w.scene??w.getScene();
    const ids:string[]=[];
    scene.traverseVisible((o:any)=>{if(o.userData.isRayLine)ids.push(o.uuid);});
    return ids;
  });
  await expect(outline).toHaveAttribute('data-surface-id',surfaceIdentity(rows[2]));
  await section('Y-Z');
  await expect.poll(async()=>(await rays()).length).toBeGreaterThan(0);
  const before=await rays(), two=await path.getAttribute('d');
  await pick(5);
  await expect(path).not.toHaveAttribute('d',two!);
  await expect(path).toHaveAttribute('d',/^M[^M]+L[^M]+$/);
  expect(await rays()).toEqual(before);
  await pick(6);
  await expect(path).toHaveAttribute('d',/^M[^M]+M/);
  await pick(7);
  await section('X-Z');
  await expect(outline).toHaveAttribute('data-surface-id',surfaceIdentity(rows[7]));
  await section('3D');
  await expect(path).toHaveAttribute('d',/^M[^M]+M[^M]+M/);
  const initial=await path.getAttribute('d');
  await view.locator('[data-axis="Z"]').evaluate(button=>(button as HTMLElement).click());
  await expect(path).not.toHaveAttribute('d',initial!);
  await pick(1);
  await row(0).locator('th').evaluate(th=>th.click());
  await expect(outline).not.toHaveAttribute('data-surface-id',/./);
  await expect(path).toHaveAttribute('d','');
});
