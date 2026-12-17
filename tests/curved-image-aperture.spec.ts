import { expect, test, type Frame, type Page } from '@playwright/test';
import { editCell } from './lens-sheet-helpers';

test.use({ locale: 'ja-JP' });

async function openImage(page: Page, radius: number | 'INF', rectangle = false) {
  const rows = [
    { 'object type': 'Object', thickness: 'INF' },
    { 'object type': 'Stop', thickness: 3, semidia: 4 },
    { radius: 35, thickness: 4, material: 'N-BK7' },
    { radius: -35, thickness: 33 },
    { 'object type': 'Image', radius, thickness: 0, semidia: 12,
      ...(rectangle ? {apertureShape:'Rectangular', semiX:12, semiY:9} : {}) },
  ].map((row,id)=>({id, 'object type':'', surfType:'Spherical', apertureShape:'Circular',
    radius:'INF', semidia:7, material:'AIR', ...row}));
  const source = [{id:1, wavelength:0.5875618, primary:'Primary Wavelength', weight:1}];
  const object = [{id:1, enabled:true, position:'Angle', xHeightAngle:0, yHeightAngle:0, angle:0}];
  const config = {id:'1',name:'Detector',source,object,opticalSystem:rows,
    designConnections:[],opticalSurfaces:[],meritFunction:[],systemData:{},
    opticalSubsystems:[{id:'sequential',name:'Detector',source:'rows',pathId:'main',visible:true,
      positionMm:[0,0,0],rotationDeg:[0,0,0],rows}]};
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(model=>window.__loadAllDataObjectIntoApp(model,{filename:'detector.json'}),
    {source,object,systemData:{},meritFunction:[],systemRequirements:[],
      configurations:{activeConfigId:'1',configurations:[config],systemRequirements:[],meritFunction:[]}});
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  const layout=page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/});
  if(!await layout.count()) await page.locator('.win-tree-subgroup-label').filter({hasText:'光学系'}).click();
  await layout.click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  return (await (await host.elementHandle())!.contentFrame())!;
}

async function geometry(frame: Frame) {
  return frame.evaluate(()=>{
    const w=window as any;
    const scene=w.scene ?? w.getScene?.();
    const camera=w.camera ?? w.getCamera?.();
    const items:{type:string; points:number[][]}[]=[];
    if (!scene || !camera) return items;
    scene.traverseVisible(line=>{
      const d=line.userData;
      if (!line.layers.test(camera.layers)) return;
      const profile=d.type==='surfaceProfile' && d.surfaceIndex===5;
      if (!profile && !(d.surfaceIndex0===4 && ['semidiaRing','apertureRect'].includes(d.type))) return;
      const attr=line.geometry.getAttribute('position');
      const points:number[][]=[];
      for (let i=0;i<attr.count;i++) points.push(line.localToWorld(new w.THREE.Vector3().fromBufferAttribute(attr,i)).toArray());
      items.push({type:profile?d.profileType:d.type,points});
    });
    return items;
  });
}

function sag(radius:number | 'INF', x:number, y:number) {
  return radius==='INF' ? 0 : radius-Math.sign(radius)*Math.sqrt(radius*radius-x*x-y*y);
}

for(const radius of [25,-25,'INF'] as const) {
  test('3D circular image aperture follows R='+radius,async({page})=>{
    const frame=await openImage(page,radius);
    await expect.poll(async()=>(await geometry(frame)).some(o=>o.type==='YZ')).toBe(true);
    const items=await geometry(frame);
    const rings=items.filter(o=>o.type==='semidiaRing');
    for(const axis of ['XZ','YZ']) {
      const profile=items.find(o=>o.type===axis)!;
      expect(profile.points[0][2]).toBeCloseTo(40+sag(radius,12,0),4);
    }
    expect(rings).toHaveLength(1);
    for(const [x,y,z] of rings[0].points) {
      expect(z).toBeCloseTo(40+sag(radius,12,0),4);
      expect(Math.hypot(x,y)).toBeCloseTo(12,4);
    }
  });
}

test('a curved rectangular image aperture agrees with both section profiles',async({page})=>{
  const frame=await openImage(page,-25,true);
  await expect.poll(async()=>(await geometry(frame)).some(o=>o.type==='apertureRect')).toBe(true);
  const [rim]=(await geometry(frame)).filter(o=>o.type==='apertureRect');
  for(const [x,y,z] of rim.points) {
    expect(Math.max(Math.abs(x)/12,Math.abs(y)/9)).toBeCloseTo(1,5);
    expect(z).toBeCloseTo(40+sag(-25,x,y),4);
  }
  for(const [button,axis,half] of [['X-Z','XZ',12],['Y-Z','YZ',9]] as const) {
    await frame.getByRole('button',{name:button,exact:true}).click();
    await expect.poll(async()=>(await geometry(frame)).map(o=>o.type)).toEqual([axis]);
    const [profile]=await geometry(frame);
    for(const [x,y,z] of [profile.points[0],profile.points.at(-1)!]){
      expect(Math.hypot(x,y)).toBeCloseTo(half,4);
      expect(z).toBeCloseTo(40+sag(-25,x,y),4);
    }
  }
});

test('editing the detector radius in the LDE keeps the outline registered and independently visible',async({page})=>{
  const frame=await openImage(page,'INF');
  const rings=async()=>(await geometry(frame)).filter(o=>o.type==='semidiaRing');
  await expect.poll(async()=>(await rings()).length).toBe(1);
  await page.getByRole('button',{name:'ナビゲーターを開く',exact:true}).click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const cell=page.getByRole('gridcell',{name:'S4 曲率半径 (mm)',exact:true});
  for(const value of [25,-25,'INF'] as const) {
    await editCell(cell,String(value));
    // A field-table refresh can follow the edit before the optical table catches up.
    await page.evaluate(() => {
      const table=(window as any).tableObject;
      return table.replaceData(table.getData());
    });
    await expect.poll(()=>page.evaluate(()=>{
      const request=JSON.parse(localStorage.getItem('coopt.renderSyncRequest') || '{}');
      return request.rows?.at(-1)?.radius;
    })).toBe(value);
    await expect.poll(async()=>(await rings())[0]?.points[0][2]).toBeCloseTo(40+sag(value,12,0),4);
    expect(await rings()).toHaveLength(1);
  }
  await editCell(cell,'25');
  await expect.poll(async()=>(await rings())[0]?.points[0][2]).toBeCloseTo(40+sag(25,12,0),4);
  await page.locator('.win-mdi-window--intent .win-mdi-titlebar').getByRole('button',{name:/閉じる/}).click();
  await frame.getByRole('button',{name:'オプション',exact:true}).click();
  const face=frame.getByRole('checkbox',{name:'光学面',exact:true});
  const outline=frame.getByRole('checkbox',{name:'アパーチャ輪郭',exact:true});
  await face.uncheck();
  await expect.poll(async()=>(await geometry(frame)).map(o=>o.type)).toEqual(['semidiaRing']);
  await outline.uncheck();
  await expect.poll(()=>geometry(frame)).toEqual([]);
  await outline.check();
  await expect.poll(async()=>(await rings())[0]?.points[0][2]).toBeCloseTo(40+sag(25,12,0),4);
});
