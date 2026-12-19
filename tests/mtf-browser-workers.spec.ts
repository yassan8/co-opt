import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type MtfRecord = {tangential:number; sagittal:number; [key:string]:unknown};

// The main thread and a worker can differ in the last bits of an FP64
// reduction. The units are absolute modulation (0..1). Keep row order,
// methods, frequencies, sampling and all other conditions exactly equal.
function expectSameMtf(actual:MtfRecord[], expected:MtfRecord[]) {
  expect(actual).toHaveLength(expected.length);
  for (const [i, row] of expected.entries()) {
    const {tangential:t, sagittal:s, ...conditions} = actual[i];
    const {tangential:rt, sagittal:rs, ...reference} = row;
    expect(conditions).toEqual(reference);
    for(const [value,target] of [[t,rt],[s,rs]]) {
      expect(Number.isFinite(value) && Number.isFinite(target)).toBe(true);
      expect(Math.abs(value-target), 'MTF row '+i).toBeLessThanOrEqual(4*Number.EPSILON);
    }
  }
}

test('Through-Focus MTF uses Web Workers when Rayon is unavailable and preserves both curves', async ({ page }) => {
  const design = JSON.parse(readFileSync(resolve('Examples/20260802_optimize_qcon_surf.json'), 'utf8'));
  // Unknown device memory with many logical cores used to exhaust WebKit
  // during repeated batches. Check actual worker launches, plus both curves.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 });
    Object.defineProperty(navigator, 'deviceMemory', { value: undefined });
  });
  const mtfWorkers: string[] = [];
  page.on('worker', worker => {
    if (worker.url().includes('tfmtf-wasm-worker')) mtfWorkers.push(worker.url());
  });
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  const input = await page.evaluate(async project => {
    const host = window as any;
    await host.__loadAllDataObjectIntoApp(project, { filename: '20260802_optimize_qcon_surf.json' });
    host.__COOPT_MTF_ENABLE_RAYON = false;
    const input = { objectIndex: 1, wavelengths: [0.475, 0.55, 0.625], samplingSize: 32,
      defocusMinMm: -0.02, defocusMaxMm: 0.02, steps: 5, targetFrequencyLpmm: 20 };
    return input;
  }, design);
  await page.getByRole('menubar').getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[data-coopt-window="settings"]');
  await settings.getByRole('tab', { name: 'Calculations' }).click();
  await expect(settings.locator('[data-coopt-native-wait]')).toHaveCount(0);
  const workerMode = settings.getByRole('combobox', { name: 'MTF, PSF, spot and optimization' });
  await expect(workerMode).toHaveValue('auto');
  await workerMode.selectOption('off');
  const serial = await page.evaluate(input => {
    return (window as any).runDesktopNativeThroughFocusMtfForPopup(input);
  }, input);
  expect(mtfWorkers).toHaveLength(0);
  await workerMode.selectOption('auto');
  const { parallel, hardware } = await page.evaluate(async input => {
    const parallel = await (window as any).runDesktopNativeThroughFocusMtfForPopup(input);
    return { parallel, hardware: navigator.hardwareConcurrency };
  }, input);

  expect(hardware).toBe(8);
  expect(mtfWorkers).toHaveLength(2);
  expect(parallel.xAxis).toEqual(serial.xAxis);
  expect(parallel.xAxis).toHaveLength(5);
  expect(parallel.series.map((s: any) => s.wavelengthUm)).toEqual([0.475, 0.55, 0.625]);
  for (const [i, series] of parallel.series.entries()) {
    for (const axis of ['mtfSagittal', 'mtfTangential']) {
      expect(series[axis]).toHaveLength(5);
      series[axis].forEach((value: number, j: number) => {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeCloseTo(serial.series[i][axis][j], 7);
      });
    }
  }
});

