import {test,expect,type Page} from '@playwright/test';
import {configuration,pairedSinglet,prescription,singlet,singletTable} from './discrete-group-fixtures';
import {alternativeCount,exhaustiveAlternatives,groupSearchSettings,pointAt,probeRows,screenAlternatives} from '../optimization/discrete-search';
import {groupDomain,materialize,pinnedProblem} from '../optimization/discrete-domain';
import {verifyDiscreteGroups} from '../data/discrete-groups';

test.use({locale:'ja-JP'});

test('complete joint substitutions, no duplicates, no partial rows or bound drift',()=>{
  const system=pairedSinglet().configurations, domain=groupDomain(system);
  expect(domain).toHaveLength(2);
  const ordered=materialize(system,domain,[1,1]);
  const {inner,restore,variables}=pinnedProblem(ordered,domain);
  expect(variables).toHaveLength(0);
  expect(inner.configurations[0].discreteGroups).toBeUndefined();
  const result=restore(inner);
  expect(result.configurations[0].discreteGroups?.map(g=>g.current)).toEqual(['45-087','long']);
  const back=(inner.configurations[0].opticalSubsystems[0] as any).rows[3];
  back.thickness=23.4;
  expect(()=>restore(inner)).toThrow(/Candidate drift/);
  const settings=groupSearchSettings({maxChanges:3,maxCandidates:23});
  const points=exhaustiveAlternatives([2,3,4],[0,1,1],settings).map(p=>pointAt([0,1,1],p).join(','));
  expect(new Set(points).size).toBe(23);
  expect(points).not.toContain('0,1,1');
  expect(alternativeCount([2,3,4],2)).toBe(17);
  expect(()=>exhaustiveAlternatives([2,3,4],[0,1,1],{...settings,maxCandidates:22})).toThrow(/23/);
  expect(()=>groupSearchSettings({passes:0})).toThrow(/passes/);
  expect(probeRows(10,1,4,0)).toEqual([0,4,6,9]);
});

test('signed optical responses screen a cancelling pair before either single',()=>{
  const measured=(value:number)=>({score:Math.abs(value),feasible:true,violation:0,
    readings:[{value,target:0,tol:0,op:'=',weight:1,hard:false}]});
  const selected=screenAlternatives(measured(1),[
    [{axis:0,row:1,result:measured(-4)},{axis:0,row:2,result:measured(8)}],
    [{axis:1,row:1,result:measured(5)}],
  ],groupSearchSettings({maxCandidates:1,maxChanges:2}));
  expect(pointAt([0,0],selected[0])).toEqual([1,1]);
  expect(selected[0].estimate).toBe(0);
});

import {open} from './discrete-browser-helpers';

export async function workflow(page:Page,method:string,search?:any) {
  const reply=await page.evaluate(async({method,search})=>(window as any).coopt.run({
    steps:[...(search?[{op:'discrete-groups',search}]:[]),
      {op:'optimize',options:[{target:'[data-coopt-optimize-method]',value:method}]},{op:'save'}],
    timeoutMs:135000,
  }),{method,search});
  expect(reply.error).toBeUndefined();
  const result=reply.results.at(-2).data.responses.find((r:any)=>r.command==='optimize').result;
  const model=reply.results.at(-1).data;
  const report=result.discrete;
  expect(report.method).toBe(method);
  verifyDiscreteGroups(configuration(model));
  return {result,model,report};
}

