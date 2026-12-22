import {test,expect,type Page} from '@playwright/test';
import {prepare} from './triplet-fixture';

test.use({locale:'ja-JP',viewport:{width:1480,height:1000}});
const real='real-exit-pupil';
const cfg=(doc:any)=>(doc.project??doc).configurations.configurations[0];
const rows=(doc:any)=>cfg(doc).opticalSubsystems[0].rows;

async function open(page: Page, kind:'map'|'optimize'|'blocked') {
  page.setDefaultTimeout(18000);
  await page.addInitScript(()=>{if(window.top===window && /^https?:$/.test(location.protocol))
    localStorage.setItem('coopt.ui.language','ja');});
  await prepare(page,doc=>{
    const base={enabled:true,id:1,configId:cfg(doc).id,op:'=',target:0,tol:0,weight:1,sqpRole:'objective',
      fieldScope:'DEFAULT',wavelengthScope:'DEFAULT',operand:'OPD_RMS_WAVES',param1:'2',param2:'3',param3:'32'};
    doc.systemRequirements=[base];
    if(kind==='map') doc.systemRequirements.push({...base,id:2,param2:'1'},{...base,id:3,param1:'1'},
      {...base,id:4,operand:'OPD_RMS_UM'});
    else cfg(doc).systemData.opdReferenceMode=real;
    if(kind==='optimize') rows(doc)[1].lensCellControls={radius:{mode:'V'}};
    if(kind==='blocked') rows(doc)[1].semidia=.001;
  });
  await page.waitForFunction(()=>!!(window as any).__cooptMainReady && !!(window as any).coopt?.run);
  const first=page.locator('[data-mdi-window-id="system-text-window"] button').first();
  if(await first.isVisible())await first.click();
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.[0]?.operand==='OPD_RMS_WAVES');
}

async function read(page:Page) {
  return page.evaluate(async()=>{
    const e=(window as any).systemRequirementsEditor;
    await e.evaluateAndUpdateNow({reason:'update-button'});
    return e.getData().map((row:any)=>({value:row.current,cell:e.getConditionResult(row.id)?.worst}));
  });
}

async function analysis(page:Page) {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  const cat=page.locator('.win-tree-subgroup-label').filter({hasText:/収差$/}).first();
  if(!await cat.evaluate(x=>x.classList.contains('is-open')))await cat.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^OPD$/}).first().click();
  const child=page.frameLocator('#mdi-aux-analysis-opd iframe');
  const select=child.getByLabel('OPD参照球',{exact:true});
  const chart=child.locator('select').filter({has:child.locator('option[value="heatmap"]')});
  await chart.selectOption('heatmap');
  await child.locator('.analysis-window-commandbar select').first().selectOption('2');
  return {child,select,chart,run:child.locator('[data-coopt-action=calculate]'),info:child.locator('.opd-spheres [data-rms]')};
}

async function breakdown(page:Page) {
  const row=page.getByRole('grid',{name:'評価・制約',exact:true}).locator('tbody tr').first();
  await row.locator('td').nth(2).click();
  await page.getByRole('button',{name:/^内訳/}).first().click();
  return page.locator('.requirement-matrix');
}

test('OPD reference and wavelength link the map, constraints, command and reopened design',async({page})=>{
  await open(page,'map');
  const {child,select,chart,run,info}=await analysis(page);
  await expect(select).toHaveValue('');
  const captured=[];
  for(const mode of ['exit-pupil',real]){
    await select.selectOption(mode);
    await expect(select).toHaveValue(mode);
    await run.click();
    await expect(info).toHaveAttribute('data-reference',mode);
    const field=await read(page);
    expect(field[0].value).toBeCloseTo(Number(await info.getAttribute('data-rms')),9);
    expect(field[0].cell.opd.referenceMode).toBe(mode);
    expect(field[0].cell.opd.radiusMm).toBeCloseTo(Number(await info.getAttribute('data-radius')),9);
    expect(field[0].cell.opd.exitPupil.positionFromLastSurfaceMm).toBeCloseTo(Number(await info.getAttribute('data-exit-pupil-z')),9);
    expect(field[3].value).toBeCloseTo(field[0].value*.5875618,9);
    captured.push(field);
  }
  const [paraxial,actual]=captured;
  expect(actual[1].value).toBeCloseTo(paraxial[1].value,9);
  expect(actual[0].value).toBeCloseTo(1.80330546568,8);
  expect(Math.abs(actual[0].value-paraxial[0].value)).toBeGreaterThan(1e-6);
  expect(actual[0].cell.opd.exitPupil.source).toBe('real-chief-ray');
  expect(actual[1].cell.opd.exitPupil.source).toBe('paraxial-limit');
  await chart.selectOption('multifield');
  await child.getByLabel('波長',{exact:true}).selectOption('0');
  await run.click();
  await expect(info).toHaveCount(3);
  expect(actual[2].value).toBeCloseTo(Number(await info.nth(2).getAttribute('data-rms')),9);
  const saved=await page.evaluate(async()=>{
    const r=await (window as any).coopt.run({op:'save'});
    if(!r.ok)throw Error(r.error);
    return r.results[0].data;
  });
  expect(cfg(saved).systemData.opdReferenceMode).toBe(real);
  expect(rows(saved)[7].thickness).toBe(38.77);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).__cooptMainReady && !!window.getWASMSystem?.()?.isWASMReady);
  await page.evaluate(d=>window.__loadAllDataObjectIntoApp(d,{filename:'reopen.json'}),saved);
  const reopen=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await reopen.isVisible())await reopen.click();
  if(!await page.getByRole('grid',{name:'評価・制約',exact:true}).isVisible())
    await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.[0]?.operand==='OPD_RMS_WAVES');
  const reopened=await read(page);
  for(let i=0;i<4;i++)expect(reopened[i].value).toBeCloseTo(actual[i].value,9);
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByRole('textbox',{name:'光学コマンド入力'});
  await input.fill('WAV 32 wl=0.5875618 mode=piston-tilt detail=1');
  await input.press('Enter');
  const output=page.locator('.win-mdi-window--system-console');
  await expect(output).toContainText(real);
  await expect(output).toContainText('real-chief-ray · z = -7.178100946 mm');
});

