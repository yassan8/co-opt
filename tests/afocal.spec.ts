import {test,expect,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
const sample=JSON.parse(readFileSync('Examples/Afocal Telescope.json','utf8'));
test.use({locale:'ja-JP',viewport:{width:1440,height:930}});

async function load(page:Page,model=sample) {
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(q=>window.__loadAllDataObjectIntoApp(q,{filename:'Afocal Telescope.json'}),model);
}
async function analysis(page:Page,kind:string) {
  const [child]=await Promise.all([page.waitForEvent('popup'),
    page.evaluate(id=>{window.open('./?coopt_analysis_window=1&coopt_analysis='+id,'_blank');},kind)]);
  await child.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && (window as any).__cooptMainReady);
  await expect(child.locator('.af-plane')).toContainText('像側アフォーカル');
  return child;
}
async function run(child:Page){
  const button=child.locator('[data-coopt-action=calculate]');
  await button.click();
  await expect(child.locator('.af-plane summary')).toContainText('550 nm');
  await expect(button).toBeEnabled();
  await expect(child.locator('.analysis-window-error')).toHaveCount(0);
}

test('Afocal · switching the active configuration updates an open analysis and survives Save As',async({page})=>{
  page.on('dialog',dialog=>dialog.accept());
  await load(page);
  const child=await analysis(page,'psf');
  await run(child);
  await expect(child.locator('.af-psf canvas')).toHaveCount(1);
  await page.getByRole('menubar').getByRole('button',{name:'設定',exact:true}).click();
  const frame=page.frameLocator('iframe[data-coopt-window="settings"]');
  await frame.getByRole('tab',{name:'波面・OPD',exact:true}).click();
  const mode=frame.getByRole('combobox',{name:'像側の設定',exact:true});
  const loc=frame.getByRole('combobox',{name:'基準平面の位置',exact:true});
  await expect(mode).toHaveValue('afocal');
  await mode.selectOption('focal');
  await expect(child.locator('.af-plane')).toHaveCount(0);
  await expect(child.locator('#analysis-psf-chart')).toBeAttached();
  await expect(frame.locator('input[name="opd-reference-mode"]').first()).toBeVisible();
  await mode.selectOption('afocal');
  await loc.selectOption('image-plane');
  await expect(child.locator('.af-plane')).toContainText('像面');
  await expect(child.locator('.af-psf')).toHaveCount(0);
  await page.evaluate(()=>{(window as any).showSaveFilePicker=async()=>({
    name:'scope.json',createWritable:async()=>({write:async(text:string)=>{(window as any).savedAf=JSON.parse(text);},close:async()=>{}}),
  });});
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'名前をつけて保存…',exact:true}).click();
  await page.waitForFunction(()=>!!(window as any).savedAf);
  const saved=await page.evaluate(()=>(window as any).savedAf);
  expect(saved.configurations.configurations[0].systemData).toMatchObject({imageSpace:'afocal',afocalReferencePlane:'image-plane'});
  await child.close();
  await load(page,saved);
  const opd=await analysis(page,'opd');
  await run(opd);
  await expect(opd.locator('.af-plane')).toContainText('像面');
  await expect(opd.locator('.af-plane div')).toContainText('(0, 0, 174)');
  await opd.close();
});

test('Afocal · use the same primary reference for angular and wavefront panels',async({page})=>{
  await load(page);
  for(const kind of ['multi-field-psf','mtf','field-mtf','through-focus-mtf','opd','zernike']){
    const child=await analysis(page,kind);
    const field=(name:string)=>child.locator('.analysis-window-commandbar').getByRole('combobox',{name,exact:true});
    if(kind==='opd')await field('グラフ形式').selectOption('multifield');
    if(kind==='zernike'){
      await field('視野').selectOption({value:'1'});
      await expect(field('視野')).toHaveValue('1');
      await field('波長 (nm)').selectOption('0.45');
    }
    await run(child);
    const planes=child.locator('.af-plane div');
    const multi=['multi-field-psf','field-mtf','opd'].includes(kind);
    await expect(planes).toHaveCount(multi?2:1);
    if(multi||kind==='zernike')await expect(planes.last()).toContainText('(0, -0.0723957, 0.997376)');
    if(kind==='multi-field-psf'){
      const tiles=child.locator('.af-psf canvas');
      await expect(tiles).toHaveCount(2);
      const labels=await tiles.evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')));
      expect(labels[0]).toMatch(/mrad/);
      expect(labels[1]).toBe(labels[0]);
    }
    if(kind.includes('mtf')){
      const chart=child.locator('.af-chart canvas');
      await expect(chart).toHaveAttribute('data-series',kind==='field-mtf'?'6':'2');
      const unit=kind==='mtf'?'cycles/mrad':kind==='field-mtf'?'°':'(D)';
      await expect(child.locator('.af-chart')).toHaveAttribute('aria-label',new RegExp(unit));
      if(kind==='mtf'){
        await field('方式').selectOption('geometric');
        await run(child);
        await expect(child.locator('.af-chart')).toHaveAttribute('aria-label',/幾何/);
      }
    }
    await child.close();
  }
});

test('Afocal · console reports the same P/T RMS and an invalid vignetted sample',async({page})=>{
  await load(page);
  const reply=await page.evaluate(()=>(window as any).coopt.run({steps:[
    {op:'operand',name:'OPD_RMS_WAVES',parameters:{param1:2,param2:2,param3:33}},
    {op:'operand',name:'OPD_RMS_UM',parameters:{param1:2,param2:2,param3:33}},
    {op:'operand',name:'ZERN_COEFF',parameters:{param1:2,param2:2,param3:'waves',param4:33,param5:4}},
  ]}));
  expect(reply.ok,reply.error).toBe(true);
  expect(reply.results[0].data).toBeCloseTo(0.9737515623298,8);
  expect(reply.results[1].data).toBeCloseTo(0.9737515623298*.55,8);
  expect(Math.abs(reply.results[2].data)).toBeGreaterThan(.01);
  expect(Math.abs(reply.results[2].data)).toBeLessThan(1);
  const input=page.getByRole('textbox',{name:'光学コマンド入力'});
  const output=page.locator('.win-mdi-window--system-console');
  await input.fill('WAV 33 wl=0.55 mode=piston-tilt detail=1');
  await input.press('Enter');
  await expect(output).toContainText('afocal-image-space');
  await expect(output).toContainText('0.05935');
  await expect(output).toContainText('0.97375');
  await input.fill('OPD direct=1 ray=1,1');
  await input.press('Enter');
  await expect(output).toContainText(/2\s+3\s+n\/a/);
});
