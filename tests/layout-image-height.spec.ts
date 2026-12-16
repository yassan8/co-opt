import { expect, test, type Page } from '@playwright/test';
import { editCell } from './lens-sheet-helpers';
import { readRays } from './layout-rays';
import { readFileSync } from 'node:fs';

test.use({locale:'ja-JP',viewport:{width:1500,height:930}});
const triplet = () => JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
async function sample(page:Page, model=triplet()) {
  await page.goto('./');
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(q=>window.__loadAllDataObjectIntoApp(q,{filename:'triplet.json'}),model);
}
const detectorCell=(page:Page)=>page.getByRole('gridcell',{name:'S8 開口半径 (mm)',exact:true});
const prompt=(page:Page)=>page.locator('dialog.win-mdi-prompt[open]');
const activate=async(page:Page,name:string)=>{
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
};
const sampleLayout=async(page:Page)=>{
  await activate(page,'光路図');
  const frame=(await (await page.locator('iframe[data-coopt-window="render"]').elementHandle())!.contentFrame())!;
  await expect.poll(async()=>(await readRays(frame)).filter(r=>r.chief).length).toBe(8);
  return frame;
};

async function changeFirstSurfaceToNurbs(page:Page){
  await activate(page,'光学系編集');
  const type=page.locator('.di-lens-body table:visible tbody tr[data-subsystem-surface]').nth(1).locator('td').nth(1);
  await type.dblclick();
  await type.locator('select').selectOption('NURBS H');
  await expect(type).toHaveText('NURBS H');
}

test('Cooke S1 NURBS H retains every image-height field and its stop-centred chief after reopening',async({page})=>{
  const design=triplet(),fields=design.object;
  await sample(page,design);
  const frame=await sampleLayout(page);
  const chiefs=async (view:typeof frame,axis:string)=>(await readRays(view,axis)).filter(r=>r.chief).sort((a,b)=>a.field-b.field);
  const original=await chiefs(frame,'3D');
  const inclination=(pts:number[][])=>Math.atan2(pts[1][1]-pts[0][1],pts[1][2]-pts[0][2])*180/Math.PI;
  expect(inclination(original[7].pts)).toBeCloseTo(20.398305,4);
  const verify=async (view:typeof frame,axis:string)=>{
    await expect.poll(()=>view.evaluate(()=>{
      const w=window as any;
      return (w.scene??w.getScene())?.userData.surfaceLayout;
    })).toMatchObject({domain:'stop',failed:0,faces:[1]});
    await expect.poll(async()=>(await chiefs(view,axis)).length).toBe(fields.length);
    const rays=await chiefs(view,axis);
    for(const [i,ray] of rays.entries()){
      expect(ray.field).toBe(i);
      expect(Math.hypot(...ray.pts[5].slice(0,2))).toBeLessThan(1e-5);
      expect(Math.abs(ray.pts.at(-1)![1]-fields[i].yHeightAngle)).toBeLessThan(1e-5);
      expect(Math.abs(inclination(ray.pts)-inclination(original[i].pts))).toBeLessThan(1e-5);
    }
  };
  await changeFirstSurfaceToNurbs(page);
  await verify(frame,'3D');
  await activate(page,'視野');
  await expect(page.getByText('Y像高（mm）',{exact:true}).first()).toBeVisible();
  expect(await page.evaluate(()=>(window as any).tableObject.getData())).toMatchObject(fields);
  const saved=await page.evaluate(async()=>(await (window as any).coopt.run({op:'save'})).results[0].data);
  const cfg=saved.project.configurations.configurations[0];
  expect(cfg.object).toMatchObject(fields);
  expect(cfg.fieldSets[0].rows).toMatchObject(fields);
  expect(cfg.opticalSubsystems[0].surfaceV1.pupilRule.domain).toBe('entrance');
  await sample(page,saved);
  const reopened=await sampleLayout(page);
  await reopened.getByRole('button',{name:'Y-Z',exact:true}).click();
  await verify(reopened,'YZ');
  expect(await page.evaluate(()=>window.getActiveConfiguration().object)).toMatchObject(fields);
});

