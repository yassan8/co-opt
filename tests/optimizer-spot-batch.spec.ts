import { expect, test } from '@playwright/test';

test('SQP worker preserves all image-height spot hits and metrics for consecutive candidates', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).getWASMSystem?.()?.isWASMReady);
  const result = await page.evaluate(async () => {
    const moduleAt = (name: string) => import(new URL(name, document.baseURI).href);
    const { OptimizerSpotPool } = await moduleAt('optimization/optimizer-spot-pool.ts');
    const { runNativeSpotRaytrace } = await moduleAt('src/desktop/ipc/client.ts');
    const { webSpotRayCount } = await moduleAt('src/shared/spot-sampling.ts');
    // A centered triplet with a finite circular stop and vignetted outer fields.
    const surface = (id: number, radius: number | string, thickness: number | string,
        material: string, semidia: number, type = '') => ({
      id, radius, thickness, material, semidia, 'object type': type,
      apertureShape: 'Circular', surfType: 'Spherical', conic: 0,
    });
    const train = (radius: number) => [
      surface(0, 'INF', 'INF', 'AIR', 15, 'Object'),
      surface(1, radius, 5.639, 'N-BK7', 9),
      surface(2, -84.253, 5.173, 'AIR', 9),
      surface(3, -24.013, 3.5, 'N-F2', 8),
      surface(4, 31.068, 2.175, 'AIR', 8),
      surface(5, 'INF', 2.6, 'AIR', 4.153, 'Stop'),
      surface(6, 54.782, 5.148, 'N-BK7', 8),
      surface(7, -21.022, 38.776, 'AIR', 8),
      surface(8, 'INF', 0, 'AIR', 21.633, 'Image'),
    ];
    const objects = [0, 15.143, 21.633].map((yHeightAngle, id) => ({
      id: id + 1, enabled: true, position: 'ImageHeight', xHeightAngle: 0, yHeightAngle, __cooptAngleSeedScope: 'test',
    }));
    const jobs = [22.7476, 22.7486].flatMap(radius => [0.4861327, 0.5875618, 0.6562725].map(wavelength => ({
      rows: train(radius), objects, wavelength, count: webSpotRayCount(32 * 32), rings: 10,
    })));
    for (const pattern of ['grid', 'annular']) {
      for (const count of [1024, 5041]) jobs.push({ ...jobs[1], count: webSpotRayCount(count), pattern } as typeof jobs[number]);
    }
    const pool = new OptimizerSpotPool(new Map());
    const g = window as any;
    const previous = g.__cooptMeritFastMode;
    g.__cooptMeritFastMode = { enabled: true, imageHeightAngleSeeds: new Map() };
    try {
      const actual = await Promise.all(jobs.map(job => pool.submit(job).then(a => Array.from(a))));
      g.__cooptDisableRequirementRustFirst = true;
      const expected = [];
      const attempted = [];
      for (const job of jobs) {
        const spot = await runNativeSpotRaytrace({
          opticalSystemRows: job.rows, objectRows: structuredClone(objects), surfaceIndex: 8,
          sourceRows: [{ id: 1, wavelength: job.wavelength, primary: 'Primary Wavelength', weight: 1 }],
          rayCount: job.count, ringCount: job.rings, pattern: (job as any).pattern ?? 'annular', wavelengthMode: 'primary',
          independentObjectOrigins: true,
        });
        attempted.push(spot.seriesStats.map((s: any) => s.attemptedRays));
        expected.push(spot.series.flatMap((s: any) => [s.points.length, s.rmsUm, s.diameterUm]));
      }
      const rejectedAd = await pool.submit({ ...jobs[0], gradientKeys: [-1] }).then(() => false, () => true);
      const retry = Array.from(await pool.submit(jobs[0]));
      const unsupported = structuredClone(jobs[0]);
      unsupported.rows[1].surfType = 'Toric';
      const refused = await pool.submit(unsupported).then(() => false, () => true);
      return { actual, expected, attempted, refused, closed: pool.closed, rejectedAd, retry };
    } finally {
      pool.dispose();
      delete g.__cooptDisableRequirementRustFirst;
      g.__cooptMeritFastMode = previous;
    }
  });
  expect(result.actual).toHaveLength(10);
  expect(result.rejectedAd).toBe(true);
  expect(result.retry).toEqual(result.expected[0]);
  expect(result.attempted).toEqual([1024,1024,1024,1024,1024,1024,1024,5041,1024,5041].map(n => [n,n,n]));
  expect(result.actual).toEqual(result.expected);
  expect(result.refused && result.closed).toBe(true);
});

