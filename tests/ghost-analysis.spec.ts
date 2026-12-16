import {expect,test} from '@playwright/test';

test.use({locale:'ja-JP', viewport:{width:1520,height:910}});
for(const sample of [/NIKKOR.*28-400/,/Cooke Triplet Start/]){
  test('Double reflections and surface isolation '+sample.source,async({page},info)=>{
    page.setDefaultTimeout(12000);
    await page.goto('./',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>(window as any).getWASMSystem?.()?.isWASMReady);
    page.on('dialog',d=>d.type()==='confirm'?d.accept():d.dismiss());
    const bar=page.getByRole('menubar');
    const menu=page.getByRole('menu');
    await bar.getByRole('button',{name:'ファイル',exact:true}).click();
    await menu.getByRole('button',{name:/^サンプル/}).click();
    await menu.getByRole('button',{name:sample}).click();
    await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
    await page.waitForFunction(zoom=>{
      const c=(window as any).getActiveConfiguration?.();
      return zoom ? c?.name?.startsWith('Wide') : c?.name?.includes('トリプレット');
    },sample.source.startsWith('NIKKOR'));
    const optics=()=>page.evaluate(()=>JSON.stringify((window as any).getActiveConfiguration().opticalSubsystems[0].rows));
    const original=await optics();
    await bar.getByRole('button',{name:'解析',exact:true}).click();
    await menu.getByRole('button',{name:'ゴースト解析',exact:true}).first().click();
    const host=page.locator('iframe[src*="coopt_analysis=ghost"]').first();
    const frame=(await (await host.elementHandle())!.contentFrame())!;
    const show=frame.locator('[data-coopt-action="calculate"]');
    await expect(show).toHaveText('表示');
    await frame.evaluate(()=>{
      (window as any).__cooptAnalysisReceive=(key:string,result:any)=>{
        if(key==='ghost') (window as any).ghost=result;
      };
    });
    const calculate=async()=>{
      await show.click();
      await expect(frame.locator('canvas,[role="alert"]').first()).toBeVisible({timeout:30000});
      expect(await frame.getByRole('alert').allTextContents()).toEqual([]);
      return frame.evaluate(()=>(window as any).ghost);
    };
    const result=await calculate();
    const paths=result.paths;
    console.log(sample.source,result.total,result.direct.power,paths.length,paths[0]);
    expect(result.total).toBeGreaterThan(0);
    expect(result.direct.power).toBeGreaterThan(0);
    expect(result.total+result.direct.power).toBeLessThanOrEqual(1);
    expect(result.spectrum).toHaveLength(3);
    expect(paths.reduce((s:number,p:any)=>s+p.power,0)).toBeCloseTo(result.total,11);
    expect(paths.every((p:any,i:number)=>p.surfaces[0]>p.surfaces[1] && p.surfaces[0]<result.detectorIndex &&
        p.rms>=0 && p.hits>0 && (i===0||p.power<=paths[i-1].power))).toBe(true);
    const canvas=frame.locator('canvas');
    const pixels=()=>canvas.evaluate((c:HTMLCanvasElement)=>c.toDataURL());
    const all=await pixels();
    await host.screenshot({path:info.outputPath('ghost.png')});
    const first=frame.locator('tbody button').first();
    await first.click();
    await expect(first).toHaveAttribute('aria-pressed','true');
    await expect(frame.locator('output')).toContainText((paths[0].power*1e6).toFixed(2)+' ppm');
    expect(await pixels()).not.toEqual(all);
    await frame.getByRole('button',{name:'全経路'}).click();
    await expect.poll(pixels).toBe(all);
    if(sample.source.startsWith('NIKKOR')) {
      const output=await page.evaluate(async()=>{
        const out=await (window as any).coopt.run({op:'analyze',name:'ghost'});
        if (!out.ok) throw Error(JSON.stringify(out.error));
        return out.results[0].data.responses[0].result;
      });
      expect(output.paths).toEqual(paths);
    }
    await frame.getByLabel('センサー反射率').fill('4');
    let sensor=await calculate();
    expect(sensor.direct.power/result.direct.power).toBeCloseTo(.96,8);
    if(sample.source.startsWith('Cooke')){
      // Flat start faces, 50 mm rear gap, rear diameter 16 mm. At 10°
      // the round trip shifts by 17.63 mm, missing the entire rear lens.
      expect(sensor.paths.every((p:any)=>p.surfaces[0]!==sensor.detectorIndex)).toBe(true);
      await frame.getByLabel('光源 Y').fill('0');
      sensor=await calculate();
    }
    expect(sensor.paths.some((p:any)=>p.surfaces[0]===sensor.detectorIndex)).toBe(true);
    await frame.getByLabel('レンズ面反射率').fill('0.5');
    const coated=await calculate();
    console.log('Sensor 4%, bare and coated',sensor.total,coated.total);
    expect(coated.total).toBeLessThan(sensor.total);
    if(sample.source.startsWith('NIKKOR')){
      const grid=frame.getByRole('combobox',{name:/瞳サンプリング/});
      await grid.selectOption('256');
      const dense=await calculate();
      console.log('Coated, 256 x 256',dense.total,dense.paths.length);
      expect(Math.abs(dense.total/coated.total-1)).toBeLessThan(0.1);
      await host.screenshot({path:info.outputPath('coated.png')});
      await grid.selectOption('1024');
      await show.click();
      await frame.getByRole('button',{name:'停止',exact:true}).click();
      await expect(show).toBeEnabled();
      await expect(canvas).toHaveCount(0);
    }
    await frame.getByLabel('光源 Y').fill('90');
    await show.click();
    await expect(frame.getByRole('alert')).toContainText('90°');
    await expect(canvas).toHaveCount(0);
    expect(await optics()).toBe(original);
  });
}
