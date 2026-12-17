import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'Examples/20260802_optimize_qcon_surf.json'), 'utf8'),
);
const workerMode = process.env.COOPT_E2E_WORKER_MODE === 'off' ? 'off' : 'auto';
const requestedIterations = Math.max(1, Math.floor(Number(process.env.COOPT_E2E_MAX_ITERATIONS) || 2));
const requestedSpotWorkers = String(process.env.COOPT_E2E_SPOT_WORKERS || '').trim().toLowerCase();
const requestedAutoRender = String(process.env.COOPT_E2E_AUTO_RENDER || '').trim().toLowerCase() === 'on';
const requestedRepeatRun = String(process.env.COOPT_E2E_REPEAT_RUN || '').trim().toLowerCase() === 'on';

async function expectFixedStop(page: import('@playwright/test').Page) {
  const controls = await page.evaluate(() => {
    const project = JSON.parse(localStorage.getItem('systemConfigurations')!);
    const config = project.configurations.find((c: any) => String(c.id) === String(project.activeConfigId));
    return config.opticalSubsystems.flatMap((g: any) => (g.rows ?? [])
      .filter((r: any) => r['object type'] === 'Stop').map((r: any) => r.lensCellControls ?? {}));
  });
  expect(controls.length).toBeGreaterThan(0);
  for (const item of controls) expect(item).toEqual({});
}
test('Qcon optimization completes in local Edge without losing its run inputs', async ({ page }, testInfo) => {
  test.setTimeout(Math.max(90_000, requestedIterations * 45_000 + (requestedRepeatRun ? 60_000 : 0)));
  const pageErrors: string[] = [];
  const browserConsoleMessages: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    const value = message.text();
    if (/Spot WorkerPool|WASM worker/i.test(value)) browserConsoleMessages.push(message.type() + ': ' + value);
  });
  await page.route(/googleads|doubleclick|googletagmanager|google-analytics|adsbygoogle/, (route) => route.abort());

  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'en'));
  await page.goto('?optimizer-e2e=1', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(async (data) => {
    await (window as any).__loadAllDataObjectIntoApp(data, {
      filename: '20260802_optimize_qcon_surf.json',
    });
  }, fixture);
  await expectFixedStop(page);

  await page.getByRole('menubar').getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[data-coopt-window="settings"]');
  await settings.getByRole('tab', { name: 'Calculations' }).click();
  const workerSetting = settings.getByRole('combobox', { name: 'MTF, PSF, spot and optimization' });
  await expect(workerSetting).toHaveValue('auto');
  await workerSetting.selectOption(workerMode);

  await page.getByRole('menubar').getByRole('button', {name:'Optimize',exact:true}).click();

  const iframeElement = await page.locator('iframe[title^="Optimize"]').elementHandle();
  const optimizer = await iframeElement?.contentFrame();
  if (!optimizer) throw new Error('Optimize Progress iframe did not open');

  await optimizer.locator('button').first().waitFor({ state: 'visible' });
  await optimizer.evaluate((spotWorkers) => {
    const optimizerWindow = window as any;
    if (!optimizerWindow.__optimizerWorkerTracker && typeof optimizerWindow.Worker === 'function') {
      const NativeWorker = optimizerWindow.Worker;
      const tracker = { created: 0, terminated: 0, live: new Set<Worker>(), urls: [] as string[] };
      const TrackingWorker = function (...args: any[]) {
        const worker = new NativeWorker(...args);
        tracker.created += 1;
        tracker.live.add(worker);
        tracker.urls.push(String(args[0] || ''));
        const nativeTerminate = worker.terminate.bind(worker);
        worker.terminate = () => {
          if (tracker.live.delete(worker)) tracker.terminated += 1;
          nativeTerminate();
        };
        return worker;
      };
      TrackingWorker.prototype = NativeWorker.prototype;
      optimizerWindow.Worker = TrackingWorker;
      optimizerWindow.__optimizerWorkerTracker = tracker;
    }
    (window as any).__COOPT_SPOT_PROFILE = true;
    (window as any).__cooptSpotRequirementDiag = null;
    (window as any).__cooptImageHeightWarmStartDiag = null;
    if (spotWorkers === 'on') (window as any).__COOPT_SPOT_WORKERS = true;
    else if (spotWorkers === 'off') (window as any).__COOPT_SPOT_WORKERS = false;
    else delete (window as any).__COOPT_SPOT_WORKERS;
  }, requestedSpotWorkers);

  const body = optimizer.locator('body');
  await expect(body).toContainText(/Variables\s*6/);
  await expect(body).toContainText(/Requirements\s*3/);

  await expect(optimizer.getByRole('combobox', { name: /Web Workers|MTF, PSF, spot and optimization/ })).toHaveCount(0);
  // Pin the sampling for the reference score even if the UI default changes.
  await optimizer.locator('select[data-coopt-optimize-grid]').selectOption('8');
  const numericInputs = optimizer.locator('input[type="number"]');
  await numericInputs.nth(0).fill(String(requestedIterations));
  await expect(numericInputs.nth(1)).toHaveValue('1');
  await expect(numericInputs.nth(1)).toBeDisabled();
  const checkboxes = optimizer.locator('input[type="checkbox"]');
  for (let index = 0; index < await checkboxes.count(); index++) {
    if (requestedAutoRender) await checkboxes.nth(index).check();
    else if (await checkboxes.nth(index).isChecked()) await checkboxes.nth(index).uncheck();
  }

  const runButton = optimizer.getByRole('button', { name: 'Run', exact: true });
  await optimizer.evaluate(() => {
    const samples: Array<{ status: string; percent: number }> = [];
    const captureProgress = () => {
      const status = document.querySelector('.optimize-progress-status')?.textContent?.trim() || '';
      const percentText = document.querySelector('.optimize-progress-percent')?.textContent || '';
      const percent = Number.parseFloat(percentText);
      if (Number.isFinite(percent)) samples.push({ status, percent });
    };
    const progressRoot = document.querySelector('.optimize-progress-header');
    const observer = new MutationObserver(captureProgress);
    if (progressRoot) observer.observe(progressRoot, { attributes: true, childList: true, characterData: true, subtree: true });
    (window as any).__optimizerProgressSamples = samples;
    (window as any).__optimizerProgressObserver = observer;
    captureProgress();
  });
  const startedAt = Date.now();
  await runButton.click();
  await expect(runButton).toBeDisabled({ timeout: 5_000 });
  await expect(runButton).toBeEnabled({ timeout: Math.max(90_000, requestedIterations * 45_000) });
  const progressSamples = await optimizer.evaluate(() => {
    (window as any).__optimizerProgressObserver?.disconnect?.();
    return (window as any).__optimizerProgressSamples || [];
  }) as Array<{ status: string; percent: number }>;
  expect(progressSamples.filter((sample) => sample.percent >= 100 && !/^(done|finished|complete)$/i.test(sample.status))).toEqual([]);
  await expect(optimizer.locator('.optimize-progress-status')).toHaveText(/done/i);
  await expect(optimizer.locator('.optimize-progress-percent')).toHaveText('100%');
  await optimizer.waitForTimeout(750);
  const postRunRuntime = await page.evaluate(() => ({
    optimizerIsRunning: (window as any).__cooptOptimizerIsRunning === true,
    opticalRowsOverrideCount: Array.isArray((window as any).__cooptOpticalSystemRowsOverride)
      ? (window as any).__cooptOpticalSystemRowsOverride.length
      : 0,
    drawCrossInFlight: (window as any).__cooptDrawCrossInFlight === true,
    drawCrossPending: !!(window as any).__cooptDrawCrossLastData,
  }));
  const postRunWorkers = await optimizer.evaluate(() => {
    const tracker = (window as any).__optimizerWorkerTracker;
    return tracker
      ? { created: tracker.created, terminated: tracker.terminated, live: tracker.live.size, urls: tracker.urls }
      : { created: 0, terminated: 0, live: 0, urls: [] };
  });

  await expectFixedStop(page);

  const measurement = await optimizer.evaluate(() => {
    const profile = (window as any).OptimizationMVP?.getLastProfile?.() || null;
    const scoreMatch = document.body.innerText.match(/Score\s*([0-9.+-]+)/);
    return {
      profile,
      spot: (window as any).__cooptSpotRequirementDiag || null,
      warmStart: (window as any).__cooptImageHeightWarmStartDiag || null,
      score: scoreMatch ? Number(scoreMatch[1]) : null,
    };
  });
  const consoleScores = await page.evaluate(() => document.body.innerText
    .split('\n')
    .map((line) => line.match(/^\s*(\d+)\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+([0-9.+-]+)/))
    .filter((match): match is RegExpMatchArray => !!match)
    .map((match) => ({ iteration: Number(match[1]), score: Number(match[2]) }))
    .filter((entry) => Number.isFinite(entry.iteration) && Number.isFinite(entry.score)));
  const costLine = await page.evaluate(() => document.body.innerText
    .split('\n')
    .find((line) => line.includes('[Cost]')) || '');
  const wallMs = Date.now() - startedAt;
  console.log('[optimizer-e2e] workers=' + (requestedSpotWorkers || 'auto') + ' wall=' + wallMs + 'ms internal=' + Math.round(measurement.profile?.totalMs || 0) + 'ms prep=' + Math.round(measurement.spot?.preparedGenerationMs || 0) + 'ms score=' + measurement.score + ' ' + costLine + ' postRun=' + JSON.stringify(postRunRuntime) + ' workersAfter=' + JSON.stringify(postRunWorkers) + ' workerMessages=' + JSON.stringify(browserConsoleMessages));

  await testInfo.attach('optimizer-profile.json', {
    body: JSON.stringify({ wallMs, pageErrors, browserConsoleMessages, consoleScores, costLine, postRunRuntime, postRunWorkers, ...measurement }, null, 2),
    contentType: 'application/json',
  });

  expect(pageErrors).toEqual([]);
  expect(postRunRuntime).toEqual({
    optimizerIsRunning: false,
    opticalRowsOverrideCount: 0,
    drawCrossInFlight: false,
    drawCrossPending: false,
  });
  // This fixture alternates wavelength scoring and finite differences. Each
  // worker should be created only once and released at the end of the run.
  const mtfWorkerUrls = postRunWorkers.urls.filter((url: string) => url.includes('tfmtf-wasm-worker'));
  if (Number(measurement.profile?.counts?.kktMtfWorkerPoolCalls) > 0) {
    expect(mtfWorkerUrls.length).toBe(measurement.profile.counts.kktMtfWorkerPoolWorkers);
  }
  if (workerMode === 'off') expect(postRunWorkers.created).toBe(0);
  await optimizer.getByText('Run details', { exact: true }).click();
  await expect(optimizer.getByText('Last run time', { exact: true })).toBeVisible();
  expect(postRunWorkers.live).toBe(0);
  expect(postRunWorkers.terminated).toBe(postRunWorkers.created);
  expect(measurement.profile?.result?.ok).toBe(true);
  expect(measurement.profile?.result?.aborted).toBe(false);
  expect(measurement.profile?.counts?.kktIterCount).toBeGreaterThan(0);
  expect(measurement.profile?.counts?.kktIterCount).toBeLessThanOrEqual(requestedIterations);
  // The grouped path evaluates eleven fields at once and does not populate
  // the single-ray editor diagnostics. Count the actual evaluated values.
  const counts = measurement.profile.counts;
  expect(counts.spotRequirementBatchCalls).toBeGreaterThanOrEqual(42);
  expect(counts.spotRequirementBatchValues).toBe(11 * counts.spotRequirementBatchCalls);
  expect(counts.spotRequirementBatchMs).toBeGreaterThan(0);
  expect(consoleScores.length).toBeGreaterThanOrEqual(requestedIterations + 1);
  for (let index = 1; index < consoleScores.length; index++) {
    expect(consoleScores[index].score).toBeLessThan(consoleScores[index - 1].score);
  }
  // The grid used while running can differ from the saved sampling. The
  // zero-target spot is one pooled RMS. Both MTF rows have a target of 1.
  const checkConditions = (items: {operand: string; wavelength: string; field: string; residual: number}[], score: number) => {
    expect(items).toHaveLength(55);
    const residuals = new Map(items.map(row => [
      [row.operand, row.field, row.wavelength].join('/'), row.residual,
    ]));
    expect(residuals.size).toBe(55);
    let squares = 0, mtf = 0;
    let sum = 0, worst = 0;
    for (const operand of ['SPOT_SIZE_RECT', 'MTFT', 'MTFS']) {
      let maximum = 0;
      for (let field = 1; field <= 11; field++) {
        for (const line of operand === 'SPOT_SIZE_RECT' ? ['1', '2', '3'] : ['ALL_WEIGHTED']) {
          const residual = residuals.get([operand, field, line].join('/'))!;
          expect(Number.isFinite(residual)).toBe(true);
          if (operand === 'SPOT_SIZE_RECT') squares += residual * residual;
          else mtf += Math.abs(residual);
          maximum = Math.max(maximum, Math.abs(residual));
          sum += Math.abs(residual);
        }
      }
      worst += maximum;
    }
    expect(Math.sqrt(squares/33) + mtf).toBeCloseTo(score, 3);
    return {sum, worst};
  };
  const start = checkConditions(measurement.profile.initialConditions,consoleScores[0].score);
  // Unpooled, independent checks from the preceding Web build (53322996).
  expect(start.worst).toBeCloseTo(1309.24152494, 3);
  expect(start.sum).toBeCloseTo(17423.69952280, 3);
  expect(consoleScores[0].score).toBeCloseTo(679.53223332, 3);
  expect(measurement.profile?.counts?.rustIterations).toBe(measurement.profile?.counts?.kktIterCount);
  expect(measurement.profile?.counts?.rustFdColumns).toBeGreaterThan(0);
  expect(measurement.profile.counts.wasmTransferJobs).toBeGreaterThanOrEqual(11);
  expect(measurement.profile.counts.kktMtfBatchJobs).toBe(measurement.profile.counts.wasmTransferJobs);
  expect(measurement.profile.counts.kktMtfBatchMs).toBeGreaterThan(0);
  expect(measurement.profile?.counts?.rustTrialChecks).toBeGreaterThan(0);
  // A successful score alone cannot detect a swallowed write failure.
  expect(measurement.profile?.counts?.kktDesignWrites).toBeGreaterThan(0);
  const coefficients = await page.evaluate(() => {
    const project = JSON.parse(localStorage.getItem('systemConfigurations')!);
    const cfg = project.configurations.find((c: any) => String(c.id) === String(project.activeConfigId));
    return cfg.opticalSubsystems.flatMap((group: any) => group.rows
      .filter((r: any) => r.surfType === 'Qcon')
      .flatMap((r: any) => [r.coef1, r.coef2, r.coef3]));
  });
  expect(coefficients).toHaveLength(6);
  expect(coefficients.every((c: unknown) => c !== '' && c != null && Number.isFinite(Number(c)))).toBe(true);
  expect(coefficients.some((c: unknown) => Number(c) !== 0)).toBe(true);
  // Strict validation still uses the selected 8×8 grid. The panel returns
  // to the saved grid after committing the design, just like Requirements.
  const finalSum = consoleScores.at(-1)!.score;
  const end = checkConditions(measurement.profile.strictConditions, finalSum);
  const contributions = await page.evaluate(async () => {
    const host = window as any;
    const model = JSON.parse(localStorage.getItem('systemConfigurations')!);
    const rows = await host.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    return rows.map((r: any) => ({
      operand: r.operand, value: r._contribution ?? r.score, status: r.status,
    }));
  });
  expect(contributions.map((r: any) => r.operand)).toEqual(['SPOT_SIZE_RECT','MTFT','MTFS']);
  for (const {value, status} of contributions) {
    expect(String(status)).not.toMatch(/^(pending|fail|error)$/i);
    expect(value).not.toBeNull();
    expect(String(value).trim()).not.toBe('');
    expect(Number.isFinite(Number(value))).toBe(true);
  }
  const tableTotal = contributions.reduce((total: number, r: any) => total + Number(r.value), 0);
  expect(measurement.score).toBeCloseTo(tableTotal, 5);
  const limit = requestedIterations >= 5 ? 908.46 : requestedIterations >= 2 ? 3130.05 : 3146.25;
  expect(finalSum).toBeLessThan(limit);
  expect(measurement.score).toBeLessThan(limit);
  expect(end.sum).toBeLessThan(start.sum);
  expect(end.worst).toBeLessThan(start.worst);
  expect(finalSum).toBeLessThan(consoleScores[0].score);
  if (requestedIterations === 2) {
    expect(end.sum).toBeCloseTo(4384.09035698, 3);
    expect(end.worst).toBeCloseTo(474.578469, 3);
    expect(finalSum).toBeCloseTo(191.27052011, 3);
  }
  if (measurement.spot) expect(measurement.spot.preparedGenerationMs).toBeLessThan(1_000);
  expect(measurement.profile?.totalMs).toBeLessThan(requestedIterations * 16_000);
  expect(wallMs).toBeLessThan(requestedIterations * 18_000 + 15_000);

  if (requestedRepeatRun) {
    await numericInputs.nth(0).fill('1');
    const repeatStartedAt = Date.now();
    await runButton.click();
    await expect(runButton).toBeDisabled({ timeout: 5_000 });
    await expect(runButton).toBeEnabled({ timeout: 90_000 });
    await expect(optimizer.locator('.optimize-progress-status')).toHaveText(/done/i);
    await optimizer.waitForTimeout(750);
    const repeatRuntime = await page.evaluate(() => ({
      optimizerIsRunning: (window as any).__cooptOptimizerIsRunning === true,
      opticalRowsOverrideCount: Array.isArray((window as any).__cooptOpticalSystemRowsOverride)
        ? (window as any).__cooptOpticalSystemRowsOverride.length
        : 0,
      drawCrossInFlight: (window as any).__cooptDrawCrossInFlight === true,
      drawCrossPending: !!(window as any).__cooptDrawCrossLastData,
    }));
    const repeatWorkers = await optimizer.evaluate(() => {
      const tracker = (window as any).__optimizerWorkerTracker;
      return tracker
        ? { created: tracker.created, terminated: tracker.terminated, live: tracker.live.size }
        : { created: 0, terminated: 0, live: 0 };
    });
    console.log('[optimizer-e2e-repeat] wall=' + (Date.now() - repeatStartedAt) + 'ms postRun=' + JSON.stringify(repeatRuntime) + ' workersAfter=' + JSON.stringify(repeatWorkers));
    expect(repeatRuntime).toEqual({
      optimizerIsRunning: false,
      opticalRowsOverrideCount: 0,
      drawCrossInFlight: false,
      drawCrossPending: false,
    });
    expect(repeatWorkers.live).toBe(0);
    expect(repeatWorkers.terminated).toBe(repeatWorkers.created);
  }
});

