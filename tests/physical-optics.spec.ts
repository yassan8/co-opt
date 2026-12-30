import {test,expect,type Locator,type Page} from '@playwright/test';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {exportProject} from './lens-sheet-helpers';
import {readRays} from './layout-rays';

const sample=(name:string)=>JSON.parse(readFileSync('Examples/'+name+'.json','utf8'));
const design=(p:any)=>(p.project??p).configurations.configurations[0];
const rows=(p:any)=>design(p).opticalSubsystems.find((g:any)=>g.id==='sequential').rows;
const proof=process.env.DG_PROOF;
const shot=async (pane:Locator,name:string)=>{
  if(proof)await pane.screenshot({path:join(proof,name+'.png'),timeout:5000});
};
async function load(page:Page,doc:any) {
  expect(await page.evaluate(x=>(window as any).__loadAllDataObjectIntoApp(x,{filename:'physical.json'}),doc)).toBeTruthy();
}
async function open(page:Page,name:string,tool='光源配置') {
  await page.goto('./?coopt_analytics=off',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const w=window as any;
    return w.__cooptReactMounted&&w.getWASMSystem?.()?.isWASMReady&&w.__cooptMainReady;
  });
  await load(page,sample(name));
  return show(page,tool,true);
}
const button=(p:Locator,name:string)=>p.getByRole('button',{name,exact:true}).first();
async function show(page:Page,tool:string,nav=false){
  if(nav){
    const toggle=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await toggle.isVisible())await toggle.click();
    await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+tool+'$')}).first().click({timeout:7000});
  }else{
    await button(page.getByRole('menubar'),'解析').click();
    await button(page.getByRole('menu'),tool).click({timeout:6000});
  }
  const panel=page.getByRole('region',{name:tool,exact:true});
  await expect(panel).toBeVisible();
  return panel;
}
const detect=(pane:Locator)=>run(pane,'光線追跡して受光分布を表示');
async function run(panel:Locator,name='追跡') {
  await button(panel,name).click();
  await expect(panel.locator('.po-head button').filter({hasText:/^停止$/})).toHaveCount(0,{timeout:30000});
  const error=await panel.locator(':scope > [role=alert]').allTextContents();
  expect(error).toEqual([]);
}

test.use({locale:'ja-JP',viewport:{width:1480,height:935}});
test.beforeEach(async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>{if(window.top===window&&/^https?:$/.test(location.protocol))localStorage.setItem('coopt.ui.language','ja');});
});

test('named emitters and sensors merge independently, pair in a view, persist only on Apply',async({page})=>{
  const input=sample('LED Collimator'),initial=design(input).physicalOptics;
  const light=await open(page,'LED Collimator');
  const field=(p:Locator,name:string)=>p.getByLabel(name,{exact:true});
  const add=async(p:Locator,name:string,key:string,v:string)=>{
    await button(p,'複製して追加').click();
    await field(p,'名前').fill(name);
    await field(p,key).fill(v);
    await field(p,key).press('Tab');
  };
  await add(light,'左から','光源 X','-0.4');
  const sensor=await show(page,'センサー設定');
  await add(sensor,'短時間','露光時間','3');
  await run(sensor,'設計に適用');
  await show(page,'光源配置');
  await run(light,'設計に適用');
  const saved=await exportProject(page),state=design(saved).physicalOptics;
  expect(state.sensor.exposureMs).toBe(3);
  expect(state.sensorSetups.name).toBe('短時間');
  expect(state.emitter.xMm).toBe(-0.4);
  expect(state.emitterSetups.name).toBe('左から');
  await load(page,sample('Cooke Triplet Start'));
  await load(page,saved);
  const receiver=await show(page,'受光分布');
  await field(receiver,'光源').selectOption('0');
  await field(receiver,'センサー').selectOption('0');
  await detect(receiver);
  await expect(receiver.locator('footer')).toContainText('この解析のみ');
  await expect(receiver.locator('canvas')).toBeVisible();
  await shot(receiver,'receiver-switch');
  expect(design(await exportProject(page)).physicalOptics).toEqual(state);
  await show(page,'光源配置');
  await field(light,'使用中の光源').selectOption('0');
  await run(light,'設計に適用');
  const back=design(await exportProject(page)).physicalOptics;
  expect(back.emitter.xMm).toBe(initial.emitter.xMm??0);
  expect(back.sensor.exposureMs).toBe(3);

  const plate=await show(page,'面の偏光設定');
  await button(plate,'1/4 波長板').click();
  const relief=await show(page,'回折面設定');
  await field(relief,'種類').selectOption('grating');
  await run(relief,'設計に適用');
  await show(page,'面の偏光設定');
  await run(plate,'設計に適用');
  const face=rows(await exportProject(page))[1].physical;
  expect(face.plate.retardanceDeg).toBe(90);
  expect(face.diffraction.kind).toBe('grating');
});

test('lens table and extended editor target the selected surface and preserve base curvature',async({page})=>{
  await open(page,'Cooke Triplet Start','光源配置');
  const nav=async(name:string)=>{
    const toggle=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await toggle.isVisible())await toggle.click();
    await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).first().click();
  };
  await nav('光学系編集');
  const table=page.locator('.di-lens-body table:visible tbody tr[data-subsystem-surface]');
  const saved=rows(await exportProject(page))[1];
  const shape=table.nth(1).locator('td').nth(1);
  await shape.dblclick();
  await shape.locator('select').selectOption({label:'回折レンズ'});
  await expect(page.locator('[data-optics="relief"]')).toBeVisible();
  const edited=rows(await exportProject(page))[1];
  expect(edited.physical.diffraction.kind).toBe('kinoform');
  expect(edited.radius).toBe(saved.radius);
  await nav('拡張データエディタ');
  const ext=page.locator('.extended-data-editor').first();
  await ext.getByLabel('面形状',{exact:true}).selectOption('Spherical');
  const restored=rows(await exportProject(page))[1];
  expect(restored.physical?.diffraction).toBeUndefined();
  expect(restored.radius).toBe(saved.radius);
  await button(ext,'薄膜設定').click();
  const face=page.locator('[data-optics="coating"]').getByLabel('面',{exact:true});
  await expect(face).toHaveValue('1');
  await nav('光学系編集');
  await table.nth(2).locator('.sheet-lookup').click();
  await expect(face).toHaveValue('2');
});

