import { test, expect, type Locator } from '@playwright/test';

test.use({locale:'ja-JP',viewport:{width:1550,height:920}});
test('a project switch and reload preserve the tab layout and maximize restore bounds',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  const ready=()=>page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await ready();
  const top=(name:string)=>page.getByRole('menubar').getByRole('button',{name,exact:true}).click();
  const item=(name:string)=>page.getByRole('menu').getByRole('button',{name,exact:true}).click();
  const layout=()=>page.locator('.win-mdi-window').evaluateAll(windows=>windows.map(el=>{
    const e=el as HTMLElement;
    return {id:e.querySelector('.win-mdi-content')!.id,
      bounds:[e.offsetLeft,e.offsetTop,e.offsetWidth,e.offsetHeight],z:e.style.zIndex,
      maximized:e.classList.contains('is-maximized'),minimized:e.classList.contains('is-minimized')};
  }));
  const load=async(path:string)=>{
    await page.evaluate(()=>{
      (window as any).replaced=false;
      window.addEventListener('coopt:project-replaced',()=>{(window as any).replaced=true},{once:true});
    });
    await top('ファイル');
    const chooser=page.waitForEvent('filechooser');
    await item('開く…');
    await (await chooser).setFiles(path);
    await page.waitForFunction(()=>(window as any).replaced);
    await expect(page.locator('.win-statusbar')).toContainText(path.split('/').pop()!);
  };
  await top('表示');await item('光学配置');
  await top('最適化');
  await top('ウィンドウ');await item('自動整列');
  await page.locator('.win-mdi-window--system-console .win-mdi-btn').first().click();
  const render=page.locator('[data-mdi-window-id="render"]');
  const drag=async(control:Locator,dx:number,dy:number)=>{
    const b=(await control.boundingBox())!;
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
  };
  const tiled=await layout();
  await drag(render.locator('.win-mdi-resizeHandle'),-53,-31);
  await drag(render.locator('.win-mdi-titlebar'),27,-19);
  const arranged=await layout();
  const renderBounds=(data:typeof arranged)=>data.find(w=>w.id==='mdi-aux-render')!.bounds;
  expect(renderBounds(arranged)).toEqual(renderBounds(tiled).map((v,i)=>v+[27,-19,-53,-31][i]));
  expect(arranged.find(w=>w.id==='mdi-aux-system-text-window')!.minimized).toBe(true);
  await load('Examples/Cooke Triplet Start.json');
  expect(await layout()).toEqual(arranged);
  await render.getByRole('button',{name:'ウィンドウを最大化'}).click();
  const maximized=await layout();
  await load('Examples/JPA1981042208_ex1.json');
  expect(await layout()).toEqual(maximized);
  await top('表示');await item('光学配置');
  await expect(render).toHaveClass(/is-maximized/);
  const focused=await layout();
  await page.reload({waitUntil:'domcontentloaded'});
  await ready();
  await expect.poll(layout).toEqual(focused);
  await render.getByRole('button',{name:'元のサイズに戻す'}).click();
  await expect.poll(async()=>renderBounds(await layout())).toEqual(renderBounds(arranged));
  expect(await page.evaluate(()=>sessionStorage.getItem('coopt.workspace.windowLayout'))).not.toMatch(/\.json|https?:|wavelength|opticalSubsystems/);
});
