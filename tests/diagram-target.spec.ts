import { test,expect,type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { exportProject } from './lens-sheet-helpers';
test.use({locale:'ja-JP'});

function testTriplet(data:any){
  const config=data.configurations.configurations[0];
  data.object=[0,6,12].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
  config.object=data.object;config.fieldSets[0].rows=data.object;
  const prescription=[['INF','INF',15],[22.748,5.639,9],[-84.25,5.17,9],[-24.01,3.5,8],[31.07,2.17,8],['INF',2.6,4.15],[54.78,5.15,8],[-21.02,38.77,8],['INF',0,21.633]];
  config.opticalSubsystems[0].rows.forEach((r:any,i:number)=>{
    [r.radius,r.thickness,r.semidia]=prescription[i];
    delete r.configurationLensValues;delete r.lensCellControls;
  });
  data.systemRequirements=[];
  return data;
}

async function prepare(page:Page, configure?:(model:any)=>void){
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const project=testTriplet(JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8')));
  configure?.(project);
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'test-triplet.json'}),project);
}

test('real-ray diagram targets keep signed results, field, wavelength and coordinates across export',async({page})=>{
  await prepare(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  const open=page.getByRole('button',{name:'収差図で指定',exact:true});
  await open.click();
  const chart=page.locator('.diagram-target');
  const metric=chart.locator('select').first();
  const coordinate=chart.locator('input').first();
  const ok=chart.locator('button[type=submit]');
  await expect(chart.locator('svg')).toBeVisible();
  await metric.selectOption('SA_AT');
  await chart.locator('select').nth(1).selectOption('2');
  await coordinate.fill('0.8');
  await expect(chart.locator('output')).toContainText('-323.861');
  await metric.selectOption('COMA_AT');
  await expect(chart.locator('output')).toContainText('-36.651');
  await coordinate.fill('0.8');
  await expect(chart.locator('output')).toContainText('-98.5668');
  await coordinate.fill('1');
  await expect(ok).toBeDisabled();
  await expect(chart.getByRole('status').last()).toContainText('光線データがありません');
  await coordinate.fill('0.5');
  await chart.locator('input').nth(1).fill('-62');
  await ok.click();
  const requirements=()=>page.evaluate(()=>window.systemRequirementsEditor.getData());
  await expect.poll(async()=>Number((await requirements())[0]?.current)).toBeCloseTo(-36.6511,3);
  await open.click();
  await metric.selectOption('AST_AT');
  await coordinate.fill('0.8');
  await expect(chart.locator('output')).toContainText('345.102');
  await chart.locator('input').nth(1).fill('100');
  await ok.click();
  await expect.poll(async()=>Number((await requirements())[1]?.current)).toBeCloseTo(345.10163831,6);
  const saved=await exportProject(page);
  expect(saved.systemRequirements[0]).toMatchObject({operand:'COMA_AT',target:-62,param3:'0.5',fieldScope:'3',wavelengthScope:'2'});
  expect(saved.systemRequirements[1]).toMatchObject({operand:'AST_AT',target:100,param3:'0.8',wavelengthScope:'PRIMARY'});
  await page.reload();
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'reopen.json'}),saved);
  const values=await page.evaluate(async data=>Promise.all(data.systemRequirements.map((r:any)=>
    window.meritFunctionEditor.calculateOperandValueAsync({...r,param1:r.wavelengthScope}))),saved);
  expect(values[0]).toBeCloseTo(-36.6511,3);
  expect(values[1]).toBeCloseTo(345.10163831,6);
});