test('co-film sends only a stack and requires confirmation even on the rear face',async({page,context})=>{
  // Exercise the transport in a standalone checkout. Opt in to the real
  // sibling application where it is installed on a local development machine.
  if(process.env.COOPT_TEST_REAL_FILM!=='1')await context.route('**/co-film/**',r=>r.fulfill({
    contentType:'text/html',body:`<input data-key="layers.0.d"><button id="returnToOptics" hidden></button>
      <script>
      const bus=new BroadcastChannel('co-opt-film/v1/'+location.hash.split('=')[1]);
      history.replaceState(null,'',location.pathname);
      const btn=document.querySelector('button'),field=document.querySelector('input');
      bus.onmessage=({data:m})=>{
        if(m.type==='closed'||m.type==='received')btn.hidden=true;
        if(m.type!=='stack')return;
        if(m.data.op!=='filmSpectrum'||m.data.configurations||m.data.rows)throw Error('Expected only a film');
        btn.textContent='S'+m.face;btn.hidden=false;
        field.value=m.data.film.layers[0].thicknessNm;
        btn.onclick=()=>{m.data.film.layers[0].thicknessNm=+field.value;bus.postMessage({type:'result',data:m.data});};
        bus.postMessage({type:'loaded'});
      };
      bus.postMessage({type:'ready'});
      </script>`
  }));
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  const pick=pane.getByLabel('面',{exact:true});
  await pick.selectOption('2');
  await pane.getByLabel('他の面から複製',{exact:true}).selectOption('1');
  await button(pane,'積層順を反転').click();
  await run(pane,'設計に適用');
  const before=rows(await exportProject(page));
  async function launch(){
    await button(pane,'co-filmで設計・JSON書出').click();
    const [film]=await Promise.all([context.waitForEvent('page'),button(pane,'co-filmを開く').click()]);
    await expect(film.locator('#returnToOptics')).toContainText('S2',{timeout:20000});
    expect(await film.evaluate(()=>location.hash===''&&opener===null)).toBe(true);
    return film;
  }
  const film=await launch();
  const thickness=film.locator('input[data-key="layers.0.d"]');
  expect(+(await thickness.inputValue())).toBe(before[2].physical.film.layers.at(-1).thicknessNm);
  await thickness.fill('99.125');
  await thickness.press('Tab');
  await film.locator('#returnToOptics').click();
  await expect(pane.locator('[data-coating-compare]')).toBeVisible();
  await expect(pane.getByRole('checkbox',{name:'裏面用に積層を反転'})).toBeChecked();
  await pane.getByRole('button',{name:/^S2 /}).click();
  expect(rows(await exportProject(page))[2].physical.film).toEqual(before[2].physical.film);
  await run(pane,'設計に適用');
  const saved=await exportProject(page);
  const bar=page.getByRole('menubar');
  await button(bar,'元に戻す').click();
  expect(rows(await exportProject(page))[2].physical.film).toEqual(before[2].physical.film);
  await button(bar,'やり直す').click();
  expect(rows(await exportProject(page))[2].physical.film).toEqual(rows(saved)[2].physical.film);
  await load(page,sample('Cooke Triplet Start'));
  await load(page,saved);
  const after=rows(await exportProject(page));
  expect(after[1].physical.film).toEqual(before[1].physical.film);
  expect(after[2].material).toBe(before[2].material);
  expect(after[2].physical.film.layers.map((l:any)=>l.thicknessNm)).toEqual(
    [...before[2].physical.film.layers.slice(0,-1).map((l:any)=>l.thicknessNm),99.125]);
  for(const [i,l] of after[2].physical.film.layers.entries()){
    const old=before[2].physical.film.layers[i];
    expect([l.minNm,l.maxNm,l.variable]).toEqual([old.minNm,old.maxNm,old.variable]);
  }
  await film.close();
  await pick.selectOption('2');
  const next=await launch();
  await pick.selectOption('1');
  await expect(next.locator('#returnToOptics')).toBeHidden();
  await expect(pane.locator('[data-coating-compare]')).toHaveCount(0);
  await next.close();
});

test('coating assignment, independent response and saved physical design roundtrip',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  await expect(pane.getByRole('table',{name:'膜の構成'}).locator('tbody tr')).toHaveCount(3);
  await expect(pane.getByText('膜厚を最適化')).toHaveCount(0);
  await shot(pane,'coatings');
  await button(pane,'薄膜特性').click();
  const spectrum=page.getByRole('region',{name:'薄膜特性',exact:true});
  await expect(spectrum.locator('.po-plot svg')).toBeVisible();
  await shot(spectrum,'spectrum');
  await show(page,'薄膜設定');
  await pane.getByLabel('面',{exact:true}).selectOption('2');
  await pane.getByLabel('他の面から複製',{exact:true}).selectOption('1');
  await button(pane,'積層順を反転').click();
  await run(pane,'設計に適用');
  await expect(pane.locator('.po-modified')).toHaveCount(0);
  const data=await exportProject(page);
  const first=rows(data)[1].physical.film,back=rows(data)[2].physical.film;
  expect(first.layers[0].thicknessNm).toBe(95);
  expect(back.layers).toEqual([...first.layers].reverse());
  expect(design(data).physicalOptics.filmDesign.targets).toHaveLength(5);
  await load(page,sample('Cooke Triplet Start'));
  await load(page,data);
  await expect(pane.locator('footer')).toContainText('Multilayer AR Lens');
  const detector=await show(page,'受光分布');
  await detect(detector);
  await expect(detector.locator('canvas')).toBeVisible();
  await expect(detector.locator('footer')).toContainText('20480');
});

