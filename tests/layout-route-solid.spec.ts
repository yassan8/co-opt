import { test, expect } from '@playwright/test';

test.use({locale:'ja-JP'});

test('imported doublet has four joins per glass interval and a cut in its own frame', async ({page}) => {
  test.setTimeout(100_000);
  const face = (id:number,y:number,curvature:number,material:string) => ({
    id, label: 'Plane '+id, overrides: [],
    prescription: ['SUT SD','THI 0','CUY '+curvature, 'GLA '+material,
      "APE 1 6 6 0 0 0 1 0 0 1 ''",'SREF 1 60 0 0 0 0 0 0','TILT 12 '+y+' 0 90 0 0'],
  });
  // Local Z follows global Y. A global half-space through the origin misses this assembly.
  const surfaces = [face(1,0,0,'AIR'), face(2,5,.025,'N-BK7'), face(3,9,-.012,'N-F2'),
    face(4,12,-.02,'AIR'), face(5,50,0,'AIR')];
  const config = {id:1, name:'Tilted', source:[{wavelength:.55,primary:true}],
    object:[{position:'Angle',xHeightAngle:0,yHeightAngle:0}],systemData:{entrancePupilDiameterMm:3},
    opticalSubsystems:[{id:'pair',source:'route',visible:true,first:1,last:5,setting:1,name:'Pair'}],
    subsystemRouting:'explicit', subsystemConnections:[],
    interferometerPrescription:{name:'Doublet',design:{detectorSurface:5,routes:[{setting:1,surfaces}]}}};
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__loadAllDataObjectIntoApp && window.getWASMSystem?.()?.isWASMReady);
  await page.evaluate(async data => window.__loadAllDataObjectIntoApp(data),
    {configurations:{activeConfigId:1,configurations:[config]}});
  await page.getByRole('menubar').getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const host=page.locator('iframe[data-coopt-window="render"]');
  const f=(await (await host.elementHandle())!.contentFrame())!;
  await f.getByRole('button',{name:'3D',exact:true}).click();
  await f.getByRole('button',{name:'オプション',exact:true}).click();
  const toggle=(name:string,on=true) => f.getByRole('checkbox',{name,exact:true}).setChecked(on);
  const inspect=()=>f.evaluate(()=>{
    const w=window as any,s=w.scene??w.getScene(),c=w.camera??w.getCamera();
    const layout=s.getObjectByName('coopt-optical-subsystems');
    const spans:number[][]=[], cut:number[]=[], labels:string[]=[];
    let solids=0, sections=0, outline=0;
    layout?.updateMatrixWorld(true);
    layout?.traverseVisible((node:any)=>{
      if (!node.layers.test(c.layers)) return;
      const d=node.userData;
      if(d.type==='connectionLine') spans.push([d.frontId,d.backId,d.edge]);
      if(d.type==='semidiaRing') outline++;
      if(d.type==='renderSolid') solids++;
      if(d.type==='solidSectionOutline') {
        sections++;
        const a=node.geometry.attributes.position;
        for(let i=0;i<a.count;i++) {
          const p=node.localToWorld(new w.THREE.Vector3().fromBufferAttribute(a,i));
          cut.push(d.solidIndex0,p.x,p.z);
        }
      }
      if(d.annotation) labels.push(node.name);
    });
    return {spans,cut,solids,sections,outline,labels,
      rays:layout?.getObjectByName('coopt-subsystem-rays')?.uuid};
  });
  await expect.poll(async()=>(await inspect()).spans.length).toBe(8);
  const wire=await inspect();
  expect(wire.spans).toEqual([2,3].flatMap(i=>[0,1,2,3].map(j=>[i,i+1,j])));
  expect(wire.rays).toBeTruthy();
  await toggle('立体');
  await expect.poll(inspect).toMatchObject({solids:2,sections:0,rays:wire.rays});
  await toggle('断面');
  await expect.poll(inspect).toMatchObject({solids:2,sections:2});
  const planeError=async(i:number,v:number)=>{
    const coords=(await inspect()).cut.filter((_,j)=>j%3===i);
    return coords.length ? Math.max(...coords.map(q=>Math.abs(q-v))) : Infinity;
  };
  await expect.poll(()=>planeError(1,12)).toBeLessThan(0.0001);
  await f.locator('.render-options-panel input[type=number]').first().fill('90');
  await expect.poll(()=>planeError(2,60)).toBeLessThan(0.0001);
  await toggle('ラベル');
  await toggle('面番号');
  await toggle('近軸');
  await expect.poll(async()=>(await inspect()).labels).toEqual(expect.arrayContaining(['S2 · Plane 2','H','H′']));
  await toggle('光学面',false);
  await expect.poll(inspect).toMatchObject({solids:0,rays:wire.rays});
  await toggle('光学面');
  await toggle('立体',false);
  await toggle('アパーチャ輪郭',false);
  await expect.poll(inspect).toMatchObject({spans:wire.spans,outline:0,solids:0,rays:wire.rays});
  await expect(f.getByRole('checkbox',{name:'断面',exact:true})).not.toBeChecked();
  // Freeze numerical edits on this layout only. The next live redraw must
  // pick up the changed radius rather than a stale route snapshot.
  await toggle('光学系編集と同期',false);
  const edgeCoordinate=()=>f.evaluate(()=>{
    const w=window as any, group=(w.scene??w.getScene()).getObjectByName('coopt-optical-subsystems');
    const line=group.getObjectByName('Pair').children.find((o:any)=>o.userData.type==='connectionLine'&&o.userData.frontId===2);
    return line?.geometry.attributes.position.getY(0);
  });
  const y=await edgeCoordinate();
  const changePower=(curvature:number)=>{
    const w=window as any,data=w.loadSystemConfigurations();
    const face=data.configurations[0].interferometerPrescription.design.routes[0].surfaces[1];
    face.overrides.unshift('CUY '+curvature);
    w.__cooptSystemConfig=data;
    w.__cooptPreferRuntimeSystemConfig=true;
    w.dispatchEvent(new Event('coopt:system-configurations-updated'));
  };
  await f.evaluate(changePower,0.05);
  // Run the normal five-second autosave between the edit and resume.
  // This normalizes the host field rows without changing the optical path.
  await page.evaluate(()=>(window as any).ConfigurationManager.saveCurrentToActiveConfiguration());
  await toggle('面番号',false);
  await expect.poll(async()=>(await inspect()).labels).toContain('Plane 2');
  expect(await edgeCoordinate()).toBeCloseTo(y,5);
  await toggle('光学系編集と同期');
  await expect.poll(edgeCoordinate).toBeCloseTo(5+20-Math.sqrt(20**2-6**2),4);
  // The host can also change while the layout is paused. Apply that latest
  // prescription on resume, even for a route without sequential rows.
  await toggle('光学系編集と同期',false);
  await page.evaluate(changePower,0.04);
  await toggle('面番号');
  await expect.poll(async()=>(await inspect()).labels).toContain('S2 · Plane 2');
  expect(await edgeCoordinate()).toBeCloseTo(5+20-Math.sqrt(20**2-6**2),4);
  await toggle('光学系編集と同期');
  await expect.poll(edgeCoordinate).toBeCloseTo(5+25-Math.sqrt(25**2-6**2),4);
});
