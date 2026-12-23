import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const design = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));

async function editor(page: Page, lang = 'ja', dark = false) {
  await page.context().addInitScript(({lang,dark}) => {
    // BrowserContext init scripts also run inside sandboxed external frames.
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('coopt.ui.language',lang);
    localStorage.setItem('coopt.darkMode',String(dark));
  }, {lang,dark});
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const w=window as any;
    return w.getWASMSystem?.()?.isWASMReady && w.__loadAllDataObjectIntoApp && w.coopt?.version===1;
  });
  await page.evaluate(async model=>{
    const w=window as any;
    await w.__loadAllDataObjectIntoApp(model,{filename:'Cooke Triplet Start.json'});
    const r=await w.coopt.run({steps:[{op:'command',text:'OPTION PUPIL 32'}]});
    if(!r.ok) throw Error(r.error);
  }, design);
}

async function popup(page:Page, kind:string) {
  const query = kind==='optimize' || kind==='render' ? 'coopt_'+kind+'_window=1'
    : 'coopt_analysis_window=1&coopt_analysis='+kind;
  const [child] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(query=>{window.open('./?'+query,'_blank');},query),
  ]);
  await child.waitForFunction(()=>{
    const w=window as any;
    return w.__cooptMainReady && w.getWASMSystem?.()?.isWASMReady;
  });
  await expect(child.locator('.execution-panel')).toHaveCount(1);
  if (kind === 'system-data' || kind === 'render') {
    // A hidden editor starts its own full merit evaluation in each child.
    // The main window owns that work, even while the layout is visible.
    await expect(child.locator('#table-system-requirements')).toHaveCount(0);
    expect(await child.evaluate(() => !!(window as any).systemRequirementsEditor)).toBe(false);
  }
  return child;
}

for (const lang of ['ja','en']) {
  test('System Data aligns decimal points without rounding in '+lang, async ({page}) => {
    await editor(page,lang);
    const data = await popup(page,'system-data');
    await data.locator('button[data-coopt-action=calculate]').click();
    await expect(data.locator('#system-data')).toHaveValue(/0\.587/);
    const report = [
      'Primary Wavelength:    0.5875618 μm',
      'Exit Pupil Magnification (βexp): -1.510000',
      'Effective Focal Length:    103.200001 mm',
      'SH1 X / Y:   2.000000 / -12.345678 mm',
      'SH2 X / Y:   -35.000000 / 0.000000 mm',
      'Object Distance:   Infinity (infinite object)',
      'Surface\tObject\t        TCA',
    ].join('\n');
    const raw = await data.evaluate(s => {
      (window as any).__cooptPushSystemDataText(s);
      return (window as any).__cooptSystemDataText;
    }, report);
    expect(raw).toBe(report);
    const output = data.locator('#system-data');
    const value = await output.inputValue();
    expect(value.match(/-?\d+\.\d+/g)).toEqual(report.match(/-?\d+\.\d+/g));
    expect(value).toContain(lang === 'ja' ? '無限遠' : 'Infinity');
    expect(value.endsWith('\t        TCA')).toBe(true);
    // Measure rendered text. CJK characters and β have different advances on Windows.
    const dots = await output.evaluate((node: HTMLTextAreaElement) => {
      const style = getComputedStyle(node);
      const view = document.createElement('pre');
      Object.assign(view.style, { position:'absolute', whiteSpace:'pre', font:style.font, tabSize:style.tabSize,
        letterSpacing:style.letterSpacing, visibility:'hidden' });
      const text = document.createTextNode(node.value);
      view.append(text);
      document.body.append(view);
      const dots = Array.from(node.value.matchAll(/(?<=\d)\.(?=\d)/g), m => {
        const range = document.createRange();
        range.setStart(text, m.index!);
        range.setEnd(text, m.index! + 1);
        return range.getBoundingClientRect().x;
      });
      view.remove();
      return dots;
    });
    const x = [dots[0], dots[1], dots[2], dots[3], dots[5]];
    expect(Math.max(...x) - Math.min(...x)).toBeLessThan(1);
    expect(Math.abs(dots[4] - dots[6])).toBeLessThan(1);
    expect(dots[4]).toBeGreaterThan(dots[0]);
  });
}

