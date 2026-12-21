import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {parseOptimization} from '../src/commands/optimization-command';
import {parseCommands} from '../src/commands/command-engine';

test.use({locale:'ja-JP', viewport:{width:1790,height:974}});

test('OPT accepts an iteration cap and validates all options before starting', () => {
  const parse=(line:string)=>parseOptimization(parseCommands(line)[0].tokens.slice(1));
  expect(parse('opt 10  #最適化実施 最大反復回数 10回')).toEqual({action:'run',options:{maxIterations:10}});
  expect(parse('OPT')).toEqual({action:'run',options:{}});
  expect(parse('opt 4 grid 12 method sqp')).toEqual({action:'run',options:{method:'kkt-sqp',maxIterations:4,grid:12}});
  expect(parse('opt 12 method slsqp')).toEqual({action:'run',options:{method:'slsqp',maxIterations:12}});
  expect(()=>parse('opt 5 slsqp glass top5')).toThrow();
  expect(parse('opt 5 global-sqp rounds 2')).toEqual({action:'run',
    options:{method:'global-sqp',maxIterations:5,maxEscapeLoops:2}});
  expect(parse('opt 10 al')).toEqual({action:'run',options:{method:'kkt',maxIterations:10}});
  expect(parse('OPT 3 GLOBAL-SEARCH ROUNDS 4 SEED 0 SPAN 12.5')).toEqual({action:'run',
    options:{method:'global-search',maxIterations:3,maxEscapeLoops:4,searchSeed:0,searchSpan:12.5}});
  for(const args of ['sqp seed 2','lm span 1','global-search seed 4294967296','global-search seed 3 seed 4',
    'global-search span 0','global-search span 101','global-search seed 1.1','0','-1','3.5','1foo','10 2','10 grid 3','10 grid 0','10 grid','10 lm al','stop 1','method bad','10 grid 8 grid 32','lm rounds 2','global-sqp rounds 0','global-sqp rounds 2 rounds 3']) {
    expect(()=>parse('opt '+args)).toThrow(/HELP OPT/);
  }
});

test('OPT uses the live optimizer window and supports status, stop and rerun',async({page})=>{
  test.setTimeout(150000);
  await page.addInitScript(()=>localStorage.setItem('coopt.ui.editorDecimalPlaces','2'));
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const sample=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'triplet.json'}),sample);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^システムコンソール$/}).click();
  const input=page.getByLabel('光学コマンド入力');
  const log=page.getByRole('log');
  const run=async(line:string)=>{await input.fill(line);await input.press('Enter');await expect(input).toHaveValue('',{timeout:30000});};
  const iframe=page.locator('iframe[data-coopt-window="optimize"]');
  await run('help opt');
  await expect(log).toContainText('OPT STOP');
  await run('opt status');
  await expect(iframe).toHaveCount(0);
  await input.fill('opt 0');
  await input.press('Enter');
  await expect(log).toContainText('N ≥ 1');
  await expect(iframe).toHaveCount(0);
  await run('opt 10  #最適化実施 最大反復回数 10回');
  const frame=iframe.contentFrame();
  const status=frame.locator('.optimize-progress-status');
  const cap=frame.locator('input[type=number]').first();
  const method=frame.locator('.optimize-progress-field select').first();
  const grid=frame.locator('[data-coopt-optimize-grid]');
  await expect(cap).toHaveValue('10');
  await expect(method).toHaveValue('kkt-sqp');
  await expect(grid).toHaveValue('32');
  await expect(status).toHaveText('実行中');
  await run('opt status');
  await expect(log).toContainText(/OPT · Running/i);
  await input.fill('opt 5 lm');await input.press('Enter');
  await expect(log).toContainText('すでに実行中');
  await expect(cap).toHaveValue('10');
  await run('opt stop');
  await expect(status).toHaveText('停止しました',{timeout:30000});
  await expect(frame.locator('.execution-panel')).toHaveAttribute('data-execution','cancelled');
  await expect(frame.locator('[data-coopt-compute]')).toHaveAttribute('data-cuda','unknown');
  await run('opt 2 method al grid 8');
  await expect(cap).toHaveValue('2');
  await expect(method).toHaveValue('kkt');
  await expect(grid).toHaveValue('8');
  await expect(status).toHaveText('完了',{timeout:60000});
  await run('opt status');
  await expect(log).toContainText(/OPT · done .*?2\/2/i);
  await expect(log).toContainText(/\d+\s+\d+:\d+:\d+\.\d\s+\d+\.\d{2}\s/);
  await expect(log).toContainText(/OPT · done .*CPU.*CUDA 未使用/i);
  await expect(iframe).toHaveCount(1);
  expect(await page.evaluate(()=>window.getActiveConfiguration().object.length)).toBe(8);
});

