import {readFileSync,writeFileSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {prepare} from './triplet-fixture';
import {diskTerms,basis,zernikeOptions} from '../src/analysis/zernike-terms';
test.use({locale:'ja-JP'});

test('disk normalization, signed modes and saved selectors use the same convention',()=>{
  expect(diskTerms.map(t=>t.noll).sort((a,b)=>a-b)).toEqual(Array.from({length:45},(_,i)=>i+1));
  const nx=(n:number)=>diskTerms.find(t=>t.noll===n)!;
  const modes=[0,2,1,4,3,5,7,8,6,9,12,13,11,14,10];
  expect(modes.map((_,i)=>nx(i+1).osa)).toEqual(modes);
  expect(zernikeOptions('0',v=>v).slice(1).map(v=>Number(v.value)).slice(0,15)).toEqual([1,3,2,4,5,6,7,8,9,10,11,13,12,15,14]);
  expect(zernikeOptions('N37',v=>v)[37].value).toEqual('N37');
  for (const [x,y] of [[0,0],[1,0],[.3,-.4],[-.33,.6],[0,1]]) {
    const s=x*x+y*y;
    const known=[1,2*x,2*y,Math.sqrt(3)*(2*s-1),Math.sqrt(6)*2*x*y,Math.sqrt(6)*(x*x-y*y),
      Math.sqrt(8)*(3*s-2)*y,Math.sqrt(8)*(3*s-2)*x,Math.sqrt(8)*(3*x*x*y-y**3),
      Math.sqrt(8)*(x**3-3*x*y*y),Math.sqrt(5)*(6*s*s-6*s+1)];
    for (let i=0;i<known.length;i++) expect(basis(nx(i+1),Math.sqrt(s),Math.atan2(y,x))).toBeCloseTo(known[i],12);
    expect(basis(nx(37),Math.sqrt(s),Math.atan2(y,x))).toBeCloseTo(3*(70*s**4-140*s**3+90*s*s-20*s+1),11);
  }
});

test('standalone signed Zernike pyramid agrees with the merit function',async({page},info)=>{
  await prepare(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  const group=page.locator('.win-tree-subgroup-label').filter({hasText:/収差$/}).first();
  if(!await group.evaluate(el=>el.classList.contains('is-open'))) await group.click();
  const items=page.locator('.win-tree-leaf');
  const titles=await items.allTextContents();
  expect(titles[titles.indexOf('OPD')+1]).toBe('ゼルニケフィッティング');
  await items.filter({hasText:/^ゼルニケフィッティング$/}).click();
  const shell=page.locator('#mdi-aux-analysis-zernike');
  const frame=shell.frameLocator('iframe');
  const selects=frame.locator('.analysis-window-field select');
  await expect(selects.nth(1)).toHaveValue('0.5875618');
  await selects.first().selectOption({value:'2'});
  await expect(selects.first()).toHaveValue('2');
  await frame.locator('[data-coopt-action=calculate]').click();
  const row=(n:number)=>frame.locator('tr[data-noll="'+n+'"]');
  const mode=(n:number)=>frame.locator('button[data-noll="'+n+'"]');
  await expect(frame.locator('.zf-scroll tbody tr')).toHaveCount(45);
  await expect(frame.locator('.zf-level canvas')).toHaveCount(45);
  await page.evaluate(()=>(window as any).__cooptSetDarkMode(true));
  await expect(frame.locator('.zf-detail .zf-formula')).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(frame.locator('td.zf-formula').first()).toHaveCSS('color','rgb(255, 255, 255)');
  await page.evaluate(()=>(window as any).__cooptSetDarkMode(false));
  await expect(frame.locator('.execution-panel')).toContainText(/Rust-WASM|Native Rust/);
  await mode(11).click();
  await expect(row(11)).toHaveAttribute('aria-selected','true');
  await expect(frame.locator('.zf-detail')).toContainText('6ρ⁴ − 6ρ² + 1');
  const data=await page.evaluate(async()=>{
    const values=[];
    for(const param5 of ['N4','N5','N7','N11','N12','13','N37']){
      const input={configId:'1',operand:'ZERN_COEFF',param1:'2',param2:'3',param3:'waves',param4:'32',param5};
      values.push(await (window as any).meritFunctionEditor.calculateOperandValueAsync(input));
    }
    return values;
  });
  console.log('Zernike 587.5618 nm 12 deg 32x32, waves: ',JSON.stringify(data));
  expect(Math.abs(data[0])).toBeGreaterThan(.0001);
  for(const [i,n] of [4,5,7,11,12,12,37].entries()){
    const c=Number(await row(n).locator('[data-waves]').getAttribute('data-waves'));
    expect(c).toBeCloseTo(data[i],9);
  }
  await row(4).click();
  await expect(mode(4)).toHaveAttribute('aria-pressed','true');
  await selects.last().selectOption('um');
  expect(Number(await row(4).locator('td').nth(3).innerText())).toBeCloseTo(data[0]*.5875618,5);
  await frame.getByRole('checkbox',{name:'項ごとに配色'}).check();
  await shell.screenshot({path:info.outputPath('fit.png')});
  await selects.first().selectOption('0');
  await expect(frame.locator('.zf-scroll')).toHaveCount(0);
});

test('wavefront comparison reconstructs signed OPD at every valid pupil sample',async({page},info)=>{
  await prepare(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  const group=page.locator('.win-tree-subgroup-label').filter({hasText:/収差$/}).first();
  if(!await group.evaluate(el=>el.classList.contains('is-open')))await group.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^ゼルニケフィッティング$/}).click();
  const shell=page.locator('#mdi-aux-analysis-zernike');
  const f=shell.frameLocator('iframe');
  const fields=f.locator('.analysis-window-field select');
  await fields.first().selectOption({value:'2'});
  await expect(fields.first()).toHaveValue('2');
  await f.locator('[data-coopt-action=calculate]').click();
  const terms=f.locator('.zf-scroll [data-waves]');
  await expect(terms).toHaveCount(45);
  const coefficients=await terms.evaluateAll(nodes=>nodes.map(el=>Number(el.getAttribute('data-waves'))));
  writeFileSync(info.outputPath('coefficients.csv'),['noll,waves',...coefficients.map((v,i)=>[i+1,v].join(','))].join('\n'));
  await f.getByRole('button',{name:'波面比較'}).click();
  const plots=f.locator('.zf-triad canvas');
  await expect(plots).toHaveCount(3);
  const map=async()=>plots.evaluateAll((nodes:HTMLCanvasElement[])=>nodes.map(node=>node.toDataURL()));
  const shared=await map();
  const event=page.waitForEvent('download');
  await f.getByRole('button',{name:'波面CSV'}).click();
  await (await event).saveAs(info.outputPath('wavefront.csv'));
  const lines=readFileSync(info.outputPath('wavefront.csv'),'utf8').trim().split(/\r?\n/);
  const values=lines.slice(1).map(line=>line.split(',').map(Number));
  expect(values.length).toBeGreaterThan(350);
  const modes=[...diskTerms].sort((a,b)=>a.noll-b.noll);
  const errors=values.map(([field,wave,n,x,y,u,v,a,b,d])=>{
    const r=Math.hypot(u,v),angle=Math.atan2(v,u);
    const independent=modes.reduce((sum,t,i)=>sum+coefficients[i]*basis(t,r,angle),0);
    return Math.max(Math.abs(b-independent),Math.abs(d-(a-b)),Math.abs(n-32),Math.abs(field-3),
      Math.abs(wave-.5875618),Math.abs(u-(2*x/31-1)),Math.abs(v-(2*y/31-1)));
  });
  expect(Math.max(...errors)).toBeLessThan(5e-10);
  const rms=values.reduce((a,row)=>a+row[9]*row[9],0)/values.length;
  const stats=f.locator('[data-wave=residual] dd');
  expect(Number(await stats.first().getAttribute('data-waves'))).toBeCloseTo(Math.sqrt(rms),11);
  expect(Number(await stats.last().getAttribute('data-waves'))).toBeCloseTo(Math.max(...values.map(v=>v[9]))-Math.min(...values.map(v=>v[9])),11);
  const mask=values.map(row=>32*(31-row[4])+row[3]).sort((a,b)=>a-b);
  for(const m of await plots.evaluateAll((nodes:HTMLCanvasElement[])=>nodes.map(node=>{
    const img=node.getContext('2d')!.getImageData(0,0,node.width,node.height);
    return Array.from(img.data).flatMap((v,i)=>i%4===3&&v?[(i-3)/4]:[]);
  })))expect(m).toEqual(mask);
  await f.getByRole('checkbox',{name:'残差だけ自動スケール'}).check();
  await expect.poll(async()=>(await map())[2]).not.toEqual(shared[2]);
  expect((await map()).slice(0,2)).toEqual(shared.slice(0,2));
  const sample=values.find(row=>row[3]===13&&row[4]===20)!;
  const box=(await plots.nth(1).boundingBox())!;
  await page.mouse.move(box.x+box.width*13.5/32,box.y+box.height*11.5/32);
  const read=f.locator('.zf-triad output');
  await expect(read.nth(0)).toContainText('λ');
  (await read.allTextContents()).forEach((v,i)=>expect(parseFloat(v)).toBeCloseTo(sample[7+i],5));
  await shell.screenshot({path:info.outputPath('comparison.png')});
  await fields.last().selectOption('um');
  expect(parseFloat(await stats.first().innerText())).toBeCloseTo(.5875618*Math.sqrt(rms),5);
  await page.setViewportSize({width:390,height:780});
  await expect.poll(async()=>(await f.locator('.zf-compare').boundingBox())!.width).toBeLessThanOrEqual(390);
  await expect(f.locator('.zf-triad')).toBeVisible();
  expect(await f.locator('.zf-compare').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await shell.screenshot({path:info.outputPath('comparison-compact.png')});
  await fields.first().selectOption('0');
  await expect(plots).toHaveCount(0);
});
