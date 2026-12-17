import {test,expect,type Frame,type Page} from '@playwright/test';

test.use({locale:'ja-JP', viewport:{width:1520,height:910}});
async function open(page:Page,zoom:boolean){
  page.on('dialog',d=>d.type()==='confirm'?d.accept():d.dismiss());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>(window as any).getWASMSystem?.()?.isWASMReady);
  const bar=page.getByRole('menubar');
  const menu=page.getByRole('menu');
  await bar.getByRole('button',{name:'ファイル',exact:true}).click();
  await menu.getByRole('button',{name:/^サンプル/}).click();
  await menu.getByRole('button',{name:zoom?/NIKKOR.*28-400/:/Cooke Triplet Start/}).click();
  await page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();
  await page.waitForFunction(zoom=>{
    const c=(window as any).getActiveConfiguration?.();
    return zoom ? c?.name?.startsWith('Wide') : c?.name?.includes('トリプレット');
  },zoom);
  await bar.getByRole('button',{name:'解析',exact:true}).click();
  await menu.getByRole('button',{name:'ゴースト解析',exact:true}).first().click();
  const host=page.locator('iframe[src*="coopt_analysis=ghost"]').first();
  const frame=(await (await host.elementHandle())!.contentFrame())!;
  await frame.getByLabel('瞳サンプリング').selectOption(zoom?'128':'32');
  return frame;
}

async function sceneState(frame:Frame){
  return frame.evaluate(()=>{
    const w=window as any;
    const scene=w.scene ?? w.getScene?.();
    const camera=w.camera ?? w.getCamera?.();
    let fans=0;
    scene?.traverseVisible((line:any)=>{
      if (line.userData.isRayLine && line.layers.test(camera.layers)) fans++;
    });
    const groups=scene?.children.filter((o:any)=>o.userData.ghostPath) || [];
    const layer=groups[0];
    const positions=layer?.children[0].geometry.attributes.position;
    const dots=layer?.children[1].geometry.attributes.position;
    const mode=layer?.userData.projection;
    let error=0;
    const path=(window.parent as any).__cooptGhostPath;
    if(layer && path) {
      const n=dots.count/path.surfaces.length;
      let k=0, j=0;
      for(const ray of path.rays.slice(0,n)){
        const check=(attr:any,index:number,[x,y,z]:number[])=>{
          error=Math.max(error,Math.abs(attr.getX(index)-(mode==='YZ'?0:x)),
            Math.abs(attr.getY(index)-(mode==='XZ'?0:y)),Math.abs(attr.getZ(index)-z));
        };
        for(let i=1;i<ray.points.length;i++){
          check(positions,k++,ray.points[i-1]);check(positions,k++,ray.points[i]);
        }
        for(const i of ray.turns) check(dots,j++,ray.points[i]);
      }
      if(k!==positions.count || j!==dots.count) error=Infinity;
    }
    return {mode,groups:groups.length,marks:dots?.count,fans,error,path:layer?.userData.ghostPath};
  });
}

