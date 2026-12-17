import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Keep the unclipped regression and the wide-field vignetted starting point separate.
for (const wide of [false,true]) test('Double Gauss F/'+(wide?'2.8':'4.6')+' · '+(wide?21:22)+' variables, 24 field/wavelength pairs, KKT-SQP', async ({ page }, info) => {
  test.setTimeout(190_000);
  const name = 'Double Gauss Optimization Start.json';
  const model = JSON.parse(readFileSync(wide ? 'Examples/' + name : 'tests/fixtures/double-gauss-f46.json', 'utf8'));
  const iterations = wide && process.env.COOPT_LONG_OPTIMIZATION !== '1' ? 2 : 10;
  const errors: string[] = [];
  page.on('dialog', d => d.accept());
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).OptimizationMVP?.run && window.getWASMSystem?.()?.isWASMReady);
  const out = await page.evaluate(async ({model, name, wide, iterations}) => {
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
    const accepted: any[] = [];
    const t = performance.now();
    const r = await w.OptimizationMVP.run({
      method: 'kkt-sqp', maxIterations: iterations, profile: true, kktRequirementsAsConstraints: true,
      kktUseAutoDiff: true, kktStrictRayGridSize: 32, spotRayCountFast: 1024,
      kktStrictMtfSamplingSize: 32, mtfSamplingSizeFast: 32, kktUseWasmPilotOptimizer: true,
      systemRequirementsRows: model.systemRequirements,
      onProgress(event: any) {
        if (event.phase !== 'iter' || !event.accepted) return;
        const measurements = event.requirementSnapshots;
        const matrix = measurements?.find((row:any) => row.operand === 'SPOT_SIZE_ANNULAR')?.result?.cells;
        accepted.push({score:event.requirementScore, matrix,
          sum:measurements?.reduce((sum:number, row:any)=>sum+row.contribution,0)});
      },
    });
    const ms = performance.now() - t;
    const profile = w.OptimizationMVP.getLastProfile();
    const final = await read();
    const after = wide ? await w.__cooptEvaluateCommittedRequirements(conditions) : [];
    const rows = w.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows;
    return {ok: r.ok, reason: r.reason, strict: r.strictValidation, ms, start, before, grid, after, final, rows, profile, accepted};
  }, {model, name, wide, iterations});
  writeFileSync(info.outputPath('gauss.json'), JSON.stringify(out, null, 2));
  model.configurations.configurations[0].opticalSubsystems[0].rows = out.rows;
  writeFileSync(info.outputPath('final.json'), JSON.stringify(model, null, 2));
  const {ok, strict, ms, profile} = out;
  console.log('Double Gauss', JSON.stringify({ms, strict, compute: profile.compute}));
  expect(errors).toEqual([]);
  expect(ok).toBe(true);
  expect(strict).toMatchObject({executed: true, feasible: true, spotRayCount: 1024, rayGridSize: 32});
  expect(profile.compute.adJacobianCalls).toBeGreaterThan(0);
  expect(profile.compute.adFallbacks).toBe(0);
  expect(profile.compute.adSpotRows).toBe(24 * profile.compute.adJacobianCalls);
  expect(profile.counts.kktAdColumns).toBe((wide?21:22) * profile.compute.adJacobianCalls);
  expect(profile.counts.kktDirectLimitTrials).toBeGreaterThan(0);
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
    expect(Number(solved.thickness)).not.toBeCloseTo(19.72779559124,5);
    for (const [i,f] of model.object.entries()) expect(f.yHeightAngle).toBeCloseTo(i*21.633/7,12);
    expect(final).toHaveLength(24);
    expect(out.grid).toHaveLength(3);
    expect([...initial,...final,...values(out.grid)].every(v=>Number.isFinite(v) && v>0 && v<500)).toBe(true);
    expect(Math.max(...initial)).toBeCloseTo(125.35540852, 4);
    expect(Math.max(...initial)).toBeCloseTo(metric(out.start,'SPOT_SIZE_ANNULAR'),5);
    expect(Math.max(...final)).toBeCloseTo(score,5);
    const excess = (samples:number[]) => samples.reduce((s,v)=>s+Math.max(0,v-10),0);
    const total = (rows:any[]) => rows.reduce((sum, row) => sum+row._contribution, 0);
    expect(total(out.start)).toBeCloseTo(excess(initial),5);
    expect(total(out.final)).toBeCloseTo(excess(final),5);
    expect(out.accepted.length).toBeGreaterThan(0);
    for (const {score,sum,matrix} of out.accepted) {
      expect(matrix).toHaveLength(24);
      expect(score).toBeCloseTo(sum,9);
      expect(score).toBeCloseTo(excess(values(matrix)),5);
    }
    expect(strict.score).toBeCloseTo(excess(final),5);
    expect(strict.score).toBeLessThan(excess(initial));
    expect(score).toBeLessThan(Math.max(...initial));
    expect(profile.counts.kktStrictSpotReuses).toBeGreaterThan(0);
    for (const row of out.rows) {
      for (const [key,c] of Object.entries(row.lensCellControls ?? {}) as [string,any][]) {
        if (c.mode !== 'V') continue;
        expect(Number(row[key])).toBeGreaterThanOrEqual(c.min - 1e-7);
        expect(Number(row[key])).toBeLessThanOrEqual(c.max + 1e-7);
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
    const model = JSON.parse(readFileSync('Examples/' + filename, 'utf8'));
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
      await expect(rows).toHaveCount(4);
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
        await expect(cell).toHaveText('125.355409');
        await expect(cell).not.toHaveAttribute('title',/S1/);
        await expect(matrix).not.toContainText('FAIL');
      }
    }
  });
  test('each accepted design updates the score, current value and 24 conditions together',async({page})=>{
    test.setTimeout(145_000);
    const filename = 'Double Gauss Optimization Start.json';
    const model = JSON.parse(readFileSync('Examples/'+filename,'utf8'));
    page.on('dialog',d=>d.accept());
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
    await page.evaluate(({filename,model})=>window.__loadAllDataObjectIntoApp(model,{filename}),{filename,model});
    const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await nav.isVisible())await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).first().click();
    const total=page.locator('output.requirements-total strong');
    const refresh=()=>page.evaluate(()=>(window as any).systemRequirementsEditor.evaluateAndUpdateNow({reason:'update-button'}));
    await expect(total).toBeVisible();
    await refresh();
    await expect(total).toHaveText('1984.882318');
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
    await expect(score).toHaveText('1984.882318');
    // Read both windows in the same browser callback, even on a fast machine.
    await page.evaluate(()=>{
      const w=window as any;
      const output=document.querySelector('output.requirements-total')!;
      const frame=document.querySelector<HTMLIFrameElement>('iframe[src*="coopt_optimize_window"]')!;
      w.acceptedScores=[];
      w.scoreObserver=new MutationObserver(()=>{
        if(output.getAttribute('data-preview')!=='true')return;
        const total=output.querySelector('strong')?.textContent;
        if(!total||total==='1984.882318'||w.acceptedScores.at(-1)?.total===total)return;
        const score=frame.contentDocument?.querySelector('.optimize-progress-metrics dd')?.textContent;
        const cells=Array.from(document.querySelectorAll('.requirement-matrix tbody td'),
          td=>Number(td.textContent?.replace(/^!\s*/,'')));
        w.acceptedScores.push({total,score,cells});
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
    for (const {score,total,cells} of steps) {
      expect(score).toBe(total);
      expect(cells).toHaveLength(24);
      const sum=cells.reduce((s:number,v:number)=>s+Math.max(0,v-10),0);
      expect(Math.abs(sum-Number(total))).toBeLessThan(0.000013);
    }
    const end=steps.at(-1);
    await expect(total).toHaveText(end.total);
    await expect(score).toHaveText(end.total);
    await expect(current).toHaveText(Math.max(...end.cells).toFixed(6));
    await refresh();
    await expect(total).toHaveText(end.total);
  });
});
