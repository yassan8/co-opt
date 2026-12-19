import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { OptimizationDiagnostics, type RunReport } from '../optimization/optimization-diagnostics';
import { expandedTriplet } from './expanded-triplet';

test.use({locale:'ja-JP'});

test('counts decisions once and preserves the last confirmed score across rejection, stop, and restart',()=>{
  const reports:RunReport[]=[];
  const meter=new OptimizationDiagnostics('1',{method:'global-al',grid:32,limit:4,hardLimits:true},r=>reports.push(r));
  const counts={evaluations:1,rustSqpRecoveryDirections:2,rustSqpRecoveryAccepts:1};
  meter.bind(counts);
  meter.update({phase:'start',requirementScore:3,feasible:false});
  meter.update({phase:'accept',iter:0,method:'kkt',requirementScore:4});
  counts.evaluations++;
  meter.update({phase:'iter',iter:0,method:'kkt',accepted:true,feasible:true,requirementScore:4});
  meter.update({phase:'iter',iter:1,method:'kkt',accepted:false,requirementScore:1});
  meter.update({phase:'escape-restart',escapeLoop:2});
  meter.bind({evaluations:3,rustSqpRecoveryDirections:1,rustEscapeGradients:2});
  meter.update({phase:'start',requirementScore:7,feasible:true});
  meter.update({phase:'accept',iter:1,method:'lm',escapeProgress:{offset:2},requirementScore:5,feasible:true});
  meter.finish('stopped',4);
  meter.finish('done',0);
  const r=reports.at(-1)!;
  expect(r).toMatchObject({accepted:2,rejected:1,initial:3,best:4,score:4,status:'stopped',iteration:3});
  expect(r.counters?.evaluations).toBe(5);
  expect(r.counters).toMatchObject({rustSqpRecoveryDirections:3,rustSqpRecoveryAccepts:1,rustEscapeGradients:2});
  expect(r.rows.map(row=>row.score)).toEqual([3,4,4,undefined,7,5,4]);
  expect(r.rows.at(-2)?.improvement).toBe(2);
  expect(reports[0].rows).toHaveLength(0);
});

test('limits retained data to numerical steps and labels unavailable native step times',()=>{
  let r:RunReport;
  const m=new OptimizationDiagnostics('run',{method:'shape-sqp',limit:600},data=>r=data);
  m.completeShape({initialCost:600,cost:0,iterations:600,stopReason:'iterationLimit',
    history:Array.from({length:600},(_,i)=>({accepted:true,cost:599-i,damping:i}))},'native');
  expect(r!.rows).toHaveLength(500);
  expect(r!.omitted).toBe(102);
  expect(r!.rows.at(-2)).toMatchObject({decision:'accept',score:0,step:600,damping:599});
  expect(r!.rows.at(-2)?.elapsedMs).toBeUndefined();
  expect(r!.accepted).toBe(600);
  const broken=new OptimizationDiagnostics('run',{method:'lm',limit:1},()=>{throw new Error('pane closed');});
  broken.update({phase:'start',requirementScore:4});
  broken.finish('error');
});

async function startPage(page:Page) {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const top=page.getByRole('menubar');
  const settings=top.getByRole('button',{name:'設定',exact:true});
  const frame=page.frameLocator('iframe[data-coopt-window="settings"]');
  const option=frame.getByRole('checkbox',{name:'デバッグモード'});
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  const openNav=async()=>{if(await nav.isVisible()) await nav.click();};
  const debug=page.locator('.win-tree-leaf').filter({hasText:/^デバッグ$/});
  const pane=page.locator('#mdi-aux-optimizer-debug');
  return {top,settings,option,openNav,debug,pane};
}

test('debug is opt-in, follows Display and closes when disabled',async({page})=>{
  const {settings,option,openNav,debug,pane}=await startPage(page);
  await openNav();
  await expect(debug).toHaveCount(0);
  await settings.click();
  await expect(option).not.toBeChecked();
  await option.check();
  await openNav();
  await debug.click();
  await expect(pane).toContainText('計算時間と評価履歴');
  await page.reload({waitUntil:'domcontentloaded'});
  await settings.click();
  await expect(option).toBeChecked();
  await option.uncheck();
  await openNav();
  await expect(debug).toHaveCount(0);
  await expect(pane).toHaveCount(0);
});

test('live KKT-SQP, final table score, history export and stop',async({page})=>{
  test.setTimeout(135_000);
  const {settings,option,openNav,debug,pane,top}=await startPage(page);
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'triplet.json'}),expandedTriplet());
  await settings.click();
  await option.check();
  await openNav();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await openNav();
  await debug.click();
  await top.getByRole('button',{name:'最適化',exact:true}).click();
  const opt=page.frameLocator('iframe[data-coopt-window="optimize"]');
  const run=opt.locator('button[data-coopt-action=calculate]');
  const limit=opt.locator('input[type=number]').first();
  await limit.fill('3');
  await limit.press('Tab');
  const ui=pane.locator('.optimizer-diagnostics');
  await run.press('Enter');
  await expect(ui).toHaveAttribute('data-status','running');
  await expect(ui.locator('[data-retained]')).not.toHaveText('—');
  await expect(ui).toHaveAttribute('data-status','done',{timeout:75_000});
  const score=Number((await opt.locator('body').innerText()).match(/評価値\s*([0-9.]+)/)?.[1]);
  expect(Number(await ui.locator('[data-retained]').innerText())).toBeCloseTo(score,5);
  await expect(ui.locator('.od-timing')).toContainText('スポット一括計算');
  await ui.getByText('反復履歴',{exact:true}).press('Enter');
  await expect(ui.locator('[data-decision=accept]')).not.toHaveCount(0);
  const save=async(name:string)=>{
    const wait=page.waitForEvent('download');
    await ui.getByText(name,{exact:true}).press('Enter');
    return readFile(await (await wait).path(),'utf-8');
  };
  const report:RunReport=JSON.parse(await save('JSON'));
  expect(report.accepted+report.rejected).toBe(3);
  expect(report.counters?.evaluations).toBeGreaterThan(3);
  expect(report.score).toBeCloseTo(score,5);
  expect(JSON.stringify(report)).not.toContain('opticalSystemRows');
  const csv=(await save('CSV')).trim().split(/\r?\n/);
  expect(csv).toHaveLength(report.rows.length+1);
  expect(csv.at(-1)).toContain(',finish,');
  await limit.fill('20');
  await limit.press('Tab');
  await run.press('Enter');
  await expect(ui).toHaveAttribute('data-status','running');
  await expect(ui.locator('[data-decision=accept]')).not.toHaveCount(0);
  await opt.getByRole('button',{name:'停止',exact:true}).press('Enter');
  await expect(ui).toHaveAttribute('data-status','stopped');
  await expect(ui.locator('[data-decision=stop]')).toHaveCount(1);
  await expect(ui.locator('[data-retained]')).not.toHaveText('—');
});