for (const method of ['kkt-sqp','slsqp','kkt']) {
  test(method+' reoptimizes the air gap behind a pinned stock lens, then remeasures the saved design',async({page})=>{
    const lens=singlet(),front=prescription(lens)[2];
    front.lensCellControls={radius:{mode:'V'},material:{mode:'V'}};
    await open(page,lens);
    const {model,result,report}=await workflow(page,method);
    expect(report.feasible).toBe(true);
    expect(report.selection).toEqual(['45-087']);
    expect(report.localIterations).toBeGreaterThan(0);
    expect(report.trials.some((t:any)=>t.point[0]===2 && !t.feasible && t.unmet?.some((v:string)=>v.includes('EFL')))).toBe(true);
    expect(report.trials.filter((t:any)=>t.accepted).every((t:any)=>t.feasible)).toBe(true);
    expect(result.score).toBeCloseTo(8.502,2);
    expect(result.score).toBeCloseTo(report.score,7);
    const rows=prescription(model);
    expect(rows[2].lensCellControls.material.mode).toBe('V');
    expect(rows[3].thickness).toBeCloseTo(28.465,1);
    expect(model.systemRequirements[1].current).toBeCloseTo(30,1);
    const check=await page.evaluate(async file=>{
      await window.__loadAllDataObjectIntoApp(file,{filename:'winner.json'});
      return (await window.__cooptEvaluateCommittedRequirements(file.systemRequirements,true)).map((r:any)=>r.current);
    },model);
    expect(check[0]).toBeCloseTo(result.score,7);
    expect(check[1]).toBeGreaterThanOrEqual(22);
  });
}

test('stock lens and spacer need a simultaneous exchange. Compare to six independent prescriptions',async({page})=>{
  const file=pairedSinglet();
  await open(page,file);
  const {report:one}=await workflow(page,'kkt-sqp',{maxChanges:1});
  expect(one.selection).toEqual(['38-576','short']);
  expect(one.localIterations).toBe(0);
  const {report:two,model}=await workflow(page,'kkt-sqp',{maxChanges:2,maxCandidates:3});
  expect(two.selection).toEqual(['45-087','long']);
  expect(two.score).toBeLessThan(one.score);
  expect(two.probes).toBe(3);
  expect(two.comparisons).toBe(4);
  expect(configuration(model).discreteSearch.maxChanges).toBe(2);
  const actual=await page.evaluate(async file=>{
    // Build independent prescriptions directly. No group code or extra optimizer calls.
    const cfg=file.configurations.configurations[0],rows=cfg.opticalSubsystems[0].rows;
    const [lens,gap]=cfg.discreteGroups;
    delete cfg.discreteGroups; delete cfg.discreteSearch;
    const scores=[];
    for (const a of lens.candidates) for (const b of gap.candidates) {
      [rows[2].radius,rows[2].thickness,rows[2].material,rows[3].radius]=a.values;
      rows[3].thickness=b.values[0];
      await window.__loadAllDataObjectIntoApp(file,{filename:'reference.json'});
      const measured=await window.__cooptEvaluateCommittedRequirements(file.systemRequirements,true);
      scores.push({name:[a.id,b.id],score:measured[0].current,feasible:measured[1].status==='OK'});
    }
    return scores;
  },file);
  expect(actual).toHaveLength(6);
  const ref=actual.filter((a:any)=>a.feasible).sort((a:any,b:any)=>a.score-b.score)[0];
  expect(ref.name).toEqual(two.selection);
  expect(ref.score).toBeCloseTo(two.score,7);
  await page.evaluate(f=>window.__loadAllDataObjectIntoApp(f,{filename:'start.json'}),file);
  const {report:all}=await workflow(page,'slsqp',{strategy:'exhaustive',maxChanges:2,maxCandidates:5});
  expect(all.selection).toEqual(two.selection);
  expect(all.score).toBeCloseTo(two.score,7);
  expect(all.comparisons).toBe(6);
  for (const t of all.trials) {
    const idx=2*t.point[0]+t.point[1];
    expect(t.feasible).toBe(actual[idx].feasible);
    expect(t.values[0]).toBeCloseTo(actual[idx].score,7);
  }
});

test('single-cell lists remain exact during group optimization. No feasible design preserves the start',async({page})=>{
  const file=pairedSinglet(true);
  await open(page,file);
  const {model,report}=await workflow(page,'slsqp');
  expect(report.axes[1].scalar).toBe(true);
  expect(prescription(model)[3].thickness).toBe(28.47);
  expect(prescription(model)[3].lensConstraints.thickness.allowedValues).toEqual([23.4,28.47]);
  file.systemRequirements[1].target=90;
  await page.evaluate(f=>window.__loadAllDataObjectIntoApp(f,{filename:'impossible.json'}),file);
  const no=await workflow(page,'kkt');
  expect(no.report.selection).toBeNull();
  expect(no.report.feasible).toBe(false);
  expect(prescription(no.model)[3].thickness).toBe(23.4);
  expect(configuration(no.model).discreteGroups).toEqual([singletTable()]);
});

