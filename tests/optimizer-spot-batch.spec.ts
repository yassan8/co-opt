import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('resolved spot jobs refill the free worker, preserve order and cancel queued work', async ({page}) => {
  await page.route('**/pool-test.html', r => r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await page.goto('./pool-test.html');
  const actual = await page.evaluate(async () => {
    const {OptimizerSpotPool} = await import(new URL('optimization/optimizer-spot-pool.ts', document.baseURI).href);
    Object.defineProperty(navigator, 'hardwareConcurrency', {value:4});
    Object.defineProperty(navigator, 'deviceMemory', {value:4});
    const calls: {worker:number; field:number; finish:()=>void}[]=[];
    let created=0, halted=0;
    class WorkerStub {
      slot = ++created;
      onmessage!: (event:any)=>void;
      postMessage({id,job}:any) {
        const field = job.surfaceRequest.field.xyMm[1];
        calls.push({worker:this.slot,field,finish:()=>this.onmessage({
          data:{id, metrics: Float64Array.of(field+1)},
        })});
      }
      terminate(){halted++;}
    }
    (window as any).Worker = WorkerStub;
    const pool = new OptimizerSpotPool(new Map(), undefined, 2);
    const submit = (y:number) => pool.submit({
      surfaceRequest:{rayCount:1024, field:{xyMm:[0,y]}},metric:'rms',
    }).then((v:Float64Array)=>v[0]);
    const result = Promise.all([0,21,8,-12,2].map(submit));
    await Promise.resolve();
    const first = calls.length;
    // Leave the edge field busy until all other jobs complete.
    for (const index of [1,2,3,4,0]) calls[index].finish();
    const numbers = await result;
    const pending = Promise.allSettled([5,4,3,2,1].map(submit));
    await Promise.resolve();
    pool.dispose('stop');
    const cancelled = (await pending).filter(r=>r.status==='rejected').length;
    calls[5].finish();
    return {first,order:calls.slice(0,5).map(r=>[r.worker,r.field]),
      numbers,created,halted,cancelled,total:calls.length};
  });
  expect(actual).toEqual({first:2,order:[[1,21],[2,-12],[2,8],[2,2],[2,0]],
    numbers:[1,22,9,-11,3],created:2,halted:2,cancelled:5,total:7});
});

test('DIST scalar endpoint, diagram, and older responses agree without filling a missing outer field', async ({page})=>{
  await page.route('**/dist-scalar.html',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await page.goto('./dist-scalar.html');
  const actual=await page.evaluate(async()=>{
    const {distortionAtMaxField:read}=await import(new URL('evaluation/aberrations/distortion-display.ts',document.baseURI).href);
    const fieldValues=[0,3,1,2], response={fieldValues, distortionPercent:[0,-2,3,5],meta:{}};
    const merged={...response,distortionEndpoint:[3,-3]};
    const series:{x:number;y:number}[]=[];
    const gap=read({...response,distortionPercent:[0,null,3,5]},fieldValues);
    return {scalar:read(merged,fieldValues),legacy:read(response,fieldValues),
      diagram:read(merged,fieldValues,series),series,gap:gap.maxResolvedField};
  });
  expect(actual.scalar).toEqual({maxResolvedField:3, distortionPercent:-3});
  expect(actual.legacy).toEqual(actual.scalar);
  expect(actual.diagram).toEqual(actual.scalar);
  expect(actual.series.map(s=>s.x)).toEqual([0,3,1,2]);
  expect(actual.series[1].y).toBe(-3);
  expect(actual.gap).toBe(2);
});

test('a failed glass drops only its queued fields and keeps the original diagnostic', async ({page})=>{
  await page.route('**/pool-trial.html',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await page.goto('./pool-trial.html');
  const result=await page.evaluate(async ()=>{
    const {OptimizerSpotPool}=await import(new URL('optimization/optimizer-spot-pool.ts',document.baseURI).href);
    const sent:number[]=[];
    class Stub {
      onmessage!: (event:any)=>void;
      postMessage({id,job}:any){
        const y=job.surfaceRequest.field.xyMm[1];
        sent.push(y);
        queueMicrotask(()=>this.onmessage({data:y===9
          ? {id,error:'No ray',diagnostic:{code:'NO_HIT',rayId:4}}
          : {id,metrics:Float64Array.of(y)}}));
      }
      terminate(){}
    }
    (window as any).Worker=Stub;
    const pool=new OptimizerSpotPool(new Map(),undefined,1);
    let skipped=0;
    const trial={skipped:()=>skipped++};
    const run=(y:number)=>pool.submit({surfaceRequest:{rayCount:256,field:{xyMm:[0,y]}},metric:'rms'},y===2?undefined:trial)
      .then((v:Float64Array)=>v[0],(err:any)=>err.diagnostic?.rayId);
    const values=await Promise.all([1,2,5,9].map(run));
    pool.dispose();
    return {sent,values,skipped};
  });
  expect(result).toEqual({sent:[9,2],values:[4,2,4,4],skipped:2});
});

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
  // Retrying in the same worker must reproduce every bit. The separate
  // reference below deliberately disables the Rust-first path.
  expect(result.retry).toEqual(result.actual[0]);
  expect(result.attempted).toEqual([1024,1024,1024,1024,1024,1024,1024,5041,1024,5041].map(n => [n,n,n]));
  for (let i=0; i<result.expected.length; i++) {
    const reference = result.expected[i];
    expect(result.actual[i]).toHaveLength(reference.length);
    reference.forEach((value:number,j:number)=>{
      const measured = result.actual[i][j];
      if (j % 3 === 0) expect(measured).toBe(value);
      else {
        // Independent aiming and dispersion paths. Bound the discrepancy
        // in both micrometres (10 pm) and relative terms.
        expect(Math.abs(measured-value)).toBeLessThan(1e-5);
        expect(Math.abs(measured-value)).toBeLessThan(5e-8*Math.max(1,Math.abs(value)));
      }
    });
  }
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
    Object.assign(sample[2], {radiusX:5, radiusY:'INF', axis:0});
    editor._runtimeCache = new Map();
    const toric=['X','Y',''].map(param3=>editor.calculateOperandValue({
      operand:'EDGE', param1:'2', param2:'3', param3, configId:'test',
    }));
    const pair = rustStatistics('spot', 'spot', 4, (v: Float64Array) => v.set([0,0,3,4]));
    const longitudinal = rustStatistics('longitudinal', 'longitudinal', 6, (v: Float64Array) => v.set([0,0,0.5,1,1,4]));
    const scalar = rustStatistics('TA', 'scalar', 3, (v: Float64Array) => v.set([3,NaN,4]));
    return {actual,expected,toric,fallback,counters:g.__cooptRequirementKernels,pair,longitudinal,scalar,
      large:webSpotRayCount(1024*1024+1)};
  });
  expect(comparison.actual).toHaveLength(comparison.expected.length);
  comparison.expected.forEach((value, i) => {
    // The ray tracer uses curvature, while the legacy editor divides by R.
    // Only allow the final f64 rounding of that reciprocal in the comparison.
    if (!Object.is(comparison.actual[i],value)) {
      expect(Number.isFinite(value)).toBe(true);
      expect(Math.abs(comparison.actual[i]-value),String(i)).toBeLessThanOrEqual(Number.EPSILON*Math.abs(value));
    }
  });
  expect(comparison.fallback).toBe(true);
  const atX = 5.639 - (22.748-Math.sqrt(22.748**2-9)) + 1;
  for (const [i,delta] of [0,-1,-0.5].entries()) expect(comparison.toric[i]).toBeCloseTo(atX+delta,12);
  expect(comparison.counters.cardinal).toBeGreaterThanOrEqual(6);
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

test('KKT-SQP recalculates row arithmetic for each candidate and verifies the final design', async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const w=window as any;
    return !!w.__loadAllDataObjectIntoApp && !!w.getWASMSystem?.()?.isWASMReady && !!w.meritFunctionEditor;
  });
  const data = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json', 'utf8'));
  const result = await page.evaluate(async model => {
    const g = window as any;
    const modules = (name:string) => import(new URL(name, document.baseURI).href);
    const {runOptimizationMVP} = await modules('optimization/optimizer-mvp.ts');
    const base = {enabled:true, configId:'1', op:'>=', target:0, tol:0, weight:1,
      fieldScope:'DEFAULT', wavelengthScope:'PRIMARY', sqpRole:'constraint'};
    const formula = {...base, id:3, operand:'REQMATH', param1:'1', param2:'-', param3:'2',
      sqpRole:'objective', op:'=', target:1};
    const rows = [{...base,id:1,operand:'CTCT',param1:'1'}, {...base,id:2,operand:'CTCT',param1:'2'}, formula];
    model.systemRequirements = rows;
    await g.__loadAllDataObjectIntoApp(model,{filename:'requirement-math.json'});
    g.__cooptRequirementKernels = {};
    const run = await runOptimizationMVP({method:'kkt-sqp', maxIterations:2, systemRequirementsRows:rows});
    const values = g.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows;
    const delta = Number(values[1].thickness)-Number(values[2].thickness);
    // Separate scenarios and scoped RMS must not reuse a previous cell.
    const {referencePass} = await modules('optimization/requirement-references.ts');
    const journal = referencePass(rows);
    const spot = {...base,id:1,operand:'SPOT_SIZE_RECT',param3:'rms',op:'=',sqpRole:'objective'};
    const read = (scenario:string) => {
      const cell:any = {};
      journal.bind(formula,cell,scenario);
      return cell.__reqEvaluationState.currentById.get('1') ?? null;
    };
    journal.record(spot,'a',3,3);
    journal.record(spot,'b',7,7);
    journal.record(spot,'a',4,4);
    const checkpoints=[read('a'), read('b'), read('missing')];
    journal.record(spot,'b',NaN,null);
    checkpoints.push(read('b'));
    return {ok:run.ok, before:run.before, best:run.best, delta,
      count:g.__cooptRequirementKernels.REQMATH, score:run.strictValidation?.score, checkpoints};
  }, data);
  expect(result.ok).toBe(true);
  expect(result.before).toBeCloseTo(1,10);
  expect(result.count).toBeGreaterThan(2);
  expect(result.best).toBeLessThan(0.001);
  expect(result.score).toBeCloseTo(Math.abs(result.delta-1),10);
  expect(result.checkpoints).toEqual([Math.sqrt(12.5),7,null,null]);
});

