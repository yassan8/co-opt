import { expect, test } from '@playwright/test';
import { COMMANDS, parseCommands } from '../src/commands/command-engine';
import { operandNamesJa } from '../src/shared/operand-names-ja';
import { readFileSync } from 'node:fs';
import { connectedOperandDefinitions } from '../data/connected-operand-definitions';

test('command syntax uses ASCII and retains Japanese text in design values and labels',()=>{
  for(const command of COMMANDS) {
    for(const name of [command.name,...(command.aliases ?? [])]) expect(name).toMatch(/^[A-Z0-9_?]+$/);
    expect(command.usage).toMatch(/^[\x20-\x7e]+$/);
  }
  const definitions=readFileSync(new URL('../ui/editors/merit-function-inspector.ts',import.meta.url),'utf8');
  const keys=Array.from(definitions.matchAll(/^  "([A-Z0-9_]+)": \{/gm),match=>match[1]);
  expect(Object.keys(operandNamesJa).sort()).toEqual([...keys,...Object.keys(connectedOperandDefinitions)].sort());
  expect(parseCommands("TIT '評価; 波長'")[0].tokens).toEqual(['TIT','評価; 波長']);
  expect(parseCommands("SLB S1 '像面'")[0].tokens).toEqual(['SLB','S1','像面']);
  expect(parseCommands('lde flip S2..S4')[0].tokens).toEqual(['flip','S2..S4']);
});

test.use({locale:'ja-JP'});
test('ASCII console and JSON commands preserve Japanese design data',async({page})=>{
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const catalog=await page.evaluate(()=>(window as any).coopt.catalog());
  expect(Object.keys(catalog.operationNamesJa).sort()).toEqual(Object.keys(catalog.operations).sort());
  const result=await page.evaluate(()=>(window as any).coopt.run({steps:[
    {op:'command',text:'LEN NEW; TIT "評価; 波長"; WL 440nm 550nm 660nm; REF 2; YAN 0 5'},
    {op:'command',text:'HELP WL'}, {op:'command',text:'EVAL EFL param1=1'}, {op:'save'},
  ]}));
  expect(result.error).toBeUndefined();
  expect(result.ok).toBe(true);
  expect(result.results[1].data.map((line:any)=>line.text).join(' ')).toContain('WL 486.1327nm');
  expect(result.results[2].data.map((line:any)=>line.text).join(' ')).toContain('EFL =');
  const system=result.results[3].data.configurations;
  const c=system.configurations.find((item:any)=>item.id===system.activeConfigId);
  expect(c.name).toBe('評価; 波長');
  const source=c.sourceSets[0].rows;
  expect(source.map((item:any)=>Number(item.wavelength))).toEqual([0.44,0.55,0.66]);
  expect(source[1].primary).toBeTruthy();
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByLabel('光学コマンド入力');
  await input.fill('HELP FLIP'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('FLIP S2 S4');
});

test('completion and help offer letter commands in the Japanese interface',async({page})=>{
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByLabel('光学コマンド入力');
  await input.fill('fl');
  await expect(page.getByRole('option').filter({hasText:'FLIP'})).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('FLIP ');
  await input.fill('HELP EVAL'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('EFL · 有効焦点距離');
  await input.fill('波長 500nm'); await input.press('Enter');
  await expect(page.getByRole('log').locator('.is-error').last()).toContainText('未対応のコマンド: 波長');
  const rejected=await page.evaluate(()=>(window as any).coopt.run({op:'保存'}));
  expect(rejected.ok).toBe(false);
});

test('new wavelengths persist through direct reference selection, history replay, and the JSON listing', async ({page}) => {
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const panel=page.locator('.command-workspace');
  const input=panel.getByLabel('光学コマンド入力');
  const log=panel.getByRole('log');
  const json=panel.locator('#coopt-json-result');
  const primary='REF 2';
  const request=JSON.stringify({op:'command',text:'LIS'});
  async function run(text:string) {
    await input.fill(text);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(log.locator('.is-error')).toHaveCount(0);
  }
  async function recall(text:string) {
    await panel.getByRole('tab',{name:/^履歴/}).click();
    await panel.getByRole('button').filter({has:page.getByText(text,{exact:true})}).click();
    await expect(input).toHaveValue(text);
    await panel.locator('#coopt-json-run').click();
  }
  async function expectListing(values:string) {
    await expect(json).toHaveValue(new RegExp(values.replaceAll('.', '\\.')));
    const result=JSON.parse(await json.inputValue());
    expect(result.ok).toBe(true);
    const lines=result.results[0].data.map((line:{text:string})=>line.text.split('\n')[0]);
    expect(lines).toContain('WL [µm]: '+values);
  }
  const referenceOutput=log.locator('.is-result').filter({hasText:'基準波長: W'}).last();
  await run('LEN NEW; WL 440nm 550nm 660nm');
  await run(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.55 µm');
  await input.fill(request); await input.press('Enter');
  await expectListing('0.44, 0.55, 0.66');
  await run('WL 450nm 580nm 650nm');
  await run(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.58 µm');
  await run('REF 1');
  await expect(referenceOutput).toHaveText('基準波長: W1 = 0.45 µm');
  await recall(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.58 µm');
  await recall(request);
  await expectListing('0.45, 0.58, 0.65');
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const saved=await page.evaluate(()=>(window as any).coopt.run({op:'save'}));
  const project=saved.results[0].data.configurations;
  const active=project.configurations.find((c:any)=>c.id===project.activeConfigId);
  expect(active.sourceSets[0].rows.map((r:any)=>[Number(r.wavelength),Boolean(r.primary)])).toEqual([
    [0.45,false],[0.58,true],[0.65,false],
  ]);
});
