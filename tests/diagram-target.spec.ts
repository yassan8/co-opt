import { test,expect } from '@playwright/test';
import { exportProject } from './lens-sheet-helpers';
test.use({locale:'ja-JP'});

import {prepare} from './triplet-fixture';

// Old designs can still contain signed real-ray targets added by the former picker.
test('saved real-ray constraints remain editable without the diagram picker',async({page})=>{
  await prepare(page,model=>{
    const common={enabled:true,op:'=',weight:1,sqpRole:'objective',configId:'1',
      param1:'',tol:0,current:null,status:'Pending'};
    model.systemRequirements=[
      {...common,id:1,operand:'COMA_AT',target:-62,param2:'3',param3:'0.5',fieldScope:'3',wavelengthScope:'2'},
      {...common,id:2,operand:'AST_AT',target:100,param2:'',param3:'0.8',fieldScope:'DEFAULT',wavelengthScope:'PRIMARY'},
    ];
  });
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await expect(page.getByRole('button',{name:'制約条件を追加',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'収差図で指定',exact:true})).toHaveCount(0);
  await expect(page.locator('#requirements-container')).toContainText('制約');
  const requirements=()=>page.evaluate(()=>window.systemRequirementsEditor.getData());
  await expect.poll(async()=>Number((await requirements())[0]?.current)).toBeCloseTo(-36.6511,3);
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

test.describe('phone constraints',()=>{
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

  test('the compact editor adds constraints directly and keeps saved curve operands available',async({page})=>{
    await prepare(page);
    await page.locator('.phone-nav button').nth(2).tap();
    await expect(page.getByRole('button',{name:'制約条件を追加',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'収差図で指定',exact:true})).toHaveCount(0);
    await page.evaluate(()=>{window.__cooptRequirementKernels={};});
    const measures=['SA_AT','TA_M_AT','COMA_AT','FIELD_M_AT','FIELD_S_AT','AST_AT','DIST_AT'];
    const values=await page.evaluate(async keys=>{
      const values=[];
      for(const operand of keys)values.push(await window.meritFunctionEditor.calculateOperandValueAsync(
        {operand,param1:'2',param2:'3',param3:'0.5',configId:'1'}));
      return values;
    },measures);
    expect(values.every(v=>typeof v==='number'&&Number.isFinite(v))).toBe(true);
    const execution=await page.evaluate(()=>window.__cooptRequirementKernels);
    for(const key of measures)expect(execution[key]).toBeGreaterThan(0);
  });
});
