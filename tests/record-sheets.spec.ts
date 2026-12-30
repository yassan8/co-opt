import { expect, test, type Page, type Locator } from '@playwright/test';
import { expandedTriplet } from './expanded-triplet';
import { exportProject } from './lens-sheet-helpers';

test.use({locale:'ja-JP'});

async function openEditor(page:Page, name:string) {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
  return page.locator('.win-mdi-content').getByRole('grid',{name,exact:true});
}

async function edit(cell:Locator,value:string) {
  await cell.dblclick();
  const input=cell.getByRole('textbox');
  await input.fill(value);
  await input.press('Enter');
}

test('source and field sheets edit, drag and move complete records and save them in order',async({page})=>{
  await page.goto('./');
  const source=await openEditor(page,'光源スペクトル');
  await edit(source.getByRole('gridcell',{name:'1 波長（µm）',exact:true}),'0.555123456');
  await source.getByRole('radio',{name:'1 基準波長',exact:true}).check();
  await source.getByRole('button',{name:'行を移動 1',exact:true}).dragTo(source.getByRole('row').nth(3),{targetPosition:{x:30,y:23}});
  await expect(source.getByRole('gridcell',{name:'3 波長（µm）',exact:true})).toHaveText('0.555123456');
  await expect(source.getByRole('radio',{name:'3 基準波長',exact:true})).toBeChecked();
  const field=await openEditor(page,'視野');
  const x=field.getByRole('gridcell',{name:/^1 X/});
  await x.click();await x.press('F2');await x.getByRole('textbox').fill('2.375');await x.getByRole('textbox').press('Tab');
  const enabled=field.getByRole('checkbox',{name:'1 有効',exact:true});
  await enabled.uncheck();
  await field.getByRole('button',{name:'行を移動 1',exact:true}).press('ArrowDown');
  await expect(field.getByRole('gridcell',{name:/^2 X/})).toHaveText('2.375');
  await expect(field.getByRole('checkbox',{name:'2 有効',exact:true})).not.toBeChecked();
  const saved=await exportProject(page);
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>(window as any).__loadAllDataObjectIntoApp(data),saved);
  const restored=await openEditor(page,'光源スペクトル');
  await expect(restored.getByRole('gridcell',{name:'3 波長（µm）',exact:true})).toHaveText('0.555123456');
  await expect(restored.getByRole('radio',{name:'3 基準波長',exact:true})).toBeChecked();
  const restoredField=await openEditor(page,'視野');
  await expect(restoredField.getByRole('gridcell',{name:/^2 X/})).toHaveText('2.375');
  await expect(restoredField.getByRole('checkbox',{name:'2 有効',exact:true})).not.toBeChecked();
  const oldCell=restoredField.getByRole('gridcell',{name:/^2 X/});
  await oldCell.dblclick();
  await oldCell.getByRole('textbox').fill('999');
  await page.evaluate(async()=>{
    const table=(window as any).tableObject;
    await table.replaceData(table.getData());
  });
  await expect(oldCell.getByRole('textbox')).toHaveValue('999');
  await page.evaluate(async()=>{
    const table=(window as any).tableObject;
    const next=table.getData();
    next[1].xHeightAngle=42;
    await table.replaceData(next);
  });
  await expect(oldCell.getByRole('textbox')).toHaveCount(0);
  await expect(oldCell).toHaveText('42');
});