test('coherent image of an 8-step phase lens and a signed grating section',async({page})=>{
  let pane=await open(page,'Kinoform 8 Levels','回折効率');
  await expect(pane.locator('.po-order-table tr[aria-selected=true]')).toContainText('94.9');
  await button(pane,'面のSAG').click();
  const sag=page.locator('.po-sag');
  await expect(sag.locator('.po-plot svg')).toBeVisible();
  await shot(sag,'kinoform');
  pane=await show(page,'物理光学伝搬');
  await run(pane,'伝搬を計算');
  await expect(pane.locator('canvas')).toBeVisible();
  await expect(pane.locator('.po-values')).toContainText('28.3');
  await shot(pane,'wave');
  console.log('Wave kernel',await pane.locator('.po-wave p').allTextContents());
  const doc=await exportProject(page);
  expect(rows(doc)[1].physical.diffraction.levels).toBe(8);
  await load(page,sample('Linear Grating Spectrum'));
  await expect(pane.locator('footer')).toContainText('Linear Grating Spectrum');
  pane=await show(page,'回折効率');
  await button(pane,'面のSAG').click();
  await button(sag,'4周期').click();
  await expect(sag.locator('.po-plot svg')).toBeVisible();
  await shot(sag,'grating');
  await show(page,'回折効率');
  await run(pane,'指定光線を追跡');
  const line=pane.getByLabel('追跡波長 (nm)',{exact:true});
  await line.selectOption('0');
  await expect(pane.locator('.po-order-table tr[aria-selected=true]')).toContainText('2.063');
  await line.selectOption('2');
  await expect(pane.locator('.po-order-table tr[aria-selected=true]')).toContainText('2.980');
  pane=await show(page,'受光分布');
  await detect(pane);
  await expect(pane.locator('canvas')).toBeVisible();
});

test('polarizer and retarder probe, radiant flux and detector settings',async({page})=>{
  let p=await open(page,'Polarizers and Quarter Wave Plate','偏光解析');
  await run(p);
  await expect(p.locator('.po-polar')).toHaveCount(2);
  await p.getByLabel('λ (nm)',{exact:true}).selectOption('1');
  await expect(p.locator('.po-polar').first()).toContainText('0.25');
  await shot(p,'polarization');
  p=await show(page,'センサー設定');
  await p.getByLabel('露光時間',{exact:true}).fill('2');
  await run(p,'設計に適用');
  const data=await exportProject(page);
  expect(design(data).physicalOptics.sensor.exposureMs).toBe(2);
  expect(rows(data)[2].physical.plate.retardanceDeg).toBe(90);
});

test('illumination and projection use physical detector outputs',async({page})=>{
  const pane=await open(page,'LED Collimator','受光分布');
  await detect(pane);
  await expect(pane.locator('canvas')).toBeVisible();
  await expect(pane.locator('footer')).toContainText('98304');
  await shot(pane,'led');
  await load(page,sample('Pattern Projection'));
  await expect(pane.locator('footer')).toContainText('Pattern Projection');
  await detect(pane);
  await expect(pane.locator('canvas')).toBeVisible();
  await expect(pane.getByText('15 / 15',{exact:true})).toBeVisible();
  await shot(pane,'pattern');
});

async function evaluate(page:Page) {
  return page.evaluate(async()=>{
    const g=window as any,e=g.systemRequirementsEditor;
    await e.evaluateAndUpdateNow({reason:'update-button'});
    return e.getData().map((r:any)=>[r.operand,r.current,r.status,r._contribution]);
  });
}

test('all sample metrics compute in the real requirements table, plus a constrained projection fit',async({page})=>{
  test.setTimeout(145000);
  await open(page,'Pattern Projection');
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click({timeout:7500});
  await expect(page.locator('#table-system-requirements')).toBeVisible();
  const report:any[]=[];
  for(const name of ['Multilayer AR Lens','Polarizers and Quarter Wave Plate','Kinoform 8 Levels','Linear Grating Spectrum','Dielectric Mirror 12 Layers','Gaussian Laser Focus','LED Collimator','Pattern Projection']){
    const doc=sample(name), req=(doc.project??doc).systemRequirements;
    await load(page,doc);
    await page.waitForFunction(id=>(window as any).systemRequirementsEditor?.getData()?.[0]?.operand===id,req[0].operand,{timeout:8000});
    const values=await evaluate(page);
    console.log(name,JSON.stringify(values));
    expect(values.map((v:any[])=>v[0])).toEqual(req.map((r:any)=>r.operand));
    for(const [key,n,s] of values){
      expect(Number.isFinite(n)&&!/FAIL/i.test(s),key+' = '+n+' '+s).toBeTruthy();
    }
    report.push({name,values});
    if(name==='Multilayer AR Lens')expect(new Set(values.slice(0,3).map((r:any[])=>r[1])).size).toBe(3);
    if(name==='Polarizers and Quarter Wave Plate')expect(values[2][1]).toBeCloseTo(.25,10);
    if(name==='Kinoform 8 Levels')expect(values[0][1]).toBeCloseTo((Math.sin(Math.PI/8)/(Math.PI/8))**2,10);
    if(name==='LED Collimator')expect(values[0][1]).toBeCloseTo(.982717794,7);
    if(name==='Dielectric Mirror 12 Layers'){
      const y=1.52*(2.25/1.45)**12;
      const exact=((y-1)/(y+1))**2;
      expect(values[0][1]).toBeCloseTo(exact,11);
      expect(values[3][1]).toBeCloseTo(exact,10);
    }
  }
  const before=report.at(-1).values[0][1];
  expect(before).toBeCloseTo(86.43603,3);
  await shot(page.locator('#table-system-requirements'),'constraints');
  const fit=await page.evaluate(async()=>{
    const g=window as any;
    const rows=g.systemRequirementsEditor.getData();
    const run=await g.OptimizationMVP.run({method:'kkt-sqp',maxIterations:6,kktUseAutoDiff:true,
      systemRequirementsRows:rows,kktRequirementsAsConstraints:true,profileConsole:false});
    const t=g.loadSystemConfigurations().configurations[0].opticalSubsystems[0].rows[2].thickness;
    const after=await g.__cooptEvaluateCommittedRequirements(rows);
    return {ok:run.ok,reason:run.reason,score:run.strictValidation?.score,t,
      values:after.map((r:any)=>r.current),contributions:after.map((r:any)=>r._contribution)};
  });
  console.log('kkt',JSON.stringify(fit));
  expect(fit.ok).toBeTruthy();
  expect(fit.t).toBeGreaterThan(70);
  expect(fit.t).toBeLessThan(73);
  expect(fit.values[0]).toBeLessThan(before*.65);
  expect(fit.values[1]).toBeGreaterThanOrEqual(9.3);
  expect(fit.values[2]).toBeGreaterThanOrEqual(.9);
  expect(fit.score).toBeCloseTo(fit.values[0],5);
  if(proof)writeFileSync(join(proof,'merit.json'),JSON.stringify({report,fit},null,2));
});