test('stopping after a trial keeps only a verified whole row, without persisting trial values',async({page})=>{
  await open(page,singlet());
  const run=await page.evaluate(async()=>{
    const w=window as any;
    const saved=JSON.parse(localStorage.getItem('systemConfigurations')!);
    let stop=false;
    const writes:string[]=[];
    // Force a status refresh during both the starting and fitted measurements.
    // It may retire its own reader, never a candidate needed by the solver.
    const evaluate=w.__cooptEvaluateCommittedRequirements;
    let cancelledDisplay=0;
    w.__cooptEvaluateCommittedRequirements=(...args:any[])=>{
      const pending=evaluate(...args);
      if (w.__cooptPreferRuntimeSystemConfig) {
        cancelledDisplay++;
        w.__cooptCancelDisplayRequirements();
      }
      return pending;
    };
    const result=await w.OptimizationMVP.run({
      method:'kkt-sqp',maxIterations:2,spotRayCountFast:64,kktStrictRayGridSize:8,
      systemRequirementsRows:saved.systemRequirements,shouldStop:()=>stop,
      onProgress(ev:any) {
        const live=JSON.parse(localStorage.getItem('systemConfigurations')!);
        const cfg=live.configurations[0];
        writes.push([cfg.discreteGroups[0].current,cfg.opticalSubsystems[0].rows[3].thickness].join('/'));
        if (ev.groupProgress?.phase==='probe') stop=true;
      },
    });
    w.__cooptEvaluateCommittedRequirements=evaluate;
    return {cancelledDisplay,writes,report:result.discrete,config:result.systemConfigSnapshot.configurations[0]};
  });
  expect(run.cancelledDisplay).toBeGreaterThanOrEqual(2);
  expect(run.report.trials[0]).toMatchObject({phase:'initial',accepted:true,feasible:true});
  expect(run.report.failedMeasurements).toBe(0);
  expect(run.writes.length).toBeGreaterThan(1);
  expect(new Set(run.writes)).toEqual(new Set(['38-576/26']));
  expect(run.report.aborted).toBe(true);
  expect(run.report.feasible).toBe(true);
  expect(run.report.trials.some((t:any)=>t.phase==='fit' && t.accepted)).toBe(true);
  verifyDiscreteGroups(run.config);
});

test('exchange controls persist and real optimize window can undo a compound substitution',async({page},info)=>{
  const file=pairedSinglet();
  await open(page,file);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.getByRole('button',{name:'離散変数グループ',exact:true}).click();
  const pane=page.locator('.discrete-groups');
  await pane.getByText('交換と再最適化',{exact:true}).click();
  await pane.locator('[data-dg=strategy]').selectOption('exhaustive');
  await pane.locator('[data-dg=maxCandidates]').fill('5');
  await pane.locator('[data-dg=iterations]').fill('0');
  await pane.getByRole('button',{name:'一括適用',exact:true}).click();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await pane.screenshot({path:info.outputPath('settings.png')});
  const config=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0]);
  expect((await config()).discreteSearch.iterations).toBe(0);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const opt=page.frameLocator('iframe[data-coopt-window="optimize"]');
  await opt.locator('[data-coopt-optimize-method]').selectOption('slsqp');
  await opt.locator('[data-coopt-action="calculate"]').click();
  await expect(opt.locator('.optimize-progress-status')).toHaveAttribute('data-optimize-state','done',{timeout:60000});
  await expect(opt.locator('[data-coopt-group-result]')).toContainText('45-087 / long');
  expect((await config()).discreteGroups.map((g:any)=>g.current)).toEqual(['45-087','long']);
  const history=page.getByRole('menubar').locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  expect((await config()).discreteGroups.map((g:any)=>g.current)).toEqual(['38-576','short']);
  await history.getByRole('button',{name:'やり直す'}).click();
  expect((await config()).discreteGroups.map((g:any)=>g.current)).toEqual(['45-087','long']);
});
