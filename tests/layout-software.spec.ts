import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ locale: 'ja-JP', launchOptions: {args:['--disable-webgl']} });

test('layout draws the traced model in every view without WebGL or an analysis chart', async ({page}) => {
  const name = 'WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
  const project = JSON.parse(readFileSync('Examples/' + name, 'utf8'));
  project.configurations.activeConfigId = project.configurations.configurations[2].id;
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(data => window.__loadAllDataObjectIntoApp(data, {filename:'layout.json'}), project);
  await page.getByRole('menubar').getByRole('button', {name:'表示', exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host = page.locator('iframe[data-coopt-window="render"]');
  const layout = page.frameLocator('iframe[data-coopt-window="render"]');
  for (const label of ['3D','X-Z','Y-Z']) {
    if (label !== '3D') await layout.getByRole('button',{name:label, exact:true}).click();
    await expect.poll(() => host.evaluate(element => {
      const w = (element as HTMLIFrameElement).contentWindow!;
      const scene = w.scene ?? w.getScene?.();
      const canvas = w.document.querySelector<HTMLCanvasElement>('#threejs-canvas-container canvas[data-layout-backend="canvas2d"]');
      if (!scene || !canvas) return null;
      const colours = new Set<number>();
      scene.traverseVisible((o:any) => {
        if (o.userData.isRayLine) colours.add(o.material.color.getHex());
      });
      const rgba = canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
      // Overlapping paths may obscure the axial ray. Check the actual palette.
      let rayPixels = 0;
      for(let i=0;i<rgba.length;i+=4) {
        const rgb = (rgba[i]<<16) | (rgba[i+1]<<8) | rgba[i+2];
        if (rgba[i+3]>40 && colours.has(rgb)) rayPixels++;
      }
      return {mode:scene.userData.renderSectionAxis || '3D', rays:colours.size>0, painted:rayPixels>50, chart:!!w.document.querySelector(".optics-chart")};
    })).toEqual({ mode:label.replace('-',''), rays:true, painted:true, chart:false });
  }
});

test('OPD fan, seeded tolerance batches and confidence intervals agree with the scalar path', async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  const result = await page.evaluate(async () => {
    const load = (path:string) => import(new URL(path,document.baseURI).href);
    const m = await load('tests/analysis-kernel-fixture.ts');
    const api = await m.preloadRustRayTracingWasm();
    const keys = ['opd_fan_sections','tolerance_deltas','wilson_interval'];
    const orig = keys.map(k=>api[k]);
    if (!orig.every(fn=>typeof fn==='function')) throw Error('WASM not ready');
    const compute = () => {
      const grid = (fn:any) => Array.from({length:9},(_,r)=>Array.from({length:9},(_,c)=>fn((c-4)/4,(r-4)/4)));
      const opd = grid((x:number,y:number)=>x*x+y*y>1 || (!x && !y) ? null : x*x-y);
      const xx=grid((x:number)=>x), yy=grid((_:number,y:number)=>y);
      const fan = [[0,0],[3,4],[2,2]].map(([x,y])=>m.extractOpdFanSections(opd,xx,yy,x,y));
      const params = ['uniform','normal','normal','normal'].map((distribution,i)=>({
        distribution, minusTolerance:i+0.3,plusTolerance:1.4,sigmaMode:['','full-width','one-sigma','three-sigma'][i]
      }));
      const next = m.createToleranceSampler(params,4294967291,2);
      const draws = [0,1,2,3,0,1,0,1,2,3,0,1,2,3,0,1,2,3].map(i=>next(i));
      return {fan,draws,interval:m.wilsonConfidence95(3,20)};
    };
    const wasm=compute();
    try {
      keys.forEach(k=>api[k]=undefined);
      const scalar=compute();
      return {wasm,scalar};
    } finally { keys.forEach((k,i)=>api[k]=orig[i]); }
  });
  expect(result.wasm.fan).toEqual(result.scalar.fan);
  expect(result.wasm.interval).toEqual(result.scalar.interval);
  result.wasm.draws.forEach((v:number,i:number)=>expect(v).toBeCloseTo(result.scalar.draws[i],13));
});

test('rotated PSF cells with unequal pixel pitches conserve energy and match the scalar path', async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  const diff = await page.evaluate(async () => {
    const load = (path:string) => import(new URL(path,document.baseURI).href);
    const m = await load('tests/analysis-kernel-fixture.ts');
    const api = await m.preloadRustRayTracingWasm();
    const saved = api.rebin_psf;
    if (typeof saved !== 'function') throw Error('Missing rebin_psf');
    const psf=Array.from({length:12},(_,y)=>Array.from({length:10},(_,x)=> (x+3*y)%11 ));
    const compute = () => [0,90,-37.5,22.5].map(deg=>m.resamplePsfToImageKernel(psf,0.75,0.52,1.5,21,deg).data);
    const wasm=compute();
    try {
      api.rebin_psf=undefined;
      const scalar=compute();
      return wasm.map((image,i)=>({
        energy:image.reduce((s:number,v:number)=>s+v,0),
        max:image.reduce((d:number,v:number,j:number)=>Math.max(d,Math.abs(v-scalar[i][j])),0)
      }));
    } finally { api.rebin_psf=saved; }
  });
  for(const entry of diff) {
    expect(entry.energy).toBeCloseTo(1,6);
    expect(entry.max).toBe(0);
  }
});

