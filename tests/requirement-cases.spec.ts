import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {measureRequirements,compareRequirements,measureMixedRequirements} from '../diagnostics/ci/requirement-cases.mjs';
import {compareMerit} from '../diagnostics/cross-tool/merit.mjs';

test('every available design requirement uses the reviewed Web values', async ({page}) => {
  test.setTimeout(150000);
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).meritFunctionEditor);
  const michelson = JSON.parse(readFileSync('Examples/Michelson_Interferometer.json','utf8'));
  const values = await page.evaluate(measureRequirements,michelson);
  expect(compareRequirements(values, false)).toMatchObject({operands:125,pairs:7750});
  expect(compareMerit(values)).toMatchObject({operands:61,comparisons:81});
  const model=JSON.parse(readFileSync('Examples/Double Gauss F2 Reference Start.json','utf8'));
  for (const method of ['kkt-sqp','al-gn']) {
    const report=await page.evaluate(measureMixedRequirements,{model,cases:values.cases,method});
    expect(report.operands).toBe(70);
    expect(report.score).toBeCloseTo(report.measured,6);
  }
  // The bound reads the first spot and a thickness. Moving back into the
  // admissible interval must not recompute the unrelated wavefront.
  const pair={names:['ZERN_COEFF','REQMATH'],hard:'REQMATH',op:'='};
  const probe=await page.evaluate(measureMixedRequirements,{model,cases:values.cases,pair});
  expect(probe.pairResult.skipped).toBeGreaterThan(0);
  expect(probe.formulaError).toBeLessThan(1e-8);
  expect(probe.score).toBeCloseTo(probe.measured,7);
});

test('HFOV follows the active fields and REQMATH uses the new product', async ({page}) => {
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const g=window as any;
    return g.getWASMSystem?.()?.isWASMReady && g.__loadAllDataObjectIntoApp && g.__cooptEvaluateCommittedRequirements;
  });
  const sample=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const result=await page.evaluate(async model=>{
    const g=window as any;
    const base={enabled:true,configId:'1',op:'>=',target:0,tol:0,weight:1,fieldScope:'DEFAULT',wavelengthScope:'DEFAULT'};
    const rows=[{...base,id:1,operand:'ENPD'}, {...base,id:2,operand:'HFOV'},
      {...base,id:3,operand:'REQMATH',param1:'1',param2:'*',param3:'2'}];
    const field=(id:number,yHeightAngle:number,enabled=true,xHeightAngle=0)=>({id,xHeightAngle,yHeightAngle,enabled,position:'Angle'});
    const cfg=model.configurations.configurations[0];
    model.systemRequirements=rows;
    const evaluate=async(angle:number)=>{
      const fields=[field(1,0),field(2,angle),field(3,-3),field(4,52,false)];
      model.object=cfg.object=fields;
      cfg.fieldSets?.forEach((s:any)=>s.rows=fields);
      await g.__loadAllDataObjectIntoApp(structuredClone(model),{filename:'half-field.json'});
      return (await g.__cooptEvaluateCommittedRequirements(rows)).map((r:any)=>r.current);
    };
    const a=await evaluate(-7.4), b=await evaluate(8);
    const editor=Object.create(g.meritFunctionEditor);
    const check=(object:any[])=>{
      editor.getConfigTablesByConfigId=()=>({source:model.source,object});
      return editor.calculateOperandValue({operand:'HFOV',configId:1});
    };
    const diagonal=check([field(1, Math.atan(.8)*180/Math.PI,true,-Math.atan(.6)*180/Math.PI)]);
    const invalid=[[],[field(1,88,false)],[field(1,93)],[{...field(1,8),position:'Rectangle'}]]
      .every(fields=>!Number.isFinite(check(fields)));
    // In free space the chief crosses the stop centre 50 mm before the image.
    editor.getOpticalSystemDataByConfigId=()=>['Object','Stop','Image'].map((kind,id)=>({
      id,'object type':kind,surfType:'Spherical',radius:'INF',thickness:['INF',50,0][id],
      material:'AIR',semidia:id===1?4:20,
    }));
    const height=check([{...field(1,10),position:'ImageHeight'}]);
    return {a,b,diagonal,invalid,height};
  },sample);
  for (const [i,row] of [result.a,result.b].entries()){
    expect(row[0]).toBeGreaterThan(0);
    expect(row[1]).toBeCloseTo([7.4,8][i],10);
    expect(row[2]).toBeCloseTo(row[0]*row[1],9);
  }
  expect(result.diagonal).toBeCloseTo(45,10);
  expect(result.invalid).toBe(true);
  expect(result.height).toBeCloseTo(Math.atan(10/50)*180/Math.PI,5);
});

