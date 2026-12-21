import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { exportProject } from './lens-sheet-helpers';

test.use({locale:'ja-JP',hasTouch:true,isMobile:true,viewport:{width:390,height:844}});

async function openTriplet(page:Page) {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const data=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'triplet.json'}),data);
  await expect(page.locator('.phone-lens-sheet tbody tr')).toHaveCount(9);
}

test('touch lens table edits radii, thickness, air spacing and bounded catalog glass, retaining the design on save',async({page})=>{
  await openTriplet(page);
  const rows=page.locator('.phone-lens-sheet tbody tr');
  const dialog=page.locator('dialog.lens-cell-properties');
  const edit=async(i:number,field:string,text:string)=>{
    const cell=rows.nth(i).locator('button[data-field="'+field+'"]');
    await cell.tap();
    await dialog.locator('.lens-cell-value input').fill(text);
    await dialog.locator('input[type=radio]').nth(1).check();
    await expect(dialog.locator('.lens-variable-bounds')).toHaveCount(0);
    await expect(dialog.locator('input:not([type=radio])')).toHaveCount(1);
    await dialog.locator('button[type=submit]').tap();
    await expect(dialog).toHaveCount(0);
    await expect(cell).toHaveAttribute('data-control','V');
    await expect(cell).toContainText(text);
  };
  await edit(1,'radius','25');
  await edit(1,'thickness','4');
  await edit(2,'thickness','2.5');
  const glass=rows.nth(3).locator('button[data-field=material]');
  await glass.tap();
  await dialog.locator('input[type=radio]').nth(1).check();
  await dialog.locator('.lens-glass-range').tap();
  const map=page.locator('.lens-range-editor');
  await expect(map.locator('canvas')).toBeVisible();
  await expect(map.getByLabel('Vd 最小',{exact:true})).toBeVisible();
  for(const [i,v] of ['1.48','1.56','50','68'].entries()) await map.locator('input').nth(i).fill(v);
  const markedRange=()=>map.locator('.lens-range-plot').evaluate(el=>(el as any).layout.shapes);
  const expected=[
    expect.objectContaining({type:'line',x0:55,x1:55,y1:1.6}),
    expect.objectContaining({type:'line',x0:55,x1:50,y0:1.6,y1:1.6}),
    expect.objectContaining({type:'line',x0:50,x1:50,y0:1.6}),
    expect.objectContaining({type:'rect',layer:'above',x0:50,x1:68,y0:1.48,y1:1.56}),
  ];
  await expect.poll(markedRange).toEqual(expected);
  await map.locator('button[type=submit]').tap();
  await dialog.locator('button[type=submit]').tap();
  await expect(glass).toHaveAttribute('data-control','V');
  await glass.tap();
  await dialog.locator('.lens-glass-range').tap();
  await expect.poll(markedRange).toEqual(expected);
  await map.locator('input').first().fill('1.7');
  // The crown/flint guide remains when an invalid interval removes the selection.
  await expect.poll(markedRange).toEqual(expected.slice(0,3));
  await expect(map.locator('button[type=submit]')).toBeDisabled();
  await map.locator('footer button[type=button]').last().tap();
  await dialog.locator('button[type=button]').filter({hasText:'キャンセル'}).tap();
  await page.locator('.phone-sheet-tools button').last().tap();
  await expect(page.locator('#design-intent-container .lens-sheet table').first()).toBeVisible();
  await page.locator('.phone-sheet-tools button').first().tap();
  await page.locator('.phone-nav button').nth(2).tap();
  await page.getByRole('button',{name:'変数の範囲',exact:true}).tap();
  const limits=page.locator('.lens-limit-touch');
  const range=async(key:string,min:string,max:string)=>{
    const fields=limits.locator('fieldset').filter({hasText:key});
    const lower=fields.getByLabel('下限',{exact:true}),upper=fields.getByLabel('上限',{exact:true});
    await lower.fill(min);
    await lower.blur();
    await upper.fill(max);
    await upper.blur();
    await expect(lower).toHaveValue(min);
    await expect(upper).toHaveValue(max);
    await expect(fields.getByLabel('許容値リスト',{exact:true})).toHaveValue('');
  };
  await range('S1　曲率半径','18','32');
  await range('S1　面間隔','2','8');
  await range('S2　面間隔','1','4');
  await expect(limits.locator('fieldset')).toHaveCount(14);
  await page.locator('.lens-constraints .phone-target-tools button').tap();
  await expect(page.locator('button.phone-target-line')).toHaveCount(4);
  const design=await exportProject(page);
  const surfaces=design.configurations.configurations[0].opticalSubsystems[0].rows;
  expect(surfaces[1].lensCellControls.radius).toEqual({mode:'V'});
  expect(surfaces[1].lensConstraints).toEqual({radius:{min:18,max:32},thickness:{min:2,max:8}});
  expect(surfaces[2].lensConstraints.thickness).toEqual({min:1,max:4});
  expect(surfaces[1].thickness).toBe(4);
  expect(surfaces[2].thickness).toBe(2.5);
  expect(surfaces[3].lensCellControls.material).toMatchObject({mode:'V',glassRange:{ndMin:1.48,ndMax:1.56,vdMin:50,vdMax:68}});
});

