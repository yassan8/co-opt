import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test.use({locale:'ja-JP',viewport:{width:1440,height:980}});
test.beforeEach(async ({page})=>{
  await page.goto('./',{waitUntil:'domcontentloaded'});
  const navigator = page.getByRole('button',{name:'ナビゲーターを開く'});
  await navigator.click();
  const system = page.locator('.win-tree-subgroup-label').filter({hasText:'光学系'}).first();
  if(!await system.evaluate(el=>el.classList.contains('is-open'))) await system.click();
  await expect(page.locator('.win-tree-leaf').filter({hasText:'ガラスマップ'})).toBeVisible();
});

test('image simulation wipe follows the divider drag, range track and keyboard',async({page})=>{
  await page.locator('.win-tree-leaf').filter({hasText:/^結像シミュレーション/}).click();
  const view=page.frameLocator('iframe[src*="coopt_analysis=image-simulation"]');
  const wipe=view.locator('.image-simulation-wipe');
  const slider=wipe.getByRole('slider');
  await expect(slider).toHaveValue('50');
  const box=(await wipe.boundingBox())!;
  const y=box.y+84;
  await page.mouse.move(box.x+box.width/2,y);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*0.21,y,{steps:7});
  await expect(slider).toHaveValue('21');
  await expect(wipe.locator('.image-simulation-wipe__result')).toHaveCSS('clip-path','inset(0px 79% 0px 0px)');
  await page.mouse.move(box.x+box.width+4,y);
  await page.mouse.up();
  await expect(slider).toHaveValue('100');
  await page.mouse.move(box.x+box.width*0.3,y);
  await expect(slider).toHaveValue('100');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveValue('99');
  await slider.scrollIntoViewIfNeeded();
  const track=(await slider.boundingBox())!;
  await page.mouse.click(track.x+track.width/2,track.y+track.height/2);
  await expect(slider).toHaveValue('50');
  const viewport=view.locator('.image-simulation-content');
  await viewport.evaluate(el=>{el.scrollTop=(el.scrollHeight-el.clientHeight)/2;});
  const handle=wipe.locator('.image-simulation-wipe__handle');
  const area=(await wipe.boundingBox())!;
  const icon=(await handle.boundingBox())!;
  expect(Math.abs(icon.x+icon.width/2-area.x-area.width/2)).toBeLessThan(1);
  expect(Math.abs(icon.y+icon.height/2-area.y-area.height/2)).toBeLessThan(1);
  await page.mouse.dblclick(area.x+area.width*0.35,icon.y+icon.height/2);
  await expect(slider).toHaveValue('50');
});