test('Gaussian beam width and a chosen projection point are available in the shared wave view',async({page})=>{
  const pane=await open(page,'Gaussian Laser Focus','物理光学伝搬');
  await run(pane,'伝搬を計算');
  await expect(pane.locator('canvas')).toBeVisible();
  await expect(pane.locator('.po-values')).toContainText('51.');
  await shot(pane,'laser');
  await load(page,sample('Pattern Projection'));
  await pane.getByLabel('投影点を指定',{exact:true}).check();
  await pane.getByLabel('投影点番号',{exact:true}).fill('8');
  await pane.getByLabel('投影点番号',{exact:true}).press('Tab');
  await run(pane,'伝搬を計算');
  await expect(pane.locator('[data-wave-point]')).toHaveAttribute('data-wave-point','8');
  await shot(pane,'pattern-wave');
  await expect(button(pane,'設計に適用')).toHaveCount(0);
  const saved=design(await exportProject(page)).physicalOptics;
  expect(saved.waveMap).toEqual(design(sample('Pattern Projection')).physicalOptics.waveMap);
});

test('an imported legacy field can be applied and a later project with the same id discards pending edits',async({page})=>{
  const pane=await open(page,'Gaussian Laser Focus');
  await pane.getByLabel('名前',{exact:true}).fill('Transient draft');
  await expect(pane.locator('.po-modified')).toContainText('未適用');
  const old=sample('Pattern Projection'),cfg=design(old);
  [...cfg.object,...cfg.fieldSets[0].rows,...(old.object??[])].forEach((r:any)=>{r.position='Height';});
  await load(page,old);
  await expect(pane.locator('.po-modified')).toHaveCount(0);
  await expect(pane.locator('footer')).toContainText('Pattern Projection');
  await pane.getByLabel('全入射光束',{exact:true}).fill('5');
  await run(pane,'設計に適用');
  const project=await exportProject(page);
  expect(design(project).physicalOptics.emitter.powerMw).toBe(5);
  expect(JSON.stringify(project)).not.toContain('Transient draft');
});

test('saved sensor dimensions can be loaded independently in each image analysis',async({page})=>{
  await page.goto('./?coopt_analytics=off');
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).__loadAllDataObjectIntoApp);
  await load(page,sample('Pattern Projection'));
  for(const [key,menu,prefix] of [['image-simulation',/^結像シミュレーション/,'image-simulation'],['distortion-grid',/格子歪曲|歪曲格子/,'grid']]) {
    await page.getByRole('menubar').getByRole('button',{name:'解析',exact:true}).click();
    await page.getByRole('menu').getByRole('button',{name:menu}).first().click({timeout:6000});
    const f=page.frameLocator('iframe[src*="coopt_analysis='+key+'"]');
    await f.locator('details > summary').filter({hasText:/オプション/}).first().click({timeout:12000});
    await f.locator('[data-use-sensor-size]').click();
    await expect(f.locator('#'+prefix+'-sensor-width-input')).toHaveValue('13');
    await expect(f.locator('#'+prefix+'-sensor-height-input')).toHaveValue('9');
  }
});