test('OPD · show sphere details in the contribution table and in settings',async({page})=>{
  await open(page,'optimize');
  const [current]=await read(page);
  expect(current.cell.opd.exitPupil.source).toBe('real-chief-ray');
  const matrix=await breakdown(page);
  await expect(matrix.locator('[data-reference]')).toHaveAttribute('data-reference',real);
  await expect(matrix).toContainText('R = 47.158030441 mm');
  await page.getByRole('menubar').getByRole('button',{name:'設定',exact:true}).click();
  const settings=page.frameLocator('iframe[data-coopt-window="settings"]');
  await settings.getByRole('tab',{name:'波面・OPD'}).click();
  const mode=settings.getByLabel('OPD参照球',{exact:true});
  await expect(mode).toHaveValue(real);
  await mode.selectOption('exit-pupil');
  await expect(mode).toHaveValue('exit-pupil');
  await expect.poll(async()=>(await read(page))[0].cell.opd.exitPupil.source).toBe('paraxial');
});

test('OPD · failed stop aim is visible and does not become a zero RMS',async({page})=>{
  await open(page,'blocked');
  const [record]=await read(page);
  expect(record.value).toBe('FAIL');
  expect(record.cell.opd).toBeUndefined();
  const error=/CHIEF_STOP_(AIM|TRACE)/;
  expect(record.cell.failure).toMatch(error);
  await expect((await breakdown(page)).getByRole('status')).toContainText(error);
  const {child,run,info}=await analysis(page);
  await run.click();
  await expect(child.locator('.analysis-window-error')).toContainText(error);
  await expect(info).toHaveCount(0);
});


// A normal sequential triplet can exercise the same budget and reference
// modes as a large private prescription without shipping any of its rows.
test('OPD · background workers preserve field order, units and the dependent formula', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'hardwareConcurrency',{value:8});
    Object.defineProperty(navigator,'deviceMemory',{value:2});
    (window as any).opdFields = [];
    (window as any).opdProgress = [];
    window.addEventListener('coopt:requirements-progress', e => (window as any).opdProgress.push((e as CustomEvent).detail));
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (value: any, opts?: any) {
      if (typeof value === 'string' && value.includes('"opticalSystemRows"')) {
        const job = JSON.parse(value);
        (window as any).opdFields.push([job.objectIndex,job.gridSize]);
      }
      return post.call(this,value,opts);
    };
  });
  const workers: string[] = [];
  page.on('worker', worker => { if (worker.url().includes('opd-rms-worker')) workers.push(worker.url()); });
  await prepare(page, doc => {
    cfg(doc).systemData.opdReferenceMode=real;
    const base={enabled:true,configId:cfg(doc).id,op:'=',target:0,tol:0,weight:1,sqpRole:'objective',
      fieldScope:'DEFAULT',wavelengthScope:'DEFAULT',operand:'OPD_RMS_WAVES',param1:'2',param3:'128'};
    doc.systemRequirements=[{...base,id:1,param2:'3'}, {...base,id:2,param2:'1'},
      {...base,id:3,param2:'2',operand:'OPD_RMS_UM'},
      {...base,id:4,operand:'REQMATH',param1:'1',param2:'-',param3:'2'}];
  });
  const output = page.locator('output.requirements-total');
  await expect(output).toHaveAttribute('title',/\d/);
  await expect(output).toHaveAttribute('aria-busy','false');
  expect(workers).toHaveLength(2);
  const result = await page.evaluate(async () => {
    const w=window as any;
    const rows=w.loadSystemConfigurations().systemRequirements;
    const score=Number(document.querySelector('output.requirements-total')!.getAttribute('title'));
    const initial=w.opdFields.slice();
    localStorage.setItem('coopt.opticalWorkerMode','off');
    const direct=await w.__cooptEvaluateCommittedRequirements(rows);
    const [waves]=await w.__cooptEvaluateCommittedRequirements([{...rows[2],operand:'OPD_RMS_WAVES'}]);
    localStorage.setItem('coopt.opticalWorkerMode','auto');
    const parallel=await w.__cooptEvaluateCommittedRequirements(rows);
    return {score,initial,fields:w.opdFields,progress:w.opdProgress,direct,parallel, waves:waves.current};
  });
  expect(result.progress).toContain('0/4');
  expect(result.progress.at(-1)).toBe('');
  // Use distinct fields. Repeated fields can reuse an exact background
  // reading even when their requested units are different.
  const fields = [[2,128],[0,128],[1,128]];
  expect(result.initial).toEqual(fields);
  expect(result.fields).toEqual([...fields,...fields]);
  const values=result.parallel.map((row:any)=>row.current);
  expect(values.every(Number.isFinite)).toBe(true);
  expect(values[0]).toBeGreaterThan(0);
  expect(values[0]).not.toEqual(values[1]);
  expect(values[2]).toBeCloseTo(result.waves*.5875618,10);
  expect(values[3]).toBeCloseTo(values[0]-values[1],10);
  expect(result.direct.map((row:any)=>row.current)).toEqual(values);
  expect(result.score).toBeCloseTo(result.parallel.reduce((sum:number,r:any)=>sum+r._contribution,0),10);
});