test('a Cooke field with a clipped centre keeps the image height on a separate transmitted reference',async({page})=>{
  const design=triplet(),rows=design.configurations.configurations[0].opticalSubsystems[0].rows;
  [0,20.003,-77.265,-27.939,23.977,0,71.983,-20.543,0].forEach((r,i)=>{if(r)rows[i].radius=String(r);});
  await sample(page,design);
  const frame=await sampleLayout(page);
  await changeFirstSurfaceToNurbs(page);
  await activate(page,'光路図');
  const status=frame.locator('[data-layout-kernel]');
  await expect(status).toContainText('開口端の参考光線・視野 8');
  await expect(status).toHaveAttribute('title',/追跡失敗 1[\s\S]*絞り中心[\s\S]*triplet-s1/);
  for(const axis of ['3D','YZ']){
    if(axis==='YZ')await frame.getByRole('button',{name:'Y-Z',exact:true}).click();
    await expect.poll(async()=>(await readRays(frame,axis)).filter(r=>r.rim).length).toBe(1);
    const lines=await readRays(frame,axis);
    const info=await frame.evaluate(()=>{
      const w=window as any;
      return (w.scene??w.getScene()).userData.surfaceLayout;
    });
    expect(info).toMatchObject({rimFields:[8],failed:1,diagnostics:[{field:7,issue:{code:'AIM_FAILED'}}]});
    expect(info.passed+info.blocked+info.failed).toBe(info.attempted);
    expect(lines.length).toBe(info.passed+1);
    expect(lines.some(r=>r.field===7&&r.chief)).toBe(false);
    const rim=lines.find(r=>r.rim)!;
    expect(rim.field).toBe(7);
    expect(rim.pts[1][1]).toBeCloseTo(-9,4);
    expect(rim.pts[5][1]).toBeCloseTo(0.3748605,4);
    expect(rim.pts.at(-1)![1]).toBeCloseTo(21.633,4);
  }
  expect(await page.evaluate(()=>window.getActiveConfiguration().object)).toMatchObject(design.object);
});

test('launch angles at the image rim are unchanged and only a smaller image aperture warns',async({page},info)=>{
  await sample(page);
  const frame=await sampleLayout(page);
  const first=await readRays(frame);
  const slopes=(rays:typeof first)=>rays.filter(r=>r.chief).map(({pts:p})=>(p[1][1]-p[0][1])/(p[1][2]-p[0][2]));
  const detector=()=>frame.evaluate(()=>{
    const w=window as any;
    let radius=0;
    (w.scene??w.getScene?.())?.traverseVisible(line=>{
      if(line.userData.type==='semidiaRing'&&line.userData.surfaceIndex0===8){
        const a=line.geometry.getAttribute('position');
        radius=Math.hypot(a.getX(0),a.getY(0));
      }
    });
    return radius;
  });
  await activate(page,'光学系編集');
  await editCell(detectorCell(page),'21.633');
  await expect.poll(detector).toBeCloseTo(21.633,4);
  await expect(prompt(page)).toHaveCount(0);
  await expect.poll(async()=>slopes(await readRays(frame))).toEqual(slopes(first));
  expect((await readRays(frame)).find(r=>r.chief&&r.field===7)!.pts.at(-1)![1]).toBeCloseTo(21.633,4);
  await detectorCell(page).dblclick();
  const properties=page.locator('dialog.lens-cell-properties');
  await properties.locator('label.lens-cell-value input').fill('21.632');
  await properties.getByRole('button',{name:'適用'}).click();
  await expect(prompt(page)).toContainText('21.632 mm < 最大像高 21.633 mm');
  await prompt(page).screenshot({path:info.outputPath('height.png')});
  await prompt(page).locator('button[type=submit]').click();
  await expect(frame.locator('[data-image-aperture-warning]')).toContainText('最大像高');
  await expect.poll(detector).toBeCloseTo(21.632,4);
  await expect.poll(async()=>slopes(await readRays(frame))).toEqual(slopes(first));
  const fields=await page.evaluate(()=>window.getActiveConfiguration().object);
  expect(fields.at(-1)).toMatchObject({position:'ImageHeight',yHeightAngle:21.633});
  await page.locator('.app-shell__history').getByRole('button',{name:'元に戻す'}).click();
  await expect.poll(detector).toBeCloseTo(21.633,4);
  await expect(frame.locator('[data-image-aperture-warning]')).toHaveCount(0);
});