test('change selected operands together without changing field or source, with one scrolling viewport', async({page})=>{
  await page.goto('./');
  page.on('dialog', d=>d.accept());
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'expanded.json'}),expandedTriplet());
  const grid=await openEditor(page,'評価・制約');
  const cell=(r:number)=>grid.getByRole('gridcell',{name:r+' 制約',exact:true});
  const bulk=page.getByRole('combobox',{name:'制約を一括変更'});
  await expect(cell(26)).toHaveText(/スポット/);
  const data=()=>page.evaluate(()=>(window as any).systemRequirementsEditor.getData());
  const before=await data();
  const viewport=async()=>grid.evaluate(el=>{
    const sheet=el.parentElement!, outer=el.closest('.win-mdi-content')!;
    const wrappers=[];
    for(let p=sheet.parentElement;p;p=p.parentElement){
      if(p.scrollHeight>p.clientHeight+1 || p.scrollWidth>p.clientWidth+1)
        wrappers.push([p.className,p.scrollWidth-p.clientWidth,p.scrollHeight-p.clientHeight]);
      if(p===outer) break;
    }
    const {bottom}=sheet.getBoundingClientRect();
    return {wrappers,overflowX:sheet.scrollWidth>sheet.clientWidth,overflowY:sheet.scrollHeight>sheet.clientHeight,
      gap:outer.getBoundingClientRect().bottom-bottom, left:sheet.scrollLeft, top:sheet.scrollTop};
  });
  const initial=await viewport();
  expect(initial.wrappers).toEqual([]);
  expect(initial.gap).toBeGreaterThanOrEqual(-1);
  expect(initial.gap).toBeLessThan(22);
  expect(initial.overflowX && initial.overflowY).toBeTruthy();
  await cell(3).click();
  await expect(bulk).toBeDisabled();
  await cell(5).click({modifiers:['Control']});
  await expect(grid.locator('tbody tr[aria-selected=true]')).toHaveCount(2);
  await bulk.selectOption('TA_RMS_UM');
  await expect(cell(3)).toHaveText(/横収差RMS/);
  await expect(cell(4)).toHaveText(/スポット/);
  await expect(cell(5)).toHaveText(/横収差RMS/);
  await cell(3).click();
  await cell(26).click({modifiers:['Shift']});
  await expect(grid.locator('tbody tr[aria-selected=true]')).toHaveCount(24);
  await bulk.selectOption('TA_RMS_UM');
  await expect(cell(26)).toHaveText(/横収差RMS/);
  const after=await data();
  expect(after).toHaveLength(27);
  const evaluatedInputs=await page.evaluate(()=> {
    const editor=(window as any).systemRequirementsEditor;
    return editor.getData().map((row:any)=>editor._buildScopedOperandObjects(row,row)[0]);
  });
  for(const [index,row] of after.entries()) {
    const original=before[index];
    expect(row.operand).toBe(index>=2 && index<=25?'TA_RMS_UM':original.operand);
    for(const key of ['op','target','tol','weight','configId','sqpRole','enabled','fieldScope','wavelengthScope'])
      expect(row[key]).toEqual(original[key]);
    if(index>=2 && index<=25) {
      expect(evaluatedInputs[index].param1).toBe(original.wavelengthScope);
      expect(evaluatedInputs[index].param2).toBe(original.fieldScope);
      expect(row.param2).toBe(original.fieldScope);
    }
  }
  await cell(26).click();
  await cell(26).press('End');
  await expect.poll(async()=>(await viewport()).left).toBeGreaterThan(0);
  expect((await viewport()).top).toBeGreaterThan(0);
  await page.locator('#requirements-container').getByRole('button',{name:'詳細',exact:true}).click();
  expect((await viewport()).wrappers).toEqual([]);
  await expect(page.locator('.requirement-detail-sheet')).toBeVisible();
  await expect.poll(()=>cell(26).evaluate(el=>{
    const sheet=el.closest('.lens-sheet')!;
    return el.getBoundingClientRect().bottom<=sheet.getBoundingClientRect().top+sheet.clientTop+sheet.clientHeight+1;
  })).toBe(true);
  const saved=await exportProject(page);
  expect(saved.systemRequirements.filter((r:any)=>r.operand==='TA_RMS_UM')).toHaveLength(24);
});

test('moving requirement and memo rows keeps arithmetic references attached to the original operands',async({page})=>{
  await page.goto('./');
  const grid=await openEditor(page,'評価・制約');
  await page.waitForFunction(()=>typeof (window as any).systemRequirementsEditor?.setData==='function');
  await page.evaluate(()=>{
    const editor=(window as any).systemRequirementsEditor;
    const base=editor.createDefaultRequirementRow();
    editor.setData([{...base,id:1,target:10},{...base,id:2,target:20},{...base,id:3,operand:'REQMATH',param1:'1',param2:'-',param3:'2'},{id:4,rowType:'memo',memo:'Review'}]);
    editor.saveToStorage();
  });
  await expect(grid.getByRole('gridcell',{name:'1 制約',exact:true})).toHaveText('指定面間の有効焦点距離');
  await expect(grid.getByRole('gridcell',{name:'3 制約',exact:true})).toHaveText('評価項目間の四則演算');
  await edit(grid.getByRole('gridcell',{name:'2 目標',exact:true}),'25.25');
  await grid.getByRole('button',{name:'行を移動 2',exact:true}).press('ArrowUp');
  await expect(grid.getByRole('gridcell',{name:'1 目標',exact:true})).toHaveText('25.25');
  await grid.getByRole('button',{name:'行を移動 4',exact:true}).dragTo(grid.getByRole('row').nth(1),{targetPosition:{x:20,y:2}});
  await expect(grid.getByRole('gridcell',{name:'1 制約',exact:true})).toHaveText('Review');
  const saved=await exportProject(page);
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>(window as any).__loadAllDataObjectIntoApp(data),saved);
  await expect((await openEditor(page,'評価・制約')).getByRole('gridcell',{name:'1 制約',exact:true})).toHaveText('Review');
  const rows=await page.evaluate(()=>(window as any).systemRequirementsEditor.getData());
  expect(rows.map((r:any)=>r.id)).toEqual([1,2,3,4]);
  expect(rows[3]).toMatchObject({operand:'REQMATH',param1:'3',param3:'2'});
  expect(Number(rows[1].target)).toBe(25.25);
});
