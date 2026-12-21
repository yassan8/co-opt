import { expect, test, type Page } from '@playwright/test';
import { editCell } from './lens-sheet-helpers';
import {projectSurfaceShape} from '../src/analysis/surface-model.mjs';
import {saveSurfaceProject} from '../src/analysis/surface-contract.mjs';
import {selectPrescription} from '../src/analysis/surface-presets.mjs';
import { checkSectionFit, readRays } from './layout-rays';
import { readFileSync, writeFileSync } from 'node:fs';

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
  await activate(page,'光学配置');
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
  await activate(page,'光学配置');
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
  await angle.fill('75');
  await angle.clear();
  await angle.press('Tab');
  await expect(angle).toHaveValue('180');
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('coopt.render.sectionAngleDegrees'))).toBe('180');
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
  await activate(page,'光学配置');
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

// Compare the illuminated surface and the axial profiles independently of
// ray interception. Use the first vertex as the local axial origin.
const firstGeometry=async(frame:import('@playwright/test').Frame)=>frame.evaluate(()=>{
  const w=window as any, scene=w.scene??w.getScene?.(), camera=w.camera??w.getCamera?.();
  const parts:any[]=[];
  scene?.traverseVisible((o:any)=>{
    const d=o.userData??{};
    if(!o.layers.test(camera.layers))return;
    if(!(d.surfaceIndex0===1 || (d.surfaceIndex===2&&d.type==='surfaceProfile')))return;
    const a=o.geometry?.getAttribute('position');
    if(!a)return;
    const verts=Array.from({length:a.count},(_,i)=>{
      const p=o.localToWorld(new w.THREE.Vector3().fromBufferAttribute(a,i));
      return [p.x,p.y,p.z];
    });
    const z=verts.map(p=>p[2]);
    parts.push({type:d.type,axis:d.profileType,shape:d.surfaceShape,n:a.count,
      min:Math.min(...z),max:Math.max(...z),verts,
      ends:[verts[0],verts[Math.floor(a.count/2)],verts.at(-1)]});
  });
  return {parts,mode:scene?.userData.renderSectionAxis??'3D',faces:scene?.userData.surfaceLayout?.faces,
    diagnostic:document.querySelector('[data-layout-kernel]')?.textContent?.slice(0,170)};
});

test('editing NURBS H changes the already open profiles and keeps the height while switching views',async({page},info)=>{
  await sample(page);
  const frame=await sampleLayout(page);
  await changeFirstSurfaceToNurbs(page);
  await expect.poll(async()=>(await firstGeometry(frame)).faces).toEqual([1]);
  const profile=async(axis:string)=>(await firstGeometry(frame)).parts.find(d=>d.axis===axis);
  await expect.poll(async()=>(await profile('YZ'))?.max).toBeCloseTo(0,6);
  await activate(page,'光学系編集');
  await page.getByRole('button',{name:'拡張データエディタ',exact:true}).first().click();
  const editor=page.locator('.win-mdi-window--extended [data-surface-view=shape]');
  const apply=async()=>{
    await editor.getByRole('button',{name:'適用',exact:true}).click();
    await expect(editor.getByText('未適用',{exact:true})).toHaveCount(0);
    await expect(editor.locator('.sv-error')).toHaveCount(0);
  };
  await editor.getByLabel('triplet-s1.base.c',{exact:true}).fill(String(1/23));
  await apply();
  const rim=23-Math.sqrt(23*23-81);
  await expect.poll(async()=>(await profile('YZ'))?.max).toBeCloseTo(rim,5);
  await editor.getByRole('button',{name:'P 2 2',exact:true}).click();
  await editor.getByLabel('triplet-s1.d1.nurbsHeight.2.2.h',{exact:true}).fill('.65');
  await apply();
  // Uniform 6x6, degree 3, unit weights. At u=v=1/2, basis 2 is 15/32.
  const centre=.65*(15/32)**2;
  await expect.poll(async()=>(await profile('YZ'))?.ends[1][2]).toBeCloseTo(centre,5);
  await activate(page,'光学配置');
  await frame.evaluate(()=>{
    const w=window as any, original=w.drawOpticalSystemSurfaces;
    w.sampledSections=[];
    w.drawOpticalSystemSurfaces=function(options:any){
      if(options.crossSectionOnly) w.sampledSections.push(!!options.opticalSystemData[1]?.__cooptLayoutSag);
      return original.call(this,options);
    };
  });
  for(const [label,axis] of [['Y-Z','YZ'],['X-Z','XZ']]){
    await frame.getByRole('button',{name:label,exact:true}).click();
    await expect.poll(async()=> (await readRays(frame,axis)).length).toBeGreaterThan(8);
    const section=await profile(axis);
    expect(section.ends[1][2]).toBeCloseTo(centre,5);
    expect(section.max).toBeCloseTo(rim,5);
    await page.locator('[data-mdi-window-id="render"]').screenshot({path:info.outputPath('s1-'+axis+'.png')});
  }
  const passes=await frame.evaluate(()=>(window as any).sampledSections as boolean[]);
  expect(passes.length).toBeGreaterThanOrEqual(2);
  expect(passes).not.toContain(false);
});