test.describe('phone diagram',()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:360,height:740}});
  test('KKT-SQP reports glass separately from numeric steps and saves the selected glass on a phone',async({page})=>{
    await page.addInitScript(()=>localStorage.setItem('coopt.glassMap.defaultManufacturers','["SCHOTT"]'));
    const glassRange={ndMin:1.619,ndMax:1.621,vdMin:36,vdMax:37};
    await prepare(page,model=>{
      const rows=model.configurations.configurations[0].opticalSubsystems[0].rows;
      rows[1].lensCellControls={radius:{mode:'V',min:22,max:24},thickness:{mode:'V',min:5,max:6}};
      rows[2].lensCellControls={thickness:{mode:'V',min:4.8,max:5.5}};
      rows[3].material='N-BK7';
      rows[3].lensCellControls={material:{mode:'V',glassRange}};
      const base={configId:'1',enabled:true,weight:1,tol:0,fieldScope:'DEFAULT',wavelengthScope:'PRIMARY'};
      model.systemRequirements=[
        {...base,id:1,operand:'SPOT_SIZE_ANNULAR',fieldScope:'ALL',wavelengthScope:'ALL',
          param3:'rms',param4:'21',op:'<=',target:0,sqpRole:'objective'},
        {...base,id:2,operand:'EFL',op:'>=',target:49.75,sqpRole:'constraint'},
        {...base,id:3,operand:'EFL',op:'<=',target:50.25,sqpRole:'constraint'},
        {...base,id:4,operand:'COMA_AT',fieldScope:'3',param2:'3',param3:'0.5',op:'=',target:-35,sqpRole:'objective'},
      ];
      model.configurations.optimizationRules.runSettings={
        method:'kkt-sqp',autoRender:false,maxIterations:4,grid:8,inequalityConstraints:true,
      };
    });
    const nav=page.locator('.phone-nav button');
    await nav.nth(3).tap();
    const frame=page.frameLocator('iframe[data-coopt-window=optimize]');
    const glass=frame.locator('.optimize-glass-decisions');
    await expect(glass).toHaveCount(0);
    await frame.locator('button[data-coopt-action=calculate]').tap();
    await expect(frame.locator('[data-optimize-state=done]')).toBeVisible({timeout:60000});
    await expect(glass.locator('dt')).toContainText('N-BK7 → ');
    await expect(glass.locator('dd')).toHaveText(/ガラス [1-9]\d* \/ \d+/);
    const numeric=frame.locator('.optimize-progress-metrics > div').nth(2).locator('dd');
    const steps=(await numeric.innerText()).match(/数値 (\d+) \/ (\d+)/);
    expect(Number(steps?.[1])+Number(steps?.[2])).toBe(4);
    const chosen=(await glass.locator('dt').innerText()).split(' → ')[1];
    await nav.nth(0).tap();
    await expect(page.locator('.phone-lens-sheet tbody tr').nth(3).locator('[data-field=material]')).toContainText(chosen);
    const saved=await exportProject(page);
    const changed=saved.configurations.configurations[0].opticalSubsystems[0].rows[3];
    expect(changed.material).toBe(chosen);
    expect(changed.lensCellControls.material).toMatchObject({mode:'V',glassRange});
  });

  test('tap sets a target and all seven curves use the shared Rust operation',async({page})=>{
    await prepare(page);
    await page.locator('.phone-nav button').nth(2).tap();
    await page.evaluate(()=>{window.__cooptRequirementKernels={};});
    await page.getByRole('button',{name:'収差図で指定',exact:true}).tap();
    const chart=page.locator('.diagram-target');
    const trace=chart.locator('svg');
    const measures=['SA_AT','TA_M_AT','COMA_AT','FIELD_M_AT','FIELD_S_AT','AST_AT','DIST_AT'];
    for(const key of measures) {
      await chart.locator('select').first().selectOption(key);
      await expect(trace).toBeVisible();
      await expect(chart.locator('button[type=submit]')).toBeEnabled();
      expect(await chart.evaluate(el=>el.clientWidth>=el.scrollWidth-1)).toBe(true);
    }
    await trace.tap({position:{x:210,y:63}});
    const [u,y]=await chart.locator('input').evaluateAll(inputs=>inputs.map(el=>Number(el.value)));
    expect(u).toBeGreaterThan(0.7);expect(u).toBeLessThan(0.85);
    expect(y).toBeGreaterThan(0);
    await chart.locator('button[type=submit]').tap();
    await expect(page.locator('.phone-target-line').last()).toContainText('歪曲収差');
    const row=await page.evaluate(()=>window.systemRequirementsEditor.getData()[0]);
    expect(row.operand).toBe('DIST_AT');expect(Number(row.param3)).toBe(u);expect(Number(row.target)).toBe(y);
    const execution=await page.evaluate(()=>window.__cooptRequirementKernels);
    for(const key of measures)expect(execution[key]).toBeGreaterThan(0);
  });
});