test('glass map is reachable from the navigator and Analysis menu without a popup', async ({page,context},info)=>{
  await page.locator('.win-tree-leaf').getByText('ガラスマップ',{exact:true}).or(
    page.locator('.win-tree-leaf').filter({hasText:/^ガラスマップ$/})).first().click();
  const window = page.locator('#mdi-aux-analysis-glass-map');
  const chart = window.frameLocator('iframe').locator('canvas');
  await expect(chart).toBeVisible();
  await expect.poll(()=>chart.evaluate(e=>Number(e.getAttribute('data-series')))).toBeGreaterThan(1);
  await page.getByRole('button',{name:'解析',exact:true}).click();
  await page.getByRole('button',{name:'ガラスマップ',exact:true}).click();
  await expect(window).toHaveCount(1);
  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x+box.width*.4,box.y+box.height*.45);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.65,box.y+box.height*.7,{steps:6});
  await page.mouse.up();
  const mapDoc=window.frameLocator('iframe');
  await expect(mapDoc.locator('output')).toContainText('νd');
  await expect(mapDoc.getByText('クラウン／フリント境界',{exact:false})).toBeVisible();
  const values=await chart.evaluate(el=>{
    const host=el.parentElement as any;
    return {shapes:host.layout.shapes.map(({x0,y0,x1,y1}:any)=>[x0,y0,x1,y1]),
      title:host.layout.xaxis.title,measure:host.layout.yaxis.title};
  });
  expect(values.title).toContain('νd');expect(values.measure).toContain('nd');
  expect(values.shapes.slice(0,3)).toEqual([[55,0,55,1.6],[55,1.6,50,1.6],[50,1.6,50,5]]);
  expect(values.shapes).toHaveLength(3);
  const displayed=mapDoc.locator('output');
  const span=async()=>{
    const range=(await displayed.innerText()).match(/νd ([\d.]+) – ([\d.]+)/);
    return range?Number(range[2])-Number(range[1]):NaN;
  };
  const firstSpan=await span();
  expect(firstSpan).toBeLessThan(40);
  const bounds=(await chart.boundingBox())!;
  await page.mouse.move(bounds.x+bounds.width*.75,bounds.y+bounds.height*.75);
  await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width*.23,bounds.y+bounds.height*.35,{steps:6});
  await page.mouse.up();
  await expect.poll(span).toBeLessThan(firstSpan*.8);
  await mapDoc.getByRole('button',{name:'全体表示',exact:true}).click();
  await expect(displayed).toHaveCount(0);
  // Sweep the visible chart until the pointer reaches a real catalog entry.
  const found=await chart.evaluate((c)=>{
    const canvas=c as HTMLCanvasElement, b=c.getBoundingClientRect();
    const tip=c.parentElement!.querySelector('[role="tooltip"]')!;
    for(let y=b.height*.5;y<b.height-54;y+=6) for(let x=b.width*.25;x<b.width-38;x+=8){
      canvas.dispatchEvent(new PointerEvent('pointermove',{clientX:b.left+x,clientY:b.top+y,bubbles:true}));
      const label=tip.textContent??'';
      if(label.includes('\n')&&label.includes('νd '))return label;
    }
    return '';
  });
  expect(found).toMatch(/^.+  .+\nnd \d\.\d{5} +νd \d+\.\d{2}$/);
  expect(context.pages()).toHaveLength(1);
  await page.screenshot({path:info.outputPath('glass.png')});
});

