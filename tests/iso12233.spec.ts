import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {prepare} from './triplet-fixture';
import {iso12233TargetSvg} from '../src/app/iso12233-target';

test.use({locale:'ja-JP',viewport:{width:1440,height:960}});

test('ISO 12233 target preserves vectors, measurements and detector samples on zoom',async({page},info)=>{
  page.setDefaultTimeout(18000);
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await prepare(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く'});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^結像シミュレーション/}).click();
  const view=page.frameLocator('iframe[src*="coopt_analysis=image-simulation"]');
  const bar=view.locator('.image-simulation-commandbar');
  const choose=(value:string)=>bar.locator('select:has(option[value="'+value+'"])').first().selectOption(value);
  await choose('iso-12233');
  const popup=bar.locator('.image-simulation-options > summary');
  await popup.click();
  await choose('1024');
  await choose('3');
  await popup.click();
  await expect(view.locator('.image-target-svg').first()).toBeVisible();
  const esfr=view.locator('.esfr-panel');
  await esfr.locator('summary').click();
  await expect(esfr.locator('tbody tr')).toHaveCount(2);
  const save=async(button:string,name:string)=>{
    const event=page.waitForEvent('download');
    await view.getByRole('button',{name:button,exact:true}).click();
    const handle=await event;
    await handle.saveAs(info.outputPath(name));
    return readFileSync(info.outputPath(name),'utf8');
  };
  const svg=await save('SVGを保存','chart.svg');
  expect(svg).toBe(iso12233TargetSvg());
  expect(svg).not.toMatch(/<image\b|data:image|foreignObject|<script/i);
  expect(svg.match(/data-target="slanted-star"/g)).toHaveLength(9);
  await esfr.locator('summary').click();
  await bar.locator('[data-coopt-action=calculate]').click();
  await expect(view.locator('.image-simulation-metrics')).toBeVisible({timeout:90000});
  await esfr.locator('summary').click();
  await expect(esfr.locator('tbody tr')).toHaveCount(4);
  await expect(esfr.locator('tbody td[colspan]')).toHaveCount(0);
  const csv=await save('e-SFR CSV','response.csv');
  const rows=csv.trim().split(/\r?\n/).slice(1).map(v=>v.split(','));
  expect(rows).toHaveLength(4*129);
  for(const i of [0,129,258,387]){
    expect(rows[i].slice(2,4)).toEqual(['0','0']);
    expect(Number(rows[i][5])).toBeCloseTo(1,9);
    expect(rows[i+128].slice(2,4)).toEqual(['0.5','1024']);
    expect(Math.abs(Number(rows[i][9]))).toBeCloseTo(Math.tan(5*Math.PI/180),2);
  }
  for(const row of [rows[258],rows[387]]){
    expect(Number(row[6])).toBeGreaterThan(.05);
    expect(Number(row[6])).toBeLessThan(.22);
  }
  await view.locator('.image-simulation-page').screenshot({path:info.outputPath('measurement.png')});
  await esfr.locator('summary').click();
  await choose('side-by-side');
  const target=view.locator('.image-target-svg');
  const raster=view.locator('.image-simulation-side-by-side canvas');
  await expect(raster).toHaveJSProperty('width',1024);
  const savePng=async(name:string)=>{
    const event=page.waitForEvent('download');
    await view.getByRole('button',{name:'PNGを保存',exact:true}).click();
    const handle=await event;
    await handle.saveAs(info.outputPath(name));
    return readFileSync(info.outputPath(name));
  };
  const before=await savePng('detector.png');
  await choose('400');
  await expect.poll(()=>target.evaluate(el=>Math.round(el.getBoundingClientRect().width))).toBe(4096);
  expect(await target.getAttribute('src')).toContain('image/svg+xml');
  await expect(raster).toHaveJSProperty('width',1024);
  expect((await savePng('zoom.png')).equals(before)).toBe(true);
  await esfr.locator('summary').click();
  expect(await save('e-SFR CSV','zoom.csv')).toBe(csv);
  expect(errors).toEqual([]);
});
