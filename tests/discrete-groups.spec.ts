import { test,expect } from '@playwright/test';
import { checkTable,columnKey,groupCsv,parseGroupCsv } from '../data/discrete-table';
import { selectedGroups,verifyDiscreteGroups,withDiscreteGroups } from '../data/discrete-groups';
import { exportProject } from './lens-sheet-helpers';
import { singlet, singletTable, catalogCsv, configuration, prescription } from './discrete-group-fixtures';

test.use({locale:'ja-JP'});

test('catalog rows round trip, qualify IDs and reject empty, shifted or non-numeric cells',()=>{
  const g=singletTable();
  g.candidates[0].id=g.current='A, "1"';
  g.columns[0].surfaceId='a./b';
  expect(columnKey(g.columns[0])).toBe('sequential/a%2E%2Fb.radius');
  expect(parseGroupCsv('\uFEFF'+groupCsv(g),g.id)).toEqual(g);
  for (const v of ['','12mm','0xff','NaN','Infinity','1e309','1e-400','1,2'])
    expect(()=>parseGroupCsv(catalogCsv.replace('12.92',v),'test')).toThrow();
  expect(()=>parseGroupCsv(catalogCsv.replace('45-087','38-576'),'test')).toThrow(/Duplicate candidate/);
  expect(()=>parseGroupCsv(catalogCsv.replace('back.radius','front.radius'),'test')).toThrow(/Duplicate column/);
  expect(()=>parseGroupCsv(catalogCsv.replace('38-576','=cmd'),'test')).toThrow(/Invalid name/);
  expect(()=>checkTable({...g,current:'missing'})).toThrow(/Unknown candidate/);
});

test('whole-row substitutions keep V metadata, reject overlap, out-of-list, mixed and solved cells',()=>{
  const file=singlet(),c=configuration(file),rows=prescription(file);
  const g=singletTable();
  rows[2].lensCellControls={radius:{mode:'V'},material:{mode:'V'}};
  rows[2].lensConstraints={radius:{allowedValues:[12.92,30.36,17.63]}};
  const before=structuredClone(c);
  const alt=selectedGroups([g],{'Stock lens':'22-205'});
  const next=withDiscreteGroups(c,alt);
  const r=(next.opticalSubsystems[0] as any).rows;
  expect([r[2].radius,r[2].thickness,r[2].material,r[3].radius]).toEqual(alt[0].candidates[2].values);
  expect(r[2].lensCellControls).toEqual(rows[2].lensCellControls);
  expect(r[2].lensConstraints).toEqual(rows[2].lensConstraints);
  expect(next.opticalSystem[3].radius).toBe(-17.63);
  expect(c).toEqual(before);
  r[3].radius=0;
  expect(()=>verifyDiscreteGroups(next)).toThrow(/Partial/);
  expect(()=>withDiscreteGroups(c,[g,{...g,id:'Other'}])).toThrow(/Overlap/);
  expect(()=>withDiscreteGroups(c,[{...g,id:'Other',enabled:false},g])).not.toThrow();
  expect(()=>selectedGroups([g],{bogus:'38-576'})).toThrow(/Unknown/);
  const malformed=singletTable();
  malformed.candidates[2].values[2]='no such glass';
  expect(()=>withDiscreteGroups(c,[malformed])).toThrow(/Unknown glass/);
  expect(c).toEqual(before);
  rows[2].lensConstraints.radius.allowedValues.pop();
  expect(()=>withDiscreteGroups(c,alt)).toThrow(/Outside variable limits/);
  rows[2].lensCellControls.radius={mode:'S',sourceId:'back',scale:1,offset:0};
  expect(()=>withDiscreteGroups(c,[g])).toThrow(/solved column/);
  delete rows[2].lensCellControls.radius;
  rows.splice(1,0,{...rows[1],configurationSurfaceId:'extra'});
  expect(withDiscreteGroups(c,alt).opticalSystem[3].radius).toBe(17.63);
});

import {open,load,groupPanel} from './discrete-browser-helpers';