test('ghost analysis keeps the measured coating spectra and permits a uniform comparison',async({page})=>{
  await page.goto('./?coopt_analytics=off');
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).__loadAllDataObjectIntoApp);
  await load(page,sample('Multilayer AR Lens'));
  await page.getByRole('menubar').getByRole('button',{name:'解析',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'ゴースト解析',exact:true}).first().click();
  const loc=page.locator('iframe[src*="coopt_analysis=ghost"]').first();
  const f=(await (await loc.elementHandle())!.contentFrame())!;
  const show=f.locator('[data-coopt-action="calculate"]');
  await f.getByLabel('光源 Y').fill('0');
  await f.evaluate(()=>{(window as any).__cooptAnalysisReceive=(k:string,r:any)=>{
    if(k==='ghost')(window as any).ghostRecords=((window as any).ghostRecords??[]).concat([r]);
  };});
  const measure=async(mode:string,i:number)=>{
    await show.click();
    await expect(f.locator('canvas,[role="alert"]').first()).toBeVisible({timeout:30000});
    expect(await f.getByRole('alert').allTextContents()).toEqual([]);
    await expect(f.locator('[data-ghost-coating]')).toHaveAttribute('data-ghost-coating',mode);
    await f.waitForFunction(n=>(window as any).ghostRecords?.length>n,i,{timeout:10000});
    return f.evaluate(()=>(window as any).ghostRecords.at(-1));
  };
  const layered=await measure('layered',0);
  expect(layered.spectrum).toHaveLength(5);
  expect(layered.stokes).toEqual([1,0,0,0]);
  expect(layered.direct.power).toBeCloseTo(.98421694,4);
  await shot(loc,'ghost-coated');
  await f.getByLabel('レンズ面反射率').fill('4');
  const fixed=await measure('override',1);
  expect(fixed.direct.power).toBeCloseTo(.96**2,9);
  expect(layered.total).toBeGreaterThan(0);
  expect(layered.total).toBeLessThan(fixed.total);
  const powers=[layered,fixed].map(r=>({reflectance:r.reflectance,total:r.total,direct:r.direct.power}));
  console.log('ghost',JSON.stringify(powers));
  await f.locator('[data-use-sensor-size]').click();
  await expect(f.locator('[data-field=width] input')).toHaveValue('12');
  await expect(f.locator('[data-field=height] input')).toHaveValue('9');
  if(proof)writeFileSync(join(proof,'ghost.json'),JSON.stringify(powers,null,2));
});

test('co-film export uses the actual lens substrate, including reversed rear layers',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  const block=pane.getByRole('group',{name:'co-film へ書出'});
  async function get(index:number){
    await pane.getByLabel('面',{exact:true}).selectOption(''+index);
    await button(pane,'co-filmで設計・JSON書出').click();
    const save=button(block,'JSON保存');
    await expect(save).toBeEnabled();
    if(index===1)await expect(block.getByRole('checkbox')).not.toBeChecked();
    else{
      const reverse=block.getByRole('checkbox');
      await expect(reverse).toBeChecked();
      await reverse.uncheck();await expect(block.getByRole('alert')).toContainText('一定');
      await expect(save).toBeDisabled();
      await reverse.check();
    }
    const [download]=await Promise.all([page.waitForEvent('download'),save.click()]);
    return JSON.parse(readFileSync(await download.path(),'utf8'));
  }
  const a=await get(1),b=await get(2);
  expect(a.op).toBe('filmSpectrum');
  expect(Object.keys(a).sort()).toEqual(['film','op','samples']);
  expect(a.samples.length).toBe(141);
  expect(a.samples.find((s:any)=>s.wavelengthNm===550).nOut).toBeCloseTo(1.518522,5);
  expect(b.samples).toEqual(a.samples);
  expect(a.film.layers.length).toBe(3);
  expect(b.film.layers).toEqual([...rows(sample('Multilayer AR Lens'))[2].physical.film.layers].reverse().map((l:any)=>expect.objectContaining(l)));
  await expect(pane.locator('.po-modified')).toHaveCount(0);
});

test('co-film transfer is previewed against the lens, never changes the glass, and reverses for the back face',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  const input=pane.getByLabel('co-film JSON',{exact:true});
  const transfer={op:'filmSpectrum',film:{name:'Two layer test',layers:[
    {name:'L',n:1.38,k:0,thicknessNm:80,variable:true,minNm:10,maxNm:120,dispersion:[[400,1.4,0],[700,1.36,0]]},
    {name:'H',n:2.15,k:.002,thicknessNm:50}]},
    samples:[400,550,700].map(wavelengthNm=>({wavelengthNm,angleDeg:35,nIn:1,nOut:1.48,kOut:0}))};
  const read=(q:unknown)=>input.setInputFiles({name:'optics.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(q))});
  await read({project:{},results:[]});
  await expect(pane.getByRole('alert')).toContainText('co-opt');
  await expect(pane.locator('.po-modified')).toHaveCount(0);
  await read(transfer);
  const block=pane.getByRole('group',{name:'取込前の比較'});
  await expect(block.locator('[data-coating-compare]')).toContainText('3 点で比較');
  const table=block.getByRole('table');
  await expect(table).toContainText('550 nm · 35°');
  expect(await table.locator('tbody tr').first().locator('td').nth(3).textContent()).not.toEqual(
    await table.locator('tbody tr').last().locator('td').nth(3).textContent());
  await expect(pane.locator('.po-modified')).toHaveCount(0);
  await button(block,'取消').click();
  await pane.getByLabel('面',{exact:true}).selectOption('2');
  await read(transfer);
  await expect(block.getByRole('checkbox')).toBeChecked();
  await expect(block).toContainText('H → L');
  await block.getByRole('button',{name:/^S2/}).click();
  await run(pane,'設計に適用');
  const p=await exportProject(page);
  expect(rows(p)[1].physical.film.layers).toHaveLength(3);
  expect(rows(p)[2].material).toEqual(rows(sample('Multilayer AR Lens'))[2].material);
  expect(rows(p)[2].physical.film.layers.map((l:any)=>l.name)).toEqual(['H','L']);
  expect(rows(p)[2].physical.film.layers[1].dispersion).toEqual(transfer.film.layers[0].dispersion);
  expect(rows(p)[2].physical.film.backing).toBeUndefined();
  await load(page,sample('Dielectric Mirror 12 Layers'));
  await expect(pane.locator('footer')).toContainText('Dielectric Mirror 12 Layers');
  await read({...transfer,samples:transfer.samples.map((s,j)=>({...s,nOut:1.6-.05*j,kOut:.01*j}))});
  await expect(block).toContainText('反射面の基板');
  await block.getByRole('button',{name:/^S1/}).click();
  await run(pane,'設計に適用');
  const doc=await exportProject(page);
  expect(rows(doc)[1].physical.film.backing.dispersion).toEqual([[400,1.6,0],[550,1.55,.01],[700,1.5,.02]]);
  await load(page,doc);
  const detector=await show(page,'受光分布');
  await detect(detector);
  await expect(detector.locator('footer')).toContainText('2048');
});

test('coating CSV is staged, validated and assigned as one stack with its dispersion',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  const input=pane.getByLabel('積層CSV',{exact:true});
  const table=pane.getByRole('table',{name:'膜の構成'}).locator('tbody tr');
  const csv='layer,n,k,d_nm,variable,min_nm,max_nm,dispersion_nm_n_k\n'+
    '"High, 1",2.1,0,60,1,50,80,"[[400,2.16,0],[720,2.05,0]]"\nLow,1.37,0,110,0,0,120,[]\n';
  const feed=(s:string)=>input.setInputFiles({name:'stack.csv',mimeType:'text/csv',buffer:Buffer.from(s,'utf8')});
  await feed(csv.replace('110,0','-110,0'));
  await expect(pane.getByRole('alert')).toContainText('d_nm');
  await expect(table).toHaveCount(3);
  await feed(csv);
  await button(pane,'2層で置換').click();
  await expect(table).toHaveCount(2);
  await run(pane,'設計に適用');
  const [a,b]=rows(await exportProject(page))[1].physical.film.layers;
  expect(a.name).toBe('High, 1');
  expect(a.dispersion).toEqual([[400,2.16,0],[720,2.05,0]]);
  expect(a.variable).toBe(true);expect(b.thicknessNm).toBe(110);expect(b.variable).toBe(false);
});

