import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { expandedTriplet } from './expanded-triplet';
import { exportProject, expectConstraintGroups } from './lens-sheet-helpers';

import { displayRms, requirementRole } from '../optimization/sqp-spot-objective';
import { priorityWeight } from '../optimization/requirement-score';

test.use({locale:'ja-JP'});
test('zero RMS targets default to minimization and preserve explicit hard limits', () => {
  for (const operand of ['TA_RMS_UM','SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT']) {
    const r = { operand, op:'<=', target:0, tol:0 };
    expect(requirementRole(r)).toBe('objective');
    expect(displayRms(r)).toBe(true);
    expect(requirementRole({...r, sqpRole:'constraint'})).toBe('constraint');
    expect(displayRms({...r, sqpRole:'constraint'})).toBe(false);
    expect(requirementRole({...r, target:2})).toBe('constraint');
    expect(requirementRole({...r, tol:1})).toBe('constraint');
    expect(requirementRole({...r, op:'>='})).toBe('constraint');
  }
  expect(requirementRole({operand:'EFL',op:'<=',target:0})).toBe('constraint');
});
test('a failed trace, a minimum and a pending or disabled limit keep their weights', () => {
  const row = {operand:'EFL', op:'=', weight:2, status:'NG', _violation:1000, _contribution:2000};
  expect(priorityWeight(row)).toBe(1);
  expect(priorityWeight({...row,status:'OK', _violation:0, _contribution:0})).toBe(.1);
  for (const patch of [{enabled:false}, {rowType:'memo'}, {weight:0}, {weight:-1}, {weight:NaN},
      {status:'Pending'}, {status:'FAIL'}, {_violation:null}, {_contribution:null},
      {operand:'SPOT_SIZE_ANNULAR',target:0,tol:0}]) {
    expect(priorityWeight({...row,...patch})).toBeUndefined();
  }
});

const model = expandedTriplet();
const load = (page:Page, file:any) => page.evaluate(data =>
  (window as any).__loadAllDataObjectIntoApp(data, {filename:'triplet.json'}),file);
async function start(page:Page) {
  page.on('dialog',d=>d.accept());
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  await load(page,model);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor.getData().length===27);
}
const cell = (page:Page, id:number) => page.getByRole('gridcell',{name:id+' 制約',exact:true});
test('main total ignores imported numbers, follows accepted rows without mounting the grid and clears on replace',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const data=expandedTriplet();
  data.systemRequirements=[{...data.systemRequirements[0],target:80,_contribution:98765,score:98765}];
  await load(page,data);
  const output=page.locator('.win-statusbar output.requirements-total');
  const value=output.locator('strong');
  await expect(output).toBeVisible();
  await expect(page.locator('output.requirements-total')).toHaveCount(1);
  await expect(page.locator('#requirements-container')).toHaveCount(0);
  await expect.poll(async()=>Number(await output.getAttribute('title'))).toBeGreaterThan(0);
  const before=Number(await output.getAttribute('title'));
  expect(before).toBeLessThan(100);
  expect(await page.evaluate(()=>!!(window as any).systemRequirementsEditor)).toBe(false);
  await page.evaluate(()=>{
    const send=(detail:any)=>window.dispatchEvent(new CustomEvent('coopt:optimizer-lens-preview',{detail}));
    send({phase:'start',runId:'test-score'});
    send({phase:'accepted',runId:'test-score',configurations:[],requirements:[
      {id:'1',operand:'EFL',ok:true,amount:2.25,contribution:2.25,current:77.75},
    ]});
  });
  await expect(value).toHaveText('2.250000');
  await expect(output).toHaveAttribute('data-preview','true');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('coopt:optimizer-lens-preview',{
    detail:{phase:'end',runId:'test-score'},
  })));
  await expect(output).toHaveAttribute('data-preview','false');
  await expect.poll(async()=>Number(await output.getAttribute('title'))).toBeCloseTo(before,8);
  await load(page,{...data,systemRequirements:[]});
  await expect(value).toHaveText('—');
  await expect(output).not.toHaveAttribute('title',/.+/);
});

