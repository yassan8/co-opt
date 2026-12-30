import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { checkSavedScore, rejectFit } from '../optimization/saved-fit';

const limits={id:1,operand:'FNO_IMG',op:'=',sqpRole:'constraint',status:'OK',_contribution:0};
const spot={id:2,operand:'SPOT_SIZE_ANNULAR',sqpRole:'objective',status:'NG',_contribution:10};
const inputs=[limits,spot];

test('compare the same saved merit and allow a deliberate move to feasibility',()=>{
  const good=checkSavedScore(inputs,inputs);
  const worse=checkSavedScore(inputs,[limits,{...spot,_contribution:30}]);
  const unmet=checkSavedScore(inputs,[{...limits,status:'NG',_contribution:1},spot]);
  expect(rejectFit(unmet,worse,true,true)).toBe('worse');
  expect(rejectFit(unmet,worse,true,false)).toBeUndefined();
  expect(rejectFit(good,worse,true,false)).toBe('worse');
  expect(rejectFit(worse,unmet,true,true)).toBe('limits');
  expect(rejectFit(worse,good,true,true)).toBeUndefined();
  for(const bad of [[],[limits],[limits,{...spot,status:'FAIL'}],[limits,{...spot,status:'Pending'}],
    [limits,{...spot,id:99}],[limits,{...spot,_contribution:NaN}]]){
    const failed=checkSavedScore(inputs,bad);
    expect(failed.failed).toContain('2 SPOT_SIZE_ANNULAR');
    expect(rejectFit(good,failed,true,false)).toBe('unverified');
  }
});

for(const method of ['kkt-sqp','kkt']) {
  test(method+' keeps the legacy input when opening the pupil raises merit',async({page})=>{
    test.setTimeout(120000);
    page.on('dialog',d=>d.accept());
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && window.__loadAllDataObjectIntoApp);
    const model=JSON.parse(await readFile('public/manual/examples/double-gauss-f17.json','utf8'));
    Object.assign(model.configurations.optimizationRules.runSettings,{method,maxIterations:1});
    await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'legacy.json'}),model);
    await page.waitForFunction(()=>!(window as any).__cooptFileLoadInProgress);
    const prescription=()=>page.evaluate(()=>window.loadSystemConfigurations().configurations[0]
      .opticalSubsystems[0].rows.map((r:any)=>[r.material,r.radius,r.thickness,r.semidia]));
    const before=await prescription();
    await page.getByRole('menubar').getByRole('button',{name:/^(Optimize|最適化)$/}).click();
    const frame=page.frameLocator('iframe[data-coopt-window="optimize"]');
    await expect(frame.locator('[data-coopt-optimize-method]')).toHaveValue(method);
    await expect(frame.locator('[data-coopt-prioritize-feasibility]')).not.toBeChecked();
    await frame.locator('button[data-coopt-action=calculate]').press('Enter');
    await expect(frame.locator('[data-optimize-state]')).toHaveAttribute('data-optimize-state','done',{timeout:90000});
    await expect(frame.locator('.optimize-notice')).toContainText('FNO_IMG');
    await expect(frame.locator('.optimize-progress-metrics dd').first()).toHaveText('1274.760797');
    expect(await prescription()).toEqual(before);
  });
}

for (const all of [false,true]) {
  test('global search excludes '+(all?'all failed fits':'a failed fit and continues'),async({page})=>{
    test.setTimeout(145000);
    page.on('dialog',d=>d.accept());
    await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && window.__loadAllDataObjectIntoApp);
    const name='Double Gauss Optimization Start.json';
    const model=JSON.parse(await readFile('Examples/'+name,'utf8'));
    Object.assign(model.configurations.optimizationRules.runSettings,{method:'global-search',maxIterations:1,maxEscapeLoops:2});
    await page.evaluate(({model,name})=>window.__loadAllDataObjectIntoApp(model,{filename:name}),{model,name});
    await page.waitForFunction(()=>!(window as any).__cooptFileLoadInProgress);
    const score=()=>page.evaluate(async rows=>{
      const evaluated=await (window as any).__cooptEvaluateCommittedRequirements(rows);
      return evaluated.reduce((s:number,r:any)=>s+r._contribution,0);
    },model.systemRequirements);
    const before=await score();
    await page.getByRole('menubar').getByRole('button',{name:/^(Optimize|最適化)$/}).click();
    const frame=page.frameLocator('iframe[data-coopt-window="optimize"]');
    await expect(frame.locator('[data-coopt-optimize-method]')).toHaveValue('global-search');
    await frame.locator('body').evaluate((_,all)=>{
      const w=window as any, original=w.__cooptEvaluateCommittedRequirements;
      let reads=0;
      w.__cooptEvaluateCommittedRequirements=async(...args:any[])=>{
        const rows=await original(...args);
        // First private read checks the original design, then one per fit.
        if(args[2] && (++reads===2 || (all && reads===3))) {
          Object.assign(rows[2],{status:'FAIL',_contribution:NaN});
        }
        return rows;
      };
    },all);
    await frame.locator('button[data-coopt-action=calculate]').press('Enter');
    await expect(frame.locator('[data-optimize-state]')).toHaveAttribute('data-optimize-state','done',{timeout:120000});
    const fits=frame.locator('.optimize-fits tbody tr');
    await expect(fits).toHaveCount(2);
    await expect(fits.first()).toContainText('SPOT_SIZE_ANNULAR');
    const after=await score();
    expect(Number(await frame.locator('.optimize-progress-metrics dd').first().textContent())).toBeCloseTo(after,5);
    if(all) {
      expect(after).toBeCloseTo(before,7);
      await expect(frame.locator('.optimize-notice')).toContainText('SPOT_SIZE_ANNULAR');
      await expect(fits.last()).toContainText('SPOT_SIZE_ANNULAR');
    } else {
      await expect(fits.last()).not.toContainText('SPOT_SIZE_ANNULAR');
      expect(after).toBeLessThanOrEqual(before);
    }
    const archived=await frame.locator('body').evaluate(async()=>{
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('coopt-escape-snapshots',{create:true});
      const ids=[];
      for await (const file of (dir as any).values()) ids.push(JSON.parse(await (await file.getFile()).text()).escapeLoop);
      return ids;
    });
    expect(archived).toEqual(all?[]:[2]);
  });
}