for(const zoom of [true,false]){
  test('Selected ghost ray geometry in all views '+(zoom?'NIKKOR':'Cooke'),async({page},info)=>{
    const frame=await open(page,zoom);
    const order=zoom?2:4;
    const show=frame.locator('[data-coopt-action="calculate"]');
    if(!zoom) await frame.getByLabel('光源 Y').fill('4');
    await frame.getByLabel('反射回数').selectOption(String(order));
    await show.click();
    const first=frame.locator('tbody button').first();
    await expect(first).toBeVisible({timeout:30000});
    const selection=(await first.innerText()).split(' → ').map(s=>Number(s.slice(1)));
    expect(selection).toHaveLength(order);
    await first.click();
    await expect(first).toHaveAttribute('aria-pressed','true');
    const selected=await page.evaluate(()=>{
      const path=(window as any).__cooptGhostPath;
      return path.rays.map((r:any)=>({
        turns:r.turns.map((i:number)=>r.surfaces[i]),
        last:r.surfaces.at(-1),detector:path.detector,
        valid:r.points.flat().every(Number.isFinite),
      }));
    });
    for(const hit of selected){
      expect(hit.turns).toEqual(selection);
      expect(hit.last).toEqual(hit.detector);
      expect(hit.valid).toBe(true);
    }
    await frame.getByRole('button',{name:'光学配置で確認'}).click();
    const host=page.locator('iframe[data-coopt-window="render"]');
    const layout=(await (await host.elementHandle())!.contentFrame())!;
    const legend=layout.locator('.ghost-layout');
    await expect(legend).toContainText(await first.innerText(),{timeout:30000});
    for(const axis of ['3D','X-Z','Y-Z']){
      await layout.getByRole('button',{name:axis,exact:true}).click();
      await expect.poll(()=>sceneState(layout)).toMatchObject({
        mode:axis.replace('-',''),groups:1,fans:0,path:selection,marks:selected.length*order
      });
      expect((await sceneState(layout)).error).toBeLessThan(0.00002);
      await host.screenshot({path:info.outputPath(axis+'.png')});
      console.log(axis,await sceneState(layout));
    }
    await layout.getByLabel('1本だけ表示').check();
    await expect.poll(()=>sceneState(layout)).toMatchObject({marks:order});
    await layout.getByRole('button',{name:'通常の光線に戻す'}).click();
    await expect.poll(()=>sceneState(layout)).toMatchObject({groups:0});
    await expect.poll(async()=>(await sceneState(layout)).fans).toBeGreaterThan(0);
    const next=frame.locator('tbody button').nth(1);
    await next.press('Enter');
    await expect(legend).toContainText(await next.innerText());
    await frame.getByRole('button',{name:'全経路'}).press('Enter');
    await expect.poll(()=>sceneState(layout)).toMatchObject({groups:0});
    await first.press('Enter');
    await expect(legend).toContainText(await first.innerText());
    const ghostWindow=page.locator('.win-mdi-window').filter({has:page.locator('#mdi-aux-analysis-ghost')});
    await ghostWindow.locator('.win-mdi-controls button').last().press('Enter');
    await expect(ghostWindow).toHaveCount(0);
    await expect.poll(()=>sceneState(layout)).toMatchObject({groups:0});
  });
}

test('High-order tracing shows progress, stops cleanly and can restart',async({page},info)=>{
  const frame=await open(page,false);
  const show=frame.locator('[data-coopt-action="calculate"]');
  await frame.getByLabel('光源 Y').fill('0');
  await frame.getByLabel('反射回数').selectOption('6');
  const grid=frame.getByLabel('瞳サンプリング');
  await grid.selectOption('128');
  await show.click();
  const bar=frame.getByRole('progressbar');
  await expect.poll(()=>bar.evaluate((el:HTMLProgressElement)=>el.position)).toBeGreaterThan(0);
  await frame.locator('body').screenshot({path:info.outputPath('progress.png')});
  await frame.getByRole('button',{name:'停止',exact:true}).click();
  await expect(bar).toHaveCount(0);
  await expect(show).toBeEnabled();
  await expect(frame.locator('canvas')).toHaveCount(0);
  await grid.selectOption('32');
  await show.click();
  const first=frame.locator('tbody button').first();
  await expect(first).toBeVisible({timeout:30000});
  expect((await first.innerText()).split(' → ')).toHaveLength(6);
  console.log('Six',await first.innerText(),await frame.locator('.ghost-stats').innerText());
  await frame.getByRole('button',{name:'次の経路'}).click();
  await expect(frame.locator('.ghost-pages')).toContainText('101–');
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await frame.getByLabel('反射回数').selectOption('2');
  await expect.poll(()=>page.evaluate(()=>!!(window as any).__cooptGhostPath)).toBe(false);
  await expect(frame.locator('canvas')).toHaveCount(0);
});

