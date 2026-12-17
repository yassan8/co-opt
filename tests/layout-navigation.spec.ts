import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function checkAxisTargets(page: import('@playwright/test').Page, view: import('@playwright/test').Locator) {
  const colors = { X: 'rgb(198, 58, 50)', Y: 'rgb(25, 130, 71)', Z: 'rgb(48, 92, 206)' };
  for (const key of ['X', '-X', 'Y', '-Y', 'Z', '-Z']) {
    const button = view.locator('[data-axis="' + key + '"]');
    const mark = button.locator('span');
    const color = colors[key.slice(-1) as keyof typeof colors];
    await page.mouse.move(10, 10);
    await expect(mark).toHaveCSS('border-top-color', color);
    const box = (await button.boundingBox())!;
    const glyph = await mark.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // Wait for any shared window button transitions, including transforms.
    await button.evaluate(async el => { await Promise.all(el.getAnimations({subtree:true}).map(a => a.finished)); });
    expect(await button.evaluate(el => el.matches(':hover'))).toBe(true);
    expect(await button.boundingBox()).toEqual(box);
    expect(await mark.boundingBox()).toEqual(glyph);
    await expect(mark).toHaveCSS('border-top-color', color);
    await button.focus();
    expect(await button.boundingBox()).toEqual(box);
  }
  await page.mouse.move(10, 10);
}

test.use({locale:'ja-JP',viewport:{width:1450,height:910}});
for (const canvas of [false,true]) test('3D layout axes, fit and projected grid · '+(canvas?'software':'default'),async({page})=>{
  if (canvas) await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,kind:string,...args:unknown[]){
      return kind==='webgl2'?null:Reflect.apply(get,this,[kind,...args]);
    } as typeof get;
  });
  const filename='Cooke Triplet Start.json';
  const data=JSON.parse(readFileSync('Examples/'+filename,'utf8'));
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(({data,filename})=>window.__loadAllDataObjectIntoApp(data,{filename}),{data,filename});
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  const f=(await (await host.elementHandle())!.contentFrame())!;
  const button=(name:string)=>f.getByRole('button',{name,exact:true});
  await button('3D').click();
  const view=f.locator('.layout-navigation'),grid=f.locator('canvas.layout-reference-grid');
  const state=()=>f.evaluate(()=>{
    const w=window as any,c=w.camera??w.getCamera(),s=w.scene??w.getScene(),t=w.controls??w.getControls();
    const rays:string[]=[];
    s.traverseVisible((o:any)=>{if(o.userData.isRayLine)rays.push(o.uuid);});
    return {direction:c.position.clone().sub(t.target).normalize().toArray() as number[], rays,
      zoom:c.zoom,center:t.target.toArray(),frame:[c.left,c.right,c.top,c.bottom],section:s.userData.renderSectionAxis};
  });
  await expect(view).toBeVisible();
  await expect.poll(async()=>(await state()).rays.length).toBeGreaterThan(0);
  await expect(grid).toHaveCount(0);
  await button('オプション').click();
  await f.getByRole('checkbox',{name:'基準グリッド'}).check();
  await button('オプション').click();
  await expect(grid).toHaveAttribute('data-plane','XZ');
  await button('等角表示').click();
  await expect(view.locator('.layout-axis')).toHaveCount(6);
  await checkAxisTargets(page, view);
  await page.evaluate(() => (window as any).__cooptSetDarkMode(true));
  await expect(f.locator('html')).toHaveClass(/dark-mode/);
  await checkAxisTargets(page, view);
  await page.evaluate(() => (window as any).__cooptSetDarkMode(false));
  await expect(f.locator('html')).not.toHaveClass(/dark-mode/);
  const before=await state();
  for(const [i,key] of ['X','Y','Z'].entries()){
    const control=view.locator('[data-axis='+key+']');
    await control.click();
    await expect(grid).toHaveAttribute('data-plane',['YZ','XZ','XY'][i]);
    expect((await state()).direction[i]).toBeCloseTo(1,8);
    await expect(control).toHaveAttribute('aria-pressed','true');
    await control.click();
    await expect.poll(async()=>(await state()).direction[i]).toBeCloseTo(-1,8);
    await expect(button('3D')).toHaveAttribute('aria-pressed','true');
  }
  await button('等角表示').click();
  await expect(grid).toHaveAttribute('data-plane','XZ');
  const iso=await state();
  iso.direction.forEach(v=>expect(Math.abs(v)).toBeCloseTo(1/Math.sqrt(3),8));
  expect(iso.section).toBeFalsy();
  expect(iso.rays).toEqual(before.rays);
  expect(await grid.evaluate((c:HTMLCanvasElement)=>{
    const pixels=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
    return pixels.some((v,i)=>i%4===3 && v>0);
  })).toBe(true);
  await button('全体表示').click();
  const fitted=await state();
  expect(fitted.frame).toEqual(iso.frame);
  await button('オプション').click();
  await f.getByRole('checkbox',{name:'基準グリッド'}).uncheck();
  await expect(grid).toHaveCount(0);
  await button('オプション').click();
  await button('全体表示').click();
  const clean=await state();
  expect(clean.frame).toEqual(fitted.frame);
  expect(clean.rays).toEqual(iso.rays);
  await button('X-Z').click();
  await expect(view).toHaveCount(0);
  await expect(grid).toHaveCount(0);
});

test('3D frames both Michelson arms and the relay after each section switch',async({page})=>{
  const filename='Michelson_Interferometer.json';
  const data=JSON.parse(readFileSync('Examples/'+filename,'utf8'));
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(({data,filename})=>window.__loadAllDataObjectIntoApp(data,{filename}),{data,filename});
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  const f=(await (await host.elementHandle())!.contentFrame())!;
  const button=(name:string)=>f.getByRole('button',{name,exact:true});
  const bounds=()=>f.evaluate(()=>{
    const w=window as any,c=w.camera??w.getCamera?.(),s=w.scene??w.getScene?.();
    const group=s?.getObjectByName('coopt-non-sequential-assembly');
    if(!c||!group||!group.children.some((obj:any)=>obj.userData.type==='nonSequentialRay'))return null;
    const extents:number[]=[];
    for(const obj of group.children) {
      if(obj.userData.type!=='nonSequentialComponent'||!obj.visible)continue;
      let limit=0;
      const v=c.position.clone();
      obj.traverseVisible((mesh:any)=>{
        const pts=mesh.geometry?.attributes.position;
        if(!pts)return;
        for(let i=0;i<pts.count;i++){
          v.fromBufferAttribute(pts,i).applyMatrix4(mesh.matrixWorld).project(c);
          limit=Math.max(limit,Math.abs(v.x),Math.abs(v.y));
        }
      });
      if(limit>0)extents.push(limit);
    }
    return {axis:s.userData.renderSectionAxis??'3D',components:extents.length,inside:Math.max(...extents)<1,
      scale:(c.top-c.bottom)/c.zoom};
  });
  const fitted=async(axis:string)=>{
    await expect.poll(bounds).toMatchObject({axis,components:5,inside:true});
    const before=(await bounds())!.scale;
    await button('全体表示').click();
    await expect.poll(async()=>Math.abs((await bounds())!.scale/before-1)).toBeLessThan(1e-5);
  };
  await button('3D').click();
  await fitted('3D');
  for(const section of ['X-Z','Y-Z']){
    await button(section).click();
    await expect.poll(async()=> (await bounds())?.axis).toBe(section.replace('-',''));
    await button('3D').click();
    await fitted('3D');
  }
});
