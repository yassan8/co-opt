import {test,expect,type Page,type Locator} from '@playwright/test';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {exportProject} from './lens-sheet-helpers';

const led=()=>JSON.parse(readFileSync('Examples/LED Collimator.json','utf8').replace(/^\uFEFF/,''));
const config=(doc:any)=>(doc.project??doc).configurations.configurations[0];
const button=(el:Page|Locator,name:string)=>el.getByRole('button',{name,exact:true}).first();
const row=(ui:Page|Locator,group:string)=>ui.locator('tr[data-case="'+group+'"]');
const check=async(ui:Page|Locator)=>{
  await expect(row(ui,'open')).toContainText('98.2718%',{timeout:30000});
  await expect(row(ui,'barrel')).toContainText('2.3350');
  await expect(row(ui,'baffled')).toContainText('0.8284');
};
const shot=async (el:Page|Locator,name:string)=>{
  if(process.env.CO_LIGHT_PROOF)await el.screenshot({path:join(process.env.CO_LIGHT_PROOF,name+'.png')});
};
test.use({locale:'ja-JP',viewport:{width:1410,height:1010}});
test.beforeEach(async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>{if(/^https?:$/.test(location.protocol))localStorage.setItem('coopt.ui.language','ja');});
});

test('co-opt · co-light applies only the housing, undo/redo and re-open in the current prescription',async({page})=>{
  await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const w=window as any;
    return w.__cooptReactMounted&&w.getWASMSystem?.()?.isWASMReady&&w.__cooptMainReady;
  });
  const load=async(doc:any)=>expect(await page.evaluate(x=>(window as any).__loadAllDataObjectIntoApp(x,{filename:'light.json'}),doc)).toBeTruthy();
  await load(led());
  const before=await exportProject(page);
  const bar=page.getByRole('menubar'),name='co-light・迷光解析';
  await button(bar,'解析').click();
  await button(page.getByRole('menu'),name).click();
  const view=page.getByRole('region',{name,exact:true});
  await expect(view).toBeVisible();
  await button(view,'先細り').click();
  await check(view);
  await shot(view,'co-light-in-co-opt');
  expect(config(await exportProject(page)).physicalOptics.coLight).toBeUndefined();
  await button(view,'設計に適用').click();
  const saved=await exportProject(page),copy=structuredClone(config(saved));
  expect(copy.physicalOptics.coLight.barrel.exitRadiusMm).toBe(5.5);
  delete copy.physicalOptics.coLight;
  expect(copy.physicalOptics).toEqual(config(before).physicalOptics);
  expect(copy.opticalSubsystems).toEqual(config(before).opticalSubsystems);
  await button(bar,'元に戻す').click();
  expect(config(await exportProject(page)).physicalOptics.coLight).toBeUndefined();
  await button(bar,'やり直す').click();
  expect(config(await exportProject(page)).physicalOptics.coLight).toEqual(config(saved).physicalOptics.coLight);
  await load(saved);
  const toggle=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await toggle.isVisible())await toggle.click();
  await page.locator('.win-tree-leaf').filter({hasText:name}).first().click({timeout:8000});
  await expect(view.getByLabel('開口半径',{exact:true})).toHaveValue('5.64');
  await button(view,'比較を実行').click();
  await check(view);
});