test('detector kernels match scalar pixels and handle line spread, colour and edges', async ({page}) => {
  await page.goto('./', {waitUntil:'domcontentloaded'});
  const result = await page.evaluate(async () => {
    const load = (path:string) => import(new URL(path,document.baseURI).href);
    const m = await load('tests/analysis-kernel-fixture.ts');
    const api = await m.preloadRustRayTracingWasm();
    const keys = ['warp_detector','DetectorConvolution','mix_spectral_rgba','detector_difference'];
    const original = keys.map(k=>api[k]);
    if (!original.every(fn=>typeof fn==='function')) throw Error('Missing detector kernel');
    const w=35,h=21;
    const image={width:w,height:h,rgba:Uint8ClampedArray.from({length:w*h*4},(_,i)=>i%4===3?255:(i*19+7)%256)};
    const map={gridSize:2,idealX:[-1,1,-1,1],idealY:[-1,-1,1,1],realX:[-1.04,1.1,-1.03,1.08],realY:[-1.15,-1.1,1.17,1.13]};
    const kernel={size:3,data:new Float32Array([0,0,0,0.25,0.5,0.25,0,0,0]),
      sparse:[{dx:-1,dy:0,weight:0.25},{dx:0,dy:0,weight:0.5},{dx:1,dy:0,weight:0.25}]};
    const line=(axis:string)=>({...kernel,lineSpread:{axis,profile:new Float32Array([0.25,0.5,0.25]),
      segments:[{start:-1,end:-1,weight:0.25},{start:0,end:0,weight:0.5},{start:1,end:1,weight:0.25}]}});
    const compute=async()=>{
      const warp=m.warpImageWithDistortion(image,map);
      const node={xNorm:0,yNorm:0,kernel};
      const scalar=await m.convolveImageSpatiallyVarying(warp,[node],{tileSize:16});
      const lineX=await m.convolveImageSpatiallyVarying(image,[{...node,kernel:line('x')}],{tileSize:16});
      const rgb=await m.convolveImageSpatiallyVarying(image,[{...node,kernel:line('x'),redKernel:line('x'),greenKernel:line('y'),blueKernel:kernel}],{tileSize:16});
      const mix=m.combineImageSimulationSpectralLayers([{image:rgb,weight:0.7,linearRgb:[0.2,0,1]},{image:scalar,weight:0.5,linearRgb:[1,0,0.1]}]);
      const {difference,differencePercent} = m.compareDetectorImages(image,mix,2.5);
      return [...[warp,scalar,lineX,rgb,mix,difference].map(v=>v.rgba),[differencePercent]];
    };
    const wasm=await compute();
    let scalar;
    try { keys.forEach(k=>api[k]=undefined); scalar=await compute(); }
    finally {keys.forEach((k,i)=>api[k]=original[i]);}
    return {max:wasm.map((a,i)=>a.reduce((d:number,v:number,j:number)=>Math.max(d,Math.abs(v-scalar[i][j])),0)),
      changes:wasm.slice(0,5).map(a=>a.some((v:number,i:number)=>v!==image.rgba[i])),
      stats:Array.from(api.spot_statistics(new Float64Array([1,-1,7,7])))};
  });
  expect(result.max).toEqual([0,0,0,0,0,0,0]);
  expect(result.changes).toEqual([true,true,true,true,true]);
  expect(result.stats).toEqual([4,3,5,5]);
});
