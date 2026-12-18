import { expect, test } from '@playwright/test';

test.use({locale:'ja-JP',viewport:{width:1550,height:960}});

for (const software of [false,true]) {
  test('Layout background and ray priority '+(software?'Canvas 2D':'default renderer'),async({page},info)=>{
    if (software) await page.addInitScript(()=>{
      const get=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,kind:string,...args:any[]){
        return kind==='webgl2' ? null : Reflect.apply(get,this,[kind,...args]);
      } as typeof get;
    });
    page.on('dialog',d=>d.accept());
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>(window as any).getWASMSystem?.()?.isWASMReady);
    const bar=page.getByRole('menubar'),menu=page.getByRole('menu');
    await bar.getByRole('button',{name:'ファイル',exact:true}).click();
    await menu.getByRole('button',{name:/^サンプル/}).click();
    await menu.getByRole('button',{name:/NIKKOR.*28-400/}).click();
    await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
    await page.waitForFunction(()=>(window as any).getActiveConfiguration?.()?.name?.startsWith('Wide'));
    await bar.getByRole('button',{name:'表示',exact:true}).click();
    await menu.getByRole('button',{name:'光学配置',exact:true}).click();
    const host=page.locator('iframe[data-coopt-window="render"]');
    const f=(await (await host.elementHandle())!.contentFrame())!;
    const panel=f.getByRole('button',{name:'配色',exact:true});
    const front=f.getByLabel('光線をレンズの手前に表示');
    const group=f.getByRole('group',{name:'背景色'});
    const state=()=>f.evaluate(()=>{
      const win=window as any;
      const scene=win.scene??win.getScene?.(), camera=win.camera??win.getCamera?.(), renderer=win.renderer??win.getRenderer?.();
      // The frame may have initialised Three.js before the React host is mounted.
      const container=document.querySelector('#threejs-canvas-container');
      const viewport=container?.parentElement;
      if(!scene || !camera || !renderer || !viewport || renderer.domElement.parentElement!==container)return null;
      const order:string[]=[], restore:Array<()=>void>=[];
      const rays:any[]=[];
      scene.traverseVisible((o:any)=>{
        if (!camera.layers.test(o.layers))return;
        const ray=o.userData.isRayLine;
        if (ray) rays.push(o);
        if(!ray && !(o.isMesh && o.material.transparent))return;
        const prev=o.onAfterRender;
        o.onAfterRender=function(...args:any[]){order.push(ray?'ray':'fill');prev.apply(o,args);};
        restore.push(()=>{o.onAfterRender=prev;});
      });
      try { renderer.render(scene,camera); } finally { restore.forEach(fn=>fn()); }
      return {
        backend:renderer.domElement.dataset.layoutBackend,mode:scene.userData.renderSectionAxis||'3D',
        bg:getComputedStyle(viewport).backgroundColor,rule:getComputedStyle(viewport).getPropertyValue('--ray-rule'),
        front:renderer.sortObjects && rays.every(o=>o.material.transparent&&!o.material.depthTest&&!o.material.depthWrite),
        colors:new Set(rays.map(o=>o.material.color.getHex())).size,
        first:order.indexOf('ray'),lastGlass:order.lastIndexOf('fill'),
        points:rays.map(o=>o.geometry.attributes.position.count)
      };
    });
    await expect.poll(async()=>(await state())?.colors,{timeout:20000}).toBe(8);
    await panel.click();
    await expect(front).not.toBeChecked();
    await group.getByRole('button',{name:'濃紺'}).click();
    await expect.poll(async()=>(await state())?.bg).toBe('rgb(8, 20, 38)');
    const before=await state();
    await front.check();
    await expect.poll(async()=>(await state())?.front).toBe(true);
    expect((await state())?.points).toEqual(before?.points);
    await host.screenshot({path:info.outputPath('controls.png')});
    await panel.click();
    for(const axis of ['3D','X-Z','Y-Z']){
      await f.getByRole('button',{name:axis,exact:true}).click();
      await expect.poll(state,{timeout:25000}).toMatchObject({front:true,mode:axis.replace('-',''),bg:'rgb(8, 20, 38)',rule:'#e0ecff'});
      await expect.poll(async()=>(await state())?.colors).toBeGreaterThan(0);
      const s=(await state())!;
      console.log(axis,s.backend,s.colors,s.first,s.lastGlass);
      if(software) expect(s.backend).toBe('canvas2d');
      if(s.backend==='webgl2') expect(s.first).toBeGreaterThan(s.lastGlass);
      await host.screenshot({path:info.outputPath(axis+'.png')});
    }
    await panel.click();
    await group.getByLabel('背景色を指定').fill('#e7dcc8');
    await expect.poll(async()=>(await state())?.bg).toBe('rgb(231, 220, 200)');
    await Promise.all([f.waitForNavigation({waitUntil:'domcontentloaded'}),f.evaluate(()=>location.reload())]);
    await expect.poll(async()=> (await state())?.colors,{timeout:20000}).toBeGreaterThan(0);
    await expect.poll(state).toMatchObject({front:true,bg:'rgb(231, 220, 200)'});
    await panel.click();
    await front.uncheck();
    await group.getByRole('button',{name:'テーマに合わせる'}).click();
    await expect.poll(state).toMatchObject({front:false,bg:'rgb(255, 255, 255)'});
  });
}