test('Pixel averaging on the Wide zoom uses distinct samples and preserves the detector grid',async({page},info)=>{
  const frame=await open(page,true);
  const run=frame.locator('[data-coopt-action="calculate"]');
  const enabled=frame.getByLabel('加算平均',{exact:true});
  const count=frame.getByRole('combobox',{name:'積算回数'});
  const status=frame.locator('[data-ghost-passes]');
  const host=page.locator('iframe[src*="coopt_analysis=ghost"]').first();
  await expect(frame.getByText('表示を平滑化')).toHaveCount(0);
  await expect(enabled).not.toBeChecked();
  await expect(count).toBeDisabled();
  await frame.evaluate(()=>{
    const w=window as any;
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(message:any,...args:any[]){
      if(message?.pair){
        this.addEventListener('message',({data})=>{
          if(data.report) w.lastAverage=data.report;
        });
      }
      return Reflect.apply(post,this,[message,...args]);
    };
  });
  await run.click();
  await frame.getByRole('button',{name:'S6 → S1',exact:true}).click();
  await expect(run).toHaveText('選択経路を表示');
  await enabled.check();
  const hashes=new Set<string>();
  let rms=0;
  for(const passes of [1,4,16,64]){
    await count.selectOption(String(passes));
    await run.click();
    await expect(run).toBeEnabled({timeout:30000});
    await expect(status).toHaveText(String(passes));
    const stats=await frame.evaluate(async()=>{
      const report=(window as any).lastAverage;
      const map:Float32Array=report.map;
      const digest=await crypto.subtle.digest('SHA-256',map.buffer as ArrayBuffer);
      const hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
      const canvas=document.querySelector('canvas')!;
      return {hash,total:report.total,sum:map.reduce((a,b)=>a+b,0),spot:report.paths[0][1],
        dims:[canvas.width,canvas.height],passes:report.passes};
    });
    console.log('AVERAGED',JSON.stringify(stats));
    expect(stats.passes).toBe(passes);
    expect(stats.dims).toEqual([480,320]);
    expect(stats.sum).toBeCloseTo(stats.total,10);
    expect(stats.total*1e6).toBeGreaterThan(8.8);
    expect(stats.total*1e6).toBeLessThan(9.4);
    expect(stats.spot.hits/passes).toBeGreaterThan(700);
    expect(stats.spot.hits/passes).toBeLessThan(900);
    if(passes===1) rms=stats.spot.rms;
    expect(Math.abs(stats.spot.rms-rms)).toBeLessThan(.01);
    hashes.add(stats.hash);
    if(passes===64) await host.screenshot({path:info.outputPath('average.png')});
  }
  expect(hashes.size).toBe(4);
  await count.selectOption('0');
  await run.click();
  await expect(frame.getByRole('progressbar')).toBeVisible();
  await expect.poll(async()=>Number(await status.innerText())).toBeGreaterThan(3);
  await host.screenshot({path:info.outputPath('continuous.png')});
  await frame.getByRole('button',{name:'停止',exact:true}).click();
  await expect(run).toBeEnabled();
  const ended=Number(await status.innerText());
  expect(ended).toBeGreaterThan(3);
  console.log('Completed passes retained on stop',ended);
  await expect(frame.locator('tbody tr.selected small')).toHaveText('×'+ended);
  await expect(frame.locator('canvas')).toBeVisible();
  await expect(frame.getByRole('button',{name:'光学配置で確認'})).toBeEnabled();
  await frame.getByRole('button',{name:'全経路',exact:true}).click();
  await expect(status).toHaveText('1');
  await enabled.uncheck();
  await expect(count).toBeDisabled();
});

