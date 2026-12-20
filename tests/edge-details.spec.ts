import {readFileSync} from 'node:fs';
import {expect,test} from '@playwright/test';
import {expandedTriplet} from './expanded-triplet';

test.use({locale:'ja-JP'});

test('automatic edge checks never skip an undefined rear sag or substitute a plane',async({page})=>{
  const model=expandedTriplet();
  const rows=model.configurations.configurations[0].opticalSubsystems[0].rows;
  Object.assign(rows[3],{radius:25,thickness:6,semidia:8});
  Object.assign(rows[4],{radius:7,semidia:6});
  const req={...model.systemRequirements[0],operand:'ALL_EDGE_ELEMENT',param1:'MIN',
    param2:'',param3:'',target:0.5,op:'>=',sqpRole:'constraint',wavelengthScope:'ALL',fieldScope:'ALL'};
  model.systemRequirements=[req,{...req,id:2,param1:'MAX',op:'<=',target:20},
    {...req,id:3,param2:'4',target:-100}];
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && !!window.__loadAllDataObjectIntoApp);
  const result=await page.evaluate(async d=>{
    const w=window as any;
    await w.__loadAllDataObjectIntoApp(d,{filename:'edge-domain.json'});
    const m=w.meritFunctionEditor,operands=d.systemRequirements;
    const fields=await w.__cooptEvaluateCommittedRequirements(operands);
    const edges=m.elementEdges(operands[0]);
    const explicit=m.elementEdges(operands[2]);
    return {status:fields.map(q=>q.status),current:fields.map(q=>q.current),where:edges.filter(e=>!Number.isFinite(e.current)).map(e=>e.from),
      actual:fields[2].current,minimum:Math.min(...explicit.map(e=>e.current))};
  },model);
  expect(result.where).toEqual([3]);
  expect(result.status).toEqual(['NG','NG','OK']);
  expect(result.current.slice(0,2)).toEqual(['FAIL','FAIL']);
  expect(result.actual).toBeCloseTo(result.minimum,9);
});

test('only the breakdown lists individual lens edges and uses the same height, lens pairs and accepted prescription as the aggregate', async({page})=>{
  const model=expandedTriplet();
  const config=model.configurations.configurations[0];
  const rows=config.opticalSubsystems[0].rows;
  rows[3].radius=20;
  rows[3].thickness=2;
  rows[6].thickness=6;
  const operand={...model.systemRequirements[0],operand:'ALL_EDGE_ELEMENT',param1:'MIN',
    param2:'',param3:'',target:0.5,op:'>=',wavelengthScope:'ALL',fieldScope:'ALL'};
  model.systemRequirements=[operand,{...operand,id:2,param1:'MAX',param2:'4',op:'<=',target:5}];
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(d=>window.__loadAllDataObjectIntoApp(d,{filename:'edges.json'}),model);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count())await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  const panel=page.locator('#requirements-container');
  await page.evaluate(()=>(window as any).systemRequirementsEditor.evaluateAndUpdateNow({reason:'update-button'}));
  const select=(n:number)=>panel.getByRole('gridcell',{name:n+' 制約',exact:true}).click();
  await select(1);
  await panel.locator('.requirements-react-detailsButton').click();
  const table=panel.getByRole('table',{name:'全レンズのコバ厚'});
  await expect(panel.locator('.requirement-detail-sheet')).toBeVisible();
  await expect(table).toHaveCount(0);
  const breakdown=panel.getByRole('button',{name:'内訳',exact:true});
  await breakdown.click();
  await expect(table).toHaveCount(1);
  await expect(table.locator('tbody th')).toHaveText(['S1–S2','S3–S4','S6–S7']);
  const s3=table.locator('[data-edge="3"]');
  const expected=2-(20-Math.sqrt(20**2-8**2));
  await expect(s3).toHaveAttribute('data-extreme','MIN');
  await expect(s3.locator('td:not(:first-of-type)')).toHaveText(['8',expected.toFixed(6),'不適合']);
  await expect(panel.getByRole('gridcell',{name:'1 現在値',exact:true})).toHaveText(expected.toFixed(6));
  const preview=structuredClone(config);
  preview.opticalSubsystems[0].rows[3].semidia=5;
  await page.evaluate(config=>{
    const send=(detail:any)=>window.dispatchEvent(new CustomEvent('coopt:optimizer-lens-preview',{detail}));
    send({phase:'start',runId:'edge'});
    send({phase:'accepted',runId:'edge',configurations:[config]});
  },preview);
  await expect(s3.locator('td:not(:first-of-type)')).toHaveText(['5',(2-(20-Math.sqrt(375))).toFixed(6),'適合']);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('coopt:optimizer-lens-preview',{
    detail:{phase:'end',runId:'edge'}})));
  await expect(s3).toContainText('不適合');
  await select(2);
  await expect(s3.locator('td:not(:first-of-type)')).toHaveText(['4',(2-(20-Math.sqrt(384))).toFixed(6),'適合']);
  await expect(table.locator('[data-extreme="MAX"]')).toContainText('S6–S7');
  await expect(s3).toContainText('N-F2');
  await expect(table.locator('[data-edge="6"]')).toContainText('不適合');
  await expect(panel.locator('.requirement-detail-sheet')).toHaveCount(0);
  await panel.locator('.requirements-react-detailsButton').click();
  await expect(table).toHaveCount(0);
  await expect(panel.locator('.requirement-detail-sheet textarea')).toBeVisible();
});