test('Field MTF command uses the same optical calculation with workers off', async ({ page }) => {
  const model = JSON.parse(readFileSync(resolve('tests/fixtures/mtf-comparison/model.json'), 'utf8'));
  const conditions = { configurations: [{ id: 1, focalLengthMm: 28.87128 }],
    frequenciesLpMm: [10, 30], methods: ['geometric', 'diffraction'], spectra: [550],
    sampling: [{ grid: 33, imageHeightsMm: [0, 2] }] };
  const workers: string[] = [];
  page.on('worker', worker => workers.push(worker.url()));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).coopt?.run === 'function');
  const calculate = (mode: string) => page.evaluate(async ({ mode, model, conditions }) => {
    localStorage.setItem('coopt.opticalWorkerMode', mode);
    const result = await (window as any).coopt.run({ op: 'mtf', model, conditions });
    if (!result.ok) throw Error(result.error);
    return result.results[0].data.records;
  }, { mode, model, conditions });
  const serial = await calculate('off');
  expect(workers).toHaveLength(0);
  expect(serial).toHaveLength(8);
  for (const row of serial) {
    expect(Number.isFinite(row.sagittal)).toBe(true);
    expect(Number.isFinite(row.tangential)).toBe(true);
  }
  expectSameMtf(await calculate('auto'),serial);
  expect(workers.some(url => url.includes('field-mtf.worker'))).toBe(true);
});

test('Field MTF uses the open design or a supplied model and rejects retired presets', async ({page}) => {
  const model = JSON.parse(readFileSync(resolve('Examples/20260802_optimize_qcon_surf.json'), 'utf8'));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (window as any).coopt?.run === 'function' &&
    typeof (window as any).__loadAllDataObjectIntoApp === 'function');
  const results = await page.evaluate(async (model) => {
    const host = window as any;
    const api = host.coopt;
    const request = {op:'mtf', ...api.catalog().operations.mtf};
    const retired = await api.run({...request, example:'retired-preset'});
    const missing = await api.run({op:'mtf'});
    const explicit = await api.run({...request, model});
    await host.__loadAllDataObjectIntoApp(model, { filename:'20260802_optimize_qcon_surf.json' });
    const active = await api.run(request);
    return {request, retired, missing, explicit, active};
  }, model);
  expect(results.request).not.toHaveProperty('example');
  expect(results.retired.ok).toBe(false);
  expect(results.retired.error).toMatch(/example/);
  expect(results.missing.ok).toBe(false);
  expect(results.missing.error).toMatch(/conditions/);
  expect(results.explicit.ok, results.explicit.error).toBe(true);
  expect(results.active.ok, results.active.error).toBe(true);
  const rows = results.explicit.results[0].data.records;
  expect(rows.map((row: any) => row.frequencyLpMm)).toEqual([10, 30]);
  expect(rows.every((row: any) => row.imageHeightMm === 0 && Number.isFinite(row.sagittal) && Number.isFinite(row.tangential))).toBe(true);
  expectSameMtf(results.active.results[0].data.records,rows);
});

test('MTF waits for the field and spectral controls when switching designs and honours an explicit wavelength', async ({ page }) => {
  const read = (file:string) => JSON.parse(readFileSync(resolve(file), 'utf8'));
  const model = read('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json');
  const first = read('Examples/Michelson_Interferometer.json');
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const w=window as any;
    return w.coopt?.version===1 && w.__cooptMainReady && w.getWASMSystem?.()?.isWASMReady;
  });
  const responses=await page.evaluate(async ({model,first}) => {
    const api = (window as any).coopt;
    const warmup=await api.run({model:first,steps:[{op:'inspect'}]});
    if (!warmup.ok) throw Error(warmup.error);
    const reply=await api.run({model,steps:[
      {op:'command',text:'OPTION PUPIL 32'},
      {op:'analyze',name:'mtf'},
      {op:'analyze',name:'mtf',options:[{target:{css:'#analysis-mtf-wavelength'},value:'0.4861327'}]},
      {op:'analyze',name:'field-mtf'},
    ]});
    if (!reply.ok) throw Error(reply.error);
    return reply.results.slice(1).map(({data}:any)=>{
      const result=data.responses[0].result;
      return {selection:data.settings.find((s:any)=>s.id==='analysis-mtf-wavelength')?.value,
        wavelengths:result.spectrum.map((s:any)=>s.wavelength), end:result.xAxis.at(-1),grid:result.grid};
    });
  },{model,first});
  const all=[0.4861327,0.5875618,0.6562725];
  expect(responses).toEqual([
    {selection:'all',wavelengths:all,end:100,grid:32},
    {selection:'0.4861327',wavelengths:[all[0]],end:100,grid:32},
    {selection:'all',wavelengths:all,end:21.633,grid:32},
  ]);
});
