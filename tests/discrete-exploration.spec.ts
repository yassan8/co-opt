import {test,expect} from '@playwright/test';
import {configuration,pairedSinglet,prescription,singlet,singletTable} from './discrete-group-fixtures';
import {columnKey,groupCsv,parseGroupCsv,type DiscreteGroup} from '../data/discrete-table';
import {generateCandidates} from '../data/discrete-generation';
import {verifyDiscreteGroups} from '../data/discrete-groups';
import {restartCost,seededProbes} from '../optimization/discrete-search';

test.use({locale:'ja-JP'});

function unit():DiscreteGroup {
  const g=singletTable();
  g.columns.push({groupId:'sequential',surfaceId:'back',field:'thickness'});
  for (const row of g.candidates) row.values.push(26);
  return g;
}

test('product of linked stock rows and a range never shuffles lens columns',()=>{
  const g=unit(),original=structuredClone(g);
  const blocks=[
    {columns:g.columns.slice(0,4).map(columnKey),rows:singletTable().candidates.map(r=>r.values)},
    {columns:[columnKey(g.columns[4])],start:26,step:0.1,count:4},
  ];
  const result=generateCandidates(g,{blocks,mode:'replace'});
  expect(result.candidates).toHaveLength(12);
  expect(result.current).toBe('38-576');
  expect(g).toEqual(original);
  for (const [i,r] of result.candidates.entries()) {
    expect(r.values.slice(0,4)).toEqual(g.candidates[Math.floor(i/4)].values.slice(0,4));
    expect(r.values[4]).toBe([26,26.1,26.2,26.3][i%4]);
  }
  const fromTable=generateCandidates(g,{blocks:[blocks[1]],base:'all',mode:'replace'});
  expect(fromTable.candidates.map(r=>r.values)).toEqual(result.candidates.map(r=>r.values));
  expect(parseGroupCsv(groupCsv(fromTable),g.id,fromTable.current)).toEqual(fromTable);
  expect(generateCandidates(g,{blocks:[blocks[1]]}).candidates).toHaveLength(6);
  expect(()=>generateCandidates(g,{blocks:[blocks[1],blocks[1]]})).toThrow(/repeated column/);
  expect(()=>generateCandidates(g,{blocks:[{columns:blocks[0].columns,rows:[[30.36,-30.36]]}]})).toThrow(/Incomplete/);
  expect(()=>generateCandidates(g,{blocks:[{columns:[columnKey(g.columns[2])],start:1,step:2,count:3}]})).toThrow(/Invalid range/);
  expect(()=>generateCandidates(g,{blocks:[{columns:[columnKey(g.columns[4])],start:1,step:0,count:4}]})).toThrow(/Invalid range/);
  expect(()=>generateCandidates(g,{base:'all',blocks:[{columns:[columnKey(g.columns[4])],start:1,step:1,count:2048}]})).toThrow(/limit/);
  expect(g).toEqual(original);
});

test('seeded row probes and categorical restarts cover unseen complete assignments',()=>{
  const a=seededProbes(100,50,12,42,0,0);
  expect(a).toEqual(seededProbes(100,50,12,42,0,0));
  expect(a).not.toEqual(seededProbes(100,50,12,43,0,0));
  expect(a).not.toContain(50);
  expect(new Set(a).size).toBe(12);
  expect(restartCost('escape',1,[0,0],[[0,0]],1,8,0)).toBe(Infinity);
  expect(restartCost('escape',1,[1,1],[[0,0]],1,8,0)).toBeLessThan(restartCost('escape',1,[1,0],[[0,0]],1,8,0));
  expect(restartCost('multistart',10,[1,1],[[0,0]],1,8,6)).toEqual(restartCost('multistart',20,[1,1],[[0,0]],1,8,6));
});

import {open,load,groupPanel} from './discrete-browser-helpers';