test('unrelated UI errors never become assistant messages',async({page})=>{
  const saved = JSON.stringify([{id:1,role:'user',content:'preserve this message',timestamp:1}]);
  await page.addInitScript(data=>{
    if(window===top && /^https?:$/.test(location.protocol)) {
      localStorage.setItem('ai_assistant_history',data);
    }
  },saved);
  await editor(page);
  const history = page.locator('#ai-chat-history');
  await expect(history).toHaveCount(1);
  await expect(history.locator('.ai-message')).toHaveCount(0);
  const after = await page.evaluate(()=>{
    for(let i=0; i<5; i++) {
      window.dispatchEvent(new ErrorEvent('error',{
        message:'ResizeObserver loop completed with undelivered notifications.'
      }));
    }
    return localStorage.getItem('ai_assistant_history');
  });
  expect(after).toBe(saved);
  await expect(history.locator('.ai-message')).toHaveCount(0);
});

test('PSF shows only observed kernels, supports keyboard disclosure and retains focus',async({page},info)=>{
  await editor(page);
  const view=await popup(page,'psf');
  await view.setViewportSize({width:760,height:690});
  const panel = view.locator('.execution-panel');
  const live = panel.locator('[role=status]');
  const toggle = panel.locator('summary');
  await expect(panel).toHaveAttribute('data-execution','idle');
  await expect(live).toContainText('未実行');
  for(const key of ['native-rust','rust-wasm','rayon','cubecl','cuda-oxide','cuda']) {
    await expect(live).toHaveAttribute('data-'+key,'unknown');
  }
  const action = view.locator('[data-coopt-action=calculate]');
  await action.press('Enter');
  await toggle.focus();
  await expect(panel).toHaveAttribute('data-execution','completed',{timeout:45000});
  await expect(toggle).toBeFocused();
  await expect(live).toHaveAttribute('data-device','CPU');
  await expect(live).toHaveAttribute('data-native-rust','false');
  await expect(live).toHaveAttribute('data-rust-wasm','true');
  for(const key of ['rayon','cubecl','cuda-oxide','cuda']) await expect(live).toHaveAttribute('data-'+key,'false');
  await expect(live).toContainText('Rust-WASM');
  await toggle.press('Space');
  await expect(panel.locator('.execution-tools dt')).toHaveText(['Native Rust','Rust-WASM','Rayon','Web Workers','CubeCL','cuda-oxide','CUDA']);
  const stages=panel.locator('.execution-steps');
  await expect(stages).toBeVisible();
  for (const stage of ['波面（OPD）','検出器','PSF','波長合成']) await expect(stages).toContainText(stage);
  const report = await view.evaluate(()=>(window as any).__cooptExecutionReport);
  expect(report.operation).toBe('psf');
  expect(report.steps.filter((s:any)=>s.stage==='PSF').map((s:any)=>s.engine)).toEqual(['rust-wasm']);
  await expect(live).toHaveAttribute('data-web-workers',String(report.webWorkersObserved));
  await view.screenshot({path:info.outputPath('psf-execution.png')});
  await toggle.press('Enter');
  await expect(stages).toBeHidden();
});

test('narrow windows keep Options, Show and the whole calculation panel accessible',async({page})=>{
  test.setTimeout(150000);
  await editor(page,'en',true);
  for(const kind of ['psf','multi-field-psf','field-mtf','image-simulation','tolerance-analysis']){
    const view=await popup(page,kind);
    const trigger=view.locator('.analysis-window-options > summary');
    const panel=view.locator('.analysis-window-options__panel');
    const bar=view.locator('.analysis-window-commandbar');
    for (const width of [320,715]){
      await view.setViewportSize({width,height:545});
      await expect(view.locator('body')).toHaveClass(/dark-mode/);
      await trigger.press('Enter');
      await expect(panel).toBeVisible();
      // WebKit can reflow a wrapped toolbar between two remote calls after
      // resizing. Measure both rectangles in the same layout pass.
      const [b,p] = await bar.evaluate(async root => {
        await document.fonts.ready;
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        const sheet = root.querySelector('.analysis-window-options__panel');
        if (!sheet) throw Error('Missing options panel');
        return [root, sheet].map(el => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        });
      });
      expect(p!.y,kind).toBeGreaterThanOrEqual(b!.y+b!.height-1);
      expect(p!.x,kind).toBeGreaterThanOrEqual(0);
      expect(p!.x+p!.width,kind).toBeLessThanOrEqual(width+1);
      expect(p!.y+p!.height,kind).toBeLessThanOrEqual(546);
      for(const selector of ['.analysis-window-commandbar','.execution-panel','[data-coopt-action=calculate]']){
        const control=view.locator(selector);
        const bounds=(await control.boundingBox())!;
        expect(bounds.x+bounds.width,kind+selector).toBeLessThanOrEqual(width+1);
        expect(bounds.height,kind+selector).toBeGreaterThanOrEqual(24);
      }
      await panel.locator('input,select').first().focus();
      await view.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    await trigger.click({timeout:5000});
    // The popup is right-aligned. Click the visible disclosure at the left
    // of the row, not the centre beneath the open settings.
    await view.locator('.execution-panel > summary').click({position:{x:20,y:16},timeout:5000});
    await expect(panel).toBeHidden();
    await expect(view.locator('.execution-tools')).toBeVisible();
    await view.close();
  }
});