test('the aperture guard uses active radial heights, even without a drawing',async({page})=>{
  const data=triplet(),config=data.configurations.configurations[0];
  for(const fields of [data.object,config.object,config.fieldSets[0].rows]){
    Object.assign(fields[7],{xHeightAngle:-18,yHeightAngle:24});
    Object.assign(fields[6],{position:'Angle',xHeightAngle:0,yHeightAngle:65});
    Object.assign(fields[5],{enabled:false,yHeightAngle:100});
  }
  await sample(page,data);
  await activate(page,'光学系編集');
  await editCell(detectorCell(page),'30');
  await expect(prompt(page)).toHaveCount(0);
  await editCell(detectorCell(page),'29');
  await expect(prompt(page)).toContainText('29 mm < 最大像高 30 mm');
});

test('3D section defaults to 180 degrees and preserves an intentional zero',async({page})=>{
  await sample(page);
  const frame=await sampleLayout(page);
  const angle=frame.getByLabel('三次元断面の角度');
  await frame.getByRole('button',{name:'オプション',exact:true}).click();
  await expect(angle).toHaveValue('180');
  await frame.getByLabel('断面',{exact:true}).check();
  await angle.fill('0');
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('coopt.render.sectionAngleDegrees'))).toBe('0');
  await page.reload();
  const restored=page.frameLocator('iframe[data-coopt-window="render"]');
  if(!await restored.getByLabel('三次元断面の角度').isVisible())
    await restored.getByRole('button',{name:'オプション',exact:true}).click();
  await expect(restored.getByLabel('三次元断面の角度')).toHaveValue('0');
});

test('finite image heights use a single object point per field and clipping changes only the display',async({page})=>{
  await sample(page);
  const frame=await sampleLayout(page);
  await activate(page,'光学系編集');
  await editCell(page.getByRole('gridcell',{name:'S0 面間隔 (mm)',exact:true}),'10000');
  const full=()=>readRays(frame);
  await expect.poll(async()=>(await full()).filter(r=>r.chief && r.pts[1]?.[2]===10000).length).toBe(8);
  const rays=await full();
  for(let i=0;i<8;i++){
    const group=rays.filter(r=>r.field===i);
    const chief=group.find(r=>r.chief)!;
    expect(chief.pts.at(-1)![1]).toBeCloseTo(21.633*i/7,4);
    expect(Math.hypot(...chief.pts[5].slice(0,2))).toBeLessThan(1e-5);
    expect(new Set(group.map(r=>r.pts[0].join(','))).size).toBe(1);
  }
  await activate(page,'光路図');
  const button=(name:string)=>frame.getByRole('button',{name,exact:true});
  const width=()=>frame.evaluate(()=>{
    const camera=window.camera??window.getCamera?.();
    return (camera.right-camera.left)/camera.zoom;
  });
  const extent=()=>frame.evaluate(()=>{
    const w=window as any, scene=w.scene??w.getScene(), camera=w.camera??w.getCamera();
    const p=new w.THREE.Vector3();
    let max=0;
    scene.traverseVisible((line:any)=>{
      if(!line.userData.isRayLine || !line.layers.test(camera.layers))return;
      const points=line.geometry.getAttribute('position');
      for(let i=0;i<points.count;i++){
        line.localToWorld(p.fromBufferAttribute(points,i)).project(camera);
        max=Math.max(max,Math.abs(p.x),Math.abs(p.y),Math.abs(p.z));
      }
    });
    return max;
  });
  expect(await extent()).toBeLessThan(1);
  const allWidth=await width();
  await button('オプション').click();
  const first=frame.getByLabel('開始面',{exact:true}),last=frame.getByLabel('終了面',{exact:true});
  await first.selectOption('1');
  await expect.poll(async()=>(await full()).map(r=>r.pts)).toEqual(rays.map(r=>r.pts.slice(1)));
  expect(await width()).toBeLessThan(allWidth/10);
  await first.selectOption('3');
  await last.selectOption('6');
  await expect.poll(async()=>(await full()).map(r=>r.pts)).toEqual(rays.map(r=>r.pts.slice(3,7)));
  await button('オプション').click();
  for(const [mode,axis] of [['Y-Z','YZ'],['X-Z','XZ']]){
    await button(mode).click();
    await expect.poll(async()=>(await readRays(frame,axis)).filter(r=>r.chief).length).toBe(8);
    const subset=await readRays(frame,axis);
    for(const {pts} of subset){
      expect(pts.map(p=>p[2])).toEqual([10010,10015,10020,10025]);
    }
    expect(await width()).toBeLessThan(allWidth/10);
  }
  await button('3D').click();
  await button('オプション').click();
  await button('全ての面').click();
  await expect.poll(async()=>(await full()).map(r=>r.pts)).toEqual(rays.map(r=>r.pts));
  expect(await page.evaluate(()=>Number(window.getActiveConfiguration().opticalSystem[0].thickness))).toBe(10000);
});