test('generated rows stay in preview and the draft until applied. Reload preserves every linked pair',async({page},info)=>{
  const file=singlet();
  await open(page,file);
  const panel=await groupPanel(page);
  const table=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0].discreteGroups![0]);
  await panel.locator('.dg-generate summary').click();
  await panel.locator('[data-generate="sequential/back.radius"]').check();
  const input=panel.locator('.dg-generate textarea');
  await input.fill('17,-17\n21,-21');
  await panel.locator('[data-dg=preview]').click();
  await expect(panel.locator('[data-dg=generated]')).toContainText('5 行');
  expect((await table()).candidates).toHaveLength(3);
  await input.fill('17,-17\n21');
  await expect(panel.locator('[data-dg=insert]')).toHaveCount(0);
  await panel.locator('[data-dg=preview]').click();
  await expect(panel.getByRole('alert')).toContainText('Incomplete');
  await input.fill('17,-17\n21,-21');
  await panel.locator('[data-dg=preview]').click();
  await panel.locator('[data-dg=insert]').click();
  await expect(panel.getByRole('radio')).toHaveCount(5);
  expect((await table()).candidates).toHaveLength(3);
  await panel.getByRole('button',{name:'取消',exact:true}).click();
  await expect(panel.getByRole('radio')).toHaveCount(3);
  await panel.locator('[data-generate="sequential/back.radius"]').uncheck();
  await panel.locator('[data-generate="sequential/front.radius"]').uncheck();
  await panel.locator('[data-generate="sequential/front.thickness"]').check();
  await panel.locator('[data-dg=input]').selectOption('range');
  await panel.locator('[data-dg=base]').selectOption('all');
  await panel.locator('[data-dg=mode]').selectOption('replace');
  for (const [i,v] of ['2.8','0.1','3'].entries()) await panel.locator('[data-series="'+i+'"]').fill(v);
  await panel.locator('[data-dg=preview]').click();
  await expect(panel.locator('[data-dg=generated]')).toContainText('9 行');
  await panel.screenshot({path:info.outputPath('generate.png')});
  await panel.locator('[data-dg=insert]').click();
  await panel.getByRole('radio').nth(4).check();
  await panel.getByRole('button',{name:'一括適用',exact:true}).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  const expected=await table();
  expect(expected.candidates[4].values).toEqual([30.36,2.9,'N-BK7',-30.36]);
  const saved=await page.evaluate(async()=>(await (window as any).coopt.run({steps:[{op:'save'}]})).results[0].data);
  await load(page,saved);
  expect(await table()).toEqual(expected);
  verifyDiscreteGroups(configuration(saved));
});

for (const method of ['global-sqp','global-al','global-lm','global-search']) {
  test(method+' compares every unpenalized full-resolution round and leaves the archive intact',async({page})=>{
    const file=singlet();
    Object.assign(file.configurations.optimizationRules.runSettings,{method,maxEscapeLoops:2,searchSeed:123,searchSpan:8});
    await open(page,file);
    const downloads:string[]=[];
    page.on('download',d=>downloads.push(d.suggestedFilename()));
    const run=await page.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const dir=await root.getDirectoryHandle('coopt-escape-snapshots',{create:true});
      await dir.getFileHandle('keep.json',{create:true});
      const r=await (window as any).coopt.run({steps:[{op:'optimize'},{op:'save'}],timeoutMs:135000});
      const names:string[]=[];
      for await (const name of (dir as any).keys()) names.push(name);
      return {error:r.error,report:r.results[0]?.data?.responses?.[0]?.result?.discrete,model:r.results[1]?.data,names};
    });
    expect(run.error).toBeUndefined();
    expect(run.names).toEqual(['keep.json']);
    expect(downloads).toEqual([]);
    const {model,report}=run;
    expect(report.method).toBe(method);
    expect(report.failedFits).toBe(0);
    expect(report.failedMeasurements).toBe(0);
    expect(report.selection).toEqual(['45-087']);
    const rounds=report.trials.filter((t:any)=>t.phase==='round');
    expect(rounds).toHaveLength(6);
    expect(rounds.some((t:any)=>t.round===2 && (method==='global-search'?t.start:t.minima>0))).toBe(true);
    expect(rounds.some((t:any)=>!t.feasible)).toBe(true);
    const feasible=report.trials.filter((t:any)=>t.phase!=='final' && t.feasible);
    expect(report.score).toBeCloseTo(Math.min(...feasible.map((t:any)=>t.score)),7);
    expect(report.score).toBeLessThan(9);
    expect(report.trials.filter((t:any)=>t.accepted).every((t:any)=>t.feasible)).toBe(true);
    verifyDiscreteGroups(configuration(model));
    expect(prescription(model)[3].radius).toBe(-30.36);
    await load(page,model);
    const readings=await page.evaluate(async model=>(await window.__cooptEvaluateCommittedRequirements(model.systemRequirements,true))
      .map((r:any)=>r.current),model);
    expect(readings[0]).toBeCloseTo(report.score,7);
    expect(readings[1]).toBeGreaterThanOrEqual(22);
  });
}

for (const method of ['global-search','global-sqp']) {
  test(method+' can cross a worsening discrete neighbor and still retain the feasible incumbent',async({page})=>{
    const file=pairedSinglet();
    Object.assign(configuration(file).discreteSearch,{maxChanges:1,passes:3,iterations:0});
    Object.assign(file.configurations.optimizationRules.runSettings,{method,searchSeed:123});
    await open(page,file);
    const run=await page.evaluate(async()=>(window as any).coopt.run({steps:[{op:'optimize'},{op:'save'}]}));
    expect(run.error).toBeUndefined();
    const report=run.results[0].data.responses[0].result.discrete;
    expect(report.fits).toBe(0);
    expect(report.centers[0]).toEqual([0,0]);
    expect([[0,1],[1,0]]).toContainEqual(report.centers[1]);
    expect(report.trials.find((t:any)=>t.phase==='initial' && t.pass===2).score).toBeGreaterThan(report.initialScore);
    expect(report.selection).toEqual(['45-087','long']);
    expect(report.score).toBeCloseTo(8.5031509049,7);
    verifyDiscreteGroups(configuration(run.results[1].data));
  });
}