test('Rust requirement metrics use the same glass, stop, distances, and sign conventions as the editor', async ({page}) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).getWASMSystem?.()?.isWASMReady);
  const comparison = await page.evaluate(async () => {
    const modules = (name: string) => import(new URL(name, document.baseURI).href);
    const { primaryMetricKeys, rustStatistics } = await modules('rust-wasm/ts/requirement-kernels.ts');
    const { requirementParaxialMetrics } = await modules('raytracing/core/ray-paraxial.ts');
    const { webSpotRayCount } = await modules('src/shared/spot-sampling.ts');
    const g = window as any;
    const editor = Object.create(g.meritFunctionEditor);
    const sample = [
      ['Object','INF','INF','AIR',15], ['',22.748,5.639,'N-BK7',9], ['',-84.25,5.17,'AIR',9],
      ['',-24.01,3.5,'N-F2',8], ['',31.07,2.17,'AIR',8], ['Stop','INF',2.6,'AIR',4.15],
      ['',54.78,5.15,'N-BK7',8], ['',-21.02,38.77,'AIR',8], ['Image','INF',0,'AIR',21.633],
    ].map(([kind, radius, thickness, material, semidia], id) =>
      ({ id, 'object type': kind, radius, thickness, material, semidia, surfType: 'Spherical', conic: 0 }));
    const source = [0.4861327,0.5875618,0.6562725].map((wavelength,i) => ({
      id:i+1, wavelength,weight:1,primary:i===1?'Primary Wavelength':'',
    }));
    editor.getOpticalSystemDataByConfigId = () => sample;
    editor.getConfigTablesByConfigId = () => ({ source, object: [] });
    const evaluate = (disable: boolean) => {
      g.__cooptDisableRequirementRustFirst = disable;
      editor._runtimeCache = new Map();
      const values = [];
      for (const {id} of source) {
        for (const operand of primaryMetricKeys) {
          values.push(editor.calculateOperandValue({ operand, param1:String(id), configId:'test' }));
        }
      }
      for (const [operand,param1,param2,param3] of [
        ['EFFL','2','1','4'],['PP1','2','1','4'],['PP2','2','1','4'],
        ['CTCT','1'],['RADI','2'],['SDIST','1','8'],['SDIST','6','2'],['GAP','MIN'],['GMIN'],['GMAX'],
        ['THIC','MIN'],['THIC','MAX'],['RADI_ALL','MIN'],['EDGE','2','5'],['EDGE_AIR','2','4'],
        ['ALL_EDGE_AIR','MIN'],['ALL_EDGE_AIR','MAX','6'],['ALL_EDGE_ELEMENT','MIN'],['ALL_EDGE_ELEMENT','MAX','5'],
      ]) values.push(editor.calculateOperandValue({operand,param1,param2,param3,configId:'test'}));
      return values;
    };
    g.__cooptRequirementKernels = {};
    const actual = [], expected = [];
    for (const distance of ['INF', 400]) {
      sample[0].thickness = distance;
      expected.push(...evaluate(true));
      actual.push(...evaluate(false));
    }
    sample[2].surfType = 'Toric';
    const fallback = requirementParaxialMetrics(sample, 0.5875618) === null;
    const pair = rustStatistics('spot', 'spot', 4, (v: Float64Array) => v.set([0,0,3,4]));
    const longitudinal = rustStatistics('longitudinal', 'longitudinal', 6, (v: Float64Array) => v.set([0,0,0.5,1,1,4]));
    const scalar = rustStatistics('TA', 'scalar', 3, (v: Float64Array) => v.set([3,NaN,4]));
    return {actual,expected,fallback,counters:g.__cooptRequirementKernels,pair,longitudinal,scalar,
      large:webSpotRayCount(1024*1024+1)};
  });
  expect(comparison.actual).toEqual(comparison.expected);
  expect(comparison.fallback).toBe(true);
  expect(comparison.counters.basis).toBeGreaterThanOrEqual(10);
  expect(comparison.counters.paraxial).toBeGreaterThanOrEqual(6);
  for (const key of ['CTCT','RADI','SDIST','GMIN','GMAX','GAP','THIC','RADI_ALL','EDGE','EDGE_AIR','ALL_EDGE_AIR','ALL_EDGE_ELEMENT']) {
    expect(comparison.counters[key],key).toBeGreaterThan(0);
  }
  expect(comparison.large).toBe(1048577);
  expect(comparison.scalar.rms).toBe(Math.sqrt(12.5));
  expect(comparison.pair.diameter).toBe(10);
  expect(comparison.longitudinal.deviation).toBeCloseTo(Math.sqrt(2), 12);
});

test('Optimization accepts custom grid sides and keeps the requested ray budget', async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => (window as any).getWASMSystem?.()?.isWASMReady);
  const counts = await page.evaluate(async () => {
    const load = (name:string) => import(new URL(name, document.baseURI).href);
    const { optimizeRayCountFromGridSize } = await load('ui/optimization-settings-storage.ts');
    const { generateRayLaunchCoordinates } = await load('analysis/port-routed-trace.ts');
    return [optimizeRayCountFromGridSize(71), optimizeRayCountFromGridSize(1025),
      generateRayLaunchCoordinates(5041, 'grid', 'test').length];
  });
  expect(counts).toEqual([5041,1050625,5041]);
  await page.getByRole('menubar').getByRole('button',{name:/^(Optimize|Optimization|最適化)$/}).click();
  const window = page.locator('[data-mdi-window-id="optimize"]');
  await expect(window.locator('.win-mdi-titlebar')).toHaveText(/^(Optimize|最適化)$/);
  const panel = window.frameLocator('iframe[src*="coopt_optimize_window"]');
  await expect(panel.locator('.optimize-progress-heading h1')).toHaveText(/^(Optimize Progress|最適化の進捗)$/);
  await expect(panel.getByText(/^(Optimizer|最適化ツール)$/)).toHaveCount(0);
  const grid = panel.locator('select[data-coopt-optimize-grid]');
  await grid.selectOption('custom');
  const input = panel.locator('input[min="4"][type="number"][required]');
  await input.fill('71');
  await input.press('Enter');
  await expect(grid).toHaveValue('71');
  await grid.selectOption('32');
  await expect(grid).toHaveValue('32');
});