test('Fit all and double-click fit the displayed layout without retracing or resetting the view', async ({page},info)=>{
  await sample(page);
  const frame=await sampleLayout(page);
  const button=(name:string)=>frame.getByRole('button',{name,exact:true});
  const drawing=frame.locator('#threejs-canvas-container canvas').first();
  await button('オプション').click();
  await frame.locator('#render-first-surface').selectOption('1');
  await frame.locator('#render-last-surface').selectOption('7');
  await button('オプション').click();
  for(const [mode,axis] of [['3D','3D'],['Y-Z','YZ'],['X-Z','XZ']]){
    if(mode!=='3D') await button(mode).click();
    await expect.poll(async()=>(await readRays(frame,axis)).filter(r=>r.chief&&r.pts.length===7).length).toBe(8);
    const before=await readRays(frame,axis);
    for (const action of ['button', 'double-click']) {
      await frame.evaluate(()=>{
        const w=window as any,camera=w.camera??w.getCamera(),controls=w.controls??w.getControls();
        const scene=w.scene??w.getScene();
        if(!scene.userData.renderSectionAxis)camera.position.y+=30;
        const shift=new w.THREE.Vector3(0,0,120);
        camera.zoom=3;
        camera.position.add(shift);
        controls.target.add(shift);
        camera.updateProjectionMatrix();
        controls.update();
        (w.renderer??w.getRenderer()).render(scene,camera);
        w.__beforeFit={rotation:camera.quaternion.clone(),timing:w.__cooptLastRenderTiming};
      });
      if (action === 'button') await button('全体表示').click();
      else await drawing.dblclick();
      const status=()=>frame.evaluate(()=>{
        const w=window as any,scene=w.scene??w.getScene(),camera=w.camera??w.getCamera();
        const point=new w.THREE.Vector3();
        let extent=0;
        scene.traverseVisible((line:any)=>{
          if(!line.userData.isRayLine || !line.layers.test(camera.layers))return;
          const pts=line.geometry.getAttribute('position');
          for(let i=0;i<pts.count;i++){
            line.localToWorld(point.fromBufferAttribute(pts,i)).project(camera);
            extent=Math.max(extent,Math.abs(point.x),Math.abs(point.y));
          }
        });
        return {extent,zoom:camera.zoom,same:w.__beforeFit.timing===w.__cooptLastRenderTiming,
          angle:camera.quaternion.angleTo(w.__beforeFit.rotation),range:scene.userData.layoutSurfaceRange};
      });
      await expect.poll(async()=>(await status()).zoom).toBe(1);
      const fit=await status();
      expect(fit.range).toEqual({first:1,last:7});
      expect(fit.extent).toBeGreaterThan(0.4);
      expect(fit.extent).toBeLessThan(1);
      expect(fit.angle).toBeLessThan(1e-6);
      expect(fit.same).toBe(true);
      expect(await readRays(frame,axis)).toEqual(before);
    }
    await drawing.screenshot({path:info.outputPath('fit-'+axis+'.png')});
  }
});