// Cover the full matrix locally, and exercise the historically divergent paths in CI.
const profilePresets = ['Spherical','Toric','Aspheric even','Aspheric odd','Qcon',
  'Plane','Conic','Biconic','Toroidal Y','NURBS XYZ','Radial','XY','Chebyshev','Zernike RMS',
  'Forbes Qcon','Forbes Qbfs','Forbes Q2D','NURBS H'];
function profileCase(choice:string) {
  const model=triplet();
  const g=model.configurations.configurations[0].opticalSubsystems[0];
  const r=g.rows[1];
  delete r.configurationLensValues[':radius'];
  delete r.lensCellControls.radius;
  r.radius=choice==='Spherical'?23:0;
  selectPrescription(r,1,choice,g.surfaceV1);
  if(choice==='Toric')Object.assign(r,{radiusX:28,radiusY:23,axis:0});
  if(choice==='Aspheric even') r.coef1=.45/9**4;
  if(choice==='Aspheric odd') r.coef1=.45/9**3;
  if(choice==='Qcon') Object.assign(r,{qconNrad:9,coef1:.45});
  const s=r.shape;
  if(s) {
    if(choice==='NURBS XYZ'){
      for(const row of s.points) for(const p of row)p[2]=p[0]*.04+p[1]*.02;
    } else if(choice==='NURBS H') {
      const d=s.deformations[0];
      d.points[2][2][0]=.65;d.points[2][3][0]=-.25;
    } else if(choice==='Biconic')Object.assign(s.base,{cx:1/28,cy:1/23});
    else if(choice==='Conic')Object.assign(s.base,{c:1/23,k:-.15});
    else if(choice==='Toroidal Y')Object.assign(s.base,{a:1/28,b:1/23});
    else if(s.deformations?.length) {
      const d=s.deformations[0],t=d.terms[0];
      if(d.kind==='xy'||d.kind==='chebyshev')t.j=0;
      t.a=d.kind==='radial'?.35/9**4:.15;
    }
  }
  return {doc:saveSurfaceProject(model),row:r};
}
const fullProfiles=process.env.COOPT_LAYOUT_MATRIX==='1';
for(const kind of fullProfiles ? profilePresets : ['Aspheric even','Aspheric odd','Qcon','NURBS XYZ','NURBS H']) {
  test('S1 mesh accuracy '+kind,async({page},info)=>{
    const {doc,row}=profileCase(kind);
    await sample(page,doc);await activate(page,'光学配置');
    const frame=(await (await page.locator('iframe[data-coopt-window="render"]').elementHandle())!.contentFrame())!;
    // A partial mesh can be visible in the scene while the first draw is still tracing rays.
    await expect(frame.locator('#threejs-canvas-container')).toHaveCSS('opacity','1',{timeout:12000});
    const frames=[];
    for(const [label,mode] of [['3D','3D'],['Y-Z','YZ'],['X-Z','XZ']]) {
      if(label!=='3D'){
        await frame.evaluate(axis=>{
          const w=window as any;
          w.profileReady=false;
          function completed(){
            if((w.scene??w.getScene?.())?.userData.renderSectionAxis!==axis)return;
            window.removeEventListener('coopt:render-redraw-complete',completed);
            w.profileReady=true;
          }
          window.addEventListener('coopt:render-redraw-complete',completed);
        },mode);
        await frame.getByRole('button',{name:label,exact:true}).click();
        await frame.waitForFunction(()=>(window as any).profileReady,null,{timeout:12000});
      }
      await expect(frame.getByRole('button',{name:label,exact:true})).toHaveAttribute('aria-pressed','true');
      // Transfer the vertex buffer only once and validate the very snapshot used below.
      const snapshot=await firstGeometry(frame);
      expect(snapshot.mode,kind+' '+label).toBe(mode);
      frames.push(snapshot);
    }
    const kernel=await import('../rust-wasm/pkg/surface_origins.js');
    kernel.initSync({module:readFileSync('rust-wasm/pkg/surface_origins_bg.wasm')});
    const shape=projectSurfaceShape(row,1);
    expect(frames[0].parts.map(d=>d.type)).toEqual(expect.arrayContaining(['lensSurface','semidiaRing']));
    for(const {parts,mode} of frames) {
      expect(parts.some(d=>d.type==='surfaceProfile'&&(mode==='3D'||d.axis===mode))).toBe(true);
      for(const part of parts) {
        let maxError=0;
        for(const [u,v,z] of part.verts){
          // Rim coordinates in the GPU vertex buffer are float32. Evaluate on
          // the physical rim if rounding put a point just outside it.
          const r=Math.hypot(u,v);
          if(r>9+1e-6)throw Error('Unexpected aperture radius '+r);
          const k=r>9?9/r:1;
          const q=kernel.surface_v1_wasm_json(JSON.stringify({
            version:1,op:'evalXY',surfaceId:'S1',shape,x:k*u,y:k*v,order:0,
          }));
          if(!q.ok)throw Error(JSON.stringify(q.error));
          const ref=q.result.rows.find((p:any)=>p.id==='z').value;
          maxError=Math.max(maxError,Math.abs(z-ref));
        }
        expect(maxError,mode+' '+part.type+' in mm').toBeLessThan(1e-5);
      }
    }
    if(fullProfiles)writeFileSync(info.outputPath('profile.json'),JSON.stringify({row,kind,frames}));
  });
}

