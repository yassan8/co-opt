import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Frame } from '@playwright/test';

test.use({ locale: 'ja-JP' });

const heights = Array.from({length: 8}, (_, i) => 21.633 * i / 7);
const stopRadius = 4.379;
const z = [0, 0, 5.99999085, 8.68440665, 11.53439395, 14.13439305, 16.38270194, 19.78723068, 60.12655192];

async function openTriplet(page: Page, fields = heights, position = 'ImageHeight') {
  // Powered triplet, with catalog glasses and no explicit indices.
  const rows = [
    ['Object', 'INF', 'AIR', 15],
    ['', 20.003, 'N-BK7', 9],
    ['', -77.265, 'AIR', 9],
    ['', -27.939, 'N-F2', 8],
    ['', 23.977, 'AIR', 8],
    ['Stop', 'INF', 'AIR', stopRadius],
    ['', 71.983, 'N-BK7', 8],
    ['', -20.543, 'AIR', 8],
    ['Image', 'INF', 'AIR', 24],
  ].map(([type, radius, material, semidia], id) => ({
    id, 'object type': type, surfType: 'Spherical', apertureShape: 'Circular',
    radius, thickness: id === 0 ? (position==='Rectangle' ? 150 : 'INF') : id === 8 ? 0 : z[id+1]-z[id], material, semidia,
  }));
  const object = fields.map((yHeightAngle, i) => ({
    id: i + 1, enabled: true, position, xHeightAngle: 0, yHeightAngle, angle: yHeightAngle,
  }));
  const source = [{ id: 1, wavelength: 0.5875618, primary: 'Primary Wavelength', weight: 1 }];
  const config = { id: '1', name: 'Triplet', source, object, opticalSystem: rows,
    designConnections: [], opticalSurfaces: [], meritFunction: [], systemData: {},
    opticalSubsystems: [{ id: 'sequential', name: 'Triplet', source: 'rows', pathId: 'main', visible: true,
      positionMm: [0, 0, 0], rotationDeg: [0, 0, 0], rows }],
  };

  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'ja'));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function' && window.getWASMSystem?.()?.isWASMReady);
  await page.evaluate(model => window.__loadAllDataObjectIntoApp(model, { filename: 'triplet.json' }),
    { source, object, systemData: {}, meritFunction: [], systemRequirements: [],
      configurations: { activeConfigId: '1', configurations: [config], systemRequirements: [], meritFunction: [] } });
  const nav = page.getByRole('button', { name: 'ナビゲーターを開く', exact: true });
  await nav.click();
  const layout = page.locator('.win-tree-leaf').filter({ hasText: /^光学配置$/ });
  if (!await layout.count()) await page.locator('.win-tree-subgroup-label').filter({ hasText: '光学系' }).click();
  await layout.click();
  const frameHost = page.locator('iframe[data-coopt-window="render"]');
  const frame = (await (await frameHost.elementHandle())!.contentFrame())!;
  return frame;
}

function readRays(frame: Frame, axis = '3D') {
  return frame.evaluate(axis => {
    const w = window as any;
    const scene = w.scene ?? w.getScene?.();
    const camera = w.camera ?? w.getCamera?.();
    if (!scene || !camera || (scene.userData.renderSectionAxis || '3D') !== axis) return [];
    const lines: {field:number, chief:boolean, pts:number[][]}[] = [];
    scene.traverseVisible(line => {
      if (!line.userData.isRayLine || !line.layers.test(camera.layers)) return;
      const attr = line.geometry.getAttribute('position');
      for (const span of line.userData.raySpans ?? [{start:0, count:attr.count, objectId:line.userData.objectId}]) {
        const id = String(span.objectId);
        const pts: number[][] = [];
        for (let i = span.start; i < span.start + span.count; i++) {
          const p = line.localToWorld(new w.THREE.Vector3().fromBufferAttribute(attr, i)).toArray();
          if (!pts.length || pts.at(-1)!.some((v,j) => p[j] !== v)) pts.push(p);
        }
        lines.push({field: Number(id.match(/-obj(\d+)/)?.[1]), chief: id.startsWith('chief-'), pts});
      }
    });
    return lines;
  }, axis);
}

