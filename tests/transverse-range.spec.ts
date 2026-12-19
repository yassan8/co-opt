import {test,expect} from '@playwright/test';
import {expandedTriplet} from './expanded-triplet';

test.use({locale:'ja-JP'});
test('transverse fan range clips only the display and survives a fresh analysis', async({page},info)=>{
  await page.addInitScript(()=>{
    const write=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(this:CanvasRenderingContext2D, text, x, y, maxWidth){
      if(String(text).startsWith('±')&&text.endsWith(' mm')) this.canvas.dataset.rayFanScale=text;
      if(maxWidth===undefined) write.call(this,text,x,y); else write.call(this,text,x,y,maxWidth);
    };
  });
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const model=expandedTriplet();
  const config=model.configurations.configurations[0];
  for(const row of config.opticalSubsystems[0].rows) {
    for(const [key,v] of Object.entries<any>(row.configurationLensValues||{})){
      row[key.slice(1)]=v.common;
      v.override=v.common;
    }
  }
  model.object=config.object=config.fieldSets[0].rows=[0,3,5].map((a,i)=>({...model.object[0],id:i+1,position:'Angle',angle:a,xHeightAngle:0,yHeightAngle:a,enabled:true}));
  await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'fans.json'}),model);
  async function open(){
    await page.evaluate(()=>{
      document.querySelector('#test-fan')?.remove();
      const f=document.createElement('iframe');
      f.id='test-fan';
      f.src='./?coopt_analysis_window=1&coopt_analysis=transverse-aberration';
      f.style.cssText='position:fixed;inset:0;z-index:100000;width:880px;height:688px';
      document.body.appendChild(f);
    });
    const frame=page.frameLocator('#test-fan');
    const graph=frame.locator('.optics-chart').first();
    await expect.poll(()=>graph.evaluate((n:any)=>n.layout?.optics?.autoLimit),{timeout:35000}).toBeGreaterThanOrEqual(.05);
    await frame.locator('.analysis-window-options > summary').click();
    const input=frame.getByRole('spinbutton',{name:'縦軸の範囲（± mm）'});
    const range=()=>graph.evaluate((n:any)=>n.layout.optics.limit);
    return {frame,graph,input,range};
  }
  const {frame,graph,input,range}=await open();
  const baseline=await range();
  const before=await graph.evaluate((n:any)=>{n.original=n.data;return n.data.map((s:any)=>s.y)});
  await expect(input).toHaveValue('');
  await input.fill('0.001');
  await expect.poll(range).toBe(.001);
  expect(await graph.evaluate((n:any)=>n.original===n.data)).toBeTruthy();
  expect(before.flat().some((y:number)=>Math.abs(y)>.001)).toBeTruthy();
  await expect(graph.locator('canvas').first()).toHaveAttribute('data-ray-fan-scale','±0.001 mm');
  await page.locator('#test-fan').screenshot({path:info.outputPath('transverse-scale.png')});
  for(const invalid of ['0','-1']){
    await input.fill(invalid);
    await expect(input).toHaveAttribute('aria-invalid','true');
    await expect(frame.locator('[data-coopt-action=calculate]')).toBeDisabled();
    expect(await range()).toBe(.001);
  }
  await input.fill('2.75');
  await expect.poll(range).toBe(2.75);
  expect(await graph.evaluate((n:any)=>n.data.map((s:any)=>s.y))).toEqual(before);
  const next=await open();
  await expect(next.input).toHaveValue('2.75');
  await expect.poll(next.range).toBe(2.75);
  await expect(next.graph.locator('canvas').first()).toHaveAttribute('data-ray-fan-scale','±2.75 mm');
  await next.frame.getByRole('button',{name:'自動',exact:true}).click();
  await expect.poll(next.range).toBe(baseline);
  await next.input.fill('0.02');
  await expect.poll(next.range).toBe(.02);
  await next.input.clear();
  await expect.poll(next.range).toBe(baseline);
});
