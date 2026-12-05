import {test,expect} from '@playwright/test';

test.use({locale:'ja-JP'});
test('layout traces both branches and stops clipped rays at the aperture',async({page})=>{
  await page.goto('./');await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async()=>{
    const group=(id:string,z:number,gaps:number[],narrow=false)=>({id,name:id,source:'rows',visible:true,positionMm:[0,0,z],rotationDeg:[0,0,0],
      rows:gaps.map((thickness,i)=>({id:i,surfType:'Spherical',radius:'INF',material:'AIR',semidia:narrow && i===1?.01:3,thickness}))});
    const groups=[group('Input',0,[5,0]),group('Wide',5,[4,6,0]),group('Narrow',5,[4,6,0],true),group('Camera',15,[7,0])];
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
  await f.getByRole('button',{name:'オプション',exact:true}).click();
  await f.locator('#render-ray-count').fill('3');
  await expect.poll(read).toMatchObject({lambda:550,count:6,reached:4,segments:{Input:3,Wide:6,Narrow:4,Camera:3}});
  const endPoints=(await read())!.ends.split(',').map(Number);
  expect(endPoints.filter(z=>z===9)).toHaveLength(3);
  expect(endPoints.filter(z=>z===15)).toHaveLength(1);
});
