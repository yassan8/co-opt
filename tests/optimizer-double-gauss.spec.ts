import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Keep the three historical prescriptions pinned. v0.1.1 also has a
// d-line distortion objective and many variables close to a bound.
for (const design of ['f46','f28','v011']) test('Double Gauss '+design+' · 24 field/wavelength pairs, KKT-SQP', async ({ page }, info) => {
  test.setTimeout(190_000);
  const wide=design!=='f46', v011=design==='v011';
  const name = 'Double Gauss Optimization Start.json';
  const model = JSON.parse(readFileSync('tests/fixtures/double-gauss-'+design+'.json', 'utf8'));
  if (v011) {
    expect(model.systemRequirements.at(-1)).toMatchObject({operand:'DIST',op:'<=',target:'1.5',weight:1,sqpRole:'objective'});
    expect(model.configurations.optimizationRules.runSettings).toMatchObject({method:'kkt-sqp',grid:32,maxIterations:10,inequalityConstraints:true,autoDiff:true});
  }
  const iterations = wide && process.env.COOPT_LONG_OPTIMIZATION !== '1' ? 2 : 10;
  const errors: string[] = [];
  page.on('dialog', d => d.accept());
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).OptimizationMVP?.run && window.getWASMSystem?.()?.isWASMReady);
  const out = await page.evaluate(async ({model, name, wide, iterations, v011}) => {
    const w = window as any;
    w.__COOPT_SPOT_PROFILE = true;
    await w.__loadAllDataObjectIntoApp(model, {filename: name});
    const read = () => w.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    const start = await read();
    const spot = model.systemRequirements.find((row: any) => row.operand === 'SPOT_SIZE_ANNULAR');
    // Save the prescribed design's values before SQP restores its initial constraints.
    const conditions = model.object.flatMap((field: any) => model.source.map((src: any) => ({
      ...spot, id: 3*(field.id-1)+src.id, fieldScope: String(field.id), wavelengthScope: String(src.id),
      param1: String(src.id), param2: String(field.id),
    })));
    const before = await w.__cooptEvaluateCommittedRequirements(conditions);
    const grid = wide ? await w.__cooptEvaluateCommittedRequirements(conditions.slice(-3).map((r:any) =>
      ({...r,operand:'SPOT_SIZE_RECT',param4:'32'}))) : [];
    let display: Promise<any[]> | undefined;
    let samplingIntact = false;
    const accepted: any[] = [];
    const evaluations: number[] = [];
    const trials: {score:number|null; status:string}[] = [];
    const t = performance.now();
    const r = await w.OptimizationMVP.run({
      method: 'kkt-sqp', maxIterations: iterations, profile: true, kktRequirementsAsConstraints: true,
      kktUseAutoDiff: true, kktStrictRayGridSize: 32, spotRayCountFast: 1024,
      kktStrictMtfSamplingSize: 32, mtfSamplingSizeFast: 32, kktUseWasmPilotOptimizer: true,
      systemRequirementsRows: model.systemRequirements,
      observeEvaluation: (trial:any) => trials.push(trial),
      onProgress(event: any) {
        if (event.phase === 'start' && !display && v011) {
          // Make the delayed status-bar read coincide with the yield before
          // the spot pool is constructed. No timeout or CPU-speed assumptions.
          const sampling = w.__cooptMeritFastMode;
          display = w.__cooptDisplayRequirements(model.systemRequirements, 'gauss-at-start');
          samplingIntact = sampling?.enabled === true && sampling === w.__cooptMeritFastMode;
        }
        if (event.phase === 'evaluating') evaluations.push(event.evaluations);
        if (event.phase !== 'iter' || !event.accepted) return;
        const measurements = event.requirementSnapshots;
        const matrix = measurements?.find((row:any) => row.operand === 'SPOT_SIZE_ANNULAR')?.result?.cells;
        accepted.push({score:event.requirementScore, matrix,
          edge:measurements?.find((row:any)=>row.operand==='DIST')?.contribution ?? 0,
          sum:measurements?.reduce((sum:number, row:any)=>sum+row.contribution,0)});
      },
    });
    const ms = performance.now() - t;
    const monitor = await display;
    const profile = w.OptimizationMVP.getLastProfile();
    const final = await read();
    const after = wide ? await w.__cooptEvaluateCommittedRequirements(conditions) : [];
    const rows = w.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows;
    return {ok: r.ok, reason: r.reason, strict: r.strictValidation, ms, start, before, grid, after, final, rows, profile, evaluations, trials, accepted, samplingIntact, monitor};
  }, {model, name, wide, iterations, v011});
  writeFileSync(info.outputPath('gauss.json'), JSON.stringify(out, null, 2));
  model.configurations.configurations[0].opticalSubsystems[0].rows = out.rows;
  writeFileSync(info.outputPath('final.json'), JSON.stringify(model, null, 2));
  const {ok, strict, ms, profile} = out;
  console.log('Double Gauss', JSON.stringify({ms, strict, compute: profile.compute}));
  expect(errors).toEqual([]);
  expect(ok).toBe(true);
  expect(strict).toMatchObject({executed: true, feasible: true, spotRayCount: 1024, rayGridSize: 32});
  expect(out.evaluations.length).toBeGreaterThan(0);
  expect(out.evaluations).toEqual(Array.from({length:out.evaluations.length}, (_,i)=>i+1));
  expect(profile.counts.evaluations).toBe(out.evaluations.length);
  expect(out.trials).toHaveLength(out.evaluations.length);
  expect(out.trials.every(t => t.status==='measured' ? Number.isFinite(t.score) : t.score===null)).toBe(true);
  expect(profile.counts.evaluationMs).toBeGreaterThan(0);
  expect(profile.compute.adJacobianCalls).toBeGreaterThan(0);
  expect(profile.compute.adFallbacks).toBe(0);
  expect(profile.compute.adSpotRows).toBe(24 * profile.compute.adJacobianCalls);
  expect(profile.counts.kktAdColumns).toBe((wide?21:22) * profile.compute.adJacobianCalls);
  expect(profile.counts.kktDirectLimitTrials).toBeGreaterThan(0);
  if (v011) {
    expect(profile.counts.kktFdDistortionRows).toBe(profile.compute.adJacobianCalls);
    expect(out.samplingIntact).toBe(true);
    expect(profile.compute.workerSpotColumns).toBeGreaterThan(0);
    expect(out.monitor?.map((r: any) => [r.id, r.status, r.current])).toEqual(
      out.final.map((r: any) => [r.id, r.status, r.current]));
    expect(profile.strictConditions.filter((r:any)=>r.operand==='DIST')).toHaveLength(1);
    expect(out.start.at(-1).current).toBeCloseTo(12.2352385,5);
  }
  expect(profile.strictConditions.filter((r: any) => r.operand === 'SPOT_SIZE_ANNULAR')).toHaveLength(24);
  const metric = (list: any[], name: string) => Number(list.find(r => r.operand === name).current);

  const score = metric(out.final, 'SPOT_SIZE_ANNULAR');
  expect(out.before).toHaveLength(24);
  if (wide) {
    // With a positive 10 µm target the table reports the worst condition,
    // and selection scores the sum of all positive excesses.
    const values = (list:any[]) => list.map(r=>Number(r.current));
    const initial = values(out.before), final = values(out.after);
    const solved=out.rows[11];
    expect(solved.lensCellControls.thickness).toEqual({mode:'S',kind:'focus'});
    expect(Number(solved.thickness)).not.toBeCloseTo(v011?18.620600699315595:19.72779559124,5);
    for (const [i,f] of model.object.entries()) expect(f.yHeightAngle).toBeCloseTo(i*21.633/7,12);
    expect(final).toHaveLength(24);
    expect(out.grid).toHaveLength(3);
    expect([...initial,...final,...values(out.grid)].every(v=>Number.isFinite(v) && v>0 && v<500)).toBe(true);
    expect(Math.max(...initial)).toBeCloseTo(v011?115.11667832:125.35540852, 4);
    expect(Math.max(...initial)).toBeCloseTo(metric(out.start,'SPOT_SIZE_ANNULAR'),5);
    expect(Math.max(...final)).toBeCloseTo(score,5);
    const excess = (samples:number[]) => samples.reduce((s,v)=>s+Math.max(0,v-10),0);
    const total = (rows:any[]) => rows.reduce((sum, row) => sum+row._contribution, 0);
    const edge=(rows:any[])=>v011?Math.max(0,metric(rows,'DIST')-1.5):0;
    expect(total(out.start)).toBeCloseTo(excess(initial)+edge(out.start),5);
    expect(total(out.final)).toBeCloseTo(excess(final)+edge(out.final),5);
    expect(out.trials.at(-1)?.score).toBeCloseTo(total(out.final),5);
    expect(out.accepted.length).toBeGreaterThan(0);
    for (const {score,sum,matrix,edge} of out.accepted) {
      expect(matrix).toHaveLength(24);
      expect(score).toBeCloseTo(sum,9);
      expect(score).toBeCloseTo(excess(values(matrix))+edge,5);
    }
    expect(strict.score).toBeCloseTo(excess(final)+edge(out.final),5);
    expect(strict.score).toBeLessThan(total(out.start)-1e-6);
    expect(score).toBeLessThan(Math.max(...initial));
    expect(profile.counts.kktStrictSpotReuses).toBeGreaterThan(0);
    for (const row of out.rows) {
      for (const [key,c] of Object.entries(row.lensCellControls ?? {}) as [string,any][]) {
        if (c.mode !== 'V') continue;
        expect(c).not.toHaveProperty('min');
        expect(c).not.toHaveProperty('max');
        const bounds=row.lensConstraints[key];
        expect(Number(row[key])).toBeGreaterThanOrEqual(bounds.min - 1e-7);
        expect(Number(row[key])).toBeLessThanOrEqual(bounds.max + 1e-7);
      }
    }
  } else {
    const rms = Math.sqrt(out.before.reduce((sum: number,r: any) => sum+Number(r.current)**2,0)/24);
    expect(metric(out.start, 'SPOT_SIZE_ANNULAR')).toBeCloseTo(71.44077153, 4);
    expect(rms).toBeCloseTo(metric(out.start, 'SPOT_SIZE_ANNULAR'), 5);
    expect(score).toBeCloseTo(strict.score, 5);
    expect(score).toBeLessThan(30);
  }
  expect(metric(out.final, 'EFL')).toBeGreaterThanOrEqual(49.95 - 1e-7);
  expect(metric(out.final, 'EFL')).toBeLessThanOrEqual(50.05 + 1e-7);
  expect(metric(out.final, 'FNO_IMG')).toBeCloseTo(wide ? 2.8 : 4.6, 6);
});

