import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { spotFieldTitle, spotTickStep } from '../src/shared/spot-chart';

test.use({locale:'ja-JP', viewport:{width:1450,height:950}});

test('field titles preserve the original setting and two-dimensional fields',()=>{
  expect(spotFieldTitle({id:8,position:'ImageHeight',yHeightAngle:21.633},0)).toBe('Field 8 · Image Height 21.633 mm');
  expect(spotFieldTitle({position:'Angle',xHeightAngle:3,yHeightAngle:-12.5},1)).toBe('Field 2 · Field Angle X 3 / Y -12.5°');
  expect(spotFieldTitle({position:'Rectangle',yHeightAngle:3.25},2)).toBe('Field 3 · Object Height 3.25 mm');
  for(const half of [0.003, 1.5, 5, 68, 176, 3450]) expect(spotTickStep(half*2,118)).toBeLessThanOrEqual(half);
});

test('eight fields have independent titles, signed ticks and circular dots after zoom and resize',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'triplet.json'}),model);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^スポットダイアグラム$/}).click();
  const iframe=page.locator('iframe[src*="spot-diagram"]').first();
  const frame=iframe.contentFrame();
  await frame.locator('button[data-coopt-action=calculate]').click();
  const canvas=frame.locator('canvas[data-panels="8"]');
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('aria-label',/視野 8 · 像高 21\.633 mm/);
  const measure=()=>canvas.evaluate(async (node:HTMLCanvasElement)=>{
    const ctx=node.getContext('2d')!;
    const fill=ctx.fillText;
    const numbers:string[]=[],titles:number[]=[], horizontal:number[]=[];
    ctx.fillText=function(text,x,y,w){
      if(/^視野 /.test(text))titles.push(y);
      if(text==='X (µm)')horizontal.push(y);
      if(/^[−0-9]/.test(text))numbers.push(text);
      fill.call(this,text,x,y,w);
    };
    const host=node.parentElement as any;
    window.OpticsChart.resize(host);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    ctx.fillText=fill;
    return {count:titles.length,rows:new Set(titles).size,units:horizontal.length,
      negative:numbers.filter(t=>t.startsWith('−')).length,positive:numbers.filter(t=>Number(t)>0).length,
      spacing:Math.min(...titles.flatMap(a=>horizontal.map(b=>Math.abs(a-b)))),
      dots:host.data.filter((s:any)=>s.showlegend===false).every((s:any)=>s.marker.symbol==='dot'&&s.marker.size===2)};
  });
  const full=await measure();
  expect(full).toMatchObject({count:8,rows:2,units:8,dots:true});
  expect(full.negative).toBeGreaterThanOrEqual(16);
  expect(full.positive).toBeGreaterThanOrEqual(16);
  expect(full.spacing).toBeGreaterThan(16);
  await canvas.press('+');
  expect((await measure()).negative).toBeGreaterThanOrEqual(16);
  await iframe.evaluate(el=>el.style.width='500px');
  await expect.poll(async()=>(await measure()).rows).toBe(4);
  const small=await measure();
  expect(small.spacing).toBeGreaterThan(16);
  expect(small.negative).toBeGreaterThanOrEqual(16);
  expect(await frame.locator('.analysis-window-result').evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
});