test('All-path averaging includes missing paths and replays the same number of passes',async({page})=>{
  const frame=await open(page,false);
  const run=frame.locator('[data-coopt-action="calculate"]');
  await frame.evaluate(()=>{(window as any).__cooptAnalysisReceive=(key:string,data:any)=>{
    if(key==='ghost') (window as any).allGhosts=data;
  };});
  await frame.getByLabel('加算平均').check();
  await frame.getByRole('combobox',{name:'積算回数'}).selectOption('16');
  await run.click();
  await expect(frame.locator('[data-ghost-passes]')).toHaveText('16');
  await expect(run).toBeEnabled();
  const all=await frame.evaluate(()=>(window as any).allGhosts);
  expect(all.passes).toBe(16);
  expect(all.paths.reduce((s:number,p:any)=>s+p.power,0)).toBeCloseTo(all.total,12);
  const first=frame.locator('tbody button').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await expect(run).toBeEnabled();
  await expect(frame.locator('[data-ghost-passes]')).toHaveText('16');
  await expect(frame.locator('output')).toContainText((all.paths[0].power*1e6).toFixed(2)+' ppm');
  await expect(frame.locator('.ghost-selection-detail')).toContainText(all.paths[0].rms.toFixed(3));
  await expect(frame.locator('.ghost-selection-detail')).toContainText(all.paths[0].hits.toLocaleString('ja'));
});

test('Top ghost paths above 100000 keep total power and the full map',async({page},info)=>{
  const frame=await open(page,true);
  const host=page.locator('iframe[src*="coopt_analysis=ghost"]').first();
  await frame.getByLabel('反射回数').selectOption('4');
  await frame.getByLabel('瞳サンプリング').selectOption('64');
  await frame.evaluate(()=>{
    (window as any).__cooptAnalysisReceive=(key:string,data:any)=>{
      if(key==='ghost') (window as any).ranked=data;
    };
    const send=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(message:any,...args:any[]){
      if(message?.reflections && !message.pair){
        this.addEventListener('message',({data})=>{
          if(data.report) (window as any).mapPower=data.report.map.reduce((a:number,b:number)=>a+b,0);
        });
      }
      return Reflect.apply(send,this,[message,...args]);
    };
  });
  const run=frame.locator('[data-coopt-action="calculate"]');
  await run.click();
  await expect(frame.locator('canvas,[role="alert"]').first()).toBeVisible({timeout:65000});
  await expect(frame.getByRole('alert')).toHaveCount(0);
  const {all,mapPower}=await frame.evaluate(()=>({all:(window as any).ranked,mapPower:(window as any).mapPower}));
  console.log('RANKED',JSON.stringify({detected:all.detected,listed:all.listed,total:all.total,
    unlisted:all.unlistedPower,mapPower,top:all.paths[0]}));
  expect(all.detected).toBeGreaterThan(100000);
  expect(all.truncated).toBe(true);
  expect(all.listed).toEqual(1000);
  expect(all.paths).toHaveLength(all.listed);
  expect(all.paths.every((p:any,i:number)=>i===0||p.power<=all.paths[i-1].power)).toBe(true);
  expect(all.unlistedPower).toBeGreaterThan(0);
  expect(all.paths.reduce((s:number,p:any)=>s+p.power,0)+all.unlistedPower).toBeCloseTo(all.total,12);
  expect(mapPower).toBeCloseTo(all.total,11);
  await expect(frame.locator('[data-ghost-detected]')).toHaveAttribute('data-ghost-detected',String(all.detected));
  await expect(frame.locator('.ghost-scope')).toContainText('一覧にない経路');
  const map=()=>frame.locator('canvas').evaluate((c:HTMLCanvasElement)=>c.toDataURL());
  const original=await map();
  await host.screenshot({path:info.outputPath('ranking.png')});
  const limit=frame.getByLabel('光量上位');
  await limit.selectOption('500');
  await frame.getByRole('button',{name:'次の経路'}).click();
  await expect(frame.locator('.ghost-pages')).toContainText('101–200 / 500');
  await limit.selectOption('100');
  await expect(frame.locator('.ghost-pages')).toHaveCount(0);
  await expect(frame.locator('tbody tr')).toHaveCount(100);
  expect(await map()).toBe(original);
  const first=frame.locator('tbody button').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await expect(frame.locator('output')).toContainText((all.paths[0].power*1e6).toFixed(2)+' ppm');
  expect(await page.evaluate(()=>(window as any).__cooptGhostPath.surfaces)).toEqual(all.paths[0].surfaces);
  await frame.getByRole('button',{name:'全経路',exact:true}).click();
  await expect.poll(map).toBe(original);
});

