import {test,expect,type Page} from '@playwright/test';
import {configuration,pairedSinglet,singlet,singletTable,prescription} from './discrete-group-fixtures';
import {open,load,groupPanel} from './discrete-browser-helpers';
import {verifyDiscreteGroups} from '../data/discrete-groups';
import {groupCsv,parseGroupCsv,plainDecimal} from '../data/discrete-table';
import {generationInput,registerCandidates} from '../data/candidate-preview';

test.use({locale:'ja-JP',viewport:{width:1560,height:1040}});
const columns=['sequential/front.radius','sequential/front.thickness','sequential/front.material','sequential/back.radius'];
const generator=(rules:any,previewOnly=true)=>({
  op:'discrete-groups',generator:{id:'Stock lens',rules,previewOnly},exportCsv:'Stock lens',
});
async function run(page:Page,steps:any[]) {
  return page.evaluate(async s=>(window as any).coopt.run({steps:s,timeoutMs:90000}),steps);
}

test('no binary rounding in rule text, csv or the linked-row handoff',()=>{
  expect(plainDecimal(-1.05e-7)).toBe('-0.000000105');
  expect(plainDecimal(1e21)).toBe('1000000000000000000000');
  const g=singletTable(),rules:any={variables:[{name:'T',column:columns[1],source:{kind:'list',values:['0.0000001']}}]};
  const input=generationInput(g,rules);
  const row=input.rows[0].slice();
  row[1]='0.0000001';
  const data:any={mode:'replace',rows:[{distance:1,row,from:0,digits:['00000001']}],stats:{}};
  const converted=registerCandidates(g,rules,data);
  expect(groupCsv(converted)).toContain('0.0000001');
  expect(parseGroupCsv(groupCsv(converted),g.id).candidates).toEqual(converted.candidates);
  row[1]='9007199254740993';
  expect(()=>registerCandidates(g,rules,data)).toThrow(/precision/);
  row[1]='0.0000001';row[2]='SILICA';
  expect(()=>registerCandidates(g,rules,data)).toThrow(/Linked/);
});

test('UI turns two linked dimensions into a digit-constrained table, previews top rows, saves CSV, reloads and undoes',async({page},info)=>{
  await open(page,singlet());
  const pane=await groupPanel(page);
  const item=(key:string)=>pane.locator('[data-rule="'+key+'"]');
  const state=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0].discreteGroups![0]);
  await pane.locator('.dg-rules>summary').click();
  await item('name').fill('R');
  await item('kind').selectOption('digits');
  await item('digits').fill('2');
  await item('places').fill('0');
  await item('allowed').fill('0123');
  await item('sign').selectOption('positive');
  await item('column').selectOption(columns[1]);
  await item('add').click();
  await item('name').fill('T');
  await item('kind').selectOption('digits');
  await item('digits').fill('2');
  await item('places').fill('1');
  await item('allowed').fill('0123');
  await item('sign').selectOption('positive');
  for (let k=0;k<10;k++) await pane.locator('[data-digit="'+k+'"]').fill(k<4?'1':'0');
  await item('constraints').fill('R>0 && T>0\nALLDIFFERENT(DIGIT(R,1),DIGIT(T,1))');
  await item('total').fill('4');
  await item('preview').click();
  await expect(item('stats')).toContainText('候補 12',{timeout:20000});
  await expect(item('stats')).toContainText('Rust-WASM');
  await expect(pane.locator('.dg-ranked tbody tr')).toHaveCount(10);
  expect(await state()).toEqual(singletTable());
  await pane.locator('.dg-ranked').scrollIntoViewIfNeeded();
  await pane.screenshot({path:info.outputPath('digits-preview.png')});
  const download=page.waitForEvent('download');
  await item('export').click();
  const stream=await (await download).createReadStream();
  const data=[];for await(const b of stream)data.push(b);
  const csv=parseGroupCsv(Buffer.concat(data).toString(),'Stock lens');
  expect(csv.candidates).toHaveLength(12);
  await item('register').click();
  expect(await state()).toEqual(singletTable());
  await pane.getByRole('button',{name:'一括適用',exact:true}).click();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  const chosen=await state();
  expect(chosen.candidates).toEqual(csv.candidates);
  expect(chosen.generator!.variables[0].name).toBe('R');
  const saved=(await run(page,[{op:'save'}])).results[0].data;
  verifyDiscreteGroups(configuration(saved));
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  expect(await state()).toEqual(singletTable());
  await history.getByRole('button',{name:'やり直す'}).click();
  expect(await state()).toEqual(chosen);
  await load(page,saved);
  expect(await state()).toEqual(chosen);
  const regenerated=await run(page,[{op:'discrete-groups',generator:{id:'Stock lens',previewOnly:true}}]);
  expect(regenerated.results[0].data.preview.rows).toHaveLength(12);
});