test('wavelength by angle map has an independent FP64 readout, targets stay in co-film',async({page})=>{
  const pane=await open(page,'Dielectric Mirror 12 Layers','薄膜特性');
  const field=(name:string)=>pane.getByLabel(name,{exact:true});
  const set=async(name:string,value:string)=>{
    const input=field(name);
    await input.fill(value);await input.press('Tab');
  };
  await field('横軸').selectOption('map');
  await field('計算').selectOption('gpu');
  await set('波長の上限','700');
  await set('波長点数','161');
  await field('表示量').selectOption('rs');
  const status=pane.locator('[data-film-backend]');
  await expect(status).toContainText('161 × 81',{timeout:25000});
  console.log('Film map',await status.textContent());
  const backend=await status.getAttribute('data-film-backend');
  expect(['cpu','webgpu']).toContain(backend);
  if(backend==='webgpu')await expect(status).toContainText('Δ FP64');
  else expect(await status.textContent()).toMatch(/cpu · .+/);
  const canvas=pane.locator('.po-band canvas');
  await expect(canvas).toHaveAttribute('width','161');
  await canvas.click();
  const probe=pane.locator('[data-film-probe]');
  await expect(probe).toContainText('550 nm · 40° · FP64');
  await set('入射角','25');
  await expect(probe).toContainText('550 nm · 25° · FP64');
  await expect(pane.locator('.po-values').first()).toContainText('98.998%');
  await shot(pane,'film-map');
  await set('読取波長','557.52');
  await set('入射角','25.2');
  await expect(probe).toContainText('557.52 nm · 25.2° · FP64');
  await expect(button(pane,'この点を目標に追加')).toHaveCount(0);
  await expect(button(pane,'設計に適用')).toHaveCount(0);
  await field('計算').selectOption('cpu');
  await expect(status).toHaveAttribute('data-film-backend','cpu');
  await set('角度点数','700');
  await expect(pane.getByRole('alert')).toContainText('65,536');
  await expect(canvas).toHaveCount(0);
  expect(design(await exportProject(page)).physicalOptics.filmDesign).toEqual(design(sample('Dielectric Mirror 12 Layers')).physicalOptics.filmDesign);
});
test('an invalid trace budget cannot be committed by the fast validation path',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens');
  const samples=pane.getByLabel('光線数',{exact:true});
  await samples.fill('0');await samples.press('Tab');
  await button(pane,'設計に適用').click();
  await expect(pane.locator(':scope > [role=alert]')).toBeVisible();
  const data=await exportProject(page);
  expect(design(data).physicalOptics.emitter.samples).toBeGreaterThan(0);
});

test('12-layer mirror retains its substrate, reflects to the entrance side and shows a stop band',async({page})=>{
  const settings=await open(page,'Dielectric Mirror 12 Layers','薄膜設定');
  await expect(settings.getByRole('table',{name:'膜の構成'}).locator('tbody tr')).toHaveCount(12);
  const pane=await show(page,'薄膜特性');
  await expect(pane.locator('.po-plot svg')).toBeVisible();
  const readout=pane.locator('[data-film-probe]');
  await expect(readout).toContainText('550 nm · 0°');
  await shot(pane,'mirror');
  await pane.getByLabel('横軸',{exact:true}).selectOption('angle');
  const angle=pane.getByLabel('入射角',{exact:true});
  await angle.fill('25');
  await angle.press('Tab');
  await expect(readout).toContainText('550 nm · 25°');
  await expect(pane.locator('.po-values').first()).toContainText('98.998%');
  await shot(pane,'mirror-angle');
  const wavelength=pane.getByLabel('読取波長',{exact:true});
  await wavelength.fill('557.52');
  await wavelength.press('Tab');
  await expect(readout).toContainText('557.52 nm · 25°');
  await pane.locator('.po-plot svg').click();
  await expect(readout).not.toContainText('25°');
  await detect(await show(page,'受光分布'));
  const p=await exportProject(page);
  expect(rows(p)[1].physical.film.backing).toEqual({n:1.52,k:0});
});

