import { expect, test } from '@playwright/test';
import { exportProject } from './lens-sheet-helpers';

test.use({locale:'ja-JP'});

const samples = [
  {name:'JPA1981042208_ex1.json', count:3, max:21.633},
  {name:'Cooke Triplet Start.json', count:1, max:21.633},
  {name:'Double Gauss Optimization Start.json', count:1, max:21.633},
  {name:'Double Gauss F2 Reference Start.json', count:1, max:50*Math.tan(Math.PI/9)},
  {name:'WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json', count:3, max:21.633},
  {name:'US3834556_RETROFUCUS WIDE-ANGLE LENS SYSTEM_1／3.5.json', count:1, max:1.0037071704864502},
];

test('published samples load sequentially, retain eight image heights and round-trip the retrofocus lens', async ({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(()=>{
    const w=window as any;
    // Invoke the real autosave action between saving the new project and
    // swapping the visible tables. Do not rely on the five-second timer.
    w.testedMidLoadSave=false;
    window.addEventListener('coopt:loaded-file-updated',()=>{
      if(!w.__cooptFileLoadInProgress)return;
      const loaded=w.loadSystemConfigurations().configurations[0];
      const previous=w.getObjectRows(w.tableObject);
      const oldHeight=Number(previous?.at(-1)?.yHeightAngle);
      const newHeight=Number(loaded.object.at(-1).yHeightAngle);
      if(oldHeight===21.633 && newHeight<2) {
        w.ConfigurationManager.saveCurrentToActiveConfiguration();
        w.testedMidLoadSave=true;
      }
    });
  });
  const bar=page.getByRole('menubar'), menu=page.getByRole('menu');
  const development=await page.locator('script[src*="@vite/client"]').count();
  for(const {name,count,max} of samples){
    await bar.getByRole('button',{name:'ファイル',exact:true}).click();
    await menu.getByRole('button',{name:/^サンプル/}).click();
    if(!development) {
      const published=[...samples.map(s=>s.name),'Afocal Telescope.json','Interferogram Two Paths.json',
        'Fizeau_Interferometer.json','Mach-Zehnder Interferometer.json','Multi-zone Asphere Optimization Start.json',
        'Multilayer AR Lens.json','Dielectric Mirror 12 Layers.json','Polarizers and Quarter Wave Plate.json','Kinoform 8 Levels.json','Gaussian Laser Focus.json','Linear Grating Spectrum.json','LED Collimator.json','Pattern Projection.json'].sort();
      const entries=menu.getByRole('button',{name:/\.json$/});
      await expect(entries).toHaveCount(published.length);
      expect((await entries.allTextContents()).map(s=>s.trim()).sort()).toEqual(published);
    }
    const previousLoad = await page.evaluate(() => Number((window as any).__cooptFileLoadSessionId ?? 0));
    await menu.getByRole('button',{name,exact:true}).click();
    await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
    // A new configuration is stored before its field and lens tables are replaced.
    // Consecutive samples may have the same configuration count.
    await page.waitForFunction(previous => {
      const w = window as any;
      return w.__cooptFileLoadSessionId > previous && !w.__cooptFileLoadInProgress;
    }, previousLoad);
    expect(await page.evaluate(()=>window.loadSystemConfigurations().configurations.length)).toBe(count);
    if (name === 'Double Gauss F2 Reference Start.json') {
      const c=await page.evaluate(()=>window.loadSystemConfigurations().configurations[0]);
      expect(c.name).toBe('Double Gauss F2 Reference Start');
      expect(Number(c.opticalSubsystems[0].rows[1].abbe)).toBeCloseTo(59.3,8);
    }
    if (name === 'Double Gauss Optimization Start.json') {
      const c = await page.evaluate(()=>window.loadSystemConfigurations().configurations[0]);
      expect(c.name).toBe('Double Gauss Optimization Start');
      expect(c.opticalSubsystems[0].name).toBe('Double Gauss · 50 mm F/2 · 21.633 mm');
      const surfaces=c.opticalSubsystems[0].rows;
      expect([1,3,4,7,8,10].map(i=>surfaces[i].material)).toEqual(
        ['LAL61','N-F2','PBM4','N-LAK10','N-SF11','L-BSL7']);
      expect([1,3,4,7,8,10].map(i=>surfaces[i].lensCellControls?.material?.mode==='V')).toEqual(
        [true,true,true,true,true,false]);
      expect(surfaces[6].lensCellControls.semidia.mode).toBe('V');
      expect(Number(surfaces[6].semidia)).toBeCloseTo(8.206012058056714,8);
      expect(surfaces.slice(1,10).every((r:any)=>!r.lensConstraints)).toBe(true);
      expect(surfaces[10].lensConstraints).toEqual({
        radius:{min:-116.849164,max:-84.98121},thickness:{min:4.116913,max:5.438391},
      });
      expect(surfaces[11].lensConstraints.radius).toEqual({min:-36.899736,max:-26.836172});
      const limits=await page.evaluate(()=>(window as any).loadSystemRequirementsTableData());
      expect(limits.find((q:any)=>q.operand==='FNO_IMG')).toMatchObject({
        enabled:true,op:'=',target:'2',sqpRole:'constraint',
      });
      expect(limits.filter((q:any)=>q.operand==='DIST').map((q:any)=>[q.op,Number(q.target),q.sqpRole]))
        .toEqual([['<=',1.5,'constraint'],['>=',-1.5,'constraint']]);
      const last=c.opticalSubsystems[0].rows[11];
      expect(last.lensCellControls.thickness).toEqual({mode:'S',kind:'focus'});
      expect(Number(last.thickness)).toBeCloseTo(25.06183774890735,9);
      const table=await page.evaluate(rows=>(window as any).__cooptEvaluateCommittedRequirements(rows),limits);
      expect(table.filter((r:any)=>r.sqpRole==='constraint').map((r:any)=>r.status)).toEqual(Array(6).fill('OK'));
      expect(table[2].param4).toBe('256');
      expect(table[2].current).toBeCloseTo(524.9185354073734,5);
    }
    const fields=await page.evaluate(()=>{
      const w=window as any;
      return [w.getObjectRows(w.tableObject),...w.loadSystemConfigurations().configurations.flatMap(c=>[c.object,c.fieldSets[0].rows])];
    });
    for(const rows of fields){
      expect(rows).toHaveLength(8);
      for(const [i,r] of rows.entries()){
        expect(r.position).toBe('ImageHeight');
        expect(r.enabled).not.toBe(false);
        expect(Number(r.xHeightAngle)).toBe(0);
        expect(Number(r.yHeightAngle)).toBeCloseTo(max*i/7,8);
      }
    }
  }

  expect(await page.evaluate(()=>(window as any).testedMidLoadSave)).toBe(true);
  const saved=await exportProject(page);
  const c=saved.configurations.configurations[0], rows=c.opticalSubsystems[0].rows;
  expect(rows).toHaveLength(17);
  expect(Number(rows[1].radius)).toBe(1.6253);
  expect(Number(rows[4].semidia)).toBe(0.35);
  expect(Number(rows[9].semidia)).toBeCloseTo(0.21974537923,10);
  expect(rows[9]['object type']).toBe('Stop');
  expect(c.object).toEqual(c.fieldSets[0].rows);
  expect(await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'round-trip.json'}),saved)).toBeTruthy();
  await bar.getByRole('button',{name:'表示',exact:true}).click();
  await menu.getByRole('button',{name:'光学配置',exact:true}).click();
  const frame=(await (await page.locator('iframe[data-coopt-window="render"]').elementHandle())!.contentFrame())!;
  await frame.getByRole('button',{name:'Y-Z',exact:true}).click();
  const read=()=>frame.evaluate(()=>{
    const w=window as any, scene=w.scene??w.getScene?.(),camera=w.camera??w.getCamera?.();
    const rays:{field:number,chief:boolean,y:number,z:number,stop:number,s4:number}[]=[];
    scene?.traverseVisible(line=>{
      if(!line.userData.isRayLine || !line.layers.test(camera.layers))return;
      const a=line.geometry.getAttribute('position');
      for(const span of line.userData.raySpans){
        const id=String(span.objectId);
        const point=(i:number)=>line.localToWorld(new w.THREE.Vector3().fromBufferAttribute(a,span.start+i));
        const image=point(span.count-1);
        rays.push({field:Number(id.match(/-obj(\d+)/)?.[1]),chief:id.startsWith('chief-'),
          y:image.y,z:image.z,stop:point(9).y,s4:point(4).y});
      }
    });
    return rays;
  });
  await expect.poll(async()=>(await read()).length,{timeout:15000}).toBe(56);
  const rays=await read();
  for(const [i,field] of c.object.entries()){
    const fan=rays.filter(r=>r.field===i);
    expect(fan).toHaveLength(7);
    expect(fan.find(r=>r.chief)?.y).toBeCloseTo(field.yHeightAngle,5);
    for(const ray of fan){
      expect(ray.z).toBeCloseTo(3.530565396345221,5);
      expect(Math.abs(ray.s4)).toBeLessThanOrEqual(0.350001);
      expect(Math.abs(ray.stop)).toBeLessThanOrEqual(Number(rows[9].semidia)+1e-6);
    }
  }
});

