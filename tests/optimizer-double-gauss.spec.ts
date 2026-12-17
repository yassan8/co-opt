import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('Double Gauss · 22 variables, 24 fields and wavelengths, KKT-SQP', async ({ page }, info) => {
  test.setTimeout(190_000);
  const name = 'Double Gauss Optimization Start.json';
  const model = JSON.parse(readFileSync('Examples/' + name, 'utf8'));
  const errors: string[] = [];
  page.on('dialog', d => d.accept());
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).OptimizationMVP?.run && window.getWASMSystem?.()?.isWASMReady);
  const out = await page.evaluate(async ({model, name}) => {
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
    const t = performance.now();
    const r = await w.OptimizationMVP.run({
      method: 'kkt-sqp', maxIterations: 10, profile: true, kktRequirementsAsConstraints: true,
      kktUseAutoDiff: true, kktStrictRayGridSize: 32, spotRayCountFast: 1024,
      kktStrictMtfSamplingSize: 32, mtfSamplingSizeFast: 32, kktUseWasmPilotOptimizer: true,
      systemRequirementsRows: model.systemRequirements,
    });
    const ms = performance.now() - t;
    const profile = w.OptimizationMVP.getLastProfile();
    const final = await read();
    const rows = w.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows;
    return {ok: r.ok, reason: r.reason, strict: r.strictValidation, ms, start, before, final, rows, profile};
  }, {model, name});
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
  expect(profile.counts.kktAdColumns).toBe(22 * profile.compute.adJacobianCalls);
  expect(profile.counts.kktDirectLimitTrials).toBeGreaterThan(0);
  expect(profile.strictConditions.filter((r: any) => r.operand === 'SPOT_SIZE_ANNULAR')).toHaveLength(24);
  const metric = (list: any[], name: string) => Number(list.find(r => r.operand === name).current);
  expect(metric(out.start, 'SPOT_SIZE_ANNULAR')).toBeCloseTo(71.44077153, 4);
  const score = metric(out.final, 'SPOT_SIZE_ANNULAR');
  expect(out.before).toHaveLength(24);
  const rms = Math.sqrt(out.before.reduce((sum: number,r: any) => sum+Number(r.current)**2,0)/24);
  expect(rms).toBeCloseTo(metric(out.start, 'SPOT_SIZE_ANNULAR'), 5);
  expect(score).toBeCloseTo(strict.score, 5);
  expect(score).toBeLessThan(30);
  expect(metric(out.final, 'EFL')).toBeGreaterThanOrEqual(49.95 - 1e-7);
  expect(metric(out.final, 'EFL')).toBeLessThanOrEqual(50.05 + 1e-7);
  expect(metric(out.final, 'FNO_IMG')).toBeCloseTo(4.6, 6);
});