test('sampling persists and changes already open analyses, but local choices do not change defaults',async({page},info)=>{
  const settings = page.frameLocator('iframe[src*="coopt_settings_window"]');
  const openSettings = async()=>{
    await page.getByRole('button',{name:'設定',exact:true}).click();
    await settings.getByRole('tab',{name:'計算',exact:true}).click();
  };
  await openSettings();
  const pref = (kind:string)=>settings.locator('[data-sampling="'+kind+'"]');
  await pref('pupil').selectOption('64');
  await pref('rays').fill('41');
  await pref('fields').fill('13');
  await pref('grid').selectOption('15');
  await page.screenshot({path:info.outputPath('settings.png')});
  await page.reload({waitUntil:'domcontentloaded'});
  await openSettings();
  await expect(pref('pupil')).toHaveValue('64');
  await expect(pref('rays')).toHaveValue('41');
  await expect(pref('fields')).toHaveValue('13');
  await expect(pref('grid')).toHaveValue('15');
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const c=model.configurations.configurations[0];
  for(const row of c.opticalSubsystems[0].rows) {
    for(const [key,v] of Object.entries<any>(row.configurationLensValues||{})){
      row[key.slice(1)]=v.common;
      v.override=v.common;
    }
  }
  model.object = c.object = [{...c.object[0],id:1,position:'Angle',xHeightAngle:0,yHeightAngle:0,angle:0,enabled:true}];
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function' && (window as any).getWASMSystem?.()?.isWASMReady);
  await page.evaluate(async model=>{await (window as any).__loadAllDataObjectIntoApp(model,{filename:'qa-triplet.json'});},model);
  const open = async (type:string)=>{
    await page.evaluate(name=>{
      const el=document.createElement('iframe');el.id=name;
      el.src='./?coopt_analysis_window=1&coopt_analysis='+name;
      Object.assign(el.style,{width:'940px',height:'680px',position:'fixed',left:'-2000px'});
      document.body.appendChild(el);
    },type);
    return page.frameLocator('#'+type);
  };
  const psf=await open('psf');
  const grid = psf.locator('select:has(option[value="4096"])').first();
  await expect(grid).toHaveValue('64');
  await psf.locator('[data-coopt-action=calculate]').evaluate((el:HTMLButtonElement)=>el.click());
  await expect(psf.locator('.psf-statistics')).toContainText('64×64',{timeout:30000});
  await expect(psf.locator('.psf-statistics')).toContainText('ストレール比');
  await expect(psf.locator('.psf-statistics')).not.toContainText('PSF Statistics');
  await psf.locator('details summary').first().evaluate((el:HTMLElement)=>el.click());
  await grid.selectOption('32',{force:true});
  await expect(pref('pupil')).toHaveValue('64');
  await pref('pupil').selectOption('128');
  await expect(grid).toHaveValue('128');
  await pref('pupil').selectOption('32');
  const transverse=await open('transverse-aberration');
  await expect(transverse.locator('input[type="number"]').first()).toHaveValue('41');
  await expect.poll(()=>transverse.locator('.optics-chart').evaluateAll(els=>Math.max(0,...els.flatMap((e:any)=>e.data.map((s:any)=>s.x.length)))),{timeout:30000}).toBeGreaterThanOrEqual(41);
  const astig=await open('astigmatism');
  const astigFields = astig.locator('#analysis-astig-point-count');
  await expect(astigFields).toHaveValue('13');
  await pref('fields').fill('51');
  await expect(astigFields).toHaveValue('51');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('coopt.analysis.fieldSamples'))).toBe('51');
  await pref('fields').fill('11');
  await expect(astigFields).toHaveValue('11');
  await pref('fields').fill('');
  await expect(astigFields).toHaveValue('51');
  const dist=await open('distortion-grid');
  await expect(dist.locator('select').first()).toHaveValue('15');
  const fan=await open('opd-fan');
  await expect(fan.locator('select').first()).toHaveValue('33');
  await pref('pupil').selectOption('');
  await expect(fan.locator('select').first()).toHaveValue('129');
  await pref('rays').fill('');
  await expect(transverse.locator('input[type="number"]').first()).toHaveValue('21');
});
test('image display scale changes without resampling and both comparison panes stay aligned',async({page})=>{
  await page.locator('.win-tree-leaf').filter({hasText:/^結像シミュレーション/}).click();
  const window=page.locator('#mdi-aux-analysis-image-simulation');
  const view=window.frameLocator('iframe');
  const zoom=view.getByRole('combobox',{name:'表示倍率',exact:true});
  const pane=view.locator('.image-viewport').first();
  const canvas=pane.locator('canvas').first();
  const size=()=>canvas.evaluate(el=>({pixels:el.width,display:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
  await expect(zoom).toHaveValue('fit');
  await expect(canvas).toBeVisible();
  const fit=await size();
  expect(fit.height).toBeLessThanOrEqual(await pane.evaluate(p=>p.clientHeight));
  const slider=view.getByRole('slider');
  await slider.press('ArrowLeft');
  await zoom.selectOption('100');
  const full=await size();
  expect(full.display).toBe(fit.pixels);
  await view.getByRole('button',{name:'拡大',exact:true}).click();
  expect((await size()).display).toBeCloseTo(full.display*1.25,1);
  await view.getByRole('button',{name:'縮小',exact:true}).click();
  expect((await size()).display).toBe(full.display);
  await expect(slider).toHaveValue('49');
  const compare=view.getByRole('combobox',{name:'比較',exact:true});
  await compare.selectOption('side-by-side');
  const frames=view.locator('.image-viewport');
  await expect(frames).toHaveCount(2);
  await pane.evaluate(el=>{el.scrollLeft=76;el.scrollTop=58;});
  await expect.poll(()=>frames.nth(1).evaluate(el=>[el.scrollLeft,el.scrollTop])).toEqual([76,58]);
  await compare.selectOption('difference');
  expect((await size()).display).toBe(full.display);
  await pane.press('0');
  await expect(zoom).toHaveValue('fit');
  await compare.selectOption('wipe');
  await expect(slider).toHaveValue('49');
  await expect.poll(async()=>Math.abs((await size()).display-fit.display)).toBeLessThan(1);
  await window.evaluate(el=>{el.style.width='365px';el.style.height='590px';});
  await expect.poll(()=>pane.evaluate(p=>p.scrollWidth-p.clientWidth)).toBe(0);
  await expect.poll(()=>pane.evaluate(p=>p.scrollHeight-p.clientHeight)).toBe(0);
  await zoom.selectOption('200');
  expect((await size()).pixels).toBe(fit.pixels);
  expect((await size()).display).toBe(2*fit.pixels);
});