test('opening a file while the lens table mounts waits for its renderer', async ({page})=>{
  const errors:string[]=[];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('dialog', d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  await expect(lens).toBeVisible();
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('menu').getByRole('button',{name:'開く…',exact:true}).click();
  const picker = await chooser;
  await page.evaluate(() => new Promise<void>(resolve => {
    window.dispatchEvent(new Event('focus'));
    setTimeout(resolve, 0);
  }));
  expect(await picker.element().evaluate(el => el.isConnected)).toBe(true);
  await picker.setFiles('Examples/'+samples.find(s=>s.name.startsWith('US383'))!.name);
  await expect.poll(() => picker.element().evaluate(el => el.isConnected)).toBe(false);
  const rows=lens.locator('tr[data-subsystem-surface]');
  await expect(rows).toHaveCount(17);
  await expect(rows.nth(1)).toContainText('1.6253');
  await expect(rows.nth(9)).toContainText('ストップ面');
  const saved=await exportProject(page);
  expect(saved.configurations.configurations[0].opticalSubsystems[0].rows).toHaveLength(17);
  expect(saved.object).toHaveLength(8);
  expect(errors).toEqual([]);
});

test('published multi-zone sample opens from File with its four targets and four independent variables',async({page})=>{
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const menu=page.getByRole('menu');
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  await menu.getByRole('button',{name:/^サンプル/}).click();
  await menu.getByRole('button',{name:'Multi-zone Asphere Optimization Start.json',exact:true}).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
  await page.waitForFunction(()=>{
    const w=window as any;
    return !w.__cooptFileLoadInProgress &&
      w.loadSystemConfigurations()?.configurations?.[0]?.name==='Multi-zone Asphere Optimization Start';
  });
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await expect(page.locator('#table-system-requirements')).toBeVisible();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.length===4);
  const state=await page.evaluate(()=>{
    const w=window as any,g=w.loadSystemConfigurations().configurations[0].opticalSubsystems[0];
    return {join:g.rows[1].shape.base.zones[1].innerMm,thickness:g.rows[2].lensCellControls?.thickness?.mode,
      variables:g.surfaceV1.optimization.variables.map(v=>v.id),targets:w.systemRequirementsEditor.getData().map(r=>r.operand)};
  });
  expect(state).toEqual({join:1.2,thickness:'V',variables:['demo-s1.base.zone.z1.c','demo-s1.base.zone.z2.c','demo-s1.base.zone.z2.k','demo-s1.base.zone.z2.innerMm'],
    targets:['ZONE_POWER','ZONE_ADD','LENS_DPTR','DEFOCUS_DPTR']});
});
