import { test, expect } from '@playwright/test';

test.use({ locale: 'ja-JP', launchOptions: {args:['--disable-webgl']} });

test.beforeEach(async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => typeof window.OpticsChart?.render==='function');
});

test('independent panels, clipping, missing samples and JSON snapshots', async ({page}) => {
  const a=await page.evaluate(async () => {
    const host=document.createElement('div');
    host.style.cssText='position:fixed;inset:0;width:800px;height:500px;z-index:9999';
    document.body.appendChild(host);
    const series=Array.from({length:4},(_,i)=>({
      x:[-1,-0.65,null,0.65,1],y:[0,0,null,0,0],
      xaxis:'x'+(i?i+1:''),yaxis:'y'+(i?i+1:''),name:'ray',type:'scatter',
      mode:'lines',line:{color:'#f00000',width:3}
    }));
    const settings:any={grid:{rows:2,columns:2,pattern:'independent'},showlegend:false};
    for(const item of series) for(const key of [item.xaxis,item.yaxis])
      settings[key[0]+'axis'+key.slice(1)]={range:[-1,1],showticklabels:false,showgrid:false};
    await window.OpticsChart.render(host,series,settings);
    const canvas=host.querySelector('canvas')!;
    const ctx=canvas.getContext('2d')!;
    const image=ctx.getImageData(0,0,canvas.width,canvas.height);
    const quadrants=[0,0,0,0];let bridgePixels=0;
    for(let i=0;i<image.data.length;i+=4){
      if(image.data[i]>220&&image.data[i+1]<32&&image.data[i+2]<32){
        const x=i/4%image.width,y=Math.floor(i/4/image.width);
        quadrants[+(x>image.width*.53)+2*+(y>image.height*.46)]++;
        if(Math.abs(x/image.width-.31)<.05 || Math.abs(x/image.width-.74)<.05)bridgePixels++;
      }
    }
    const module=await import(new URL('src/commands/workflow-view.mjs',document.baseURI).href);
    const snapshot=module.snapshot(document,true);
    window.OpticsChart.purge(host);
    return {quadrants,bridgePixels,rows:snapshot.plots[0].data.length,sample:snapshot.plots[0].data[1].y[2],
      png:snapshot.images.some((i:any)=>i.png.startsWith('data:image/png')),cleared:!host.children.length};
  });
  expect(a.quadrants.every(n=>n>20)).toBe(true);
  expect(a).toMatchObject({bridgePixels:0,rows:4,sample:null,png:true,cleared:true});
});

test('surface rotation, reset, heatmap orientation, visibility and resize',async({page})=>{
  await page.evaluate(async()=>{
    const el=document.createElement('div');
    el.id='optical-test';
    el.style.cssText='position:fixed;left:0;top:0;width:600px;height:450px;z-index:2147483000';
    document.body.appendChild(el);
    await window.OpticsChart.render(el,[{type:'surface',z:[[1,2,3],[2,6,2],[1,0,2]]}],{});
  });
  const canvas=page.locator('#optical-test canvas');
  const pixels=()=>canvas.evaluate((c:HTMLCanvasElement)=>c.toDataURL());
  const initial=await pixels();
  await page.mouse.move(290,250);await page.mouse.down();await page.mouse.move(195,190);await page.mouse.up();
  await expect.poll(async()=>await pixels()!==initial).toBe(true);
  await canvas.dblclick();
  await expect.poll(async()=>await pixels()===initial).toBe(true);
  const colors=await page.evaluate(async()=>{
    await window.OpticsChart.render('optical-test',[{type:'heatmap',z:[[0,0],[1,1]],colorscale:[[0,'#0000ff'],[1,'#ff0000']],zsmooth:false}],{});
    const ctx=document.querySelector<HTMLCanvasElement>('#optical-test canvas')!.getContext('2d')!;
    return [100,320].map(y=>Array.from(ctx.getImageData(240*devicePixelRatio,y*devicePixelRatio,1,1).data));
  });
  expect(colors).toEqual([[255,0,0,255],[0,0,255,255]]);
  await page.evaluate(async()=>{
    const el=document.getElementById('optical-test')!;
    el.style.width='400px';
    await window.OpticsChart.render(el,[{name:'blue',x:[1,2],y:[2,3]}],{});
  });
  await expect.poll(()=>canvas.evaluate(c=>c.clientWidth)).toBe(400);
  await canvas.click({position:{x:26,y:16}});
  await expect(canvas).toHaveAttribute('data-series','0');
  await canvas.click({position:{x:26,y:16}});
  await expect(canvas).toHaveAttribute('data-series','1');
  await page.evaluate(()=>document.documentElement.classList.add('dark-mode'));
  await expect.poll(()=>canvas.evaluate((c:HTMLCanvasElement)=>c.getContext('2d')!.getImageData(2,2,1,1).data[0])).toBeLessThan(60);
});

test('glass map opens in a separate document and reports selected Abbe region',async({page})=>{
  const popup=page.waitForEvent('popup');
  await page.evaluate(async()=>{
    const map=await import(new URL('data/glass-map.ts',document.baseURI).href);
    map.openGlassMapWindow((region:any)=>{(window as any).__region=region;});
  });
  const pop=await popup;
  const graph=pop.locator('#plot canvas');
  await expect(graph).toBeVisible();
  await expect.poll(()=>graph.evaluate(c=>Number(c.getAttribute('data-series')))).toBeGreaterThan(1);
  const box=(await graph.boundingBox())!;
  await pop.mouse.move(box.x+box.width*.4,box.y+box.height*.48);
  await pop.mouse.down();
  await pop.mouse.move(box.x+box.width*.65,box.y+box.height*.72);
  await pop.mouse.up();
  await pop.locator('#apply').click({timeout:4000});
  const r=await page.evaluate(()=>(window as any).__region);
  expect(r.vdMax).toBeGreaterThan(r.vdMin);
  expect(r.ndMax).toBeGreaterThan(r.ndMin);
  expect(r.vdMin).toBeGreaterThan(15);
  expect(r.vdMax).toBeLessThan(105);
});
