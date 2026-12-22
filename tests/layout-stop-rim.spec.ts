import { expect, test, type Page } from '@playwright/test';
import { readRays } from './layout-rays';

test.use({ locale: 'ja-JP' });

test('Image-height layout traces the stop rim on first open and after changing ray density', async ({ page }) => {
  const stopRadius = 4.682305610947847;
  const rows = [
    ['Object', 'INF', 'INF', 'AIR', 15],
    ['', 23, 4, 'N-BK7', 9],
    ['', -72, 3, 'AIR', 9],
    ['', -32, 2, 'N-F2', 8],
    ['', 28, 1.5, 'AIR', 8],
    ['Stop', 'INF', 1.5, 'AIR', stopRadius],
    ['', 70, 4, 'N-BK7', 8],
    ['', -23, 44, 'AIR', 8],
    ['Image', 'INF', 0, 'AIR', 24],
  ].map(([type, radius, thickness, material, semidia], id) => ({
    id, 'object type': type, surfType: 'Spherical', apertureShape: 'Circular',
    radius, thickness, material, semidia,
  }));
  const object = [0, 15.143315, 21.633308].map((yHeightAngle, i) => ({
    id: i + 1, enabled: true, position: 'ImageHeight', xHeightAngle: 0, yHeightAngle, angle: 0,
  }));
  const source = [{ id: 1, wavelength: 0.5875618, primary: 'Primary Wavelength', weight: 1 }];
  const config = { id: '1', name: 'Triplet', source, object, opticalSystem: rows,
    designConnections: [], opticalSurfaces: [], meritFunction: [], systemData: {},
    opticalSubsystems: [{ id: 'sequential', name: 'Triplet', source: 'rows', pathId: 'main', visible: true,
      positionMm: [0, 0, 0], rotationDeg: [0, 0, 0], rows }],
  };

  await page.addInitScript(() => localStorage.setItem('coopt.ui.language', 'ja'));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function');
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
  const count = frame.locator('#render-ray-count');
  const options = frame.getByRole('button', { name: 'オプション', exact: true });

  async function checkEdges(axis: string, count: number) {
    const axes = axis === '3D' ? ['x', 'y'] : [axis === 'XZ' ? 'x' : 'y'];
    await expect.poll(() => frame.evaluate(({ axis, count, axes, radius }) => {
      const scene = window.scene ?? window.getScene?.();
      const camera = window.camera ?? window.getCamera?.();
      if (!scene || !camera || (scene.userData.renderSectionAxis || '3D') !== axis) return false;
      const hits: { field: number; x: number; y: number }[] = [];
      const ids: string[] = [];
      scene.traverseVisible(line => {
        if (!line.userData.isRayLine || !line.layers.test(camera.layers)) return;
        for (const span of line.userData.raySpans) ids.push(span.objectId);
        const field = Number(String(line.userData.objectId).match(/-obj(\d+)/)?.[1]);
        const pts = line.geometry.getAttribute('position');
        for (let i = 0; i < pts.count; i++) {
          const p = line.localToWorld(new window.THREE.Vector3().fromBufferAttribute(pts, i));
          if (Math.abs(p.z - 10.5) < 1e-5) hits.push({ field, x: p.x, y: p.y });
        }
      });
      // Confirm ray identity from the uploaded spans, independently of stop-aiming residuals.
      if (count === 1) return ids.length === 3 && hits.length === 3 && [0,1,2].every(field=>
        ids.some(id=>id.startsWith('chief-obj'+field+'-ray')) && hits.some(p=>p.field===field));
      if (hits.filter(hit => hit.field === 0).length !== 2 * Math.floor(count / 2) + 1) return false;
      // S1 clips the lower meridional marginal ray at full field. It must stay absent.
      return [0, 1, 2].every(field => axes.every(coord => [-1, 1].every(sign => {
        const present = hits.some(p => p.field === field && Math.abs(p[coord] - sign * radius) < 2e-5);
        return present === !(field === 2 && coord === 'y' && sign === -1);
      })));
    }, { axis, count, axes, radius: stopRadius }), { timeout: 30000 }).toBe(true);
  }

  await checkEdges('3D', 6); // No option change to trigger the initial draw.
  for (const [label, axis] of [['3D', '3D'], ['Y-Z', 'YZ'], ['X-Z', 'XZ']]) {
    if (axis !== '3D') await frame.getByRole('button', { name: label, exact: true }).click();
    if (!await count.isVisible()) await options.click();
    await count.fill('');
    await expect(count).toHaveValue('');
    await count.press('1');
    await count.press('Enter');
    await expect(count).toHaveValue('1');
    await checkEdges(axis, 1);
    for (const n of [10, 7, 6]) {
      await count.fill('');
      await count.pressSequentially(String(n));
      await expect(count).toHaveValue(String(n));
      await count.press('Tab');
      await checkEdges(axis, n);
    }
  }
});