for(const diameter of ['ENPD','ENPD_REAL']) test(`KKT-SQP re-evaluates ${diameter} × HFOV using each trial stop`,async({page})=>{
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const config=model.configurations.configurations[0];
  // All refracting surfaces are flat in this starting model. Only vary S5.
  const optical=config.opticalSubsystems[0].rows;
  optical[4].comment='L2 → STOP'; // Describes the gap. S5 is the only stop.
  for(const r of optical)delete r.lensCellControls;
  optical[5].lensCellControls={semidia:{mode:'V',min:3,max:6}};
  const start=optical[5].semidia;
  const fields=[0,4,-7.4].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
  config.object=model.object=config.fieldSets[0].rows=fields;
  const base={enabled:true,configId:'1',op:'>=',target:0,tol:0,weight:1,sqpRole:'constraint',
    fieldScope:'DEFAULT',wavelengthScope:'DEFAULT'};
  model.systemRequirements=[{...base,id:1,operand:diameter},{...base,id:2,operand:'HFOV'},
    {...base,id:3,operand:'REQMATH',param1:'1',param2:'*',param3:'2',sqpRole:'objective',op:'=',target:74}];
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).OptimizationMVP?.run && (window as any).getWASMSystem?.()?.isWASMReady);
  const out=await page.evaluate(async model=>{
    const g=window as any;
    await g.__loadAllDataObjectIntoApp(model,{filename:'field-optimization.json'});
    g.__cooptRequirementKernels={};
    const run=await g.OptimizationMVP.run({method:'kkt-sqp',maxIterations:5,systemRequirementsRows:model.systemRequirements});
    const stop=g.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows[5].semidia;
    const final=await g.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    return {ok:run.ok,before:run.before,best:run.best,score:run.strictValidation?.score,reason:run.reason,stop,
      counts:g.__cooptRequirementKernels,table:final.map((r:any)=>r.current)};
  },model);
  expect(out.ok).toBe(true);
  expect(out.before).toBeCloseTo(Math.abs(2*start*7.4-74),8);
  if(diameter==='ENPD_REAL') expect(out.counts.ENPD_REAL).toBeGreaterThan(2);
  expect(out.counts.HFOV).toBeGreaterThan(2);
  expect(out.counts.REQMATH).toBeGreaterThan(2);
  expect(out.table[2]).toBeCloseTo(2*out.stop*7.4,7);
  expect(out.score).toBeCloseTo(Math.abs(out.table[2]-74),7);
  expect(out.stop).toBeCloseTo(5,4);
});

// A planar, unpowered prescription gives an analytic reference and exercises
// both signs. The lower marginal ray must not become a zero or an absolute value.
test('REAY re-aims both real stop rims in a nested arithmetic target during KKT-SQP',async({page})=>{
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const config=model.configurations.configurations[0];
  const optical=config.opticalSubsystems[0].rows;
  for (const r of optical) delete r.lensCellControls;
  optical[5].lensCellControls={semidia:{mode:'V'}};
  const start=Number(optical[5].semidia);
  const fields=[0,4,-7].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
  config.object=model.object=config.fieldSets[0].rows=fields;
  const base={enabled:true,configId:'1',op:'<=',target:50,tol:0,weight:1,sqpRole:'constraint',
    fieldScope:'DEFAULT',wavelengthScope:'DEFAULT'};
  const ray={...base,operand:'REAY',param1:'1',param2:'0',param4:'1',param5:'2'};
  model.systemRequirements=[
    {...ray,id:1,param3:'1'},{...ray,id:2,param3:'-1'},
    {...base,id:3,operand:'REQMATH',param1:'1',param2:'-',param3:'2'},
    {...base,id:4,operand:'HFOV'},
    {...base,id:5,operand:'REQMATH',param1:'3',param2:'*',param3:'4',sqpRole:'objective',op:'=',target:70}];
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).OptimizationMVP?.run && (window as any).getWASMSystem?.()?.isWASMReady);
  const out=await page.evaluate(async model=>{
    const g=window as any;
    await g.__loadAllDataObjectIntoApp(model,{filename:'real-ray-optimization.json'});
    g.__cooptRequirementKernels={};
    const initial=await g.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    const run=await g.OptimizationMVP.run({method:'kkt-sqp',maxIterations:6,systemRequirementsRows:model.systemRequirements});
    const stop=g.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows[5].semidia;
    const final=await g.__cooptEvaluateCommittedRequirements(model.systemRequirements);
    return {ok:run.ok,score:run.strictValidation?.score,reason:run.reason,stop,counts:g.__cooptRequirementKernels,
      initial:initial.map((r:any)=>r.current),table:final.map((r:any)=>r.current)};
  },model);
  expect(out.initial[0]).toBeCloseTo(start,8);
  expect(out.initial[1]).toBeCloseTo(-start,8);
  expect(out.initial[4]).toBeCloseTo(start*14,7);
  expect(out.ok).toBe(true);
  expect(out.counts.REAY).toBeGreaterThan(6);
  expect(out.table[1]).toBeCloseTo(-out.stop,7);
  expect(out.table[4]).toBeCloseTo(14*out.stop,7);
  expect(out.score).toBeCloseTo(Math.abs(out.table[4]-70),7);
  expect(out.stop).toBeCloseTo(5,4);
});