test('changing the active S1 clears the previous NURBS net and replaces the live cross-section',async({page})=>{
  const project=triplet(),r=project.configurations.configurations[0].opticalSubsystems[0].rows[1];
  selectPrescription(r,1,'NURBS H');
  r.shape.base.c=1/23;
  r.shape.deformations[0].points[2][2][0]=.65;
  await sample(page,saveSurfaceProject(project));
  const frame=await sampleLayout(page);
  const geometry=async()=>{
    const sections=(await firstGeometry(frame)).parts.filter(d=>d.axis==='YZ');
    return sections.map(it=>[it.ends[1][2],it.max]);
  };
  const readRow=async()=>page.evaluate(async()=>{
    const s=(await (window as any).coopt.run({op:'save'})).results[0].data;
    const g=(s.project??s).configurations.configurations[0].opticalSubsystems[0];
    const r=g.rows[1],d=r.shape?.deformations?.[0];
    return {type:r.surfType,radius:r.radius,kind:d?.kind,c:r.shape?.base?.c,h:d?.points?.[2]?.[2]?.[0]};
  });
  const rim=23-Math.sqrt(23**2-81);
  const check=async(center:number,edge:number)=>{
    const matches=async()=>{
      const m=await geometry();
      return m.length>0&&m.every(([z,r])=>Math.abs(z-center)<1e-5&&Math.abs(r-edge)<1e-5);
    };
    await expect.poll(matches,{timeout:5500}).toBe(true);
  };
  const type=page.locator('.di-lens-body table:visible tbody tr[data-subsystem-surface]').nth(1).locator('td').nth(1);
  const change=async(choice:string,confirm=true)=>{
    await type.dblclick();
    await type.locator('select').selectOption(choice);
    if(confirm)await prompt(page).locator('button[type=submit]').click();
    await expect(type).toHaveText(choice==='Spherical'?'球面':choice);
    return readRow();
  };
  await check(.65*(15/32)**2,rim);
  await frame.getByRole('button',{name:'Y-Z',exact:true}).click();
  await expect.poll(async()=>(await readRays(frame,'YZ')).length).toBeGreaterThan(8);
  await check(.65*(15/32)**2,rim);
  await activate(page,'光学系編集');
  expect(await change('XY')).toMatchObject({kind:'xy',c:1/23});
  await check(0,rim);
  expect(await change('NURBS H')).toMatchObject({kind:'nurbsHeight',c:1/23,h:0});
  await check(0,rim);
  const plain=await change('Spherical');
  expect(plain.type).toBe('Spherical');
  expect(plain.kind).toBeUndefined();
  await check(0,0);
  expect(await change('NURBS H',false)).toMatchObject({kind:'nurbsHeight',c:0,h:0});
  await check(0,0);
});

