import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';

// Exercise the real window including OPFS. Never use a private test file or
// the user's browser profile. The only saved designs here belong to this test.
for (const method of ['global-search', 'global-sqp', 'global-al', 'global-lm']) {
  test(method+' evaluates each round and restores the lowest raw feasible score',async({page})=>{
    test.setTimeout(130000);
    page.on('dialog',d=>d.accept());
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady &&
      typeof window.__loadAllDataObjectIntoApp==='function');
    const data=JSON.parse(await readFile('Examples/Double Gauss F2 Reference Start.json','utf8'));
    Object.assign(data.configurations.optimizationRules.runSettings,
      {method,maxIterations:2,grid:16,maxEscapeLoops:2,width:1,height:0.1,searchSeed:18,searchSpan:12.5});
    await page.evaluate(d=>window.__loadAllDataObjectIntoApp(d,{filename:'F2.json'}),data);
    await page.getByRole('menubar').getByRole('button',{name:/^(最適化|Optimize)$/}).click();
    const opt=page.frameLocator('iframe[data-coopt-window="optimize"]');
    await expect(opt.locator('[data-coopt-optimize-method]')).toHaveValue(method);
    await expect(opt.locator('[data-coopt-gpu-aim]')).toHaveCount(0);
    await expect(opt.locator('.optimize-global input').first()).toHaveValue('2');
    if (method==='global-search') {
      await expect(opt.locator('[data-coopt-optimize-seed]')).toHaveValue('18');
      await expect(opt.locator('[data-coopt-optimize-span]')).toHaveValue('12.5');
    }
    await opt.locator('button[data-coopt-action=calculate]').press('Enter');
    const status=opt.locator('.optimize-progress-status');
    await expect(status).toHaveAttribute('data-optimize-state',/^(done|error)$/,{timeout:105000});
    await expect(status).toHaveAttribute('data-optimize-state','done');
    const final=Number(await opt.locator('.optimize-progress-metrics dd').first().textContent());
    const {rounds,counts}=await opt.locator('body').evaluate(async()=>{
      const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('coopt-escape-snapshots');
      const rounds=[];
      for await(const file of (folder as any).values()){
        const r=JSON.parse(await (await file.getFile()).text());
        rounds.push({n:r.escapeLoop,score:r.loopScore,best:r.globalBestAtSave,info:r.search,feasible:r.feasible});
      }
      return {rounds:rounds.sort((a,b)=>a.n-b.n),
        counts:(window as any).OptimizationMVP.getLastProfile().counts};
    });
    expect(rounds).toHaveLength(2);
    await expect(opt.locator('.optimize-fits tbody tr')).toHaveCount(2);
    await expect(opt.locator('.optimize-fits tr[data-winner=true]')).toHaveCount(1);
    if (method==='global-search') {
      expect(rounds[1].info).toMatchObject({phase:'selected',seed:18,spanPercent:12.5,mode:'multistart'});
      expect(rounds[1].info.distance).toBeGreaterThan(0);
      expect(counts.rustGlobalProposals).toBeGreaterThan(0);
      expect(counts.rustTrialPoints).toBeGreaterThan(counts.rustTrialBatches);
      expect(counts.rustTrialMismatches??0).toBe(0);
      expect(counts.rustTrialRestores).toBeGreaterThan(0);
      expect(counts.globalUsableStarts).toBeGreaterThan(0);
      expect(counts.rustEscapeEvaluations??0).toBe(0);
    } else {
      expect(rounds[0].info.penalty).toBe(0);
      expect(rounds[1].info.departed).toBe(true);
      expect(counts.rustEscapeEvaluations).toBeGreaterThan(0);
      expect(counts.rustEscapeGradients).toBeGreaterThan(0);
    }
    expect(rounds[0].best).toBe(rounds[0].score);
    expect(final).toBeCloseTo(rounds[1].best,5);
    if(method==='global-lm' || rounds.every(r=>r.feasible))
      expect(final).toBeCloseTo(Math.min(...rounds.map(r=>r.score)),5);
  });
}