test('grouped constraint options keep their IDs for both a cell and a selection',async({page})=>{
  await start(page);
  await expect(page.locator('#requirements-container .requirements-total')).toHaveCount(0);
  await expect(page.locator('.win-statusbar .requirements-total')).toBeVisible();
  const bulk=page.locator('#requirements-container .requirements-bulk-operand');
  const first=cell(page,1);
  await first.dblclick();
  const list=first.locator('select');
  await expectConstraintGroups(list);
  await expectConstraintGroups(bulk);
  const options=await list.locator('optgroup option').evaluateAll(nodes=>nodes.map(o=>(o as HTMLOptionElement).value));
  expect(new Set(options).size).toBe(options.length);
  expect(options).toEqual(await bulk.locator('optgroup option').evaluateAll(nodes=>nodes.map(o=>(o as HTMLOptionElement).value)));
  expect(options).toEqual(expect.arrayContaining(['HFOV','ENPD','ENPD_REAL','ZONE_ADD','MTFS','SPOT_SIZE_RECT','PHASE_RMS','SA_AT','REQMATH']));
  const pupils=list.locator('optgroup[label="開口・瞳"]');
  await expect(pupils.locator('option[value=ENPD]')).toHaveText('入射瞳径（近軸）');
  await expect(pupils.locator('option[value=ENPD_REAL]')).toHaveText('入射瞳径（実光線）');
  const routes=list.locator('optgroup[label="経路・検出面"]');
  await expect(routes.locator('option')).toHaveCount(11);
  await expect(routes.locator('option[value=ROUTE_OPL]')).toHaveText('光路長');
  await expect(routes.locator('option[value=ROUTE_MTF]')).toHaveText('MTF');
  await expect(routes.locator('option[value=ROUTE_OPD]')).toHaveText('経路間の光路差');
  await expect(list.locator('option').filter({hasText:/経路の|縁厚/})).toHaveCount(0);
  await expect(list.locator('option').filter({hasText:'コバ厚'})).toHaveCount(4);
  await list.selectOption('ALL_EDGE_ELEMENT');
  await expect(first).toHaveText('全レンズのコバ厚');
  await first.click();
  await cell(page,2).click({modifiers:['Shift']});
  await expect(bulk).toBeEnabled();
  await bulk.selectOption('EDGE_AIR');
  for(const i of [1,2]) await expect(cell(page,i)).toHaveText('空気間隔のコバ厚');
  const stored=await page.evaluate(()=>(window as any).systemRequirementsEditor.getData().slice(0,2).map((r:any)=>r.operand));
  expect(stored).toEqual(['EDGE_AIR','EDGE_AIR']);
});

async function combine(page:Page) {
  await cell(page,3).click();
  await cell(page,25).click({modifiers:['Shift']});
  const merge = page.getByRole('button',{name:'1件に統合'});
  await expect(merge).toBeDisabled();
  await cell(page,26).click({modifiers:['Shift']});
  await merge.click();
  await expect(page.locator('#table-system-requirements tbody tr')).toHaveCount(4);
  await expect(page.locator('.requirement-matrix td')).toHaveCount(24,{timeout:20000});
}
async function evaluate(page:Page) {
  return page.evaluate(async()=>{
    const w=window as any, ed=w.systemRequirementsEditor;
    await ed.evaluateAndUpdateNow({reason:'update-button'});
    return {rows:ed.getData(), result:ed.getConditionResult(3), heights:w.tableObject.getData().map((r:any)=>r.yHeightAngle)};
  });
}