test('KKT-SQP reprojects two thin elements when a larger fan clears their rims', async ({page}) => {
  // Use the public sample. Two thin positive elements initially clip the
  // transmitted fan at their own profile crossings. Open both by varying
  // only their centre thicknesses, retaining a lower bound on every edge.
  const model = expandedTriplet();
  const config = model.configurations.configurations[0];
  config.fieldSets[0].rows = config.object = model.object = model.object.slice(0,4);
  const rows = config.opticalSubsystems[0].rows;
  [26,-89,-28,33,'INF',74,-20].forEach((radius,i) => {
    const row = rows[i+1];
    row.radius = radius;
    row.lensCellControls = i===4 ? {} : {semidia:{mode:'A'}};
    if (i===0 || i===5) {
      row.thickness = 1;
      row.lensCellControls.thickness = {mode:'V'};
    }
  });
  const common = {enabled:true, configId:'1', op:'>=', target:0.5, tol:0, weight:1,
    param1:'MIN', param2:'', param3:'', param4:'', param5:'', wavelengthScope:'ALL', fieldScope:'ALL'};
  model.systemRequirements = [
    {...common, id:1, operand:'ALL_EDGE_ELEMENT', sqpRole:'constraint'},
    ...[1,6].map((i,j)=>({...common, id:j+2, param1:String(i), operand:'CTCT', op:'=', target:3, sqpRole:'objective'}))
  ];

  page.on('dialog', d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && !!(window as any).OptimizationMVP);
  const result = await page.evaluate(async model=>{
    const w = window as any;
    await w.__loadAllDataObjectIntoApp(model, {filename:'edge-switch.json'});
    const measure = ()=>w.meritFunctionEditor.elementEdges(model.systemRequirements[0],
      w.getActiveConfiguration().opticalSubsystems[0].rows);
    const before = measure();
    const accepted:number[] = [];
    const run = await w.OptimizationMVP.run({
      method:'kkt-sqp', maxIterations:6, profile:true, kktRequirementsAsConstraints:true,
      kktUseAutoDiff:true, systemRequirementsRows:model.systemRequirements,
      onProgress(e:any) {
        if (e.phase==='iter' && e.accepted) accepted.push(e.requirementSnapshots[0].current);
      }
    });
    const final = await w.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    return {ok:run.ok, accepted, before, after:measure(), values:final.map((r:any)=>r.current)};
  },model);
  expect(result.ok).toBe(true);
  expect(result.accepted.length).toBeGreaterThan(0);
  expect(result.accepted.every(v=>v>=0.5)).toBe(true);
  expect(result.after).toHaveLength(3);
  for (const i of [0,2]) {
    expect(result.before[i].current).toBeLessThan(0.5);
    expect(result.after[i].height).toBeGreaterThan(result.before[i].height);
    expect(result.after[i].current).toBeGreaterThanOrEqual(0.5);
  }
  expect(result.values[0]).toBeCloseTo(Math.min(...result.after.map((r:any)=>r.current)),10);
  for (const v of result.values.slice(1)) expect(v).toBeCloseTo(3,3);
});

