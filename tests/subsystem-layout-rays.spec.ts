import {test,expect} from '@playwright/test';
import { checkSectionFit } from './layout-rays';

test.use({locale:'ja-JP'});
test('layout traces both branches and stops clipped rays at the aperture',async({page})=>{
  await page.goto('./');await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async()=>{
    const group=(id:string,z:number,gaps:number[],narrow=false)=>({id,name:id,source:'rows',visible:true,positionMm:[0,0,z],rotationDeg:[0,0,0],
      rows:gaps.map((thickness,i)=>({id:i,surfType:'Spherical',radius:'INF',material:'AIR',semidia:narrow && i===1?.01:3,thickness}))});
    const groups=[group('Input',0,[5,0]),group('Wide',5,[4,6,0]),group('Narrow',5,[4,6,0],true),group('Camera',15,[7,0])];
    Object.assign(groups[1].rows[1], {semiX:4,semiY:5,apertureShape:'rectangular'});
    Object.assign(groups[0].rows[0], {semiX:3,semiY:4});
    Object.assign(groups[2].rows[1], {opticalRole:'slit'});
    Object.assign(groups[3].rows[1], {'object type':'Stop',material:'N-BK7'});
    const links=[['Input','Wide'],['Input','Narrow'],['Wide','Camera'],['Narrow','Camera']].map(([from,to])=>({from,to,align:false,sharedSurface:true,interaction:'transmit'}));
    const config={id:1,name:'Test',source:[{wavelength:.55,primary:true}],object:[{position:'Angle',xHeightAngle:0,yHeightAngle:0}],systemData:{entrancePupilDiameterMm:4},
      opticalSubsystems:groups,subsystemRouting:'explicit',subsystemConnections:links};
    if(!await (window as any).__loadAllDataObjectIntoApp({configurations:{activeConfigId:1,configurations:[config],systemRequirements:[]}}))throw Error('Load failed');
  });
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});if(await nav.isVisible())await nav.click();
  const layout=page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/});
  if(!await layout.count())await page.locator('.win-tree-subgroup-label').filter({hasText:'光学系'}).click();
  await layout.click();
  const f=page.frameLocator('iframe[data-coopt-window="render"]');
  const frame=await (await page.locator('iframe[data-coopt-window="render"]').elementHandle())!.contentFrame();
  const read=()=>frame!.evaluate(()=>{const w=window as any;const rays=(w.scene??w.getScene?.())?.getObjectByName('coopt-subsystem-rays');
    if(!rays)return null;
    return {count:rays.userData.launched,reached:rays.userData.reached,lambda:rays.userData.wavelengthNm,
      segments:Object.fromEntries(rays.children.map((g:any)=>[g.name,g.geometry.attributes.position.count/2])),
      ends:rays.getObjectByName('Narrow')?.geometry.attributes.position.array.filter((_:number,i:number)=>i%6===5).sort().join(',')};
  });
  await expect.poll(async()=>(await read())?.count).toBe(18);
  const legend=f.locator('.subsystem-legend i');
  await expect(legend.nth(1)).toHaveCSS('background-color','rgb(221, 59, 59)');
  await frame!.evaluate(()=>{
    localStorage.setItem('coopt.palette.layout','contrast');
    window.dispatchEvent(new Event('coopt.palette.layout'));
  });
  await expect(legend.nth(1)).toHaveCSS('background-color','rgb(213, 94, 0)');
  await f.getByRole('button',{name:'オプション',exact:true}).click();
  await f.locator('#render-ray-count').fill('3');
  await expect.poll(read).toMatchObject({lambda:550,count:6,reached:4,segments:{Input:3,Wide:6,Narrow:4,Camera:3}});
  const endPoints=(await read())!.ends.split(',').map(Number);
  expect(endPoints.filter(z=>z===9)).toHaveLength(3);
  expect(endPoints.filter(z=>z===15)).toHaveLength(1);

  const layerState = () => frame!.evaluate(() => {
    const w = window as any, scene = w.scene ?? w.getScene(), camera = w.camera ?? w.getCamera();
    const layout = scene.getObjectByName('coopt-optical-subsystems');
    const item = (part:string, type:string, index:number) => layout.getObjectByName(part).children
      .find((o:any) => o.userData.type === type && o.userData.surfaceIndex0 === index);
    const face = item('Wide','lensSurface',1), rect = item('Wide','apertureRect',1), ellipse = item('Input','semidiaRing',0);
    const size = (o:any) => {
      o.geometry.computeBoundingBox();
      const {min,max} = o.geometry.boundingBox;
      return [max.x-min.x, max.y-min.y];
    };
    const line = layout.getObjectByName('coopt-subsystem-rays').children[0];
    return {face:face.layers.test(camera.layers), aperture:rect.layers.test(camera.layers),
      slitFace:!!item('Narrow','lensSurface',1), slitOutline:!!item('Narrow','apertureRect',1),
      refractingStop:!!item('Camera','lensSurface',1) && !!item('Camera','semidiaRing',1),
      rays:line.layers.test(camera.layers), widthHeight:size(rect), ellipse:size(ellipse), rayId:line.uuid};
  });
  // An ordinary redraw can run after the connected layout has been installed.
  // Its image-row index must never snap or remove an aperture in another system.
  const preserved = await frame!.evaluate(() => {
    const w = window as any, scene = w.scene ?? w.getScene();
    const layout = scene.getObjectByName('coopt-optical-subsystems');
    const geometry = () => {
      const outlines: unknown[] = [];
      layout.traverse((o:any) => {
        if (['apertureRect','semidiaRing'].includes(o.userData.type))
          outlines.push([o.uuid, ...o.geometry.attributes.position.array]);
      });
      return JSON.stringify(outlines);
    };
    const before = geometry();
    w.drawOpticalSystemSurfaces({scene, showSemidiaRing:true, opticalSystemData:[
      {id:0,'object type':'Object',surfType:'Spherical',radius:'INF',material:'AIR',semidia:3,thickness:70},
      {id:1,'object type':'Image',surfType:'Spherical',radius:'INF',material:'AIR',semidia:3,thickness:0}
    ]});
    return geometry() === before;
  });
  expect(preserved).toBe(true);
  const initial = await layerState();
  expect(initial).toMatchObject({face:true, aperture:true, rays:true, slitFace:false, slitOutline:true, refractingStop:true, widthHeight:[8,10], ellipse:[6,8]});
  const faces = f.getByRole('checkbox',{name:'光学面',exact:true});
  const apertures = f.getByRole('checkbox',{name:'アパーチャ輪郭',exact:true});
  for (const [showFaces, showApertures] of [[true,false],[false,false],[false,true],[true,true]]) {
    await faces.setChecked(showFaces);
    await apertures.setChecked(showApertures);
    await expect.poll(layerState).toMatchObject({face:showFaces,aperture:showApertures,rays:true,rayId:initial.rayId});
    expect((await read())?.ends).toBe(endPoints.join(','));
  }
  const canvas=f.locator('#threejs-canvas-container');
  await expect(canvas).toHaveCSS('opacity','1');
  for(const axis of ['XZ','YZ']){
    await f.getByRole('button',{name:axis[0]+'-Z',exact:true}).click();
    await expect.poll(()=>frame!.evaluate(()=>{
      const w=window as any, scene=w.scene??w.getScene();
      return scene.getObjectByName('coopt-optical-subsystems')?.userData.sectionAxis;
    })).toBe(axis);
    await checkSectionFit(frame!,axis);
    await expect(canvas).toHaveCSS('opacity','1');
    await expect(f.getByText('No optical data',{exact:true})).toHaveCount(0);
  }
  await f.getByRole('button',{name:'3D',exact:true}).click();
  await expect.poll(()=>frame!.evaluate(()=>{
    const w=window as any, scene=w.scene??w.getScene();
    return scene.getObjectByName('coopt-optical-subsystems')?.userData.sectionAxis??'3D';
  })).toBe('3D');
  await expect.poll(read).toMatchObject({lambda:550});
  await expect(canvas).toHaveCSS('opacity','1');
});