async function sagSwitchFixture(page:Page) {
  const project=triplet(),r=project.configurations.configurations[0].opticalSubsystems[0].rows[1];
  selectPrescription(r,1,'NURBS H');
  r.shape.base.c=1/23;
  r.shape.deformations[0].points[2][2][0]=.65;
  await sample(page,saveSurfaceProject(project));
  const frame=await sampleLayout(page);
  const height=async()=>{
    const z=(await firstGeometry(frame)).parts.filter(p=>p.axis==='YZ').map(p=>p.ends[1][2]);
    return z.length?Math.max(...z):null;
  };
  await expect.poll(height).toBeCloseTo(.65*(15/32)**2,5);
  const extended=async()=>{
    await activate(page,'光学系編集');
    const type=page.locator('.di-lens-body table:visible tbody tr[data-subsystem-surface]').nth(1).locator('td').nth(1);
    await type.click();
    await page.getByRole('button',{name:'拡張データエディタ',exact:true}).first().click();
    const panel=page.locator('.win-mdi-window--extended');
    const select=panel.getByRole('combobox',{name:'面形状',exact:true});
    await expect(select).toHaveValue('NURBS H');
    return {panel,select};
  };
  return {frame,height,extended};
}

test('surface refresh in 3D survives type changes through the extended editor and undo/redo',async({page})=>{
  const {height,extended}=await sagSwitchFixture(page);
  const {panel,select}=await extended();
  const choose=async(name:string)=>{
    await select.selectOption(name);
    await prompt(page).locator('button[type=submit]').click();
    await expect(select).toHaveValue(name);
  };
  await choose('Plane');
  await expect.poll(height,{timeout:6500}).toBeCloseTo(0,6);
  const undo=page.locator('.app-shell__history').getByRole('button',{name:'元に戻す'});
  await undo.click();
  await expect(select).toHaveValue('NURBS H');
  await expect.poll(height,{timeout:6500}).toBeCloseTo(.65*(15/32)**2,5);
  await page.locator('.app-shell__history').getByRole('button',{name:'やり直す'}).click();
  await expect(select).toHaveValue('Plane');
  await expect.poll(height,{timeout:6500}).toBeCloseTo(0,6);
  await choose('NURBS H');
  await panel.getByRole('button',{name:'P 2 2',exact:true}).click();
  await expect(panel.getByLabel('triplet-s1.d1.nurbsHeight.2.2.h',{exact:true})).toHaveValue('0');
  await expect.poll(height).toBeCloseTo(0,6);
});