test('lateral color uses the glass spectrum and distinguishes an unpowered start from corrected color', async ({page}) => {
  const design = expandedTriplet();
  design.systemRequirements = ['TOT_TCA','TOT_LCA','LCA_RMS_UM'].map((operand,i) => ({
    id:i+1, operand, configId:'1', enabled:true, op:'=', target:0, tol:0, weight:1,
    fieldScope:'DEFAULT', wavelengthScope:'DEFAULT',
  }));
  page.on('dialog', d => d.accept());
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp === 'function');
  await load(page,design);
  const nav = page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()[0]?.operand==='TOT_TCA');
  const current = page.getByRole('gridcell',{name:/^\d+ 現在値$/});
  await evaluate(page);
  const score = page.getByRole('gridcell',{name:'1 評価値',exact:true});
  await expect(current.first()).toHaveText('FAIL');
  await expect(score).toHaveText('');

  // The start file overrides the six powered radii with zero. Restore the
  // stored prescription in memory, keeping all three real catalog glasses.
  const config = design.configurations.configurations[0];
  for (const row of config.opticalSubsystems[0].rows) {
    const radius = row.configurationLensValues?.[':radius'];
    if (radius) row.radius = radius.override = radius.common;
  }
  await load(page,design);
  const {rows} = await evaluate(page);
  const comparison = await page.evaluate(() => {
    const w = window as any;
    const [op] = w.systemRequirementsEditor.getData();
    return ['TCA','LCA'].map(key => w.meritFunctionEditor.calculateSeidelTotal(op,w.tableOpticalSystem.getData(),key));
  });
  for (const [i,expected] of comparison.entries()) {
    expect(Math.abs(expected)).toBeGreaterThan(1e-7);
    expect(rows[i].current).toBeCloseTo(expected,9);
    await expect(current.nth(i)).toHaveText(expected.toFixed(6));
  }
  const error = Math.abs(rows[0].current);
  await expect(score).toHaveText(error.toFixed(6));
  expect(rows[2].current).toBeGreaterThan(0.01);
  expect(rows[2].status).toBe('NG');

  design.systemRequirements[0].weight = 1e-6;
  await load(page,design);
  await evaluate(page);
  await expect(score).toHaveText((error * 1e-6).toExponential(3));

  const primary = design.source.filter((line:any) => line.primary);
  expect(primary).toHaveLength(1);
  design.source = config.sourceSets[0].rows = primary;
  await load(page,design);
  const mono = await evaluate(page);
  expect(mono.rows.map((r:any) => r.current)).toEqual([0,0,0]);
  await expect(current.first()).toHaveText('0.000000');
  await expect(score).toHaveText('0.000000');
});

test('transverse RMS preserves the order of 8 fields and 3 wavelengths in workers',async({page}) => {
  await start(page);
  const powered = structuredClone(model);
  const rows = powered.configurations.configurations[0].opticalSubsystems[0].rows;
  [26,-89,-28,33,'INF',74,-20].forEach((r,i) => rows[i+1].radius=r);
  await load(page,powered);
  const result = await page.evaluate(async()=>{
    const loadModule = (path:string) => import(new URL(path, document.baseURI).href);
    const {OptimizerSpotPool} = await loadModule('tests/analysis-kernel-fixture.ts');
    const pool = new OptimizerSpotPool(new Map());
    const e = (window as any).meritFunctionEditor;
    const operands = Array.from({length:24},(_,i)=>({
      operand:'TA_RMS_UM',configId:'1',param1:String(i%3+1),param2:String(Math.floor(i/3)+1)
    }));
    const run = (workers?:any) => e.calculateTransverseAberrationRmsBatchViaNativeAsync(operands,workers,async()=>{});
    try {
      const parallel = await run(pool);
      const serial = await run();
      return {parallel,serial,fallback:pool.closed};
    } finally {pool.dispose()}
  });
  expect(result.fallback).toBe(false);
  expect(result.serial).toHaveLength(24);
  expect(result.serial.every((v:number)=>Number.isFinite(v)&&v>0)).toBe(true);
  result.parallel.forEach((v:number,i:number)=>expect(v).toBeCloseTo(result.serial[i],6));
});

