import { test, expect, type Page } from '@playwright/test';
import { prepare } from './triplet-fixture';

test.use({locale:'ja-JP', viewport:{width:1480,height:1000}});

async function load(page:Page, kind:'lower'|'upper'|'equal'|'band'|'impossible'|'free'|'cancel') {
  // Pin the external table and compression assets to the same versions
  // as the Web build. Chromium already implements import maps.
  await page.route('https://unpkg.com/tabulator-tables@6.2.5/dist/**',route=>{
    const file=route.request().url().endsWith('.css')?'css/tabulator.min.css':'js/tabulator.min.js';
    return route.fulfill({path:'node_modules/tabulator-tables/dist/'+file});
  });
  await page.route('https://cdn.jsdelivr.net/npm/lz-string@1.5.0/libs/lz-string.min.js',
    route=>route.fulfill({path:'node_modules/lz-string/libs/lz-string.min.js'}));
  await page.route('https://ga.jspm.io/npm:es-module-shims@*/dist/es-module-shims.js',route=>route.abort());
  await page.addInitScript(()=>{
    if(window.top===window && /^https?:$/.test(location.protocol)) localStorage.setItem('coopt.ui.language','ja');
  });
  await prepare(page,doc=>{
    const cfg=doc.configurations.configurations[0];
    cfg.opticalSubsystems[0].rows[1].lensCellControls={radius:{mode:'V'}};
    const soft={enabled:true,id:1,configId:cfg.id,operand:'EFL',param1:'2',op:'=',target:kind==='upper'?55:45,
      weight:1,tol:0,sqpRole:'objective',fieldScope:'DEFAULT',wavelengthScope:'DEFAULT'};
    const limit={...soft,id:2,target:48,sqpRole:'constraint',op:'>='};
    doc.systemRequirements=[soft];
    if (kind==='lower') doc.systemRequirements.push(limit);
    if (kind==='upper') doc.systemRequirements.push({...limit,op:'<=',target:51});
    if (kind==='equal' || kind==='band') doc.systemRequirements.push({...limit,op:'=',tol:kind==='band'?0.25:0});
    if (kind==='impossible') doc.systemRequirements.push(limit,{...limit,id:3,op:'<=',target:47});
  });
  await page.waitForFunction(()=>!!(window as any).__cooptMainReady && !!(window as any).coopt?.run);
  const first=page.locator('[data-mdi-window-id="system-text-window"] button').first();
  if(await first.isVisible()) await first.click();
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.[0]?.operand==='EFL');
}

async function run(page:Page,cancel=false) {
  return page.evaluate(async stop=>{
    const g=window as any, accepted:any[]=[];
    const req=g.systemRequirementsEditor.getData();
    const result=await g.OptimizationMVP.run({
      method:'slsqp',maxIterations:20,systemRequirementsRows:req,
      shouldStop:()=>stop && accepted.length>0,
      onProgress:(e:any)=>{
        if(e.acceptedSystemConfig) accepted.push({radius:e.acceptedSystemConfig.configurations[0].opticalSubsystems[0].rows[1].radius,
          efl:e.requirementSnapshots[0].current,feasible:e.feasible});
      }
    });
    const [row]=await g.__cooptEvaluateCommittedRequirements(req);
    const {ok,reason,termination,converged,before,best,aborted,slsqp,strictValidation,objectiveScore}=result;
    return {ok,reason,termination,converged,before,best,aborted,slsqp,strictValidation,objectiveScore,after:row.current,accepted};
  },cancel);
}

for(const [kind,goal,eq,ineq] of [
  ['free',45,0,0], ['lower',48,0,1], ['upper',51,0,1], ['equal',48,1,0], ['band',47.75,0,2]
] as const) {
  test('Rust SLSQP · Cooke triplet EFL · '+kind, async ({page})=>{
    await load(page,kind);
    const r=await run(page);
    expect(r.ok,r.reason).toBe(true);
    expect(r.slsqp).toMatchObject({mode:0,engine:'rust-wasm',equalities:eq,inequalities:ineq});
    expect(r.converged).toBe(true);
    expect(r.strictValidation.feasible).toBe(true);
    expect(r.after).toBeCloseTo(goal,6);
    if (kind==='lower' || kind==='band') expect(r.after).toBeGreaterThanOrEqual(goal);
    if (kind==='upper') expect(r.after).toBeLessThanOrEqual(goal);
    expect(r.best).toBeCloseTo(Math.abs(r.after-(kind==='upper'?55:45)),7);
    expect(r.objectiveScore).toBeCloseTo(r.best**2,7);
    expect(r.accepted.length).toBeGreaterThan(0);
    expect(r.accepted.length).toBeLessThan(r.slsqp.evaluations);
  });
}

