import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { editCell, exportProject, pasteCells } from './lens-sheet-helpers';
import { flipLensRange } from '../data/lens-flip';
import { lensLimits, migrateLensLimits, setLensLimits, intersectLensLimits } from '../data/lens-constraints';
import { setCellControl } from '../data/lens-cell-controls';
import { designVariableOptions, listDesignVariables } from '../optimization/design-variables';
import { scanInputSignature } from '../data/optical-subsystems';
import { serializePrescriptionProject } from '../data/project-format';

test.use({locale:'ja-JP'});
const cooke=()=>JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
const config=(file:any)=>file.configurations.configurations[0];
const group=(file:any)=>config(file).opticalSubsystems[0];
const face=(file:any)=>group(file).rows[1];

test('numeric limits are independent of V, survive reload, and never change trace inputs or glass selection',()=>{
  const file=cooke(), g=group(file), r=face(file);
  r.lensCellControls.radius={mode:'V',min:20,max:32,scale:0.02};
  delete r.lensConstraints;
  const original=structuredClone(r);
  const exported=serializePrescriptionProject({...file,configurations:{...file.configurations,
    configurations:[{...config(file)}]}});
  expect(r).toEqual(original);
  expect(face(exported).lensCellControls.radius).toEqual({mode:'V',scale:0.02});
  expect(face(exported).lensConstraints.radius).toEqual({min:20,max:32});
  const before=scanInputSignature(config(file));
  const param=listDesignVariables(config(file)).find(p=>p.key==='radius')!;
  const options=()=>designVariableOptions(config(file),param.id)?.optimize;
  expect(options()).toMatchObject({min:20,max:32,scale:0.02});
  migrateLensLimits(r);
  const once=structuredClone(r);
  migrateLensLimits(r);
  expect(r).toEqual(once);
  setCellControl(g,r,'radius',undefined);
  expect(options().min).toBeUndefined();
  expect(lensLimits(r,'radius')).toEqual({min:20,max:32});
  setCellControl(g,r,'radius',{mode:'V'});
  expect(options()).toMatchObject({min:20,max:32});
  setLensLimits(r,'radius',{max:-10});
  expect(options().min).toBeUndefined();
  expect(options().max).toBe(-10);
  setLensLimits(r,'radius',{});
  expect(options().max).toBeUndefined();
  expect(lensLimits(r,'radius')).toBeUndefined();
  expect(scanInputSignature(config(file))).toBe(before);
  expect(()=>setLensLimits(r,'semidia',{max:0})).toThrow();
  expect(()=>setLensLimits(r,'radius',{min:3,max:3})).toThrow();
  expect(()=>setLensLimits(r,'radius',{min:Infinity})).toThrow();
  expect(intersectLensLimits({min:20,max:32},{max:25})).toEqual({min:20,max:25});
  expect(intersectLensLimits({min:20},{max:18})).toBeUndefined();
});

test('flipping transports spacing limits and reverses signed, one-sided radius limits twice',()=>{
  const file=cooke(),g=group(file);
  g.rows.forEach(migrateLensLimits);
  setLensLimits(g.rows[1],'radius',{min:20,allowedValues:[21,27]});
  const bounds=()=>structuredClone(g.rows.slice(1,3).map((r:any)=>r.lensConstraints));
  const original=bounds();
  flipLensRange(config(file),g.id,1,2);
  expect(bounds()).toEqual([{radius:{min:52,max:96},thickness:original[0].thickness},
    {radius:{max:-20,allowedValues:[-27,-21]},thickness:original[1].thickness}]);
  flipLensRange(config(file),g.id,1,2);
  expect(bounds()).toEqual(original);
});

async function load(page:Page,file:any) {
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'limits.json'}),file);
}
async function open(page:Page,file=cooke()) {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.getWASMSystem?.()?.isWASMReady && !!window.__loadAllDataObjectIntoApp);
  await load(page,file);
}
async function show(page:Page,name:string) {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
}