for(const method of ['kkt-sqp','kkt']){
  test(method+' compares a pooled spot row and individual field penalties in editor units',async({page})=>{
    page.on('dialog',d=>d.accept());
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady &&
      typeof window.__loadAllDataObjectIntoApp==='function');
    const data=JSON.parse(await readFile('Examples/Double Gauss F2 Reference Start.json','utf8'));
    Object.assign(data.configurations.optimizationRules.runSettings,
      {method,maxIterations:5,grid:32,inequalityConstraints:true,autoDiff:true});
    const spot=data.systemRequirements.find((r:any)=>r.operand==='SPOT_SIZE_ANNULAR');
    data.systemRequirements.push({...spot,id:11,fieldScope:'1',param2:'1',weight:2,op:'<=',target:10});
    await page.evaluate(d=>window.__loadAllDataObjectIntoApp(d,{filename:'mixed-F2.json'}),data);
    await page.getByRole('menubar').getByRole('button',{name:/^(最適化|Optimize)$/}).click();
    const opt=page.frameLocator('iframe[data-coopt-window="optimize"]');
    await expect(opt.locator('[data-coopt-optimize-method]')).toHaveValue(method);
    const evaluate=()=>page.evaluate(async rows=>{
      const evaluated=await (window as any).__cooptEvaluateCommittedRequirements(rows);
      return evaluated.reduce((v:number,r:any)=>v+r._contribution,0);
    },data.systemRequirements);
    const before=await evaluate();
    expect(before).toBeCloseTo(70.516942,4);
    const steps:number[]=[];
    await page.exposeFunction('reportAcceptance',(score:number)=>steps.push(score));
    await page.evaluate(()=>window.addEventListener('coopt:optimizer-lens-preview',(e:any)=>{
      if(e.detail.phase==='accepted'){
        void (window as any).reportAcceptance(e.detail.requirements.reduce((s:number,r:any)=>s+r.contribution,0));
      }
    }));
    await opt.locator('button[data-coopt-action=calculate]').click();
    const status=opt.locator('.optimize-progress-status');
    await expect(status).toHaveAttribute('data-optimize-state',/^(done|error)$/,{timeout:105000});
    await expect(status).toHaveAttribute('data-optimize-state','done');
    const score=await evaluate();
    expect(steps.length).toBeGreaterThan(0);
    expect(score).toBeLessThan(before);
    expect(score).toBeCloseTo(Math.min(...steps),5);
    expect(Number(await opt.locator('.optimize-progress-metrics dd').first().textContent())).toBeCloseTo(score,5);
    const counts=await opt.locator('body').evaluate(()=>(window as any).OptimizationMVP.getLastProfile().counts);
    expect(counts.rustTableSweeps).toBeGreaterThan(0);
  });
}

test('a lost chief during hard spot projection rejects the trial and verifies the next lens', async ({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>(window as any).OptimizationMVP?.run && window.getWASMSystem?.()?.isWASMReady);
  const data=JSON.parse(await readFile('Examples/Double Gauss F2 Reference Start.json','utf8'));
  const spot=data.systemRequirements.find((r:any)=>r.operand==='SPOT_SIZE_ANNULAR');
  data.systemRequirements.push({...spot,id:11,fieldScope:'1',param2:'1',wavelengthScope:'2',param1:'2',
    op:'<=',target:200,sqpRole:'constraint'});
  const result=await page.evaluate(async model=>{
    const w=window as any;
    await w.__loadAllDataObjectIntoApp(model,{filename:'F2-with-limit.json'});
    const editor=w.meritFunctionEditor;
    const batch=editor.calculateSpotSizeBatchViaNativeAsync.bind(editor);
    let projected=0;
    editor.calculateSpotSizeBatchViaNativeAsync=(rows:any[],opts:any)=>{
      // The first check verifies the mapping on the starting prescription.
      if (opts?.candidateRows && rows.length===1) {
        projected++;
        const code=projected===2 ? 'AIM_FAILED' : projected===3 ? 'TOTAL_INTERNAL_REFLECTION' : '';
        if (code) throw Object.assign(new Error(code),{diagnostic:{code}});
      }
      return batch(rows,opts);
    };
    try {
      const r=await w.OptimizationMVP.run({
        method:'kkt-sqp',maxIterations:2,profile:true,kktRequirementsAsConstraints:true,
        kktUseAutoDiff:true,kktStrictRayGridSize:32,spotRayCountFast:1024,
        kktStrictMtfSamplingSize:32,mtfSamplingSizeFast:32,kktUseWasmPilotOptimizer:true,
        systemRequirementsRows:model.systemRequirements,
      });
      const counts=w.OptimizationMVP.getLastProfile().counts;
      const final=await w.__cooptEvaluateCommittedRequirements(model.systemRequirements);
      return {ok:r.ok,score:r.strictValidation?.score,projected,counts,
        total:final.reduce((s:number,row:any)=>s+row._contribution,0),limit:final.at(-1)._contribution};
    } finally {
      editor.calculateSpotSizeBatchViaNativeAsync=batch;
    }
  },data);
  expect(result.ok).toBe(true);
  expect(result.counts.kktUntraceableTrials).toBeGreaterThanOrEqual(2);
  expect(result.counts.kktDirectLimitTrials).toBeGreaterThan(0);
  expect(result.counts.kktLimitProjectionMismatches??0).toBe(0);
  expect(result.projected).toBeGreaterThan(3);
  expect(result.limit).toBe(0);
  expect(result.score).toBeLessThan(70.516942);
  expect(result.total).toBeCloseTo(result.score,5);
});