test.describe('Double Gauss requirement matrix', () => {
  test.use({locale:'ja-JP'});
  test('the outer field reports the blocking aperture and clears it on reloading',async({page})=>{
    const filename = 'Double Gauss Optimization Start.json';
    const model = JSON.parse(readFileSync('tests/fixtures/double-gauss-v011.json', 'utf8'));
    page.on('dialog',d=>d.accept());
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
    for (const radius of [15.2,16]) {
      model.configurations.configurations[0].opticalSubsystems[0].rows[1].semidia = radius;
      await page.evaluate(async ({filename,model})=>{
        await window.__loadAllDataObjectIntoApp(model,{filename});
      },{filename,model});
      if (!await page.locator('#table-system-requirements').isVisible()) {
        const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
        if(await nav.isVisible())await nav.click();
        await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
      }
      const rows=page.locator('#table-system-requirements tbody tr');
      await expect(rows).toHaveCount(5);
      await page.evaluate(async()=>{
        await (window as any).systemRequirementsEditor.evaluateAndUpdateNow({reason:'update-button'});
      });
      const cell=rows.nth(2).locator('[data-column=Current]');
      await cell.click();
      const matrix=page.locator('.requirement-matrix');
      if(!await matrix.isVisible())await page.getByRole('button',{name:/内訳/}).click();
      await expect(matrix.locator('td')).toHaveCount(24);
      if (radius<16) {
        await expect(matrix.locator('td').filter({hasText:'FAIL'})).toHaveCount(3);
        await expect(page.locator('output.requirements-total strong')).toHaveText('—');
        await expect(cell).toHaveAttribute('title',/視野 8.*S1/);
        await expect(matrix.locator('td').last()).toHaveAttribute('title',/波長 3.*S1/);
      } else {
        await expect(cell).toHaveText('115.116678');
        await expect(cell).not.toHaveAttribute('title',/S1/);
        await expect(matrix).not.toContainText('FAIL');
      }
    }
  });
  test('an unmet required DIST reports the obstruction and preserves the starting prescription',async({page})=>{
    test.setTimeout(150_000);
    const filename='Double Gauss Optimization Start.json';
    const model=JSON.parse(readFileSync('tests/fixtures/double-gauss-v011.json','utf8'));
    model.systemRequirements.at(-1).sqpRole='constraint';
    page.on('dialog',d=>d.accept());
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
    await page.evaluate(({filename,model})=>window.__loadAllDataObjectIntoApp(model,{filename}),{filename,model});
    const prescription=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows);
    const initial=await prescription();
    await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
    const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
    await expect(frame.locator('[data-coopt-optimize-grid]')).toHaveValue('32');
    await expect(frame.locator('[data-coopt-optimize-iterations]')).toHaveValue('10');
    await frame.locator('button[data-coopt-action=calculate]').click();
    await expect(frame.locator('.optimize-progress-status')).toHaveText('必須制約未達',{timeout:110_000});
    await expect(frame.locator('.optimize-notice')).toContainText('DIST');
    await expect(frame.locator('.optimize-progress-metrics dd').first()).toHaveText('1870.624592');
    expect(await prescription()).toEqual(initial);
  });
  test('each accepted design updates the score, current value and 24 conditions together',async({page})=>{
    test.setTimeout(145_000);
    const filename = 'Double Gauss Optimization Start.json';
    const model = JSON.parse(readFileSync('tests/fixtures/double-gauss-v011.json','utf8'));
    page.on('dialog',d=>d.accept());
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
    await page.evaluate(({filename,model})=>window.__loadAllDataObjectIntoApp(model,{filename}),{filename,model});
    const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await nav.isVisible())await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).first().click();
    const total=page.locator('.win-statusbar output.requirements-total strong');
  await expect(page.locator('#requirements-container output.requirements-total')).toHaveCount(0);
    const refresh=()=>page.evaluate(()=>(window as any).systemRequirementsEditor.evaluateAndUpdateNow({reason:'update-button'}));
    await expect(total).toBeVisible();
    await refresh();
    await expect(total).toHaveText('1870.624592');
    const current=page.locator('#table-system-requirements tbody tr').nth(2).locator('[data-column=Current]');
    await current.click();
    const matrix=page.locator('.requirement-matrix tbody td');
    if(!await matrix.first().isVisible())await page.getByRole('button',{name:/内訳/}).click();
    await expect(matrix).toHaveCount(24);
    await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
    const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
    const score=frame.locator('.optimize-progress-metrics dd').first();
    const run=frame.locator('button[data-coopt-action=calculate]');
    await expect(run).toBeEnabled();
    await frame.locator('.optimize-progress-field select').first().selectOption('kkt-sqp');
    const iterations=frame.locator('[data-coopt-optimize-iterations]');
    await iterations.fill('2');
    await iterations.press('Tab');
    await expect(score).toHaveText('1870.624592');
    // Read both windows in the same browser callback, even on a fast machine.
    await page.evaluate(()=>{
      const w=window as any;
      const output=document.querySelector('output.requirements-total')!;
      const frame=document.querySelector<HTMLIFrameElement>('iframe[src*="coopt_optimize_window"]')!;
      w.acceptedScores=[];
      w.scoreObserver=new MutationObserver(()=>{
        if(output.getAttribute('data-preview')!=='true')return;
        const total=output.querySelector('strong')?.textContent;
        if(!total||total==='1870.624592'||w.acceptedScores.at(-1)?.total===total)return;
        const score=frame.contentDocument?.querySelector('.optimize-progress-metrics dd')?.textContent;
        const cells=Array.from(document.querySelectorAll('.requirement-matrix tbody td'),
          td=>Number(td.textContent?.replace(/^!\s*/,'')));
        const dist=Number.parseFloat(document.querySelectorAll('#table-system-requirements tbody [data-column=Current]')[4]?.textContent ?? '');
        w.acceptedScores.push({total,score,cells,dist});
      });
      w.scoreObserver.observe(output,{attributes:true,childList:true,subtree:true,characterData:true});
    });
    await run.press('Enter');
    await expect(frame.locator('.optimize-progress-status')).toHaveText(/完了/,{timeout:110_000});
    const steps=await page.evaluate(()=>{
      (window as any).scoreObserver.disconnect();
      return (window as any).acceptedScores;
    });
    expect(steps.length).toBeGreaterThan(0);
    for (const {score,total,cells,dist} of steps) {
      expect(score).toBe(total);
      expect(cells).toHaveLength(24);
      const sum=cells.reduce((s:number,v:number)=>s+Math.max(0,v-10),Math.max(0,dist-1.5));
      expect(Math.abs(sum-Number(total))).toBeLessThan(0.000014);
    }
    const end=steps.at(-1);
    await expect(total).toHaveText(end.total);
    await expect(score).toHaveText(end.total);
    await expect(current).toHaveText(Math.max(...end.cells).toFixed(6));
    await refresh();
    await expect(total).toHaveText(end.total);
  });
});

