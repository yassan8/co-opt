import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {interferogram,fringeCsv} from '../analysis/interferogram';
import {detectorPhase,type Beam} from '../analysis/interferogram-detector';

const options={wavelengthNm:550,phaseDeg:0,fringesX:0,fringesY:0,intensityRatio:1,multiplier:1};

function plate(index:number,h:number,offset=0):Beam {
  const surfaces=[0,2,2+h,5+offset].map((z,i)=>({
    id:i+1,label:'Plane '+i,overrides:[],
    prescription:['SUT SD','CUY 0','CIR '+(i===3?1:3),'GLA '+(i===1?'Test':'AIR')],
    worldFrame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,z,1],
  }));
  return {diameter:6,indices:{AIR:1,Test:index},route:{setting:1,surfaces}};
}

test('absolute phase through a parallel plate, mask, carrier, unequal intensities and sampling',()=>{
  const req={a:plate(1.5,.00055),b:plate(1,.00055),size:33,wavelengthNm:550,angleX:0,angleY:0};
  const grid=detectorPhase(req);
  expect(grid.maxErrorMm).toBeLessThan(1e-8);
  const result=interferogram(grid,options);
  expect(result.valid).toBe(797);
  expect(result.maximum).toBeLessThan(1e-12);
  expect(result.minWaves).toBeCloseTo(.5,9);
  expect(result.intensity[0][0]).toBeNull();
  expect(fringeCsv(result).split('\r\n')[1]).toContain('550,,,,0,');
  expect(interferogram(grid,{...options,phaseDeg:180}).minimum).toBeCloseTo(1,10);
  expect(interferogram(grid,{...options,intensityRatio:4}).minimum).toBeCloseTo(1/9,10);
  const tilted=interferogram(grid,{...options,fringesX:2});
  expect(tilted.intensity[16][8]).toBeCloseTo(1,10);
  expect(tilted.stepWaves).toBeCloseTo(2/32,9);
  expect(interferogram(grid,{...options,fringesX:18}).stepWaves).toBeGreaterThan(.5);
  expect(()=>detectorPhase({...req,a:plate(1.5,.00055,.01)})).toThrow(/same origin/);
  expect(()=>interferogram(grid,{...options,intensityRatio:-1})).toThrow();
});

test('oblique incidence matches the analytic eikonal on every common detector sample',()=>{
  const h=.4, theta=8*Math.PI/180;
  const req={a:plate(1.5,h),b:plate(1,h),size:33,wavelengthNm:550,angleX:8,angleY:0};
  const expected=h*(Math.sqrt(1.5**2-Math.sin(theta)**2)-Math.cos(theta))/.00055;
  const grid=detectorPhase(req);
  const data=interferogram(grid,options);
  expect(data.valid).toBe(797);
  expect(data.minWaves).toBeCloseTo(expected,8);
  expect(data.maxWaves).toBeCloseTo(expected,8);
  const reverse=interferogram(detectorPhase({...req,a:req.b,b:req.a}),options);
  expect(reverse.minWaves).toBeCloseTo(-expected,8);
});

test('two configurations and single wavefront use different references and invalidate changed data',async({page})=>{
  const file='Interferogram Two Paths.json';
  const model=JSON.parse(readFileSync('Examples/'+file,'utf8'));
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(({model,file})=>window.__loadAllDataObjectIntoApp(model,{filename:file}),{model,file});
  const [child]=await Promise.all([page.waitForEvent('popup'),page.evaluate(()=>{
    window.open('./?coopt_analysis_window=1&coopt_analysis=coherent-interferometer','_blank');
  })]);
  await child.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && (window as any).__cooptMainReady);
  await child.evaluate(()=>{(window as any).__cooptAnalysisReceive=(_:string,r:any)=>
    (window as any).info={model:r.model,count:r.valid,opd:r.waves[32][32],pv:r.maxWaves-r.minWaves,center:r.intensity[32][32],aim:r.maxErrorMm};});
  const select=child.locator('.scan-view select');
  const run=async()=>{
    await child.locator('select[name=size]').selectOption('65');
    await child.locator('[data-coopt-action=calculate]').click();
    await expect(child.locator('.ig-view canvas')).toBeVisible();
    return child.evaluate(()=>(window as any).info);
  };
  await select.selectOption('two');
  const first=await run();
  expect(first.model).toBe('two-path');
  expect(first.aim).toBeLessThan(1e-8);
  expect(first.center).toBeCloseTo(1,9);
  expect(first.pv).toBeGreaterThan(4);
  expect(first.pv).toBeLessThan(5);
  await child.locator('input[name=phase]').fill('180');
  await expect(child.locator('.ig-view')).toHaveCount(0);
  expect((await run()).center).toBeCloseTo(0,9);
  await child.locator('select[name=pathB]').selectOption('0');
  await child.locator('[data-coopt-action=calculate]').click();
  await expect(child.locator('.analysis-window-error')).toHaveCount(1);
  await select.selectOption('single');
  const single=await run();
  expect(single.model).toBe('single-wavefront');
  expect(single.count).toBeGreaterThan(2000);
  await child.close();
});
