import {type Locator,type Page,expect,test} from '@playwright/test';
import {prepare} from './triplet-fixture';
import {mapRamp,mapPixel} from '../src/shared/map-palette';
import {fieldPsfPixels} from '../src/app/multi-field-psf-model';

test.use({locale:'ja-JP',viewport:{width:1370,height:900}});

test('map colours preserve sign, intensity and spectral RGB',()=>{
  const center=mapRamp('auto','signed',-1,2).bytes;
  expect(Array.from(center.slice(4*85,4*86))).toEqual([248,248,248,255]);
  const gray=mapRamp('gray','intensity'),p=new Uint8ClampedArray(12);
  [-1,.5,2].forEach((v,i)=>mapPixel(gray.bytes,p,4*i,v));
  const rgba=new Uint8ClampedArray([0,0,255,255,0,255,0,255,255,0,0,255]);
  const sample={width:3,height:1,rgba,pixelSizeUm:1};
  expect(fieldPsfPixels({...sample,intensityMap:true},gray)).toEqual(p);
  expect(fieldPsfPixels(sample,gray)).toEqual(rgba);
  expect(rgba[2]).toBe(255);
});

async function settings(page:Page){
  await page.getByRole('menubar').getByRole('button',{name:'設定',exact:true}).click();
  const selector=page.frameLocator('iframe[data-coopt-window="settings"]').locator('[data-palette="map2d"]');
  await expect(selector).toHaveValue('auto');
  await expect(selector.locator('option')).toHaveCount(8);
  return selector;
}
async function open(page:Page,kind:string){
  const [child]=await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(name=>{window.open('./?coopt_analysis_window=1&coopt_analysis='+name,'_blank');},kind)
  ]);
  await child.waitForFunction(()=> (window as any).__cooptMainReady && window.getWASMSystem?.()?.isWASMReady);
  await child.evaluate(()=>{
    const h=window as any;
    h.resultCount=0;
    h.__cooptAnalysisReceive=()=>{h.resultCount++;};
  });
  return child;
}
const hash=(canvas:Locator)=>canvas.evaluate((el:HTMLCanvasElement)=>{
  const pix=el.getContext('2d')!.getImageData(0,0,el.width,el.height).data;
  let v=2166136261;
  for(const byte of pix)v=Math.imul(v^byte,16777619);
  return v;
});

const cases=[
  ['opd','#analysis-opd-chart canvas'],
  ['psf','#analysis-psf-chart canvas'],
  ['multi-field-psf','.multi-field-psf-mosaic[data-span-um]'],
  ['zernike','.zf-grid [data-noll="4"] canvas'],
  ['coherent-interferometer','.plane-image canvas'],
  ['chromatic-focus','.ca-plot canvas'],
  ['relative-illumination','.ri-screen canvas'],
  ['ghost','.ghost-frame canvas']
];
for(const [kind,target] of cases)test('open 2D map follows display setting without rerunning '+kind,async({page},info)=>{
  await prepare(page);
  const select=await settings(page);
  const child=await open(page,kind);
  child.setDefaultTimeout(12000);
  const bar=child.locator('.analysis-window-commandbar').first();
  if(kind==='opd')await bar.locator('select:has(option[value=heatmap])').selectOption('heatmap');
  if(kind==='psf'){
    const more=bar.locator('.analysis-window-options > summary');
    await more.click();
    await bar.locator('select:has(option[value=pseudo])').selectOption('pseudo');
    await more.click();
  }
  if(kind==='multi-field-psf'){
    await bar.locator('select:has(option[value=pseudo])').selectOption('pseudo');
    await bar.locator('select').first().selectOption('3');
  }
  const show=child.locator('[data-coopt-action=calculate]').first();
  await show.click();
  const c=child.locator(target).first();
  await c.waitFor({state:'attached',timeout:30000});
  await expect(show).toBeEnabled({timeout:60000});
  await expect(child.locator('.analysis-window-error:visible')).toHaveCount(0);
  if(kind==='opd'||kind==='psf')await expect(child.locator('.analysis-window-progress')).toHaveCount(0);
  const read=()=>child.evaluate(()=>[(window as any).resultCount,
    document.querySelector('.analysis-window-opd-stats,.analysis-window-psf-stats,.zf-summary')?.textContent,
    document.querySelector('.multi-field-psf-mosaic')?.getAttribute('data-span-um'),
    ...Array.from(document.querySelectorAll('.optics-chart'),el=>JSON.stringify((el as any).data?.map((s:any)=>s.z)))]);
  await c.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  const saved=await read();
  const normal=await hash(c);
  await select.selectOption('viridis');
  await expect.poll(()=>hash(c)).not.toBe(normal);
  const viridis=await hash(c);
  await child.screenshot({path:info.outputPath(kind+'.png')});
  await select.selectOption('gray');
  await expect.poll(()=>hash(c)).not.toBe(viridis);
  await select.selectOption('auto');
  await expect.poll(()=>hash(c)).toBe(normal);
  expect(await read()).toEqual(saved);
  await child.close();
});

test('SAG follows saved map colours while retaining the same surface samples',async({page},info)=>{
  await prepare(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^面のSAG$/}).click();
  const panel=page.locator('[data-mdi-window-id="analysis-sag"]');
  const map=panel.locator('.sag-map canvas');
  await expect(map).toBeVisible();
  const values=await panel.locator('.sag-values').textContent();

  const select=await settings(page);
  const prefs=page.frameLocator('iframe[data-coopt-window="settings"]');
  for(const value of ['plasma','turbo','balance','gray','hot','bgr','viridis']){
    const before=await hash(map);
    await select.selectOption(value);
    await expect.poll(()=>hash(map)).not.toBe(before);
  }
  await prefs.locator('[data-palette=map2d]').evaluate(s=>s.scrollIntoView({block:'end'}));
  await page.locator('iframe[data-coopt-window="settings"]').screenshot({path:info.outputPath('palette.png')});
  expect(await panel.locator('.sag-values').textContent()).toBe(values);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('menubar').getByRole('button',{name:'設定',exact:true}).click();
  await expect(select).toHaveValue('viridis');
});
