import { expect, test } from '@playwright/test';
import { COMMANDS, commandUsage, parseCommands } from '../src/commands/command-engine';
import { commandNamesJa } from '../src/commands/japanese-commands';
import { operandNamesJa } from '../src/shared/operand-names-ja';
import { readFileSync } from 'node:fs';
import { connectedOperandDefinitions } from '../data/connected-operand-definitions';

test('every console command and registered operand has an unambiguous Japanese input name',()=>{
  expect(new Set(Object.values(commandNamesJa)).size).toBe(COMMANDS.length);
  for(const command of COMMANDS) {
    const label=commandNamesJa[command.name];
    expect(parseCommands(label)[0].tokens).toEqual([command.name]);
    expect(commandUsage(command,true)).toContain(label);
  }
  const definitions=readFileSync(new URL('../ui/editors/merit-function-inspector.ts',import.meta.url),'utf8');
  const keys=Array.from(definitions.matchAll(/^  "([A-Z0-9_]+)": \{/gm),match=>match[1]);
  expect(Object.keys(operandNamesJa).sort()).toEqual([...keys,...Object.keys(connectedOperandDefinitions)].sort());
  for(const key of Object.keys(operandNamesJa)) {
    expect(operandNamesJa[key]).toBeTruthy();
    expect(parseCommands('評価 '+operandNamesJa[key])[0].tokens).toEqual(['EVAL',key]);
  }
  expect(parseCommands("レンズ名 '波長; 面1'")[0].tokens).toEqual(['TIT','波長; 面1']);
  expect(parseCommands("面コメント 面1 '像面'")[0].tokens).toEqual(['SLB','S1','像面']);
  expect(parseCommands('レンズデータ ソルブ 曲率半径 面2 -1 0')[0].tokens).toEqual(['LDE','S','RADIUS','S2','-1','0']);
  expect(parseCommands('レンズデータ レンズ反転 面２～面４')[0].tokens).toEqual(['FLIP','S2..4']);
});

test.use({locale:'ja-JP'});
test('Japanese help, console input, evaluation and JSON operations work in the browser',async({page})=>{
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const catalog=await page.evaluate(()=>(window as any).coopt.catalog());
  expect(Object.keys(catalog.operationNamesJa).sort()).toEqual(Object.keys(catalog.operations).sort());
  const result=await page.evaluate(()=>(window as any).coopt.run({steps:[
    {op:'コマンド',text:'レンズ 新規; レンズ名 "評価; 波長"; 波長 440nm 550nm 660nm; 基準波長 2; Y画角 0 5'},
    {op:'コマンド',text:'ヘルプ 波長'}, {op:'コマンド',text:'評価 有効焦点距離 引数1=1'}, {op:'保存'},
  ]}));
  expect(result.error).toBeUndefined();
  expect(result.ok).toBe(true);
  expect(result.results[1].data.map((line:any)=>line.text).join(' ')).toContain('波長 486.1327nm');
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
  await input.fill('ヘルプ レンズ反転'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('レンズ反転 面2 面4');
});

test('typed Japanese commands and Japanese reference suggestions are usable in the system console',async({page})=>{
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByLabel('光学コマンド入力');
  await input.fill('レンズフリ');
  await expect(page.getByRole('option').filter({hasText:'レンズフリップ'})).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('レンズフリップ ');
  await input.fill('ヘルプ 評価'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('有効焦点距離 · EFL');
  await input.fill('レンズ 新規; 波長 440nm 550nm 660nm; 基準波長 2'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('基準波長: W2 = 0.55 µm');
  await input.fill('評価 有効焦点距離 引数1=2'); await input.press('Enter');
  await expect(page.getByRole('log')).toContainText('有効焦点距離 · EFL =');
});

test('new wavelengths persist through direct reference selection, history replay, and the JSON listing', async ({page}) => {
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const panel=page.locator('.command-workspace');
  const input=panel.getByLabel('光学コマンド入力');
  const log=panel.getByRole('log');
  const json=panel.locator('#coopt-json-result');
  const primary='基準波長 2';
  const request=JSON.stringify({op:'コマンド',text:'一覧'});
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
  await run('レンズ 新規; 波長 440nm 550nm 660nm');
  await run(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.55 µm');
  await input.fill(request); await input.press('Enter');
  await expectListing('0.44, 0.55, 0.66');
  await run('波長 450nm 580nm 650nm');
  await run(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.58 µm');
  await run('基準波長 1');
  await expect(referenceOutput).toHaveText('基準波長: W1 = 0.45 µm');
  await recall(primary);
  await expect(referenceOutput).toHaveText('基準波長: W2 = 0.58 µm');
  await recall(request);
  await expectListing('0.45, 0.58, 0.65');
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const saved=await page.evaluate(()=>(window as any).coopt.run({op:'保存'}));
  const project=saved.results[0].data.configurations;
  const active=project.configurations.find((c:any)=>c.id===project.activeConfigId);
  expect(active.sourceSets[0].rows.map((r:any)=>[Number(r.wavelength),Boolean(r.primary)])).toEqual([
    [0.45,false],[0.58,true],[0.65,false],
  ]);
});