test('surface refresh removes a former mesh when the new face cannot be evaluated and recovers after correction',async({page})=>{
  const {frame,height,extended}=await sagSwitchFixture(page);
  const {panel}=await extended();
  const setC=async(c:number)=>{
    await panel.getByLabel('triplet-s1.base.c',{exact:true}).fill(String(c));
    await panel.getByRole('button',{name:'適用',exact:true}).click();
    await expect(panel.getByText('未適用',{exact:true})).toHaveCount(0);
    await expect(panel.locator('.sv-error')).toHaveCount(0);
  };
  await setC(1/5);
  await expect(frame.locator('[data-execution]')).toHaveAttribute('data-execution','failed',{timeout:6000});
  await expect.poll(height,{timeout:1500}).toBeNull();
  await expect(frame.getByText('現在の設計を描画できません。面形状と開口を確認してください。',{exact:true}).first()).toBeVisible();
  expect((await firstGeometry(frame)).faces).toBeUndefined();
  await setC(1/23);
  await expect.poll(height).toBeCloseTo(.65*(15/32)**2,5);
});

test('surface refresh never holds a retired mesh when numeric sync is disabled',async({page})=>{
  const {frame,height,extended}=await sagSwitchFixture(page);
  const button=frame.getByRole('button',{name:'オプション',exact:true});
  await button.click();
  const live=frame.getByRole('checkbox',{name:'光学系編集と同期'});
  await live.uncheck();
  await button.click();
  const {select}=await extended();
  await select.selectOption('Spherical');
  await prompt(page).locator('button[type=submit]').click();
  await expect(select).toHaveValue('Spherical');
  await expect.poll(height,{timeout:5000}).toBeCloseTo(0,6);
  await activate(page,'光学系編集');
  await editCell(page.getByRole('gridcell',{name:'S1 曲率半径 (mm)',exact:true}).first(),'23');
  // Re-populating the field table schedules another layout request. Exercise
  // the same timer after the LDE value has changed, not just during startup.
  const radiusSent=await page.evaluate(async()=>{
    const fields=(window as any).tableObject;
    await fields.replaceData(fields.getData());
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    const payload=JSON.parse(localStorage.getItem('coopt.renderSyncRequest')||'{}');
    return Number(payload.rows?.[1]?.radius);
  });
  expect(radiusSent).toBe(0);
  await activate(page,'光学配置');
  await button.click();
  await expect(live).not.toBeChecked();
  const edge=async()=>(await firstGeometry(frame)).parts.find(p=>p.axis==='YZ')?.max;
  expect(await edge()).toBeCloseTo(0,6);
  await live.check();
  await expect.poll(edge,{timeout:6000}).toBeCloseTo(23-Math.sqrt(23**2-81),5);
});

// Compare the screen-space positions of every displayed ray and profile
// vertex. A camera zoom of 1 alone does not imply the same target or frustum.
async function sectionProjection(frame:import('@playwright/test').Frame) {
  return frame.evaluate(()=>{
    const w=window as any;
    const scene=w.scene??w.getScene(), camera=w.camera??w.getCamera();
    const controls=w.controls??w.getControls(), renderer=w.renderer??w.getRenderer();
    const {width,height}=renderer.domElement.getBoundingClientRect();
    const p=new w.THREE.Vector3();
    const xy:number[]=[];
    let rays=0,profiles=0;
    camera.updateMatrixWorld(true);
    scene.traverseVisible((object:any)=>{
      if(!object.layers.test(camera.layers))return;
      if(object.userData.isRayLine)rays++;
      else if(object.userData.type==='surfaceProfile')profiles++;
      else return;
      const vertices=object.geometry.getAttribute('position');
      for(let i=0;i<vertices.count;i++){
        object.localToWorld(p.fromBufferAttribute(vertices,i)).project(camera);
        xy.push((1+p.x)*width/2,(1-p.y)*height/2);
      }
    });
    return {axis:scene.userData.renderSectionAxis,xy,width,height,rays,profiles,
      zoom:camera.zoom,span:(camera.right-camera.left)/camera.zoom,target:controls.target.toArray()};
  });
}