test('a finger drag on the reversed glass map lets the first tap confirm the interval',async({page,browserName})=>{
  test.skip(browserName!=='chromium','Uses the Chromium touch input protocol');
  await openTriplet(page);
  const glass=page.locator('.phone-lens-sheet tbody tr').nth(3).locator('button[data-field=material]');
  await glass.tap();
  const dialog=page.locator('dialog.lens-cell-properties');
  await dialog.locator('input[type=radio]').nth(1).check();
  await dialog.locator('.lens-glass-range').tap();
  const map=page.locator('.lens-range-editor');
  const canvas=map.locator('canvas');
  await expect(canvas).toBeVisible();
  await page.evaluate(()=>document.fonts.ready);
  const box=(await canvas.boundingBox())!;
  const session=await page.context().newCDPSession(page);
  const sweep=async (start:number,end:number)=>{
    const point=(t:number)=>[{id:2,x:box.x+box.width*(.38+.42*t),y:box.y+box.height*(.55+.23*t)}];
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(start)});
    for(let i=1;i<=8;i++){
      await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point(start+(end-start)*i/8)});
    }
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    return map.locator('input').evaluateAll(xs=>xs.map(x=>x.valueAsNumber));
  };
  const forward=await sweep(0,1);
  expect(forward[0]).toBeLessThan(forward[1]);
  expect(forward[2]).toBeLessThan(forward[3]);
  expect(await sweep(1,0)).toEqual(forward);
  await map.locator('button[type=submit]').tap();
  await expect(map).toBeHidden();
  await session.detach();
  await dialog.locator('button[type=submit]').tap();
  await expect(glass).toHaveAttribute('data-control','V');
});

test('phone EFL limits reuse just the matching primary rows and the narrow screen keeps all current values readable',async({page})=>{
  await openTriplet(page);
  await page.setViewportSize({width:320,height:640});
  const nav=page.locator('.phone-nav');
  await nav.locator('button').nth(2).tap();
  const lines=page.locator('button.phone-target-line');
  await expect(lines).toHaveCount(4);
  expect(await lines.evaluateAll(items=>items.every(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1))).toBe(true);
  await page.locator('.phone-target-tools button').first().tap();
  const form=page.locator('.phone-efl');
  await expect(form.locator('input').first()).toHaveValue('49.95');
  await form.locator('input').last().fill('46');
  await expect(form.locator('button[type=submit]')).toBeDisabled();
  await form.locator('input').last().fill('50.3');
  await form.locator('button[type=submit]').tap();
  await expect(lines).toHaveCount(4);
  await expect(lines.nth(1)).toContainText('50.3');
  await lines.nth(1).tap();
  const output=page.locator('.win-statusbar output.requirements-total');
  await expect(output).toBeVisible();
  const box=(await output.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(320);
  expect(box.y+box.height).toBeLessThanOrEqual((await nav.boundingBox())!.y);
  const operand=page.locator('.phone-target-form').getByRole('combobox',{name:'制約',exact:true});
  await expect(operand).toHaveValue('EFL');
  await expect(operand.locator('optgroup')).toHaveCount(10);
  await expect(operand.locator('optgroup[label="経路・検出面"] option[value="ROUTE_SPOT"]')).toHaveText('スポットRMS');
  await expect(page.locator('.phone-target-form').getByLabel('目標',{exact:true})).toHaveValue('50.3');
  await nav.locator('button').nth(3).tap();
  await expect(page.frameLocator('iframe[data-coopt-window=optimize]').getByRole('button',{name:'実行',exact:true})).toBeVisible();
  await nav.locator('button').nth(0).tap();
  await expect(page.locator('.phone-lens-sheet')).toBeVisible();
  const saved=await exportProject(page);
  expect(saved.systemRequirements).toHaveLength(4);
  expect(saved.systemRequirements[0]).toMatchObject({target:49.95,wavelengthScope:'2',op:'>='});
  expect(saved.systemRequirements[1]).toMatchObject({target:50.3,wavelengthScope:'2',op:'<='});
});

test('Web layout preference follows orientation, persists explicit selection and is reversible',async({page})=>{
  await openTriplet(page);
  const nav=page.locator('.phone-nav');
  await page.setViewportSize({width:844,height:390});
  await expect(nav).toBeVisible();
  await page.setViewportSize({width:1120,height:700});
  await expect(nav).not.toBeVisible();
  const settings=page.getByRole('menubar').getByRole('button',{name:'設定',exact:true});
  await settings.tap();
  const select=page.frameLocator('iframe[data-coopt-window=settings]').locator('#workspace-layout');
  await select.selectOption('phone');
  await expect(nav).toBeVisible();
  await page.reload();
  await expect(nav).toBeVisible();
  await settings.tap();
  await expect(select).toHaveValue('phone');
  await select.selectOption('desktop');
  await expect(nav).not.toBeVisible();
  await select.selectOption('auto');
  await page.setViewportSize({width:390,height:844});
  await expect(nav).toBeVisible();
  await nav.getByRole('combobox').selectOption('analysis-image-simulation');
  await expect(page.locator('iframe[data-coopt-window=analysis-image-simulation]')).toBeVisible();
});