test('the chief and surrounding rays share the catalog-based image-height solution', async ({page}) => {
  const frame = await openTriplet(page);
  await expect.poll(async () => (await readRays(frame)).filter(r=>r.chief).length).toBe(8);
  const rays = await readRays(frame);
  for (const [i,height] of heights.entries()) {
    const fan = rays.filter(r=>r.field===i);
    const chief = fan.find(r=>r.chief)!.pts;
    const slope = (pts:number[][]) => (pts[1][1]-pts[0][1])/(pts[1][2]-pts[0][2]);
    const angle = Math.atan(slope(chief))*180/Math.PI;
    const ys = fan.filter(r=>!r.chief).map(r=>r.pts.at(-1)![1]);
    console.log(i, angle, chief.at(-1)![1], Math.min(...ys), Math.max(...ys));
    expect(ys.length).toBeGreaterThan(1);
    expect(chief.at(-1)![1]).toBeCloseTo(height, 4);
    for(const ray of fan) expect(slope(ray.pts)).toBeCloseTo(slope(chief), 5);
    if (i===7) {
      expect(angle).toBeCloseTo(23.79156, 3);
      expect(Math.max(...ys.map(y=>Math.abs(y-height)))).toBeLessThan(0.03);
    }
  }
});

for (const position of ['ImageHeight', 'Angle']) {
  test(position + ' layouts trace the full pupil and can switch back to a fan', async ({page}) => {
    const frame = await openTriplet(page, [0], position);
    const options = frame.getByRole('button', {name:'オプション', exact:true});
    const pattern = frame.getByLabel('光線の配置', {exact:true});
    await options.click();
    await expect(pattern).toHaveValue('cross');
    const count = frame.locator('#render-ray-count');
    const atStop = async () => (await readRays(frame)).map(r=>r.pts.find(p=>Math.abs(p[2]-z[5])<1e-4)!);
    const check = async (axis:string,n:number) => {
      await expect.poll(async () => (await readRays(frame,axis)).length, {timeout:12000}).toBe(n);
      expect((await readRays(frame,axis)).filter(r=>r.chief)).toHaveLength(1);
    };
    await count.fill('25');
    await pattern.selectOption('annular');
    const radii = async () => [...new Set((await atStop()).map(p=>p && Math.round(1000*Math.hypot(p[0],p[1])/stopRadius)))].sort((a,b)=>a-b);
    await expect.poll(radii,{timeout:12000}).toEqual([0,500,1000]);
    await check('3D',25);
    await pattern.selectOption('grid');
    await expect.poll(radii,{timeout:12000}).toEqual([0,354,500,707,791,1000]);
    await check('3D',25);
    const grid = await atStop();
    expect(new Set(grid.map(([x,y])=>[x,y].map(v=>Math.round(1000*v)).join(','))).size).toBe(25);
    for(const i of [0,1]) expect(new Set(grid.map(p=>Math.round(1000*p[i]))).size).toBe(5);
    await count.fill('1');
    await check('3D',1);
    await pattern.selectOption('annular');
    await count.fill('9');
    await check('3D',9);
    for (const [label,axis] of [['X-Z','XZ'],['Y-Z','YZ']]) {
      await frame.getByRole('button',{name:label,exact:true}).click();
      await check(axis,9);
      if (!await count.isVisible()) await options.click();
      const projection = frame.locator('#render-project-section-rays');
      await projection.uncheck();
      await check(axis,3);
      await projection.check();
      await check(axis,9);
    }
    await pattern.selectOption('cross');
    await frame.getByRole('button',{name:'3D',exact:true}).click();
    // Existing Angle fans count per axis, with a shared chief. ImageHeight uses the total.
    await check('3D',position==='Angle'?17:9);
    await expect.poll(async () => (await atStop()).filter(p=>Math.abs(p[0]*p[1])>1e-6).length).toBe(0);
  });
}