test('section buttons match Fit all for the visible profiles and rays',async({page},info)=>{
  const special=process.env.COOPT_FIT_FREEFORM==='1';
  await sample(page,special?profileCase('NURBS H').doc:triplet());
  const frame=await sampleLayout(page);
  const button=(name:string)=>frame.getByRole('button',{name,exact:true});
  const report=[];
  for (const crop of [false,true]) {
    if(crop){
      await button('オプション').click();
      await frame.locator('#render-first-surface').selectOption('1');
      await frame.locator('#render-last-surface').selectOption('7');
      await button('オプション').click();
      await expect.poll(async()=>(await readRays(frame,'YZ')).some(r=>r.pts.length===7)).toBe(true);
    }
    for(const name of ['X-Z','Y-Z']){
      const axis=name.replace('-','');
      if(!process.env.COOPT_FIT_PLAIN)await frame.evaluate(()=>{
        const w=window as any, camera=w.camera??w.getCamera(),controls=w.controls??w.getControls();
        // A new section must fit even when the previous view was magnified and panned.
        camera.zoom=2.4;
        camera.position.z+=20;
        controls.target.z+=20;
        camera.updateProjectionMatrix();
        controls.update();
      });
      await button(name).click();
      await expect.poll(async()=>(await readRays(frame,axis)).length).toBeGreaterThan(0);
      const before=await sectionProjection(frame);
      expect(before.axis).toBe(axis);
      expect(before.rays).toBeGreaterThan(0);
      expect(before.profiles).toBeGreaterThan(0);
      if(process.env.COOPT_FIT_EVIDENCE)await page.locator('[data-mdi-window-id="render"]').screenshot({path:info.outputPath(axis+'-'+Number(crop)+'-section.png')});
      await button('全体表示').click();
      const after=await sectionProjection(frame);
      expect(after.xy.length).toBe(before.xy.length);
      let maxPx=0;
      for(let i=0;i<after.xy.length;i+=2)maxPx=Math.max(maxPx,Math.hypot(after.xy[i]-before.xy[i],after.xy[i+1]-before.xy[i+1]));
      report.push({axis,crop,rays:before.rays,profiles:before.profiles,vertices:before.xy.length/2,
        size:[before.width,before.height],zoom:before.zoom,spanMm:[before.span,after.span],
        targets:[before.target,after.target],maxPx});
      if(process.env.COOPT_FIT_EVIDENCE){
        writeFileSync(info.outputPath('fit.json'),JSON.stringify(report,null,2));
        await page.locator('[data-mdi-window-id="render"]').screenshot({path:info.outputPath(axis+'-'+Number(crop)+'-fit.png')});
      }
      expect.soft(maxPx,axis+' / '+(crop?'S1–7':'full')).toBeLessThan(.1);
    }
  }
});

test('resizing an auto-fit section keeps the whole drawing and respects a later manual zoom', async({page})=>{
  await sample(page,triplet());
  const frame=await sampleLayout(page);
  await frame.getByRole('button',{name:'Y-Z',exact:true}).click();
  await expect.poll(async()=>(await readRays(frame,'YZ')).length).toBeGreaterThan(0);
  const handle=page.locator('[data-mdi-window-id="render"] .win-mdi-resizeHandle');
  const resize=async(dx:number)=>{
    const b=(await handle.boundingBox())!;
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+dx,y,{steps:4});
    await page.mouse.up();
  };
  const initial=await sectionProjection(frame);
  await resize(-265);
  await expect.poll(async()=>(await sectionProjection(frame)).width).toBeLessThan(initial.width-100);
  await checkSectionFit(frame,'YZ');
  const fit=await sectionProjection(frame);
  await frame.evaluate(()=>{
    const w=window as any,camera=w.camera??w.getCamera(),controls=w.controls??w.getControls();
    camera.zoom=2;
    camera.position.z+=15;
    controls.target.z+=15;
    camera.updateProjectionMatrix();
    controls.update();
  });
  await resize(125);
  const panned=await sectionProjection(frame);
  expect(panned.width).toBeGreaterThan(fit.width+50);
  expect(panned.zoom).toBe(2);
  expect(panned.target[2]).toBeCloseTo(fit.target[2]+15,7);
});
