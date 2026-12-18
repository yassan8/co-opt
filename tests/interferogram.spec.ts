import {test,expect,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {interferogram,fringeCsv} from '../analysis/interferogram';
import {detectorPhase,type Beam} from '../analysis/interferogram-detector';
import {availablePaths,prepareBeam} from '../analysis/interferogram-routes';
import type {Configuration} from '../data/table-configuration';
import {editPrescriptionSurface} from '../data/optical-subsystems';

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

// Unfold the Michelson on the return path. Invert the projection of a ray
// at mirror radius h onto the detector, independently of the ray tracer.
function sphericalReturn(r:number) {
  const radius=6400, distance=50+45;
  let left=0,right=4;
  for(let i=0;i<44;i++){
    const h=(left+right)/2;
    const sag=-h*h/(radius+Math.sqrt(radius*radius-h*h));
    const angle=2*Math.asin(h/radius);
    if (h-(distance+sag)*Math.tan(angle)>r)right=h;
    else left=h;
  }
  const sag=-left*left/(radius+Math.sqrt(radius*radius-left*left));
  return sag+(distance+sag)/Math.cos(2*Math.asin(left/radius))-distance;
}

for(const file of ['Interferogram Two Paths','Fizeau_Interferometer','Mach-Zehnder Interferometer']){
  test(file+' traces both physical arms and agrees with the analytic OPD over the common pupil',()=>{
    const sample=JSON.parse(readFileSync('Examples/'+file+'.json','utf8'));
    const configs:Configuration[]=sample.configurations.configurations;
    const michelson=file.startsWith('Interferogram'), fizeau=file.startsWith('Fizeau');
    expect(configs).toHaveLength(michelson?1:2);
    for(const [i,config] of configs.entries()){
      const wavelengthNm=michelson?550:632.8;
      expect(config.source[0].wavelength*1000).toBeCloseTo(wavelengthNm,9);
      const {paths,errors}=availablePaths([config]);
      expect(errors).toEqual([]);
      expect(paths).toHaveLength(2);
      const [a,b]=paths.map(p=>prepareBeam(p,wavelengthNm,p.route.surfaces.length-1));
      const size=129, req={size,wavelengthNm,angleX:0,angleY:0,a,b};
      const grid=detectorPhase(req);
      const result=interferogram(grid,{...options,wavelengthNm});
      const lambda=wavelengthNm*1e-6;
      const beta=i===1?0:2*(fizeau ? .02 : .01)*Math.PI/180;
      const sin=Math.sin(beta),cos=Math.cos(beta);
      const n=a.indices['N-BK7'];
      // At the tilted Fizeau mirror the axial gap is 20 mm. On return
      // the tilted plane wave traverses 140 mm of air and 5 mm of glass.
      const reference=(x:number,y:number)=>michelson?sphericalReturn(Math.hypot(x,y)):
        fizeau?40+140*(cos-1)+5*(Math.sqrt(n*n-sin*sin)-n)-sin*y:
        100*(cos-1)+sin*x;
      let error=0;
      grid.waves.forEach((row,j)=>row.forEach((value,k)=>{
        if(value==null)return;
        const opd=reference((k-64)/16,(j-64)/16);
        error=Math.max(error,Math.abs(opd/lambda-value));
      }));
      console.log(config.name,{valid:result.valid,aimMm:grid.maxErrorMm,maxErrorWaves:error,pv:result.maxWaves-result.minWaves});
      expect(result.valid).toBeGreaterThan(12000);
      expect(grid.ambiguous).toBe(0);
      expect(grid.maxErrorMm).toBeLessThanOrEqual(1e-8);
      expect(result.stepWaves).toBeLessThan(.5);
      expect(error).toBeLessThan(1e-7);
      if(fizeau && i===1){
        // Edit the prescription as the LDE does, then recompile both world frames.
        const edited=structuredClone(config);
        const group=edited.opticalSubsystems!.find(s=>s.id==='test')!;
        if(group.source!=='route')throw Error('Missing Fizeau test arm');
        editPrescriptionSurface(edited,group,5,'THR',String(100+lambda/4));
        const [test,ref]=availablePaths([edited]).paths.map(p=>prepareBeam(p,wavelengthNm,p.route.surfaces.length-1));
        const step=interferogram(detectorPhase({...req,a:test,b:ref}),{...options,wavelengthNm});
        expect(step.waves[64][64]!-grid.waves[64][64]!).toBeCloseTo(.5,7);
        expect(step.intensity[64][64]!+result.intensity[64][64]!).toBeCloseTo(1,7);
      }
    }
  });
}

async function loadConfigurations(page:Page) {
  const file='interferogram-two-configurations.json';
  const model=JSON.parse(readFileSync('tests/fixtures/'+file,'utf8'));
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(({model,file})=>window.__loadAllDataObjectIntoApp(model,{filename:file}),{model,file});
}

test('moving the MDI window retains the interferogram until either arm changes',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await loadConfigurations(page);
  const nav=page.getByRole('button',{name:/Open navigator|ナビゲーターを開く/i});
  if(await nav.isVisible())await nav.click();
  const group=page.locator('.win-tree-subgroup-label').filter({hasText:/Simulation|シミュレーション/}).first();
  if(!await group.evaluate(el=>el.classList.contains('is-open')))await group.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^(Interferogram|干渉縞解析)/}).first().click();
  const win=page.locator('[data-mdi-window-id=analysis-coherent-interferometer]');
  const frame=win.frameLocator('iframe');
  const pixels=frame.locator('.ig-view canvas');
  await frame.locator('.scan-view select').selectOption('two');
  await frame.locator('select[name=size]').selectOption('65');
  const run=frame.locator('[data-coopt-action=calculate]');
  await run.click();
  await expect(pixels).toBeVisible();
  const image=()=>pixels.evaluate((el:HTMLCanvasElement)=>el.toDataURL());
  const original=await image();
  const title=win.locator('.win-mdi-titlebar');
  const b=(await title.boundingBox())!;
  await page.mouse.move(b.x+60,b.y+13);await page.mouse.down();
  await page.mouse.move(b.x+105,b.y+54,{steps:7});await page.mouse.up();
  expect((await title.boundingBox())!.x).toBeGreaterThan(b.x+25);

  // Force the same save echo even when layout persistence is debounced.
  const save=(edit:boolean)=>page.evaluate(edit=>{
    const data=JSON.parse(sessionStorage.getItem('systemConfigurations')!);
    const [a,b]=data.configurations;
    a.metadata.modified=new Date().toISOString();
    if(edit)b.systemData.entrancePupilDiameterMm=6;
    sessionStorage.setItem('systemConfigurations',JSON.stringify(data));
  },edit);
  await save(false);
  await frame.locator('.ig-panel').evaluate(async()=>{
    window.dispatchEvent(new Event('coopt:system-configurations-updated'));
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  });
  await expect(pixels).toBeVisible();
  expect(await image()).toBe(original);
  await save(true);
  await expect(pixels).toHaveCount(0);
});

test('two configurations and single wavefront use different references and invalidate changed data',async({page})=>{
  await loadConfigurations(page);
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
