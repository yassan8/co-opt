import { expect, test } from '@playwright/test';

test.use({locale:'ja-JP', viewport:{width:1480,height:918}});

for(const sample of [/NIKKOR.*28-400/,/Cooke Triplet Start/]) {
  test('Relative illumination on '+sample.source+' is linked to the screen and does not change the stop',async({page},info)=>{
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>(window as any).getWASMSystem?.()?.isWASMReady);
    page.on('dialog',d=>d.type()==='confirm'?d.accept():d.dismiss());
    const bar=page.getByRole('menubar');
    const menu=page.getByRole('menu');
    await bar.getByRole('button',{name:'ファイル',exact:true}).click();
    await menu.getByRole('button',{name:/^サンプル/}).click();
    await menu.getByRole('button',{name:sample}).click();
    await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
    await page.waitForFunction((zoom)=>{
      const config=(window as any).getActiveConfiguration?.();
      return zoom ? config?.name?.startsWith('Wide') : config?.name?.includes('トリプレット');
    },sample.source.startsWith('NIKKOR'));
    const optics=()=>page.evaluate(()=>JSON.stringify((window as any).getActiveConfiguration().opticalSubsystems[0].rows));
    const original=await optics();
    page.setDefaultTimeout(12000);
    await bar.getByRole('button',{name:'解析',exact:true}).click();
    await menu.getByRole('button',{name:'周辺光量',exact:true}).first().click();
    const host=page.locator('iframe[src*="coopt_analysis=relative-illumination"]').first();
    const frame=(await (await host.elementHandle())!.contentFrame())!;
    const show=frame.locator('[data-coopt-action="calculate"]');
    await expect(show).toHaveText('表示');
    await frame.evaluate(()=>{
      (window as any).__cooptAnalysisReceive=(key:string,result:any)=>{
        if(key==='relative-illumination') (window as any).illumination=result;
      };
    });
    const calculate=async()=>{
      await show.click();
      await expect(frame.locator('table,[role="alert"]').first()).toBeVisible({timeout:30000});
      expect(await frame.getByRole('alert').allTextContents()).toEqual([]);
      return frame.evaluate(()=>(window as any).illumination);
    };
    const result=await calculate();
    await expect(frame.getByRole('img',{name:'画面の明るさ'})).toBeVisible();
    await expect(frame.locator('polyline')).toHaveCount(3);
    expect(result.heights.at(-1)).toBeCloseTo(21.633,6);
    expect(result.spectrum).toHaveLength(3);
    expect(result.series).toHaveLength(3);
    console.log(sample.source,result.fNumber,result.series.map((c:any)=>[c.radiusMm,c.centreVsDesign,c.percent.at(-1)]));
    await host.screenshot({path:info.outputPath('screen.png')});
    const corners:number[]=[];
    for(const c of result.series){
      expect(c.percent[0]).toBeCloseTo(100,10);
      expect(c.percent.every((p:number)=>p>=0 && Number.isFinite(p))).toBe(true);
      expect(c.radiusMm).toBeCloseTo(result.stopRadius*2**(-c.step/2),9);
      const v=c.percent.at(-1)/100;
      corners.push(v);
      await frame.locator('nav button').nth(c.step).click();
      await expect.poll(()=>frame.locator('canvas').evaluate(el=>{
        const ctx=(el as HTMLCanvasElement).getContext('2d')!;
        return ctx.getImageData(0,0,1,1).data[0];
      })).toBe(Math.round(255*(1.055*Math.pow(v,1/2.4)-0.055)));
    }
    expect(corners[2]).toBeGreaterThan(corners[0]);
    await frame.getByLabel('積分分割数').selectOption('128');
    const finer=await calculate();
    const change=Math.max(...result.series.flatMap((c:any,i:number)=>
      c.percent.map((p:number,j:number)=>Math.abs(p-finer.series[i].percent[j]))));
    console.log('Peak change (pp)',change);
    expect(change).toBeLessThan(0.02);
    expect(finer.series[0].percent.at(-1)).toBeCloseTo(result.series[0].percent.at(-1),0);
    await frame.getByLabel('最大像高').fill('9');
    await frame.getByLabel('画面比率').selectOption('1');
    await frame.getByLabel('視野点数').fill('8');
    await frame.getByRole('combobox',{name:'波長',exact:true}).selectOption('primary');
    const small=await calculate();
    expect(small.spectrum).toHaveLength(1);
    expect(small.heights).toHaveLength(8);
    expect(small.heights.at(-1)).toBe(9);
    expect(small.aspect).toBe(1);
    await frame.getByLabel('最大像高').fill('0');
    await show.click();
    await expect(frame.getByRole('alert')).toContainText('正の数');
    await expect(frame.locator('canvas')).toHaveCount(0);
    if (sample.source.startsWith('NIKKOR')) {
      const api = await page.evaluate(async()=>{
        const out=await (window as any).coopt.run({op:'analyze',name:'relative-illumination'});
        if (!out.ok) throw Error(JSON.stringify(out.error));
        return out.results[0].data.responses[0].result;
      });
      expect(api.heights).toEqual(result.heights);
      expect(api.series).toEqual(result.series);
    }
    expect(await optics()).toBe(original);
  });
}
