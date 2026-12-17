import { expect, test } from '@playwright/test';

test.use({ locale: 'ja-JP' });

test.beforeEach(async ({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function' && (window as any).getWASMSystem?.()?.isWASMReady);
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:/^サンプル/}).click();
});

test('Cooke Triplet Start uses eight full-frame heights up to 21.633 mm in all field tables',async({page})=>{
  await page.getByRole('menu').getByRole('button',{name:/Cooke Triplet Start/}).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
  await page.waitForFunction(()=> (window as any).getActiveConfiguration?.()?.name?.includes('トリプレット'));
  const fields=await page.evaluate(()=>{
    const w=window as any;
    const c=w.getActiveConfiguration();
    return [w.getObjectRows(w.tableObject),c.object,c.fieldSets[0].rows]
      .map(rs=>rs.map((r:any)=>Number(r.yHeightAngle)));
  });
  for (const values of fields){
    expect(values).toHaveLength(8);
    values.forEach((h:number,i:number)=>expect(h).toBeCloseTo(21.633*i/7,8));
  }
});

test('layout and analysis palettes recolour existing plots independently and persist',async({page})=>{
  await page.getByRole('menu').getByRole('button',{name:/NIKKOR.*28-400/}).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
  await page.waitForFunction(()=> (window as any).getActiveConfiguration?.()?.name?.startsWith('Wide'));
  const bar=page.getByRole('menubar'),menu=page.getByRole('menu');
  await bar.getByRole('button',{name:'表示',exact:true}).click();
  await menu.getByRole('button',{name:'光学配置',exact:true}).click();
  const frame=(await (await page.locator('iframe[data-coopt-window="render"]').elementHandle())!.contentFrame())!;
  const colours=()=>frame.evaluate(()=>{
    const w=window as any, ids=new Set<number>();
    (w.scene??w.getScene?.())?.traverseVisible((o:any)=>{if(o.userData.isRayLine) ids.add(o.material.color.getHex())});
    return [...ids];
  });
  await expect.poll(async()=>(await colours()).length,{timeout:15000}).toBe(8);
  await frame.getByRole('button',{name:'配色',exact:true}).click();
  const picker=frame.locator('[data-palette=layout]');
  await expect(picker).toHaveValue('categorical');
  await expect(picker.locator('option')).toHaveText(['疑似カラー','波長色（可視光の近似）','収差図の配色','高コントラスト']);
  await expect.poll(colours).toContain(0x225adc);
  await picker.selectOption('aberration');
  await expect.poll(colours).toEqual([0xcd9607]);
  await bar.getByRole('button',{name:'解析',exact:true}).click();
  await menu.getByRole('button',{name:'球面収差',exact:true}).first().click();
  const graph=page.frameLocator('iframe[src*="coopt_analysis=spherical-aberration"]').locator('.optics-chart canvas').first();
  await expect(graph).toBeVisible({timeout:15000});
  const hasColour=(rgb:number)=>graph.evaluate((c:HTMLCanvasElement,rgb)=>{
    const pix=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
    for(let i=0;i<pix.length;i+=4) if((pix[i]*65536+pix[i+1]*256+pix[i+2])===rgb) return true;
    return false;
  },rgb);
  await expect.poll(()=>hasColour(0x2680ec)).toBe(true);
  await bar.getByRole('button',{name:'設定',exact:true}).click();
  const prefs=page.frameLocator('iframe[src*="coopt_settings_window"]');
  const layout=prefs.locator('[data-palette=layout]');
  const analysis=prefs.locator('[data-palette=analysis]');
  await expect(layout).toHaveValue('aberration');
  await expect(analysis).toHaveValue('aberration');
  await expect(analysis.locator('option')).toHaveCount(4);
  await analysis.selectOption('contrast');
  await expect.poll(()=>hasColour(0x0072b2)).toBe(true);
  await expect.poll(colours).toEqual([0xcd9607]);
  await layout.selectOption('visible');
  await expect(picker).toHaveValue('visible');
  await expect.poll(colours).toEqual([0xf5dd00]);
  await page.reload({waitUntil:'domcontentloaded'});
  await bar.getByRole('button',{name:'設定',exact:true}).click();
  await expect(analysis).toHaveValue('contrast');
  await expect(layout).toHaveValue('visible');
});