// A diverging singlet makes the entrance radius quite different from the
// physical stop radius. Include a skew field and a finite object in addition
// to the image-height case. Verify the actual vertices sent to the renderer.
async function divergingFan(page: Page, finite: boolean, rectangular = false, clipped = false) {
  const source = [{id:1, wavelength:0.5875618, primary:'Primary Wavelength', weight:1}];
  const object = [[0,0],[0,5],[3,4]].map(([xHeightAngle,yHeightAngle],i)=>({
    id:i+1, enabled:true, position:finite?'Rectangle':'Angle', xHeightAngle,yHeightAngle,angle:yHeightAngle,
  }));
  const rows = [
    ['Object','INF',finite?150:'INF','AIR',15],
    ['',-45,12,'N-BK7',clipped?3.6:20],
    ['',45,66,'AIR',25],
    ['Stop','INF',15,'AIR',12],
    ['Image','INF',0,'AIR',50],
  ].map(([type,radius,thickness,material,semidia],id)=>({
    id,'object type':type,surfType:'Spherical',radius,thickness,material,semidia,
    ...(type==='Stop' && rectangular ? {apertureShape:'Rectangular',semiX:10,semiY:6} : {apertureShape:'Circular'}),
  }));
  const config = {
    id:'1',name:'Singlet',source,object,opticalSystem:rows,systemData:{},
    opticalSubsystems:[{id:'sequential',source:'rows',pathId:'main',visible:true,
      positionMm:[0,0,0],rotationDeg:[0,0,0],rows}],
  };
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'singlet.json'}),{
    source,object,systemData:{},systemRequirements:[],meritFunction:[],
    configurations:{activeConfigId:'1',configurations:[config],systemRequirements:[],meritFunction:[]},
  });
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const handle=await page.locator('iframe[data-coopt-window="render"]').elementHandle();
  return (await handle!.contentFrame())!;
}

for (const finite of [false,true]) {
  test('Cross rays hit the local stop axes and preserve the '+(finite?'finite object point':'field direction'),async({page})=>{
    const frame=await divergingFan(page,finite,finite);
    const z=finite?228:78, rx=finite?10:12, ry=finite?6:12;
    const check=async(axis:string,n:number)=>{
      const half=Math.floor(n/2);
      const expected=[[0,0]];
      for(let i=1;i<=half;i++){
        if(axis!=='YZ')expected.push([-rx*i/half,0],[rx*i/half,0]);
        if(axis!=='XZ')expected.push([0,-ry*i/half],[0,ry*i/half]);
      }
      await expect.poll(async()=>(await readRays(frame,axis)).length).toBe(3*expected.length);
      const lines=await readRays(frame,axis);
      for(const field of [0,1,2]){
        const fan=lines.filter(line=>line.field===field);
        expect(fan).toHaveLength(expected.length);
        const chief=fan.filter(line=>line.chief);
        expect(chief).toHaveLength(1);
        const points=fan.map(line=>line.pts.find(p=>Math.abs(p[2]-z)<2e-5)!);
        expect(points.every(Boolean)).toBe(true);
        for(const [x,y] of expected){
          const miss=Math.min(...points.map(p=>Math.hypot(p[0]-x,p[1]-y)));
          expect(miss,axis+' field '+field+' stop '+[x,y]).toBeLessThan(2e-5);
        }
        if (axis!=='3D')continue;
        for (const line of fan) {
          const [a,b]=line.pts, [c,d]=chief[0].pts;
          if(finite) expect(a).toEqual(c);
          else for(const k of [0,1]) {
            expect((b[k]-a[k])/(b[2]-a[2])).toBeCloseTo((d[k]-c[k])/(d[2]-c[2]),5);
          }
        }
      }
    };
    await check('3D',6);
    await frame.getByRole('button',{name:'オプション',exact:true}).click();
    const count=frame.locator('#render-ray-count');
    const pattern=frame.locator('#render-layout-pattern');
    // A cached area pattern must not replace the fan after switching back.
    const fanCount=(await readRays(frame)).length;
    await pattern.selectOption(finite?'annular':'grid');
    await expect.poll(async()=>{
      const area=await readRays(frame);
      // A sparse ring can fall entirely outside the rectangular opening.
      const chiefs=new Set(area.filter(ray=>ray.chief).map(ray=>ray.field));
      return chiefs.size===3 && area.length!==fanCount;
    }).toBe(true);
    await pattern.selectOption('cross');
    await check('3D',6);
    for(const n of [1,3,7]){
      await count.fill(String(n));
      await count.press('Tab');
      await check('3D',n);
    }
    for(const [label,axis] of [['Y-Z','YZ'],['X-Z','XZ'],['3D','3D']]){
      await frame.getByRole('button',{name:label,exact:true}).click();
      await check(axis,7);
    }
  });
}

test('An upstream opening limits the transmitted fan without stretching the rays to the stop',async({page})=>{
  const frame=await divergingFan(page,false,false,true);
  const axial=async()=>(await readRays(frame)).filter(r=>r.field===0);
  await expect.poll(async()=>(await axial()).length).toBe(13);
  const rays=await axial();
  const maxRadius=(i:number)=>Math.max(...rays.map(r=>Math.hypot(r.pts[i][0],r.pts[i][1])));
  expect(maxRadius(1)).toBeGreaterThan(3.59);
  expect(maxRadius(1)).toBeLessThanOrEqual(3.6+2e-5);
  expect(maxRadius(3)).toBeLessThan(10);
});