test('edit and clear a pair of limits in Requirements with undo and redo, then save and reopen',async({page})=>{
  await open(page);
  await show(page,'光学系編集');
  const radius=page.getByRole('gridcell',{name:'S1 曲率半径 (mm)',exact:true}).first();
  await radius.dblclick();
  const dialog=page.locator('dialog.lens-cell-properties');
  await expect(dialog.locator('input:not([type=radio])')).toHaveCount(1);
  await expect(dialog).not.toContainText(/上限|下限/);
  await dialog.locator('button[type=submit]').click();
  await expect(dialog).toHaveCount(0);
  await radius.press('v');
  await expect(radius).not.toHaveAttribute('data-control','V');
  await radius.press('v');
  await expect(radius).toHaveAttribute('data-control','V');
  await show(page,'評価・制約');
  const main=page.locator('#table-system-requirements tbody tr');
  await expect(main).toHaveCount(4);
  await page.getByRole('button',{name:'変数の範囲',exact:true}).click();
  const pane=page.locator('.lens-constraints');
  const row=pane.locator('tbody tr').filter({hasText:'曲率半径'}).first();
  const lo=row.locator('[data-column="Lower limit"]'),hi=row.locator('[data-column="Upper limit"]');
  await expect(pane.locator('tbody tr')).toHaveCount(14);
  await expect(lo).toHaveText(/^20(\.0+)?$/);
  await expect(hi).toHaveText(/^32(\.0+)?$/);
  await expect(row).toContainText('範囲外');
  await pasteCells(lo,'42\t40');
  await expect(pane.getByRole('alert')).toContainText('下限');
  await pasteCells(lo,'34\t37');
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(lo).toHaveText(/^34(\.0+)?$/);
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect(lo).toHaveText(/^20(\.0+)?$/);
  await expect(hi).toHaveText(/^32(\.0+)?$/);
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect(hi).toHaveText(/^37(\.0+)?$/);
  await editCell(lo,'');
  await expect(lo).toHaveText('');
  await expect(row).toContainText('範囲内');
  const saved=await exportProject(page);
  expect(face(saved).lensConstraints.radius).toEqual({max:37});
  expect(face(saved).lensCellControls.radius).toEqual({mode:'V'});
  expect(face(saved).radius).toBe(0);
  expect(saved.systemRequirements).toHaveLength(4);
  await load(page,saved);
  if (!await pane.isVisible()) {
    await show(page,'評価・制約');
    await page.getByRole('button',{name:'変数の範囲',exact:true}).click();
  }
  await expect(hi).toHaveText(/^37(\.0+)?$/);
  await hi.click();
  await hi.press('Delete');
  await expect(row).toContainText('指定なし');
  await pane.getByRole('button',{name:/評価・制約/}).click();
  await expect(main.first()).toBeVisible();
  expect(face(await exportProject(page)).lensConstraints.radius).toBeUndefined();
});