test('combine 24 requirements, change scope and check each condition after saving',async({page},info)=>{
  await start(page);
  const original=await evaluate(page);
  await combine(page);
  const grouped=await exportProject(page);
  expect(grouped.systemRequirements).toHaveLength(4);
  expect(grouped.systemRequirements[2]).toMatchObject({fieldScope:'ALL',wavelengthScope:'ALL',sqpRole:'objective'});
  writeFileSync(info.outputPath('start.json'),JSON.stringify(grouped,null,2));
  await load(page,grouped);
  const after=await evaluate(page);
  expect(after.heights).toEqual(original.heights);
  expect(after.result.cells.map((c:any)=>[c.field,c.wave,c.current])).toEqual(
    original.rows.slice(2,26).map((r:any)=>[r.fieldScope,r.wavelengthScope,r.current]));
  expect(after.rows[2].current).toBeCloseTo(Math.sqrt(original.rows.slice(2,26)
    .reduce((s:number,r:any)=>s+r.current**2,0)/24),9);
  await cell(page,3).click();
  if(!await page.locator('.requirement-matrix').isVisible()) await page.getByRole('button',{name:/内訳/}).click();
  await expect(page.locator('.requirement-matrix tbody tr')).toHaveCount(8);
  await expect(page.locator('.requirement-matrix thead th')).toHaveCount(4);
  await page.locator('.win-mdi-window--requirements').screenshot({path:info.outputPath('matrix.png')});
  const change = async (patch:any) => page.evaluate(p=>{
    const ed=(window as any).systemRequirementsEditor;
    ed.setData(ed.getData().map((r:any,i:number)=>i===2 ? {...r,...p} : r));
  },patch);
  await change({fieldScope:'2',wavelengthScope:'1'});
  await cell(page,3).click();
  await page.getByRole('button',{name:'全視野 × 全波長'}).click();
  await expect(page.locator('.requirement-matrix td')).toHaveCount(24);
  await change({operand:'TA_RMS_UM',param3:'',param4:'',fieldScope:'ALL',wavelengthScope:'2'});
  expect((await evaluate(page)).result.cells).toHaveLength(8);
  await change({wavelengthScope:'ALL',fieldScope:'1'});
  expect((await evaluate(page)).result.cells).toHaveLength(3);
  await change({fieldScope:'ALL',sqpRole:'constraint',op:'<=',target:100});
  await page.evaluate(()=>{
    const e=(window as any).meritFunctionEditor;
    const original=e.calculateOperandValueAsync.bind(e);
    e.calculateOperandValueAsync=(p:any)=>p.operand!=='TA_RMS_UM' ? original(p) :
      p.param1==='1' && p.param2==='1' ? null : 10;
  });
  const failed=await evaluate(page);
  expect(failed.result.cells).toHaveLength(24);
  expect(failed.rows[2]).toMatchObject({status:'NG',current:'FAIL'});
  expect(failed.result.worst).toMatchObject({field:'1',wave:'1',violation:null});
});