test.describe('co-light sibling Web distribution',()=>{
  test.skip(process.env.CO_LIGHT_LINK_TEST!=='1','Build the sibling co-light distribution first.');
  async function open(page:Page,multiple=false){
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>{
      const w=window as any;
      return w.__cooptReactMounted&&w.getWASMSystem?.()?.isWASMReady&&w.__cooptMainReady;
    });
    const design=led(),c=multiple?structuredClone(config(design)):config(design);
    if(multiple){
      config(design).name='EXCLUDED_CONFIGURATION';
      c.id=2;
      design.configurations.configurations.push(c);
      design.configurations.activeConfigId=2;
    }
    c.name='Bench 37';
    c.physicalOptics.emitter.powerMw=3;
    c.opticalSubsystems[0].rows[1].comment='NO_EXPORT_37';
    expect(await page.evaluate(x=>(window as any).__loadAllDataObjectIntoApp(x,{filename:'private37.json'}),design)).toBeTruthy();
    const before=await exportProject(page);
    const bar=page.getByRole('menubar'),name='co-light・迷光解析';
    await button(bar,'解析').click();
    await button(page.getByRole('menu'),name).click();
    const view=page.getByRole('region',{name,exact:true});
    if(!multiple){
      await button(view,'先細り').click();
      await expect(row(view,'open')).toContainText('98.2718%',{timeout:30000});
    }
    return {before,view,bar};
  }
  async function child(page:Page,view:Locator){
    const popup=page.context().waitForEvent('page',{timeout:12000});
    await button(view,'co-lightで開く').click();
    const win=await popup;
    await expect(win.locator('.cl-filename')).toContainText('Bench 37',{timeout:18000});
    await expect(win.locator('.win-statusbar')).toContainText('3 mW',{timeout:20000});
    expect(new URL(win.url()).pathname).toBe('/co-light/');
    expect(new URL(win.url()).hash+new URL(win.url()).search).toBe('');
    expect(await win.evaluate(()=>[window.opener===null,document.referrer])).toEqual([true,'']);
    return win;
  }
  const cells=(area:Page|Locator)=>area.locator('tr[data-case] td').allTextContents();
  test('active optics → new tab → local preview → commit only mechanics, undo, reload',async({page})=>{
    const {view,bar,before}=await open(page);
    const sent:string[]=[],errors:string[]=[];
    page.context().on('request',r=>{
      if(!['GET','HEAD'].includes(r.method())||r.url().includes('NO_EXPORT_37')||r.url().includes('private37'))sent.push(r.method()+' '+r.url());
    });
    const win=await child(page,view);
    win.on('pageerror',e=>errors.push(e.message));
    const initial=await cells(view);
    expect(initial.length).toBeGreaterThan(6);
    expect(await cells(win)).toEqual(initial);
    const send=button(win,'co-optに戻す');
    await expect(send).toBeEnabled();
    await win.getByLabel('開口半径',{exact:true}).fill('5.61');
    await win.getByLabel('入口内半径',{exact:true}).fill('8.48');
    await expect(send).toBeDisabled();
    await button(win,'比較を実行').click();
    await expect(send).toBeEnabled();
    const expected=await cells(win);
    expect(expected).not.toEqual(initial);
    await shot(win,'co-light-linked');
    const save=win.waitForEvent('download');
    await button(win,'ファイル').click();
    await button(win,'解析条件JSONを保存').click();
    const json=readFileSync(await (await save).path(),'utf8');
    expect(json).not.toMatch(/NO_EXPORT_37|private37|optimizationHistory|fileName|referencePath/);
    const snapshot=JSON.parse(json);
    expect(snapshot.request.spectrum.map((s:any)=>s.wavelengthNm)).toEqual([450,550,650]);
    expect(snapshot.request.surfaces).toHaveLength(2);
    expect(snapshot.request.spectrum[0].indices).not.toEqual(snapshot.request.spectrum[2].indices);
    expect(snapshot.request.emitter.powerMw).toBe(3);
    await send.click();
    await expect(win.locator('.cl-feedback')).toContainText('設計に適用');
    await expect(view.getByLabel('開口半径',{exact:true})).toHaveValue('5.61');
    await expect.poll(()=>cells(view)).toEqual(expected);
    await shot(view,'co-opt-received');
    expect(config(await exportProject(page)).physicalOptics.coLight).toBeUndefined();
    await button(view,'設計に適用').click();
    const after=await exportProject(page),copy=structuredClone(config(after));
    expect(copy.physicalOptics.coLight).toEqual(snapshot.request.coLight);
    expect(copy.physicalOptics.coLight.barrel.entranceRadiusMm).toBe(8.48);
    delete copy.physicalOptics.coLight;
    expect(copy.physicalOptics).toEqual(config(before).physicalOptics);
    expect(copy.opticalSubsystems).toEqual(config(before).opticalSubsystems);
    await button(bar,'元に戻す').click();
    expect(config(await exportProject(page)).physicalOptics.coLight).toBeUndefined();
    await button(bar,'やり直す').click();
    expect(config(await exportProject(page)).physicalOptics.coLight).toEqual(snapshot.request.coLight);
    await win.locator('input[type=file]').setInputFiles({name:'roundtrip.json',mimeType:'application/json',buffer:Buffer.from(json)});
    await expect(win.locator('.cl-filename')).toHaveText('roundtrip.json');
    await expect.poll(()=>cells(win)).toEqual(expected);
    await expect(send).toHaveCount(0);
    expect(await win.evaluate(()=>[...Object.keys(localStorage),...Object.keys(sessionStorage)].filter(k=>k.includes('co-light')).some(k=>
      /Bench 37|NO_EXPORT_37|entranceRadiusMm|private37/.test((localStorage.getItem(k)||'')+(sessionStorage.getItem(k)||''))))).toBe(false);
    expect(sent).toEqual([]);expect(errors).toEqual([]);
    if(process.env.CO_LIGHT_PROOF)writeFileSync(join(process.env.CO_LIGHT_PROOF,'roundtrip.json'),JSON.stringify(
      {sourceMw:3,linesNm:[450,550,650],before:initial,preview:expected,after:await cells(win),housing:snapshot.request.coLight,posts:sent,errors},null,2));
    await win.close();
  });
  test('direct launch isolates configuration 2, returns two baffles and reproduces the CSV',async({page})=>{
    const {view,before}=await open(page,true);
    const settings=(d:any)=>(d.project??d).configurations;
    const configs=(d:any)=>settings(d).configurations;
    expect(String(settings(before).activeConfigId)).toBe('2');
    expect(configs(before)).toHaveLength(2);
    const win=await child(page,view);
    const file=win.waitForEvent('download');
    await button(win,'ファイル').click();
    await button(win,'解析条件JSONを保存').click();
    const text=readFileSync(await (await file).path(),'utf8');
    expect(text).not.toContain('EXCLUDED_CONFIGURATION');
    expect(JSON.parse(text).configurationId).toBe('2');
    await button(win,'遮光板を追加').click();
    const radii=win.getByLabel('開口半径',{exact:true});
    await expect(radii).toHaveCount(2);
    await radii.first().fill('6.4');
    await radii.last().fill('5.9');
    await win.getByLabel('出口内半径',{exact:true}).fill('7.6');
    await button(win,'比較を実行').click();
    await expect(button(win,'co-optに戻す')).toBeEnabled();
    async function csv(tab:Page,region:Page|Locator){
      const saved=tab.waitForEvent('download');
      await button(region,'比較CSV').click();
      return readFileSync(await (await saved).path(),'utf8');
    }
    const reference=await csv(win,win);
    expect(reference).toContain('strayMw');
    await button(win,'co-optに戻す').click();
    await expect(button(view,'設計に適用')).toBeEnabled();
    await expect(view.getByLabel('開口半径',{exact:true})).toHaveCount(2);
    const actual=await csv(page,view);
    if(process.env.CO_LIGHT_PROOF){
      writeFileSync(join(process.env.CO_LIGHT_PROOF,'two-baffles-light.csv'),reference);
      writeFileSync(join(process.env.CO_LIGHT_PROOF,'two-baffles-opt.csv'),actual);
    }
    expect(actual).toBe(reference);
    await button(view,'設計に適用').click();
    await expect(view.locator('.cl-exchange')).toHaveCount(0);
    const after=await exportProject(page);
    expect(configs(after)[0]).toEqual(configs(before)[0]);
    const active=configs(after)[1];
    expect(active.physicalOptics.coLight.baffles.map((b:any)=>b.radiusMm)).toEqual([6.4,5.9]);
    expect(active.physicalOptics.coLight.barrel.exitRadiusMm).toBe(7.6);
    delete active.physicalOptics.coLight;
    expect(active.physicalOptics).toEqual(configs(before)[1].physicalOptics);
    expect(active.opticalSubsystems).toEqual(configs(before)[1].opticalSubsystems);
    await win.close();
  });
  test('editing the parent draft or switching documents invalidates the original link',async({page})=>{
    const {view}=await open(page);
    const w1=await child(page,view);
    await view.getByLabel('開口半径',{exact:true}).fill('5.59');
    await expect(button(w1,'co-optに戻す')).toHaveCount(0);
    await expect(w1.locator('.cl-feedback')).toContainText('連携を終了');
    await w1.close();
    const w2=await child(page,view);
    await expect(w2.getByLabel('開口半径',{exact:true})).toHaveValue('5.59');
    await button(w2,'ファイル').click();
    await button(w2,'サンプル　LED Collimator.json').click();
    await expect(button(w2,'co-optに戻す')).toHaveCount(0);
    await expect(button(view,'co-lightで開く')).toBeEnabled();
    await w2.close();
    const w3=await child(page,view);
    await page.evaluate(x=>(window as any).__loadAllDataObjectIntoApp(x,{filename:'new.json'}),led());
    await expect(w3.locator('.cl-feedback')).toContainText('連携を終了');
    await expect(button(w3,'co-optに戻す')).toHaveCount(0);
    expect(config(await exportProject(page)).physicalOptics.coLight).toBeUndefined();
    await w3.close();
  });
});