test('multi-field PSF keeps the same image-plane width at the center, corners and in the detail view',async({page},info)=>{
  await editor(page);
  const view=await popup(page,'multi-field-psf');
  const errors:string[]=[];
  view.on('pageerror',e=>errors.push(e.message));
  await view.setViewportSize({width:860,height:695});
  await view.evaluate(()=>{
    const w=window as any;
    const receive=w.__cooptAnalysisReceive;
    w.widthsUm=[];
    w.psfCoordinates=[];
    w.__cooptAnalysisReceive=(name:string,value:any)=>{
      if(name==='field-psf') {
        w.widthsUm.push(value.pixelSizeUm * value.psf.length);
        w.psfCoordinates.push([value.fieldMode,value.fieldUnit,value.point.x,value.point.y]);
      }
      receive?.(name,value);
    };
  });
  await view.locator('.multi-field-psf-commandbar > label select').first().selectOption('3');
  await view.locator('[data-coopt-action=calculate]').click();
  await expect(view.locator('.execution-panel')).toHaveAttribute('data-execution','completed',{timeout:60000});
  const spans:number[]=await view.evaluate(()=>(window as any).widthsUm);
  expect(spans).toHaveLength(9);
  const expected=[21.633,0,-21.633].flatMap(y=>[-21.633,0,21.633].map(x=>['imageheight','mm',x,y]));
  expect(await view.evaluate(()=>(window as any).psfCoordinates)).toEqual(expected);
  const span=Math.max(...spans);
  expect(Math.min(...spans)).toBeLessThan(span);
  const mosaic=view.locator('.multi-field-psf-mosaic');
  await expect(mosaic).toHaveAttribute('data-span-um',String(span));
  const label=await view.locator('.multi-field-psf-scale').innerText();
  expect(label).toMatch(/共通表示幅 .+ (µm|mm)/);
  await mosaic.screenshot({path:info.outputPath('common-scale.png')});
  for(const width of [860,460]){
    await view.setViewportSize({width,height:640});
    const box=(await mosaic.boundingBox())!;
    for(const i of [0,1,2]){
      const f=(i+0.5)/3;
      await mosaic.click({position:{x:box.width*f,y:box.height*f}});
      const detail=view.getByRole('dialog');
      await expect(detail.locator('canvas')).toHaveAttribute('data-span-um',String(span));
      await expect(detail.locator('header')).toContainText(label);
      if(i===1) await expect(detail.locator('header')).toContainText('X 0.0000, Y 0.0000');
      await detail.getByRole('button').click();
    }
  }
  expect(errors).toEqual([]);
});

test('a stopped multi-field PSF never becomes completed when the worker returns',async({page})=>{
  await editor(page,'en');
  const view=await popup(page,'multi-field-psf');
  const action=view.locator('[data-coopt-action=calculate]');
  const panel=view.locator('.execution-panel');
  const grid=view.locator('.multi-field-psf-commandbar > label select').first();
  await grid.selectOption('custom');
  const n=view.locator('.multi-field-psf-commandbar > label input[type=number]');
  await n.nth(0).fill('15');
  await n.nth(1).fill('15');
  await action.click();
  await expect(panel).toHaveAttribute('data-execution','running');
  await view.getByRole('button',{name:'Stop',exact:true}).click();
  await expect(panel).toHaveAttribute('data-execution','cancelled');
  await expect(panel.locator('[data-coopt-compute]')).toHaveAttribute('data-cuda','unknown');
  await expect(action).toBeEnabled();
  await n.nth(0).fill('1');
  await n.nth(1).fill('1');
  await action.click();
  await expect(panel).toHaveAttribute('data-execution','completed',{timeout:45000});
  await expect(panel.locator('[data-coopt-compute]')).toHaveAttribute('data-cuda','false');
  await expect(panel).toContainText('Rust-WASM');
});