// Only the failure case has the older bounds. Exercise the published
// prescription with both optimizers without injecting variable limits.
test.describe('F1.7 Double Gauss stop variable', () => {
  test.use({locale:'ja-JP'});
  for (const [method,bounded] of [['kkt',true],['kkt',false],['kkt-sqp',false]] as const) {
    test(method+(bounded?' with a capped stop':' with the published variable ranges'), async ({page})=>{
      test.setTimeout(125_000);
      const filename='Double Gauss Optimization Start.json';
      const model=JSON.parse(readFileSync(bounded ?
        'tests/fixtures/double-gauss-s6-limits.json' : 'public/manual/examples/double-gauss-f17.json','utf8'));
      const rows=model.configurations.configurations[0].opticalSubsystems[0].rows;
      const stop=rows[6];
      expect(stop.lensCellControls.semidia.mode).toBe('V');
      expect(rows.filter((r:any)=>r.lensCellControls?.material?.mode==='V')).toHaveLength(5);
      expect(model.systemRequirements.find((q:any)=>q.operand==='FNO_IMG')).toMatchObject({
        target:'1.7',op:'=',sqpRole:'constraint',enabled:true,
      });
      expect(stop.semidia).toBe(4.493298);
      if (bounded) {
        expect(stop.lensConstraints.semidia.max).toBe(11);
        stop.lensConstraints.semidia.max=stop.semidia;
      } else {
        expect(rows.slice(1,10).every((r:any)=>!r.lensConstraints)).toBe(true);
        expect(rows[11].lensCellControls.thickness).toEqual({mode:'S',kind:'focus'});
      }
      const options={method,maxIterations:1,grid:16};
      Object.assign(model.configurations.optimizationRules.runSettings,options);
      page.on('dialog',d=>d.accept());
      await page.goto('./',{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && window.__loadAllDataObjectIntoApp);
      await page.evaluate(async ({model,filename})=>{
        await window.__loadAllDataObjectIntoApp(model,{filename});
      },{model,filename});
      await page.waitForFunction(()=>!(window as any).__cooptFileLoadInProgress);
      await page.locator('.app-shell__menuItem').filter({hasText:/^(Optimize|最適化)$/}).first().click();
      const frame=page.frameLocator('iframe[data-coopt-window="optimize"]');
      await page.waitForFunction(()=>{
        const w=(document.querySelector('iframe[data-coopt-window="optimize"]') as HTMLIFrameElement)?.contentWindow as any;
        return w?.getWASMSystem?.()?.isWASMReady && typeof w.__cooptOptimizerCommand==='function';
      });
      // This legacy test explicitly chooses feasibility even when the F/1.7
      // stop increases the original F/3.14 spot merit.
      if (!bounded) await frame.locator('[data-coopt-prioritize-feasibility]').check();
      await page.evaluate(options=>{
        const w=window as any;
        w.stopRadii=[];
        window.addEventListener('coopt:optimizer-lens-preview',(e:any)=>{
          if(e.detail.phase==='accepted') w.stopRadii.push(Number(e.detail.configurations[0].opticalSubsystems[0].rows[6].semidia));
        });
        const child=(document.querySelector('iframe[data-coopt-window="optimize"]') as HTMLIFrameElement).contentWindow as any;
        child.__cooptOptimizerCommand({action:'run',options});
      },options);
      await expect(frame.locator('[data-optimize-state]')).toHaveAttribute('data-optimize-state','done',{timeout:100_000});
      const result=await page.evaluate(async reqs=>{
        const w=window as any;
        const fields=await w.__cooptEvaluateCommittedRequirements(reqs);
        const live=w.getActiveConfiguration().opticalSubsystems[0].rows;
        return {radii:w.stopRadii,stop:live[6],fields,edges:w.meritFunctionEditor.elementEdges(
          reqs.find((r:any)=>r.operand==='ALL_EDGE_ELEMENT'),live).map((e:any)=>e.current)};
      },model.systemRequirements);
      if(bounded) {
        expect(result.stop.lensConstraints.semidia.max).toBe(4.493298);
        expect(result.radii).toEqual([]);
        expect(Number(result.stop.semidia)).toBe(4.493298);
        await expect(frame.locator('.optimize-notice')).toContainText('S6');
        await expect(frame.locator('.optimize-notice')).toContainText('4.493298');
        await expect(frame.locator('.optimize-notice')).toContainText('8.290532');
        return;
      }
      expect(result.stop.lensConstraints?.semidia).toBeUndefined();
      expect(result.radii.length).toBeGreaterThan(0);
      expect(result.radii.every((r:number)=>Number.isFinite(r) && r>4.493298)).toBe(true);
      expect(result.edges).toHaveLength(6);
      expect(Math.min(...result.edges)).toBeGreaterThanOrEqual(0.5-1e-9);
      for (const [i,q] of model.systemRequirements.entries()) {
        if (q.sqpRole==='constraint') expect(result.fields[i].status,q.operand).toBe('OK');
      }
      const total=result.fields.reduce((s:number,r:any)=>s+r._contribution,0);
      expect(Number(await frame.locator('.optimize-progress-metrics dd').first().textContent())).toBeCloseTo(total,5);
    });
  }
});