test('mixed angle and image-height rows keep their launch and independent power derivatives', async ({page}) => {
  test.setTimeout(90_000);
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const w=window as any;
    return w.getWASMSystem?.()?.isWASMReady && !!w.__loadAllDataObjectIntoApp
      && !!w.OptimizationMVP?.run && !!w.__cooptEvaluateCommittedRequirements;
  });
  const original=JSON.parse(readFileSync('Examples/Double Gauss F2 Reference Start.json','utf8'));
  for (const stop of [false,true]) {
    const result=await page.evaluate(async ({model,stop})=>{
      const g=window as any;
      const cfg=model.configurations.configurations[0];
      const fields=cfg.object.map((f:any,i:number)=>i===2 ? {...f,position:'Angle',xHeightAngle:0,yHeightAngle:4} : f);
      model.object=cfg.object=fields;
      cfg.fieldSets?.forEach((set:any)=>{set.rows=fields;});
      for (const [i,r] of cfg.opticalSubsystems[0].rows.entries()) {
        if (r.lensCellControls) r.lensCellControls=[1,3,7,10].includes(i) ? {radius:{mode:'V'}} : {};
        if (stop && String(r['object type']).toLowerCase()==='stop') r.rayAiming='stop';
        else delete r.rayAiming;
      }
      const base={enabled:true,configId:String(cfg.id),op:'=',target:0,tol:0,weight:1,
        fieldScope:'DEFAULT',wavelengthScope:'PRIMARY',sqpRole:'objective',param5:''};
      const items=[
        ...[2,3,4].map(n=>({...base,id:n-1,operand:'SPOT_SIZE_ANNULAR',param1:'2',param2:String(n),param3:'rms',param4:'256'})),
        {...base,id:4,operand:'ZONE_POWER',weight:0.0001,param1:'2',param2:'surface',param3:'1',param4:'1',param5:'2'},
        {...base,id:5,operand:'CTCT',weight:0.0001,param1:'1',param2:'',param3:'',param4:''},
      ];
      model.systemRequirements=items;
      await g.__loadAllDataObjectIntoApp(model,{filename:'mixed-launch.json'});
      const total=async()=> (await g.__cooptEvaluateCommittedRequirements(items))
        .reduce((sum:number,r:any)=>sum+r._contribution,0);
      const initial=await total();
      const run=await g.OptimizationMVP.run({method:'kkt-sqp',maxIterations:2,kktUseAutoDiff:true,
        systemRequirementsRows:items,profile:true,profileConsole:false,kktRequirementsAsConstraints:true,
        spotRayCountFast:256,kktStrictSpotRayCount:256,kktStrictRayGridSize:16});
      const profile=g.OptimizationMVP.getLastProfile();
      const final=await total();
      const field=g.loadSystemConfigurations().configurations[0].object[2];
      return {initial,final,before:run.before,score:run.strictValidation?.score,ok:run.ok,
        counts:profile.counts,err:profile.lastSpotBatchError,mode:field.position,angle:Number(field.yHeightAngle)};
    },{model:original,stop});
    expect(result.ok).toBe(true);
    expect(result.err).toBeFalsy();
    expect(result.mode).toBe('Angle');
    expect(result.angle).toBe(4);
    expect(result.initial).toBeCloseTo(stop ? 76.44141481 : 74.81804854,5);
    expect(result.before).toBeCloseTo(result.initial,7);
    expect(result.score).toBeCloseTo(result.final,7);
    expect(result.score).toBeLessThan(result.before);
    expect(result.counts.kktAdPowerRows).toBeGreaterThan(0);
    if (stop) expect(result.counts.kktAdSpotRows).toBeGreaterThanOrEqual(3);
    else expect(result.counts.spotCompatibilityRows).toBe(1);
  }
});