test('OPD · switching projects terminates a busy read and cannot publish its score',async({page})=>{
  await page.addInitScript(()=>{
    const w=window as any;
    w.busyOpd=0;
    w.abortedOpd=0;
    // Hold the worker message until the design is replaced. This avoids
    // relying on a specific machine's speed or on very large pupil grids.
    const held=new WeakSet<Worker>();
    const send=Worker.prototype.postMessage, stop=Worker.prototype.terminate;
    Worker.prototype.postMessage=function(value:any,opts?:any) {
      if(typeof value==='string' && value.includes('"opticalSystemRows"')) {
        held.add(this);
        w.busyOpd++;
        return;
      }
      return send.call(this,value,opts);
    };
    Worker.prototype.terminate=function(){
      if(held.has(this)) w.abortedOpd++;
      stop.call(this);
    };
  });
  let next:any;
  await prepare(page,doc=>{
    cfg(doc).systemData.opdReferenceMode=real;
    const base={enabled:true,id:1,configId:cfg(doc).id,op:'=',target:0,tol:0,weight:1,
      fieldScope:'DEFAULT',wavelengthScope:'DEFAULT'};
    next=structuredClone(doc);
    next.systemRequirements=[{...base,operand:'HFOV'}];
    doc.systemRequirements=[{...base,operand:'OPD_RMS_WAVES',param1:'2',param2:'3',param3:'128'}];
  });
  await page.waitForFunction(()=>(window as any).busyOpd===1);
  const output=page.locator('output.requirements-total');
  await expect(output).toHaveAttribute('aria-busy','true');
  await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'new-triplet.json'}),next);
  await expect(output).toHaveAttribute('aria-busy','false');
  await expect(output).toHaveAttribute('title',/\d/);
  const after=await page.evaluate(()=>[(window as any).busyOpd,(window as any).abortedOpd,
    (window as any).loadSystemConfigurations().systemRequirements[0].operand]);
  expect(after).toEqual([1,1,'HFOV']);
});

for(const method of ['kkt-sqp','al-gn','slsqp']){
  test('OPD · '+method+' tracks the real exit pupil and leaves a fixed image alone',async({page})=>{
    await open(page,'optimize');
    const before=(await read(page))[0].value;
    const result=await page.evaluate(async method=>{
      const g=window as any,accepted:any[]=[];
      const req=g.systemRequirementsEditor.getData();
      const opt=await g.OptimizationMVP.run({
        method,maxIterations:5,systemRequirementsRows:req,kktRequirementsAsConstraints:true,
        onProgress:(e:any)=>{
          const c=e.acceptedSystemConfig?.configurations[0];
          if(c)accepted.push({gap:c.opticalSubsystems[0].rows[7].thickness,mode:c.systemData.opdReferenceMode});
        },
      });
      const after=await g.__cooptEvaluateCommittedRequirements(req);
      return {accepted,ok:opt.ok,reason:opt.reason,before:opt.before,best:opt.best,after:after[0].current};
    },method);
    expect(result.ok,result.reason).toBe(true);
    expect(result.before).toBeCloseTo(before,8);
    expect(result.best).toBeLessThan(before);
    expect(result.after).toBeCloseTo(result.best,8);
    expect(result.accepted.length).toBeGreaterThan(0);
    for(const step of result.accepted)expect(step).toEqual({gap:38.77,mode:real});
    expect((await read(page))[0].value).toBeCloseTo(result.best,8);
  });
}
