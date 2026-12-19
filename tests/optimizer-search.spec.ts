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