test('joint KKT fit moves physical variables and a lens radius without changing the fixed layers',async({page})=>{
  const pane=await open(page,'Multilayer AR Lens','薄膜設定');
  // Authoring flags arrive from co-film. Only the first layer is unlocked.
  const sampleFilm=sample('Multilayer AR Lens');
  for(const l of rows(sampleFilm)[1].physical.film.layers.slice(1))l.variable=false;
  await load(page,sampleFilm);
  await expect(pane.getByRole('table',{name:'膜の構成'}).locator('tbody tr td:last-child')).toHaveText(['V','','']);
  await pane.getByLabel('V の膜厚',{exact:true}).check();
  await run(pane,'設計に適用');
  const installed=await exportProject(page);
  const film=rows(installed)[1].physical;
  expect(film.fit).toEqual(['coating']);
  const records=[];
  for(const name of ['Multilayer AR Lens','Linear Grating Spectrum','Polarizers and Quarter Wave Plate']) {
    const input=name==='Multilayer AR Lens'?installed:sample(name);
    const doc=input.project??input;
    const r=rows(input);
    const goal=(id:number,operand:string,target:number,args:any={},weight=1)=>({
      operand,id,enabled:true,configId:'1',weight,sqpRole:'objective',op:'=',target,tol:0,current:null,status:'Pending',
      param1:'',param2:'',param3:'',param4:'',param5:'',fieldScope:'DEFAULT',wavelengthScope:'PRIMARY',...args
    });
    if(name==='Multilayer AR Lens'){
      r[1].lensCellControls={radius:{mode:'V'}};
      r[1].physical.film.layers[0].thicknessNm=75;
      doc.systemRequirements=[goal(1,'FILM_R',.0006282537947685,{param1:'550',param3:'1'},1000),goal(2,'EFL',51)];
    }else if(name==='Linear Grating Spectrum'){
      r[1].physical.fit=['density'];
      doc.systemRequirements=[goal(1,'DOE_ANGLE',Math.asin(.055)*180/Math.PI,{param1:'550',param3:'1'})];
    }else{
      r[2].physical.fit=['retardance'];
      r[2].physical.plate.retardanceDeg=70;
      doc.systemRequirements=[goal(1,'RX_EFF',.25,{param1:'550',param3:'128'},100)];
    }
    await load(page,input);
    const result=await page.evaluate(async items=>{
      const w=window as any;
      const values=async()=>(await w.__cooptEvaluateCommittedRequirements(items)).map((r:any)=>[r.current,r._contribution]);
      const prev=await values();
      const run=await w.OptimizationMVP.run({method:'kkt-sqp',maxIterations:8,kktUseAutoDiff:true,
        systemRequirementsRows:items,kktRequirementsAsConstraints:true,profileConsole:false});
      const next=await values();
      return {ok:run.ok,reason:run.reason,score:run.strictValidation?.score,prev,next};
    },doc.systemRequirements);
    console.log(name,JSON.stringify(result));
    expect(result.ok).toBeTruthy();
    const fitted=await exportProject(page);
    const f=rows(fitted);
    expect(result.score).toBeLessThan(result.prev.reduce((v:number,x:number[])=>v+x[1],0)*.2);
    if(name==='Multilayer AR Lens'){
      expect(f[1].physical.film.layers.slice(1)).toEqual(film.film.layers.slice(1));
      expect(Math.abs(f[1].physical.film.layers[0].thicknessNm-75)).toBeGreaterThan(1);
      expect(Math.abs(f[1].radius-51.5)).toBeGreaterThan(.01);
    } else if (name==='Linear Grating Spectrum'){
      expect(f[1].physical.diffraction.densityLpMm).toBeCloseTo(100,3);
    } else {
      expect(f[2].physical.plate.retardanceDeg).toBeCloseTo(90,2);
    }
    records.push({name,...result});
  }
  if(proof)writeFileSync(join(proof,'joint-fit.json'),JSON.stringify(records,null,2));
});

for(const [name,distance,xz,yz,both] of [
  ['Pattern Projection',36.6,5,3,15],['LED Collimator',23.3,3,3,5],['Gaussian Laser Focus',10,1,1,1]
] as const) test('layout follows source and active detector · '+name,async({page})=>{
  await page.goto('./?coopt_analytics=off');
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).__loadAllDataObjectIntoApp);
  const doc=sample(name);
  const a=design(doc).physicalOptics;
  a.sensor.defocusMm=2;
  const shift=name==='Gaussian Laser Focus'?.03:.3;
  a.sensor.shiftXMm=shift;
  a.sensor.tiltYDeg=3;
  await load(page,doc);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/}).click({timeout:6500});
  const locator=page.locator('iframe[data-coopt-window="render"]');
  const frame=(await (await locator.elementHandle())!.contentFrame())!;
  const status=frame.locator('[data-layout-kernel]').first();
  await expect(status).toContainText('枠内・受光角内',{timeout:17000});
  const snap=()=>frame.evaluate(()=>{
    const w=window as any,scene=w.scene??w.getScene?.();
    let frames=0;
    scene.traverseVisible((o:any)=>{if(o.userData?.type==='sensorFrame')frames++;});
    return {...scene.userData.surfaceLayout?.source,frames};
  });
  for(const [axis,n] of [['3D',both],['XZ',xz],['YZ',yz],['3D',both]] as const){
    await frame.getByRole('button',{name:axis==='3D'?axis:axis[0]+'-Z',exact:true}).click();
    await expect.poll(async()=>(await readRays(frame,axis)).length).toBeGreaterThan(1);
    await expect.poll(async()=>(await snap()).selected?.length).toBe(n);
    await expect(frame.locator('#threejs-canvas-container')).toHaveCSS('opacity','1',{timeout:12000});
    const obs=await snap();
    expect(obs.frames).toBe(1);
    expect(obs.inside).toBeGreaterThan(0);
    expect(obs.sensorCornersMm[0][2]).not.toEqual(obs.sensorCornersMm[1][2]);
    expect((obs.sensorCornersMm[0][0]+obs.sensorCornersMm[2][0])/2).toBeCloseTo(shift,8);
    const lines=await readRays(frame,axis);
    expect(lines[0].pts[0][2]).toBeCloseTo(0,4);
    // Every fan has a ray through (or near) the S1 vertex. A translation
    // error by the finite object distance puts the bend in front of the lens.
    const nearS1=lines.some(line=>line.pts.some(p=>Math.abs(p[2]-distance)<.005));
    expect(nearS1).toBe(true);
    const end=axis==='3D'?lines[0].pts.at(-1)!:null;
    if(end){
      const z=(obs.sensorCornersMm[2][2]+obs.sensorCornersMm[0][2])/2;
      expect(end[2]+(end[0]-shift)*Math.tan(3*Math.PI/180)).toBeCloseTo(z,3);
    }
    if(name==='Pattern Projection'&&axis==='XZ'){
      expect(obs.selected.map((q:any)=>q.pointNumber)).toEqual([6,7,8,9,10]);
      expect(new Set(lines.map(line=>line.pts[0][0].toFixed(3))).size).toBe(5);
    }
    if(axis!=='YZ')await shot(locator,'layout-'+name.split(' ')[0]+'-'+axis);
  }
});