test('SLSQP · contradictions do not change the prescription',async({page})=>{
  await load(page,'impossible');
  const r=await run(page);
  expect(r.ok).toBe(false);
  expect(r.converged).toBe(false);
  expect(r.after).toBeCloseTo(49.96041961,6);
});

test('SLSQP · stop retains only an accepted design',async({page})=>{
  await load(page,'cancel');
  const r=await run(page,true);
  expect(r.aborted).toBe(true);
  expect(r.converged).toBe(false);
  expect(r.accepted).toHaveLength(1);
  expect(r.after).toBeCloseTo(r.accepted[0].efl,7);
});

test('GUI · SLSQP applies the required EFL limit and saves the method', async({page},info)=>{
  await load(page,'lower');
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const iframe=page.locator('[data-mdi-window-id="optimize"] iframe[data-coopt-window="optimize"]');
  const f=iframe.contentFrame();
  const method=f.locator('[data-coopt-optimize-method]');
  await method.selectOption('slsqp');
  await expect(f.locator('[data-coopt-optimize-constraints]')).toBeChecked();
  await expect(f.locator('[data-coopt-ad]')).toHaveCount(0);
  await expect(f.locator('[data-coopt-optimize-rank-glass]')).toHaveCount(0);
  await f.locator('[data-coopt-optimize-iterations]').fill('20');
  await f.locator('[data-coopt-action=calculate]').click();
  await expect(f.locator('[data-optimize-state=done]')).toBeVisible({timeout:35000});
  await expect(f.locator('[data-optimize-state=done]')).toHaveText('収束');
  await iframe.screenshot({path:info.outputPath('slsqp.png')});
  const saved=await page.evaluate(async()=>{
    const g=window as any;
    const r=await g.coopt.run({op:'save'});
    if (!r.ok) throw Error(r.error);
    const cfg=(r.results[0].data.project??r.results[0].data).configurations;
    const [row]=await g.__cooptEvaluateCommittedRequirements(g.systemRequirementsEditor.getData());
    return {settings:cfg.optimizationRules.runSettings,efl:row.current,radius:cfg.configurations[0].opticalSubsystems[0].rows[1].radius};
  });
  expect(saved.settings).toMatchObject({method:'slsqp',autoDiff:false,rankGlass:false,inequalityConstraints:true});
  expect(saved.efl).toBeGreaterThanOrEqual(48);
  expect(saved.efl).toBeCloseTo(48,6);
  expect(Number(saved.radius)).toBeCloseTo(21.64558579,6);
});

test('GUI · infeasible SLSQP leaves the saved prescription untouched', async({page})=>{
  await load(page,'impossible');
  const savedRadii=()=>page.evaluate(async()=>{
    const g=window as any;
    const r=await g.coopt.run({op:'save'});
    if (!r.ok) throw Error(r.error);
    const cfg=(r.results[0].data.project??r.results[0].data).configurations;
    return cfg.configurations[0].opticalSubsystems[0].rows.map((row:any)=>row.radius);
  });
  const initial=await savedRadii();
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const f=page.locator('[data-mdi-window-id="optimize"] iframe[data-coopt-window="optimize"]').contentFrame();
  await f.locator('[data-coopt-optimize-method]').selectOption('slsqp');
  await f.locator('[data-coopt-optimize-iterations]').fill('10');
  await f.locator('[data-coopt-action=calculate]').click();
  await expect(f.locator('[data-optimize-state=error]')).toBeVisible({timeout:35000});
  await expect(f.locator('.optimize-notice')).toContainText('開始時の設計を保持');
  expect(await savedRadii()).toEqual(initial);
});