test('Six reflections can preview a large zoom without changing the sampling default',async({page},info)=>{
  const frame=await open(page,true);
  const grid=frame.getByLabel('瞳サンプリング');
  await frame.getByLabel('反射回数').selectOption('6');
  await expect(grid).toHaveValue('128');
  await grid.selectOption('4');
  await expect(frame.locator('.ghost-preview-note')).toContainText('試算用');
  await frame.locator('[data-coopt-action="calculate"]').click();
  await expect(frame.locator('canvas')).toBeVisible({timeout:30000});
  const count=Number(await frame.locator('[data-ghost-detected]').getAttribute('data-ghost-detected'));
  expect(count).toBeGreaterThan(100000);
  expect((await frame.locator('tbody button').first().innerText()).split(' → ')).toHaveLength(6);
  console.log('Preview paths',count);
  await frame.locator('body').screenshot({path:info.outputPath('preview.png')});
  await grid.selectOption('32');
  await expect(frame.locator('.ghost-preview-note')).toHaveCount(0);
});

test('Wide zoom replays the four pupil sequences with averaging',async({page},info)=>{
  test.setTimeout(150000);
  const frame=await open(page,true);
  const run=frame.locator('[data-coopt-action="calculate"]');
  const mode=frame.getByRole('combobox',{name:'サンプリング方式',exact:true});
  const seed=frame.getByLabel('乱数シード',{exact:true});
  const average=frame.getByLabel('加算平均',{exact:true});
  const count=frame.getByRole('combobox',{name:'積算回数'});
  await expect(mode).toHaveValue('spiral');
  await frame.evaluate(()=>{
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(message:any,...args:any[]){
      if(message?.pair){
        const w=window as any;
        w.ghostMapRun={method:message.sampling,seed:message.seed,frames:[]};
        this.addEventListener('message',({data})=>{
          if(data.report) w.ghostMapRun.frames.push(data.report);
        });
      }
      return Reflect.apply(post,this,[message,...args]);
    };
  });
  const seen=new Set<string>();
  for(const method of ['spiral','random','sobol','scrambledSobol']){
    await average.uncheck();
    await mode.selectOption(method);
    const seeded=method==='random' || method==='scrambledSobol';
    if(seeded) await expect(seed).toHaveValue('42');
    else await expect(seed).toHaveCount(0);
    if(method==='random'){
      await seed.fill('1.5');
      await run.click();
      await expect(frame.getByRole('alert')).toContainText('整数');
      await seed.fill('42');
    }
    await run.click();
    await expect(run).toBeEnabled({timeout:30000});
    await frame.getByRole('button',{name:'S6 → S1',exact:true}).click();
    await expect(run).toHaveText('選択経路を表示');
    await expect(run).toBeEnabled();
    await average.check();
    await count.selectOption('64');
    await run.click();
    await expect(run).toBeEnabled({timeout:30000});
    await expect(frame.locator('[data-ghost-passes]')).toHaveText('64');
    const data=await frame.evaluate(async()=>{
      const {frames,method,seed}=(window as any).ghostMapRun;
      const samples=[];
      for(const {map,passes,total} of frames){
        if(![1,4,16,64].includes(passes))continue;
        const hash=await crypto.subtle.digest('SHA-256',map.buffer);
        samples.push({passes,total,hash:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')});
      }
      return {method,seed,samples};
    });
    console.log('PUPIL_SAMPLES',JSON.stringify(data));
    expect(data.method).toBe(method);
    expect(data.seed).toBe(seeded?42:undefined);
    expect(data.samples.map(s=>s.passes)).toEqual([1,4,16,64]);
    for(const sample of data.samples){
      expect(sample.total).toBeGreaterThan(0);
      expect(seen.has(sample.hash)).toBe(false);
      seen.add(sample.hash);
    }
  }
  await frame.locator('body').screenshot({path:info.outputPath('sampling.png')});
});