for (const {varyFirst,field,scenario} of [
  {varyFirst:false,field:21.633,scenario:'with a bounded thickness'},
  {varyFirst:true,field:21.633,scenario:'at the rear sphere limit'},
  {varyFirst:true,field:18,scenario:'after a feasible correction'},
]) {
  test('Double Gauss automatic rims survive save and reopen '+scenario, async ({page}) => {
    // Deliberately start with intersecting S3–S4 profiles. As the fan opens
    // up, S1–S2 can become limiting. At 21.633 mm the previous solver
    // silently omitted S4–S5 when its front radius reached 15.347 mm
    // on a 14.312625 mm rear sphere. Keep the full field regression
    // alongside a feasible 18 mm case with the same thickness limits.
    const model = JSON.parse(readFileSync('tests/fixtures/double-gauss-f28.json', 'utf8'));
    const rows = model.configurations.configurations[0].opticalSubsystems[0].rows;
    if (field!==21.633) {
      const c=model.configurations.configurations[0];
      for (const data of [model.object,c.object,c.fieldSets[0].rows])
        data.forEach((f:any,i:number)=>{ f.yHeightAngle=i*field/(data.length-1); });
    }
    const variables = varyFirst ? [1,3] : [3];
    for (const i of [1,2,3,4,5,7,8,9,10,11]) {
      rows[i].lensCellControls = {semidia:{mode:'A'}};
      if (variables.includes(i)) rows[i].lensCellControls.thickness = {mode:'V'};
    }
    rows[3].thickness = 1;
    if (!varyFirst) rows[3].lensConstraints = {thickness:{min:1,max:1.25}};
    rows[6].lensCellControls = {};
    rows[11].lensCellControls.thickness = {mode:'S',kind:'focus'};
    const common = {enabled:true, configId:'1', op:'>=', target:0.5, tol:0, weight:1,
      param1:'MIN', param2:'', param3:'', param4:'', param5:'', wavelengthScope:'ALL', fieldScope:'ALL'};
    model.systemRequirements = [
      {...common, id:1, operand:'ALL_EDGE_ELEMENT', sqpRole:'constraint'},
      ...variables.map((i,j)=>({...common, id:j+2, param1:String(i), operand:'CTCT', op:'=',
        target:i===3 ? 7 : rows[i].thickness + 0.75, sqpRole:'objective'})),
    ];
    page.on('dialog', d=>d.accept());
    const open = async (data:any) => {
      await page.goto('./',{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && !!(window as any).OptimizationMVP);
      await page.evaluate(d=>window.__loadAllDataObjectIntoApp(d,{filename:'automatic-rims.json'}),data);
    };
    await open(model);
    const read = (requirements=model.systemRequirements) => page.evaluate(async requirements=>{
      const w=window as any;
      const rows=w.getActiveConfiguration().opticalSubsystems[0].rows;
      const measured=await w.__cooptEvaluateCommittedRequirements(requirements);
      return {
        surfaces:rows.map(r=>[r.thickness,r.semidia,r.lensCellControls?.semidia?.mode]),
        edges:w.meritFunctionEditor.elementEdges(requirements[0],rows),
        metrics:measured.map(r=>[r.current,r.status,r._contribution]),
      };
    },requirements);
    const before=await read();
    expect(before.edges[1]).toMatchObject({from:3,to:4});
    expect(before.edges[1].current).toBeLessThan(0.5);
    const trial=await page.evaluate(async requirements=>{
      const accepted:number[]=[];
      const r=await (window as any).OptimizationMVP.run({
        method:'kkt-sqp', maxIterations:6, kktRequirementsAsConstraints:true, kktUseAutoDiff:true,
        systemRequirementsRows:requirements, onProgress(e:any) {
          if(e.phase==='iter' && e.accepted) accepted.push(e.requirementSnapshots[0].current);
        },
      });
      return {accepted,feasible:r.feasible,reason:r.termination,unmet:r.unmetOperands};
    },model.systemRequirements);
    const final=await read();
    if (!varyFirst) expect(trial.feasible).toBe(false);
    if (field===18) expect(trial.feasible).toBe(true);
    if (trial.feasible) {
      expect(final.surfaces[4][1]).toBeLessThanOrEqual(Math.abs(rows[5].radius));
      expect(trial.accepted.length).toBeGreaterThan(0);
      expect(trial.accepted.every(v=>v>=0.5)).toBe(true);
      expect(final.surfaces.filter(r=>r[2]==='A')).toHaveLength(10);
      expect(final.edges).toHaveLength(6);
      expect(final.edges.every(e=>e.current>=0.5)).toBe(true);
      expect(final.metrics[0][0]).toBeCloseTo(Math.min(...final.edges.map(e=>e.current)),10);
      expect(final.metrics[0][1]).toBe('OK');
    } else {
      expect(trial.accepted).toHaveLength(0);
      expect(trial.reason).toBe('no-feasible-step');
      expect(trial.unmet).toEqual(['ALL_EDGE_ELEMENT']);
      expect(final).toEqual(before);
    }

    // Use the real save command. Replace only the OS file picker.
    await page.evaluate(()=>{
      const w=window as any;
      w.showSaveFilePicker=async()=>({name:'automatic-rims.json',createWritable:async()=>({
        write:async (text:string)=>{w.testSavedRims=text;},close:async()=>{},
      })});
    });
    await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
    await page.getByRole('menu').getByRole('button',{name:'名前をつけて保存…',exact:true}).click();
    await page.waitForFunction(()=>!!(window as any).testSavedRims);
    const saved=await page.evaluate(()=>JSON.parse((window as any).testSavedRims));
    expect(saved.systemRequirements[0]).toMatchObject({operand:'ALL_EDGE_ELEMENT',op:'>=',param1:'MIN'});
    await open(saved);
    expect(await read(saved.systemRequirements)).toEqual(final);
  });
}