for (const method of ['kkt-sqp','kkt']) test(method+' ranks summed and pooled spot rows in their own units and preserves every ray measurement',async({browser},info)=>{
  test.setTimeout(320_000);
  const runs:any[]=[];
  for (const grouped of [false,true]) {
    const page=await browser.newPage({locale:'ja-JP',baseURL:info.project.use.baseURL});
    try {
      await start(page);
      if(grouped) await combine(page);
      const before=await evaluate(page);
      const top=page.getByRole('menubar');
      await top.getByRole('button',{name:'最適化',exact:true}).click();
      const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
      await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
      await expect(frame.locator('input[type=number]').first()).toHaveValue('10');
      if(method==='kkt') await frame.locator('.optimize-progress-field select').first().selectOption('kkt');
      await frame.locator('button[data-coopt-action=calculate]').press('Enter');
      await expect(frame.locator('.optimize-progress-status')).toHaveText('完了',{timeout:125000});
      const score=Number((await frame.locator('body').innerText()).match(/評価値\s*([0-9.]+)/)?.[1]);
      const saved=await exportProject(page);
      const tag=grouped?'grouped':'separate';
      writeFileSync(info.outputPath(tag+'.json'),JSON.stringify(saved,null,2));
      expect(saved.systemRequirements).toHaveLength(grouped?4:27);
      if (grouped) {
        await expect.poll(()=>page.evaluate(()=> (window as any).systemRequirementsEditor.getConditionResult(3)?.cells.length),
          {timeout:15000}).toBe(24);
        await expect.poll(()=>page.evaluate(()=> Number((window as any).systemRequirementsEditor.getData()[2].current)),
          {timeout:15000}).toBeCloseTo(score,2);
      }
      await load(page,saved);
      const after=await evaluate(page);
      expect(after.heights).toEqual(before.heights);
      expect(after.heights).toHaveLength(8);
      const values=grouped?after.result.cells.map((c:any)=>c.current):after.rows.slice(2,26).map((r:any)=>r.current);
      expect(values).toHaveLength(24);
      const rms=Math.sqrt(values.reduce((s:number,v:number)=>s+v*v,0)/values.length);
      const bounds=after.rows.filter((r:any)=>r.sqpRole==='constraint');
      const prescription=saved.configurations.configurations[0].opticalSubsystems[0].rows
        .map((r:any)=>[r.radius,r.thickness,r.semidia]);
      const sumRadii=values.reduce((a:number,b:number)=>a+b,0);
      const run={tag,method,score,rms,sumRadii,values,heights:after.heights,prescription,bounds:bounds.map((r:any)=>r.current)};
      writeFileSync(info.outputPath(tag+'-results.json'),JSON.stringify(run,null,2));
      console.log(method,tag,score,rms,Math.max(...values),run.bounds);
      const sum=after.rows.reduce((total:number,r:any)=>total+Number(r._contribution),0);
      expect(score).toBeCloseTo(sum,5);
      // Each separate row contributes its radius. A single pooled row
      // contributes RMS. Compare the same optical metric in both runs.
      expect(score).toBeCloseTo(grouped?rms:values.reduce((a:number,b:number)=>a+b,0),5);
      expect(rms).toBeLessThan(40);
      expect(bounds).toHaveLength(3);
      for(const r of bounds) expect(r.status).toBe('OK');
      if(grouped) {
        expect(after.rows[2].current).toBeCloseTo(rms,9);
        await cell(page,3).click();
        if (!await page.locator('.requirement-matrix').isVisible()) await page.getByRole('button',{name:/内訳/}).click();
        await page.locator('.win-mdi-window--requirements').screenshot({path:info.outputPath('optimized.png')});
      }
      // Cross-evaluate the identical final lens under the other representation.
      // The 24 spot measurements, order, and three limits must stay unchanged.
      const alternate=grouped?model.systemRequirements:
        JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8')).systemRequirements;
      await load(page,{...saved,systemRequirements:alternate});
      const check=await evaluate(page);
      const other=grouped?check.rows.slice(2,26):check.result.cells;
      expect(other.map((r:any)=>r.current)).toEqual(values);
      expect(check.rows.filter((r:any)=>r.sqpRole==='constraint').map((r:any)=>r.current)).toEqual(run.bounds);
      expect(check.rows.reduce((a:number,r:any)=>a+Number(r._contribution),0)).toBeCloseTo(grouped?sumRadii:rms,7);
      runs.push(run);
    } finally { await page.close(); }
  }
  // In this triplet each search does at least as well on its own criterion.
  // A sum of radii and their RMS need not prefer the same prescription.
  expect(runs[0].sumRadii).toBeLessThanOrEqual(runs[1].sumRadii+1e-6);
  expect(runs[1].rms).toBeLessThanOrEqual(runs[0].rms+1e-6);
});

test('all conditions follow the loaded field and wavelength tables, with individual limits',async({page})=>{
  await start(page);
  await combine(page);
  const data=await exportProject(page);
  const cfg=data.configurations.configurations[0];
  const fields=data.object.slice(0,5);
  fields[2].enabled=false;
  cfg.object=data.object=cfg.fieldSets[0].rows=fields;
  const source=data.source.slice(0,2);
  cfg.source=data.configurations.source=data.source=cfg.sourceSets[0].rows=source;
  await load(page,data);
  const updated=await evaluate(page);
  const pairs=updated.result.cells.map((c:any)=>[c.field,c.wave]);
  expect(pairs).toEqual(['1','2','3','4'].flatMap(f=>[[f,'1'],[f,'2']]));
  const modeCounts=await page.evaluate(()=>{
    const ed=(window as any).systemRequirementsEditor;
    return ['ALL','EACH'].map(wavelengthScope=>{
      const row={...ed.getData()[2],operand:'MTFT',wavelengthScope};
      return ed._buildScopedOperandObjects(row,row).map((r:any)=>r.param1);
    });
  });
  expect(modeCounts).toEqual([Array(4).fill('ALL_WEIGHTED'),Array(4).fill(['1','2']).flat()]);
  const results=await page.evaluate(async()=>{
    const w=window as any, ed=w.systemRequirementsEditor;
    const orig=ed.getData()[2];
    // Force this mock through the single-condition evaluator. The batch
    // kernel would otherwise use measurements from the actual model.
    w.meritFunctionEditor.parallelSurfaceConditions=undefined;
    w.meritFunctionEditor.calculateOperandValueAsync=async (p:any)=>10*Number(p.param2)+Number(p.param1);
    const rows=[['<=',41],['>=',12],['<=',42],['>=',11]].map(([op,target],i)=>({
      ...orig, id:i+1, op, target, sqpRole:'constraint'
    }));
    ed.setData(rows);
    await ed.evaluateAndUpdateNow({reason:'update-button'});
    return ed.getData().map((r:any)=>[r.current,r.status,r._contribution]);
  });
  expect(results).toEqual([[42,'NG',1],[11,'NG',1],[42,'OK',0],[11,'OK',0]]);
});

