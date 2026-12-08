import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { designBriefExample, parseDesignBrief } from '../src/commands/design-brief.mjs';

test.use({locale:'ja-JP'});
test('only fully specified design briefs are accepted', () => {
  expect(parseDesignBrief(designBriefExample)).toMatchObject({surface:1,field:1,wavelengthNm:550,toleranceMm:0.1});
  expect(parseDesignBrief(designBriefExample.replace('550 nm・Field 1','660 nm・Field 2'))).toMatchObject({field:2,wavelengthNm:660});
  expect(() => parseDesignBrief(designBriefExample+'、像面も動かして')).toThrow();
});

test('an optically inactive surface cannot produce a passing candidate', async ({page}) => {
  await page.goto('./');
  const response=await page.evaluate(async text => {
    const api=(window as any).coopt;
    const prepared=await api.run({op:'command',text:'LEN NEW; S2 INS; S3 INS; S1 CIR 6; S1 GLA AIR; S1 THI 1; S2 RDY 50; S2 THI 5; S2 GLA N-BK7; S3 RDY -50; S3 GLA AIR; S3 THI 47; S2 STO; S2 CIR 5; S3 CIR 6; SI CIR 8; WL 550nm; YAN 0'});
    if (!prepared.ok) throw Error(prepared.error);
    const original=localStorage.getItem('systemConfigurations');
    const json=await api.run({op:'design-intent',text});
    return {original, current:localStorage.getItem('systemConfigurations'), json};
  },designBriefExample);
  expect(response.json.error).toBeUndefined();
  const report=response.json.results[0].data;
  expect(report.passed).toBe(false);
  expect(report.checks.wavefrontRmsDecreased).toBe(false);
  expect(report.candidateConfiguration).toBeNull();
  expect(response.current).toBe(response.original);
});

test('natural-language design returns independently reproducible metrics and preserves the original configuration', async ({page},info) => {
  test.setTimeout(180000);
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const setup = await page.evaluate(async () => (window as any).coopt.run({steps:[
    {op:'command',text:'LEN NEW; TIT "A3 A5 singlet"; S2 INS; S1 RDY 50; S1 THI 5; S1 GLA N-BK7; S2 RDY -50; S2 THI 47; S2 GLA AIR; S1 STO; S1 CIR 5; S2 CIR 6; SI CIR 8; WL 440nm 550nm 660nm; REF 1; YAN 0; S1 A3 1e-6; S1 A5 2e-9'},
    {op:'save'},
  ]}));
  expect(setup.error).toBeUndefined();
  const initial = setup.results[1].data.configurations;
  const original = initial.configurations.find((c:any) => c.id===initial.activeConfigId);
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  const input=page.getByLabel('光学コマンド入力');
  const sourceSnapshot=await page.evaluate(()=>(window as any).loadSystemConfigurations().configurations.find((c:any)=>c.id===(window as any).loadSystemConfigurations().activeConfigId));
  await input.fill(designBriefExample);
  await input.press('Enter');
  const result=page.locator('#coopt-json-result');
  await expect(result).toHaveValue(/"ok":(true|false)/,{timeout:145000});
  const response=JSON.parse(await result.inputValue());
  expect(response.error).toBeUndefined();
  const report=response.results[0].data;
  writeFileSync(info.outputPath('result.json'), JSON.stringify(response,null,2));
  expect(report.passed).toBe(true);
  expect(report.before.coefficients).toEqual({A3:1e-6,A5:2e-9});
  expect(report.after.wavefrontRmsWaves).toBeLessThan(report.before.wavefrontRmsWaves);
  expect(Math.abs(report.delta.effectiveFocalLengthMm)).toBeLessThanOrEqual(0.1);
  expect(report.checks).toEqual({wavefrontRmsDecreased:true,effectiveFocalLengthWithinTolerance:true});

  const unchanged=await page.evaluate(()=>(window as any).loadSystemConfigurations().configurations.find((c:any)=>c.id===(window as any).loadSystemConfigurations().activeConfigId));
  expect(unchanged).toEqual(sourceSnapshot);
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  const saved=await page.evaluate(()=>(window as any).coopt.run({op:'save'}));
  const project=saved.results[0].data;
  const state=project.configurations;
  expect(state.activeConfigId).toBe(original.id);
  expect(state.configurations).toHaveLength(initial.configurations.length+1);
  const reloaded=state.configurations.find((c:any)=>c.id===original.id);
  expect(reloaded.opticalSubsystems).toEqual(original.opticalSubsystems);
  expect(reloaded.object).toEqual(original.object);
  expect(reloaded.source).toEqual(original.source);
  const candidate=state.configurations.find((c:any)=>c.id===report.candidateConfiguration.id);
  expect(candidate.metadata.optimizationTarget).toEqual(report);
  const expected=structuredClone(original.opticalSubsystems);
  Object.assign(expected[0].rows[1],{coef1:report.after.coefficients.A3,coef2:report.after.coefficients.A5});
  expect(candidate.opticalSubsystems).toEqual(expected);
  expect(candidate.sourceSets).toEqual(original.sourceSets);
  expect(candidate.fieldSets).toEqual(original.fieldSets);
  for (const [id,expected] of [[original.id,report.before],[candidate.id,report.after]]) {
    const check = await page.evaluate(async args => {
      const {id,referenceSphereOptions}=args;
      const sourceRows=[{id:1,wavelength:0.55,primary:true,weight:1}];
      return (window as any).coopt.run({steps:[
        {op:'compute',name:'opd-rms',configurationId:id,parameters:{wavelengthUm:0.55,objectIndex:0,sourceRows,gridSize:33,
          referenceSphereOptions,referenceMode:'exit-pupil',opdDisplayMode:'pistonRemoved',pupilSamplingMode:'stop',chiefRayMode:'stop-center'},pick:'/rmsWaves'},
        {op:'compute',name:'paraxial',configurationId:id,parameters:{sourceRows},pick:'/metrics/EFL'},
      ]});
    },{id,referenceSphereOptions:report.conditions.referenceSphereOptions});
    expect(check.error).toBeUndefined();
    expect(check.results[0].data).toBeCloseTo(expected.wavefrontRmsWaves,10);
    expect(check.results[1].data).toBeCloseTo(expected.effectiveFocalLengthMm,10);
  }
  const invalid=await page.evaluate(text=>(window as any).coopt.run(text),designBriefExample.replace('Field 1','Field 99'));
  expect(invalid.ok).toBe(false);
  expect(invalid.error).toContain('Field');
  const afterError=await page.evaluate(()=>(window as any).coopt.run({op:'save'}));
  expect(afterError.results[0].data.configurations.configurations).toHaveLength(state.configurations.length);
  writeFileSync(info.outputPath('project.json'), JSON.stringify(project,null,2));
});