test('area patterns preserve parallel input rays and the actual chief hit at all eight heights', async ({page})=>{
  const frame = await openTriplet(page);
  await frame.getByRole('button', {name:'オプション',exact:true}).click();
  const pattern = frame.getByLabel('光線の配置',{exact:true});
  const count = frame.locator('#render-ray-count');
  await count.fill('25');
  for (const mode of ['annular','grid']) {
    await pattern.selectOption(mode);
    await expect.poll(async () => {
      const onAxis=(await readRays(frame)).filter(r=>r.field===0);
      if (onAxis.length !== 25) return 0;
      const radii=onAxis.map(r=>r.pts.find(p=>Math.abs(p[2]-z[5])<1e-4)!)
        .map(p=>Math.round(1000*Math.hypot(p[0],p[1])/stopRadius));
      return new Set(radii).size;
    }).toBe(mode==='annular'?3:6);
    const rays=await readRays(frame);
    console.log(mode, heights.map((_,i)=>rays.filter(r=>r.field===i).length));
    for (const [field,height] of heights.entries()) {
      const fan=rays.filter(r=>r.field===field);
      expect(fan.length).toBeGreaterThan(9);
      const chiefs=fan.filter(r=>r.chief);
      expect(chiefs).toHaveLength(1);
      const chief=chiefs[0].pts;
      expect(chief.at(-1)![1]).toBeCloseTo(height,4);
      const slope=(p:number[][])=>(p[1][1]-p[0][1])/(p[1][2]-p[0][2]);
      const unique=new Set<string>();
      for(const {pts} of fan) {
        expect(slope(pts)).toBeCloseTo(slope(chief),5);
        const hit=pts.find(p=>Math.abs(p[2]-z[5])<1e-4)!;
        expect(Math.hypot(hit[0],hit[1])).toBeLessThanOrEqual(stopRadius+1e-5);
        unique.add(hit.slice(0,2).map(v=>v.toFixed(4)).join(','));
      }
      expect(unique.size).toBe(fan.length);
    }
  }
  await count.fill('1');
  await expect.poll(async () => (await readRays(frame)).length).toBe(8);
  await pattern.selectOption('annular');
  await expect.poll(()=>frame.evaluate(()=>localStorage.getItem('coopt.render.layoutPupilPattern'))).toBe('annular');
  await frame.goto(frame.url());
  await frame.getByRole('button', {name:'オプション',exact:true}).click();
  await expect(pattern).toHaveValue('annular');
});

test('finite object heights keep one fixed source with a 2D pupil', async ({page}) => {
  const frame=await openTriplet(page,[0],'Rectangle');
  await frame.getByRole('button', {name:'オプション',exact:true}).click();
  await frame.locator('#render-ray-count').fill('9');
  for (const mode of ['grid','annular']) {
    await frame.locator('#render-layout-pattern').selectOption(mode);
    await expect.poll(async () => {
      const rays=await readRays(frame);
      if (rays.length!==9) return [];
      const samples=rays.map(ray=>ray.pts[5]);
      return samples.map(p=>Math.round(1000*Math.hypot(p[0],p[1])/stopRadius)).sort((a,b)=>a-b);
    },{timeout:10000}).toEqual(mode==='grid'?[0,707,707,707,707,1000,1000,1000,1000]:[0,1000,1000,1000,1000,1000,1000,1000,1000]);
    const rays=await readRays(frame);
    expect(new Set(rays.map(r=>r.pts[0].join(','))).size).toBe(1);
  }
});

test('contact-stop zoom keeps the outer image-height field with either area pattern', async ({page})=>{
  const filename='WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
  const model=JSON.parse(readFileSync('Examples/'+filename,'utf8'));
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function' && window.getWASMSystem?.()?.isWASMReady);
  await page.evaluate(({model,filename})=>window.__loadAllDataObjectIntoApp(model,{filename}),{model,filename});
  await page.getByRole('button',{name:'表示',exact:true}).first().click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  const frame=(await (await host.elementHandle())!.contentFrame())!;
  await frame.getByRole('button',{name:'オプション',exact:true}).click();
  for(const [mode,count] of [['annular',25],['grid',13]] as const) {
    await frame.locator('#render-ray-count').fill(String(count));
    await frame.locator('#render-layout-pattern').selectOption(mode);
    await expect.poll(async ()=>(await readRays(frame)).filter(r=>r.field===0).length,{timeout:15000}).toBe(count);
    const rays=await readRays(frame);
    console.log(mode, heights.map((_,i)=>rays.filter(r=>r.field===i).length));
    for(const [i,h] of heights.entries()){
      const fan=rays.filter(r=>r.field===i);
      expect(fan.length).toBeGreaterThan(1);
      expect(fan.find(r=>r.chief)!.pts.at(-1)![1]).toBeCloseTo(h,4);
    }
  }
});