test('prioritize unmet rows using the measured conditions once and undo the group', async ({page}) => {
  await start(page);
  await combine(page);
  const setup = await page.evaluate(async () => {
    const w=window as any, ed=w.systemRequirementsEditor;
    const orig=ed.getData()[2];
    w.meritFunctionEditor.parallelSurfaceConditions=undefined;
    let count=0;
    w.meritFunctionEditor.calculateOperandValueAsync=async (p:any)=>{
      count++;
      return 10*Number(p.param2)+Number(p.param1);
    };
    w.weightTestCalls=()=>count;
    const rows=[['<=',0.002,0.001],['>=',12,3],['<=',90,1],['>=',11,2],['<=',20,0],['<=',20,5]]
      .map(([op,target,weight],i)=>({...orig,id:i+1,op,target,weight,sqpRole:'constraint',enabled:i!==5}));
    ed.setData(rows);
    ed.saveToStorage();
    await ed.evaluateAndUpdateNow({reason:'update-button'});
    count=0;
    return ed.getData().map((r:any)=>[r.status,r.weight]);
  });
  expect(setup).toEqual([['NG',.001],['NG',3],['OK',1],['OK',2],['OFF',0],['OFF',5]]);
  const read=()=>page.evaluate(()=> (window as any).systemRequirementsEditor.getData().map((r:any)=>r.weight));
  await page.locator('summary[aria-label="その他の制約操作"]').click();
  await page.getByRole('button',{name:'不適合の重みを1、適合を0.1にする'}).click();
  const after=[1,1,.1,.1,0,5];
  await expect.poll(read).toEqual(after);
  expect(await page.evaluate(()=>(window as any).weightTestCalls())).toBe(4*24);
  const sum=Array.from({length:8},(_,i)=>30*(i+1)+6-.002*3).reduce((a,b)=>a+b,1);
  await expect.poll(async()=>Number(await page.locator('.requirements-total').getAttribute('title'))).toBeCloseTo(sum,7);
  expect((await exportProject(page)).systemRequirements.map((r:any)=>r.weight)).toEqual(after);
  const history=page.locator('.app-shell__history');
  await history.getByRole('button',{name:'元に戻す'}).click();
  await expect.poll(read).toEqual(setup.map((row:number[])=>row[1]));
  await history.getByRole('button',{name:'やり直す'}).click();
  await expect.poll(read).toEqual(after);
});

test('the final score cannot wait forever for a suspended WebView paint', async ({page}) => {
  await start(page);
  const result = await page.evaluate(async () => {
    const editor = (window as any).systemRequirementsEditor;
    const raf = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    let calls = 0, cancelled = 0;
    try {
      window.requestAnimationFrame = () => { calls++; return 9999; };
      window.cancelAnimationFrame = id => { if (id === 9999) cancelled++; };
      const done = await Promise.race([
        editor._yieldToUI().then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 1500)),
      ]);
      return {done, calls, cancelled, hidden: document.hidden};
    } finally {
      window.requestAnimationFrame = raf;
      window.cancelAnimationFrame = cancel;
    }
  });
  expect(result.done).toBe(true);
  if (!result.hidden) expect(result.cancelled).toBe(1);
});