test('closely spaced optimization runs and a lens edit retain their individual undo steps', async ({ page }) => {
  await page.goto('', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!(window as any).undoHistory);
  const values = await page.evaluate(() => {
    const history = (window as any).undoHistory;
    let radius = 23;
    function changeRadius(value: number, description: string) {
      const before = radius;
      radius = value;
      history.record({
        description, timestamp: Date.now(),
        undo: () => { radius = before; },
        execute: () => { radius = value; },
      });
    }
    changeRadius(24, 'Optimization run');
    changeRadius(25, 'Optimization run');
    changeRadius(26, 'Edit lens data');
    const values = [];
    for (const action of ['undo', 'undo', 'undo', 'redo', 'redo', 'redo']) {
      history[action]();
      values.push(radius);
    }
    return values;
  });
  expect(values).toEqual([25, 24, 23, 24, 25, 26]);
});

test('Stop interrupts a live KKT evaluation and the next run can finish', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'en'));
  await page.route(/googleads|doubleclick|googletagmanager|google-analytics|adsbygoogle/, route => route.abort());
  await page.goto('?optimizer-e2e=1', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(data => (window as any).__loadAllDataObjectIntoApp(data, { filename: 'fixture.json' }), fixture);
  await page.getByRole('menubar').getByRole('button', { name: 'Optimize', exact: true }).click();
  const panel = page.frameLocator('iframe[title^="Optimize"]');
  const run = panel.getByRole('button', { name: 'Run', exact: true });
  const stop = panel.getByRole('button', { name: 'Stop', exact: true });
  const status = panel.locator('.optimize-progress-status');
  const limit = panel.getByLabel('Max iterations', { exact: true });
  await panel.getByText('Run details', { exact: true }).click();
  await limit.fill('24');
  await run.click();
  await expect(panel.locator('dd').filter({ hasText: /^Evaluation [1-9]\d*$/ })).toBeVisible({ timeout: 45_000 });
  await stop.click({ timeout: 5_000 });
  await expect(status).toHaveText('Stopped', { timeout: 5_000 });
  await expect(run).toBeEnabled();
  await expect(stop).toBeDisabled();

  await limit.fill('1');
  await run.click();
  await expect(status).toHaveText('Done', { timeout: 60_000 });
  await expect(panel.locator('.optimize-progress-percent')).toHaveText('100%');
  await expectFixedStop(page);
});

test('Optimize restores project run settings and provides a single Run action', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'en'));
  const model = structuredClone(fixture);
  model.configurations.optimizationRules = {
    ...model.configurations.optimizationRules,
    runSettings: { method: 'kkt-sqp', maxIterations: 4, grid: 8, inequalityConstraints: true },
  };
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(data => (window as any).__loadAllDataObjectIntoApp(data, { filename: 'saved-settings.json' }), model);
  await page.getByRole('menubar').getByRole('button', { name: 'Optimize', exact: true }).click();
  const panel = page.frameLocator('iframe[title^="Optimize"]');
  await expect(panel.getByRole('button', { name: 'Run', exact: true })).toHaveCount(1);
  await expect(panel.getByRole('button', { name: 'Optimize selected optical system' })).toHaveCount(0);
  await expect(panel.getByLabel('Max iterations', { exact: true })).toHaveValue('4');
  await expect(panel.getByLabel('Optimize Ray Grid Size')).toHaveValue('8');
  await expect(panel.getByLabel('Enforce required design constraints in SQP')).toBeChecked();
});