test('GUI stops long work and requires an explicit decision before using partial results',async({page})=>{
  await open(page,singlet());
  const pane=await groupPanel(page);
  const item=(name:string)=>pane.locator('[data-rule="'+name+'"]');
  await pane.locator('.dg-rules>summary').click();
  await item('kind').selectOption('digits');
  await item('sign').selectOption('positive');
  await item('digits').fill('10');
  await item('places').fill('1,2,3');
  await item('weight').fill('0');
  await item('nodes').fill('5000000');
  await item('preview').click();
  await item('stop').click();
  await expect(item('preview')).toBeEnabled();
  await expect(item('stats')).toHaveCount(0);
  await item('nodes').fill('32');
  await item('preview').click();
  await expect(item('stats')).toContainText('打ち切り',{timeout:20000});
  await expect(item('register')).toBeDisabled();
  await item('partial').check();
  await expect(item('register')).toBeEnabled();
  await item('min').fill('0');
  await expect(item('register')).toHaveCount(0);
  expect(await page.evaluate(()=>window.loadSystemConfigurations().configurations[0].discreteGroups![0])).toEqual(singletTable());
});

test('formula generation checks every row before the mixed optimizer, then reacquires the same winners',async({page})=>{
  const lens=pairedSinglet();
  await open(page,lens);
  const plan={base:'all',variables:[
    {name:'A',column:columns[0],source:{kind:'table'}},
    {name:'B',column:columns[3],source:{kind:'table'}},
    {name:'T',column:columns[1],source:{kind:'formula',expression:'ROUND(BASE,2)'}},
  ],constraints:['T >= 2.40','INSET(NDIGITS(B),1,4)','B = 0 || A + B = 0']};
  const first=await run(page,[generator(plan),generator(plan,false),{op:'optimize'},{op:'save'}]);
  expect(first.error).toBeUndefined();
  const [preview,edit,fit,save]=first.results.map((item:any)=>item.data);
  expect(preview.applied).toBe(false);expect(edit.applied).toBe(true);
  expect(preview.csv).toEqual(edit.csv);
  expect(edit.groups[0].candidates).toHaveLength(3);
  for (const row of edit.groups[0].candidates) expect(singletTable().candidates).toContainEqual(row);
  expect(fit.responses[0].result.discrete.selection).toEqual(['45-087','long']);
  expect(prescription(save)[3].thickness).toBe(28.47);
  expect(configuration(save).discreteGroups[0].generator.constraints).toEqual(plan.constraints);
  verifyDiscreteGroups(configuration(save));
  await load(page,save);
  const measured=await page.evaluate(async file=>(await window.__cooptEvaluateCommittedRequirements(file.systemRequirements,true))
    .map((r:any)=>r.current),save);
  expect(measured[0]).toBeCloseTo(8.5031509049,7);
  expect(measured[1]).toBeGreaterThan(22);
});

test('failed formulas, empty lists and budget limits never modify the design',async({page})=>{
  await open(page,singlet());
  const v={name:'T',column:columns[1],source:{kind:'formula',expression:'1/3'}};
  for (const rule of [{variables:[v]},{variables:[v],constraints:['unknown(T)']},
    {variables:[{...v,source:{kind:'list',values:[]}}]},
    {variables:[{...v,source:{kind:'linear',start:'0.10',step:'0.1',count:20}}],maxNodes:5}]) {
    const response=await run(page,[generator(rule,false)]);
    expect(response.error).toBeTruthy();
    expect(await page.evaluate(()=>window.loadSystemConfigurations().configurations[0].discreteGroups![0])).toEqual(singletTable());
  }
});