test('the optimizer obeys an upper limit entered in Requirements and saves its accepted thickness',async({page})=>{
  const file=cooke();
  for (const row of group(file).rows) {
    row.radius=row.configurationLensValues?.[':radius']?.common??row.radius;
    delete row.configurationLensValues;
    delete row.lensCellControls;
    delete row.lensConstraints;
  }
  const s1=face(file);
  s1.thickness=5;
  s1.lensCellControls={thickness:{mode:'V'}};
  file.systemRequirements=[{id:1,enabled:true,configId:'1',operand:'CTCT',param1:'1',
    op:'=',target:8,weight:1,tol:0,fieldScope:'DEFAULT',wavelengthScope:'DEFAULT',sqpRole:'objective'}];
  await open(page,file);
  await show(page,'評価・制約');
  await page.getByRole('button',{name:'変数の範囲',exact:true}).click();
  const row=page.locator('.lens-constraints tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('指定なし');
  await editCell(row.locator('[data-column="Upper limit"]'),'5.02');
  await expect(row).toContainText('範囲内');
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.frameLocator('iframe[data-coopt-window="optimize"]');
  await frame.locator('[data-coopt-optimize-method]').selectOption('kkt-sqp');
  await frame.locator('[data-coopt-optimize-iterations]').fill('4');
  await frame.locator('[data-coopt-action=calculate]').click();
  await expect(frame.locator('[data-optimize-state=done]')).toBeVisible();
  await expect(row.locator('[data-column="Current"]')).toHaveText(/^5\.020*$/);
  const saved=await exportProject(page);
  expect(face(saved).thickness).toBeCloseTo(5.02,10);
  expect(face(saved).lensCellControls.thickness).toEqual({mode:'V'});
  expect(face(saved).lensConstraints.thickness).toEqual({max:5.02});
  expect(saved.systemRequirements).toHaveLength(1);
});

function discreteCooke() {
  const doc=cooke();
  for (const r of group(doc).rows) {
    delete r.lensCellControls;
    delete r.lensConstraints;
  }
  const r=face(doc);
  r.thickness=5.2;
  r.lensCellControls={thickness:{mode:'V'}};
  r.lensConstraints={thickness:{allowedValues:[4,5,6,7]}};
  doc.systemRequirements=[{id:1,enabled:true,configId:'1',operand:'CTCT',param1:'1',op:'=',
    target:6.7,weight:1,tol:0,fieldScope:'DEFAULT',wavelengthScope:'DEFAULT',sqpRole:'objective'}];
  return doc;
}

test('edit allowed values, optimize in the window, save and reload the exact SDIST', async({page})=>{
  const file=discreteCooke();
  delete face(file).lensConstraints;
  file.systemRequirements[0]={...file.systemRequirements[0],operand:'SDIST',param2:'2',target:5.58};
  await open(page,file);
  await show(page,'評価・制約');
  await page.getByRole('button',{name:'変数の範囲',exact:true}).click();
  const pane=page.locator('.lens-constraints');
  const cell=pane.locator('[data-column="Allowed values"]');
  await expect(cell).toHaveCount(1);
  await pasteCells(cell,'4,5,,6');
  await expect(pane.getByRole('alert')).toContainText('コンマ');
  await editCell(cell,'5.625, 4.9  5.42、6.6');
  await expect(cell).toHaveText('4.9, 5.42, 5.625, 6.6');
  await expect(pane.locator('[data-column="Status"]')).toHaveText('範囲外');
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect(cell).toBeEmpty();
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect(cell).toContainText('5.625');
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.frameLocator('iframe[data-coopt-window="optimize"]');
  await frame.locator('[data-coopt-optimize-method]').selectOption('kkt-sqp');
  await frame.locator('[data-coopt-optimize-iterations]').fill('4');
  await frame.locator('[data-coopt-action=calculate]').click();
  await expect(frame.locator('[data-optimize-state=done]')).toBeVisible();
  await expect(pane.locator('[data-column="Current"]')).toHaveText(/^5\.6250*$/);
  const saved=await exportProject(page);
  expect(face(saved).thickness).toBe(5.625);
  expect(face(saved).lensCellControls.thickness).toEqual({mode:'V'});
  expect(face(saved).lensConstraints.thickness.allowedValues).toEqual([4.9,5.42,5.625,6.6]);
  await load(page,saved);
  const values=await page.evaluate(async r=>(await (window as any).__cooptEvaluateCommittedRequirements(r)).map((v:any)=>v.current),saved.systemRequirements);
  expect(values).toEqual([5.625]);
});

async function runDiscrete(page:Page,file:any,method='kkt-sqp') {
  await load(page,file);
  return page.evaluate(async ({method,requirements})=>{
    const g=window as any;
    const accepted:number[][]=[];
    const cells=(config:any)=>{
      const r=config.configurations[0].opticalSubsystems[0].rows[1];
      return [r.thickness,r.radius,r.tiltX];
    };
    const result=await g.OptimizationMVP.run({method,maxIterations:6,
      systemRequirementsRows:requirements,kktRequirementsAsConstraints:true,
      onProgress:(e:any)=>{if(e.acceptedSystemConfig)accepted.push(cells(e.acceptedSystemConfig));}});
    const after=g.loadSystemConfigurations();
    return {ok:result.ok,reason:result.reason,accepted,cells:cells(after),
      shared:after.configurations.map((c:any)=>c.opticalSubsystems[0].rows[1].thickness)};
  },{method,requirements:file.systemRequirements});
}

test('KKT-SQP and AL-GN preserve allowed numbers across mixed steps and hard constraints',async({page})=>{
  const file=discreteCooke();
  const r=face(file);
  Object.assign(r,{radius:20,tiltX:1.32});
  Object.assign(r.lensCellControls,{radius:{mode:'V'},tiltX:{mode:'V'}});
  r.lensConstraints.tiltX={allowedValues:[1,2.01]};
  r.lensConstraints.radius={allowedValues:[19,20,21,22]};
  const row=file.systemRequirements[0];
  file.systemRequirements.push({...row,id:2,operand:'RADI',target:21.16},
    {...row,id:3,op:'<=',target:6.4,sqpRole:'constraint'});
  await open(page,file);
  const kkt=await runDiscrete(page,file);
  expect(kkt.ok,kkt.reason).toBe(true);
  expect(kkt.cells).toEqual([6,21,1]);
  expect(kkt.accepted.length).toBeGreaterThan(0);
  delete r.lensConstraints.radius;
  const al=await runDiscrete(page,file,'al-gn');
  expect(al.ok,al.reason).toBe(true);
  expect(al.cells[0]).toBe(6);
  expect(al.cells[1]).toBeCloseTo(21.16,4);
  for(const [thickness,,tilt] of [...kkt.accepted,...al.accepted]) {
    expect([4,5,6]).toContain(thickness);
    expect([1,2.01]).toContain(tilt);
  }
  file.systemRequirements[2].target=3.5;
  const impossible=await runDiscrete(page,file);
  expect(impossible.ok).toBe(false);
  expect(impossible.accepted).toHaveLength(0);
  expect(impossible.cells[0]).toBe(5.2);
  expect(impossible.cells[2]).toBe(1.32);
});

test('common lists must overlap and unsupported optimizers leave the project intact',async({page})=>{
  const file=discreteCooke();
  face(file).configurationLensValues[':thickness']={common:5.2};
  const c=structuredClone(config(file));
  c.id='2';
  c.name='Second';
  file.configurations.configurations.push(c);
  const second=c.opticalSubsystems[0].rows[1];
  second.lensConstraints.thickness.allowedValues=[2,8];
  await open(page,file);
  const disjoint=await runDiscrete(page,file);
  expect(disjoint.ok).toBe(false);
  expect(disjoint.reason).toContain('共通値');
  expect(disjoint.shared).toEqual([5.2,5.2]);
  second.lensConstraints.thickness.allowedValues=[2,5,6,8];
  const refused=await runDiscrete(page,file,'lm');
  expect(refused.ok).toBe(false);
  expect(refused.shared).toEqual([5.2,5.2]);
  const measured=await runDiscrete(page,file);
  expect(measured.ok,measured.reason).toBe(true);
  expect(measured.shared).toEqual([6,6]);
});