test('edit, cancel, apply, undo and reopen a full stock lens in the GUI',async({page},info)=>{
  await open(page,singlet(false));
  const panel=await groupPanel(page);
  const btn=(name:string)=>panel.getByRole('button',{name,exact:true});
  const system=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0]);
  await btn('グループを追加').click();
  await panel.getByLabel('グループ名').fill('Stock lens');
  await panel.locator('[type=file]').setInputFiles({name:'catalog.csv',mimeType:'text/csv',buffer:Buffer.from(catalogCsv)});
  await expect(panel.getByRole('radio')).toHaveCount(3);
  await panel.getByRole('radio').last().check();
  await expect(panel.locator('[data-column="sequential/front.radius"]').last()).toHaveValue('17.63');
  const download=page.waitForEvent('download');
  await btn('CSV保存').click();
  const stream=await (await download).createReadStream();
  const buffers=[]; for await (const chunk of stream) buffers.push(chunk);
  expect(parseGroupCsv(Buffer.concat(buffers).toString(), 'Stock lens')).toEqual(singletTable());
  await btn('一括適用').click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel.getByRole('radio').last()).toBeChecked();
  expect((await system()).opticalSubsystems[0].rows[2].material).toBe('SILICA');
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  expect((await system()).discreteGroups).toBeUndefined();
  expect((await system()).opticalSubsystems[0].rows[3].radius).toBe(0);
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect(panel.getByRole('radio').last()).toBeChecked();
  const cell=panel.locator('[data-column="sequential/front.radius"]').last();
  await cell.fill('');
  await btn('一括適用').click();
  await expect(panel.getByRole('alert')).toContainText('front.radius');
  expect((await system()).opticalSubsystems[0].rows[2].radius).toBe(17.63);
  await btn('取消').click();
  await expect(cell).toHaveValue('17.63');
  await panel.getByRole('radio').nth(1).check();
  await btn('一括適用').click();
  const saved=await exportProject(page);
  expect(configuration(saved).discreteGroups[0].current).toBe('45-087');
  expect(prescription(saved)[3].radius).toBe(-30.36);
  await load(page,saved);
  await groupPanel(page);
  await expect(panel.getByRole('radio').nth(1)).toBeChecked();
  await panel.screenshot({path:info.outputPath('table.png')});
  await panel.getByRole('checkbox',{name:'有効',exact:true}).uncheck();
  await btn('一括適用').click();
  expect((await system()).discreteGroups[0].enabled).toBe(false);
  await btn('グループを削除').click();
  await btn('一括適用').click();
  expect((await system()).discreteGroups).toBeUndefined();
  expect((await system()).opticalSubsystems[0].rows[3].radius).toBe(-30.36);
});

test('build a two-surface table by keyboard, then reject an external partial change',async({page})=>{
  await open(page,singlet(false));
  const panel=await groupPanel(page);
  const btn=(name:string)=>panel.getByRole('button',{name,exact:true});
  await btn('グループを追加').click();
  for (const field of ['front.radius','back.radius']) {
    await panel.locator('[data-dg=surface]').selectOption({label:'Singlet · S'+(field.startsWith('front')?2:3)});
    await panel.locator('[data-dg=field]').selectOption('sequential/'+field);
    await btn('列を追加').click();
  }
  await btn('候補を追加').click();
  await panel.getByRole('radio').last().check();
  await panel.locator('[data-column="sequential/front.radius"]').last().fill('25');
  await panel.locator('[data-column="sequential/back.radius"]').last().fill('-25');
  await btn('一括適用').click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  const result=await page.evaluate(()=>{
    const file=window.loadSystemConfigurations();
    const sub=file.configurations[0].opticalSubsystems[0];
    sub.rows[2].radius=12;
    try {window.saveSystemConfigurations(file);} catch (e) {return String(e);}
    return 'unexpected success';
  });
  expect(result).toContain('Partial group change');
  const rows=await page.evaluate(()=>window.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows);
  expect([rows[2].radius,rows[3].radius]).toEqual([25,-25]);
  const corrupt=singlet();
  prescription(corrupt)[2].radius=33;
  const rejected=await page.evaluate(async f=>window.__loadAllDataObjectIntoApp(f,{filename:'bad.json'}),corrupt);
  expect(rejected).toBe(false);
  const unchanged=await page.evaluate(()=>window.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows);
  expect([unchanged[2].radius,unchanged[3].radius]).toEqual([25,-25]);
});