test('system data and layout display their own results, including cached rays',async({page},info)=>{
  await editor(page,'en');
  // The initial Cooke example has flat surfaces. Its focal length is invalid
  // for the finite Seidel calculation. Never report a successful engine here.
  const initial=await popup(page,'system-data');
  await initial.locator('#system-data-calculation-kind').selectOption('seidel');
  await initial.locator('button[data-coopt-action=calculate]').click();
  await expect(initial.locator('.execution-panel')).toHaveAttribute('data-execution','failed');
  await expect(initial.locator('[data-coopt-compute]')).toHaveAttribute('data-cuda','unknown');
  await initial.close();

  const singletPath=info.outputPath('singlet.json');
  execFileSync(process.execPath,['--import','tsx','diagnostics/web-commands-fixture.mjs', info.outputDir],{windowsHide:true});
  await page.evaluate(model=>(window as any).__loadAllDataObjectIntoApp(model,{filename:'singlet.json'}),
    JSON.parse(readFileSync(singletPath,'utf8')));
  const data=await popup(page,'system-data');
  // Activate as soon as the mounted panel is available. Waiting for a second
  // global DOM initialization used to drop this first action on fast systems.
  await data.locator('button[data-coopt-action=calculate]').evaluate(button=>(button as HTMLButtonElement).click());
  await expect(data.locator('.execution-panel')).toHaveAttribute('data-execution','completed');
  await expect(data.locator('.execution-steps')).toContainText('Paraxial calculation');
  for(const [key,stage] of [['seidel','Seidel coefficients'],['transform','Coordinate transform']]){
    if(key!=='transform')await data.locator('#system-data-calculation-kind').selectOption(key);
    await data.locator(key==='transform'?'#coord-transform-btn':'button[data-coopt-action=calculate]').click();
    await expect(data.locator('.execution-panel')).toHaveAttribute('data-execution','completed');
    await expect(data.locator('.execution-steps')).toContainText(stage);
  }
  await data.close();
  const layout=await popup(page,'render');
  const panel=layout.locator('.execution-panel');
  await expect(panel).toHaveAttribute('data-execution','completed',{timeout:30000});
  for(const mode of ['X-Z','Y-Z','3D']){
    await layout.evaluate(()=>{(window as any).previousReceipt=(window as any).__cooptExecutionReport;});
    await layout.getByRole('button',{name:mode,exact:true}).click();
    await layout.waitForFunction(()=>{
      const w=window as any;
      return w.previousReceipt!==w.__cooptExecutionReport && w.__cooptExecutionReport?.status==='completed';
    });
    await expect(panel.locator('[role=status]')).toContainText('Rust-WASM');
    await expect(panel.locator('[role=status]')).toContainText('CUDA Not used');
  }
  const receipt=await layout.evaluate(()=>(window as any).__cooptExecutionReport);
  expect(receipt.reused.includes('Ray tracing') || receipt.steps.some((s:any)=>s.stage==='Ray tracing')).toBe(true);
});

test('a ghost calculation started as soon as controls mount survives startup and clears on edits',async({page})=>{
  await page.context().addInitScript(()=>{
    if (window===window.top || new URLSearchParams(location.search).get('coopt_analysis')!=='ghost') return;
    // A command can see the button before the browser runs React's passive effects.
    // A Playwright click waits for stability and would miss that interval.
    const mounted=new MutationObserver(()=>{
      const button=document.querySelector<HTMLButtonElement>('[data-coopt-action="calculate"]');
      if (!button || button.disabled) return;
      mounted.disconnect();
      button.click();
    });
    mounted.observe(document,{subtree:true,childList:true});
  });
  await editor(page);
  await page.evaluate(()=>{
    const frame=document.createElement('iframe');
    frame.dataset.cooptWindow='workflow';
    frame.title='Ghost startup';
    document.body.append(frame);
    frame.src='./index.html?coopt_analysis_window=1&coopt_analysis=ghost&coopt_command_view=1';
  });
  const view=page.frameLocator('iframe[title="Ghost startup"]');
  const panel=view.locator('.execution-panel');
  await expect(panel).toHaveAttribute('data-execution','completed',{timeout:30000});
  await expect(panel.locator('[role=status]')).toHaveAttribute('data-rust-wasm','true');
  await expect(view.locator('tbody button').first()).toBeVisible();
  await view.locator('[data-field="detector"] input').fill('4');
  await expect(view.locator('canvas')).toHaveCount(0);
  await view.locator('[data-coopt-action="calculate"]').click();
  await expect(view.locator('canvas').first()).toBeVisible();
  await expect(panel).toHaveAttribute('data-execution','completed');
});
