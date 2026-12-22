import { expect, test } from '@playwright/test';
import { COMMANDS, parseCommands } from '../src/commands/command-engine';
import { operandNamesJa } from '../src/shared/operand-names-ja';
import { readFileSync } from 'node:fs';
import { zoneKeys } from '../data/zone-operands';
import { diagramMetrics } from '../data/curve-operand-definitions';
import { connectedOperandDefinitions } from '../data/connected-operand-definitions';

test('command syntax uses ASCII and retains Japanese text in design values and labels',()=>{
  for(const command of COMMANDS) {
    for(const name of [command.name,...(command.aliases ?? [])]) expect(name).toMatch(/^[A-Z0-9_?]+$/);
    expect(command.usage).toMatch(/^[\x20-\x7e]+$/);
  }
  const definitions=readFileSync(new URL('../ui/editors/merit-function-inspector.ts',import.meta.url),'utf8');
  // Some operand definitions (e.g. wavefront RMS) are created by a factory.
  const keys=Array.from(definitions.matchAll(/^  "([A-Z0-9_]+)": /gm),match=>match[1]);
  expect(Object.keys(operandNamesJa).sort()).toEqual([...keys,...diagramMetrics,...zoneKeys,...Object.keys(connectedOperandDefinitions)].sort());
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
  await expect(page.getByRole('log')).toContainText('S2..S4 FLIP');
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

test('surface-first edits, completions, reference examples and even coefficients survive reload', async ({page}) => {
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input = page.getByLabel('光学コマンド入力');
  const log = page.getByRole('log');
  await page.getByRole('tab',{name:'リファレンス',exact:true}).click();
  await page.getByLabel('コマンドを検索').fill('RDY');
  await page.getByRole('button',{name:'S1 RDY 1000',exact:true}).click();
  await expect(input).toHaveValue('S1 RDY 1000');
  await input.fill('S1 rd'); await input.press('Tab');
  await expect(input).toHaveValue('S1 RDY ');
  await input.fill('LEN NEW; S1 RDY 1000; S1 THI 5; S1 A2 0.01; S1 A4 -1e-5; S1 AEVEN 6 2e-8; S1 A24 1e-24; S1 SUR');
  await input.press('Enter');
  await expect(log).toContainText('A2=0.01');
  await expect(log).toContainText('A24=1e-24');
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const result=await page.evaluate(()=>(window as any).coopt.run({op:'save'}));
  const project=result.results[0].data.configurations;
  const active=project.configurations.find((c:any)=>c.id===project.activeConfigId);
  const row=active.opticalSubsystems.find((g:any)=>g.id==='sequential').rows[1];
  expect(row).toMatchObject({radius:1000,thickness:5,surfType:'Aspheric even',coef0:0.01,coef1:-1e-5,coef2:2e-8,higherEven:{24:1e-24}});
});

for (const sample of [
  {family:'even',command:'S1 A2 0.01; S1 A4 -1e-5; S1 A6 2e-8; S1 A24 1e-12',deviation:0.01*2**2-1e-5*2**4+2e-8*2**6+1e-12*2**24},
  {family:'odd',command:'S1 A3 1e-6; S1 AOdd 5 2e-9; S1 A23 1e-12',deviation:1e-6*2**3+2e-9*2**5+1e-12*2**23},
]) {
  test('WebAssembly traces the commanded '+sample.family+' polynomial after saving it', async ({page}) => {
    await page.goto('./');
    await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
    const hits=await page.evaluate(async command=>{
      const api=(window as any).coopt;
      const response=await api.run({steps:[
        {op:'command',text:'LEN NEW; S1 RDY 1000; S1 K -1; '+command},
        {op:'save'},
      ]});
      const project=response.results[1].data.configurations;
      const active=project.configurations.find((c:any)=>c.id===project.activeConfigId);
      const row=active.opticalSubsystems.find((g:any)=>g.id==='sequential').rows[1];
      const wasm=await import(new URL('rust-wasm/pkg/surface_origins.js',document.baseURI).href);
      await wasm.default();
      const ray=new Float64Array([2,0,-5,0,0,1]);
      return [row.radius,'INF'].map(radius=>{
        const rows=JSON.stringify([{...row,radius}]);
        const handle=wasm.register_trace_system_metadata_with_rows_json(rows,0.55,0);
        return Array.from(wasm.trace_ray_batch_hit_point_cached(ray,1,0,1,handle));
      });
    },sample.command);
    for(const [i,hit] of hits.entries()) {
      expect(hit[0]).toBe(1);
      expect(hit[4]).toBeCloseTo(sample.deviation+(i===0?0.002:0),9);
    }
  });
}

test('odd asphere orders and values agree in SUR and both extended editor views after reload', async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem('coopt.ui.editorDecimalPlaces','3'));
  await page.goto('./');
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByLabel('光学コマンド入力');
  await input.fill('LEN NEW; S1 RDY 1000; S1 A3 1e-6; S1 AOdd 5 2e-9; S1 A23 1e-13; S1 SUR');
  await input.press('Enter');
  const listing=page.getByRole('log').locator('.is-result').filter({hasText:'A3='}).last();
  await expect(listing).toContainText('A5=2.000e-9');
  const terms=Object.fromEntries(Array.from((await listing.innerText()).matchAll(/\b(A\d+)=([^\s]+)/g), m=>[m[1],Number(m[2])]));
  expect(terms).toEqual({A3:1e-6,A5:2e-9,A23:1e-13});
  await page.reload();
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if (await nav.count()) await nav.first().click();
  const open=async(name:string)=>{if(await nav.isVisible())await nav.click();await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();};
  await open('拡張データエディタ');
  const ext=page.getByRole('region',{name:'拡張データエディタ',exact:true});
  await ext.getByRole('combobox',{name:'編集する光学系'}).selectOption('sequential');
  await ext.getByRole('listbox',{name:'面一覧'}).getByRole('option',{name:/^S1\b/}).click();
  for (const [name,value] of Object.entries(terms)) {
    expect(Number(await ext.getByRole('gridcell',{name:name+' 値',exact:true}).innerText())).toBe(value);
  }
  await ext.getByRole('button',{name:'面比較'}).click();
  for (const [name,value] of Object.entries(terms)) {
    expect(Number(await ext.getByRole('gridcell',{name:'S1 '+name,exact:true}).innerText())).toBe(value);
  }
  const cell=ext.getByRole('gridcell',{name:'S1 A5',exact:true});
  await cell.press('F2'); await cell.locator('input').fill('-3e-9'); await cell.locator('input').press('Enter');
  await expect(cell).toHaveText('-3.000e-9');
  await open('システムコンソール'); await input.fill('S1 SUR'); await input.press('Enter');
  await expect(listing).toContainText('A5=-3.000e-9');
});