for (const design of [
  {id:'achro',glass:['BSC7','N-F2'],rms:42.873141},
  {id:'tele',glass:['N-BAK4','E-SF6','N-BK7','S-BSL7'],rms:103.078743}
]) {
  for (const rankGlass of [false,true]) test(`OPT ${design.id} · ${rankGlass?'learned top five':'all glasses'} with auto apertures`,async({page})=>{
    const filename='glass-'+design.id+'.json';
    const model=JSON.parse(readFileSync('tests/fixtures/'+filename,'utf8'));
    page.on('dialog',d=>d.accept());
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && window.__loadAllDataObjectIntoApp);
    await page.evaluate(({model,filename})=>window.__loadAllDataObjectIntoApp(model,{filename}),{model,filename});
    await page.waitForFunction(()=>!(window as any).__cooptFileLoadInProgress);
    await page.locator('.app-shell__menuItem').filter({hasText:/^(Optimize|最適化)$/}).first().click();
    const panel=page.frameLocator('iframe[data-coopt-window="optimize"]');
    const shortcut=panel.locator('[data-coopt-optimize-rank-glass]');
    await expect(shortcut).toHaveCount(1);
    await expect(shortcut).not.toBeChecked();
    await page.waitForFunction(()=>{
      const child=(document.querySelector('iframe[data-coopt-window="optimize"]') as HTMLIFrameElement)?.contentWindow as any;
      return child?.getWASMSystem?.()?.isWASMReady && !!child.__cooptOptimizerCommand;
    });
    // Change the option in the command which starts the run, before React commits a render.
    const request=parseOptimization(['10','SQP','GRID','32','GLASS',rankGlass?'TOP5':'ALL']);
    await page.evaluate(request=>{
      const child=(document.querySelector('iframe[data-coopt-window="optimize"]') as HTMLIFrameElement).contentWindow as any;
      child.__cooptOptimizerCommand(request);
    },request);
    await expect(panel.locator('[data-optimize-state]')).toHaveAttribute('data-optimize-state','done',{timeout:120_000});
    await expect(shortcut).toBeChecked({checked:rankGlass});
    const result=await page.evaluate(async req=>{
      const w=window as any;
      const child=(document.querySelector('iframe[data-coopt-window="optimize"]') as HTMLIFrameElement).contentWindow as any;
      const counts=child.OptimizationMVP.getLastProfile().counts;
      const fields=await w.__cooptEvaluateCommittedRequirements(req);
      const rows=w.getActiveConfiguration().opticalSubsystems[0].rows;
      return {
        selected:counts.glassRankedSelected??0,openings:counts.glassApertureRecoveries??0,
        matched:counts.glassMatchedExtras??0,boundary:counts.glassBoundaryExtras??0,reserve:counts.glassReserveTrials??0,stored:w.__cooptReadRunSettings().rankGlass,
        glass:rows.filter((r:any)=>r.material!=='AIR').map((r:any)=>r.material),
        hard:fields.filter((_:any,i:number)=>req[i].sqpRole==='constraint').map((r:any)=>r.status),
        rms:fields.find((r:any)=>r.operand==='SPOT_SIZE_ANNULAR').current,
      };
    },model.systemRequirements);
    expect(result.stored).toBe(rankGlass);
    expect(result.hard).toEqual(['OK','OK','OK','OK']);
    expect(result.glass).toEqual(design.glass);
    expect(result.rms).toBeCloseTo(design.rms,4);
    expect(result.selected).toBe(rankGlass?5*design.glass.length:0);
    if(rankGlass) expect(result.boundary).toBeGreaterThan(0);
    else expect(result.boundary).toBe(0);
    if (design.id==='achro') {
      expect(result.openings).toBeGreaterThan(0);
      if (rankGlass) expect(result.reserve).toBeGreaterThan(0);
    } else if (rankGlass) expect(result.matched).toBeGreaterThan(0);
  });
}