for(const [name,label,factor,plane] of [
  ['Kinoform 8 Levels','reliefScale',500,'XZ'],
  ['Linear Grating Spectrum','reliefScale',250,'YZ'],
  ['Multi-zone Asphere Optimization Start','sagScale',2,'YZ']
] as const) test('layout has relief geometry and unchanged ray coordinates · '+name,async({page})=>{
  await page.goto('./?coopt_analytics=off');
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).__loadAllDataObjectIntoApp);
  await load(page,sample(name));
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/}).click({timeout:6000});
  const locator=page.locator('iframe[data-coopt-window="render"]');
  const frame=(await (await locator.elementHandle())!.contentFrame())!;
  const opt=frame.getByRole('button',{name:'オプション',exact:true});
  const status=frame.locator('[data-layout-kernel]').first();
  const mode=async(name:string,axis:string)=>{
    await frame.getByRole('button',{name,exact:true}).click({timeout:6500});
    await expect.poll(async()=>(await readRays(frame,axis)).length).toBeGreaterThan(1);
    await expect(frame.locator('#threejs-canvas-container')).toHaveCSS('opacity','1',{timeout:12000});
  };
  const geom=()=>frame.evaluate(()=>{
    const w=window as any,scene=w.scene??w.getScene?.(),camera=w.camera??w.getCamera?.();
    const h={min:Infinity,max:-Infinity,n:0,parts:[] as string[]};
    scene.traverseVisible((o:any)=>{
      const d=o.userData??{};
      if(!o.layers.test(camera.layers)|| d.isRayLine)return;
      if(!(d.surfaceIndex0===1||(d.surfaceIndex===2&&d.type==='surfaceProfile')))return;
      const a=o.geometry?.getAttribute('position');
      if(!a)return;
      h.parts.push(d.type);
      for(let j=0;j<a.count;j++){
        const p=o.localToWorld(new w.THREE.Vector3().fromBufferAttribute(a,j));
        h.min=Math.min(h.min,p.z);h.max=Math.max(h.max,p.z);h.n++;
      }
    });
    return {...h,extent:h.max-h.min};
  });
  await expect(status).toContainText('nm',{timeout:12000});
  await expect.poll(async()=>(await readRays(frame)).length).toBeGreaterThan(1);
  const initial=await geom();
  const beam=await readRays(frame);
  console.log('initial',name,initial,beam.length);
  expect(initial.extent).toBeGreaterThan(.00001);
  await opt.click();
  await frame.locator('#layout-'+label).selectOption(String(factor),{timeout:5000});
  await expect(status).toContainText('×'+factor);
  await expect.poll(async()=>(await geom()).extent).toBeGreaterThan(initial.extent*factor*.95);
  const three=await geom();
  expect(three.extent).toBeCloseTo(initial.extent*factor,4);
  await opt.click();
  await expect.poll(async()=>await readRays(frame)).toEqual(beam);
  const id=label==='sagScale'?'zones':plane==='XZ'?'kinoform':'grating';
  const getHeight=()=>frame.evaluate(()=>{
    const w=window as any,c=w.camera??w.getCamera?.();
    return (c.top-c.bottom)/c.zoom;
  });
  const zoom=async()=>{
    const h=await getHeight();
    await opt.click();
    await frame.locator('#layout-fit-face').selectOption('1');
    await expect.poll(getHeight).toBeLessThan(h*.7);
  };
  await zoom();
  if(id==='grating') {
    const ring=await frame.evaluate(()=>{
      const w=window as any,scene=w.scene??w.getScene?.();
      let n=0;
      scene.traverseVisible((o:any)=>{
        if(o.userData?.type==='semidiaRing'&&o.userData.surfaceIndex0===1)
          n=Math.max(n,o.geometry.getAttribute('position').count);
      });
      return n;
    });
    expect(ring).toBeGreaterThan(1500);
  }
  await shot(locator,'layout-'+id+'-3d');
  await mode(plane[0]+'-Z',plane);
  const cross=await geom();
  console.log('cross',name,cross);
  expect(cross.extent).toBeCloseTo(three.extent,4);
  await zoom();
  await shot(locator,'layout-'+id+'-section');
  const h=await getHeight();
  await frame.getByRole('button',{name:'全体表示',exact:true}).click();
  await expect.poll(getHeight).toBeGreaterThan(h*1.4);
});
