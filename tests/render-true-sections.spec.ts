import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const sample='WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json';
const fixture=()=>JSON.parse(readFileSync(new URL('../Examples/'+sample,import.meta.url),'utf8'));

test.use({locale:'ja-JP'});
for(const anisotropic of [false,true]) {
  test(`Render slices ${anisotropic?'a toric lens and rectangular stop':'the Nikon 28–400 mm telephoto configuration'}`,async ({page})=>{
    test.setTimeout(180_000);
    const project=fixture();
    const tele=project.configurations.configurations.find(config=>String(config.id)==='3');
    project.configurations.activeConfigId=tele.id;
    if(anisotropic){
      const rows=[
        {id:0,'object type':'Object',surfType:'Spherical',radius:'INF',thickness:'INF',material:'AIR',semidia:0},
        {id:1,surfType:'Toric',radius:80,radiusX:35,radiusY:80,thickness:6,material:'N-BK7',semidia:12,apertureShape:'Rectangular',semiX:12,semiY:5},
        {id:2,surfType:'Spherical',radius:'INF',thickness:4,material:'AIR',semidia:12,apertureShape:'Rectangular',semiX:12,semiY:5},
        {id:3,'object type':'Stop',surfType:'Spherical',radius:'INF',thickness:30,material:'AIR',semidia:10,apertureShape:'Rectangular',semiX:10,semiY:4},
        {id:4,'object type':'Image',surfType:'Spherical',radius:'INF',thickness:0,material:'AIR',semidia:8},
      ];
      tele.opticalSystem=rows;
      tele.opticalSubsystems[0].rows=rows;
      tele.object=tele.object.slice(0,1);
    }
    await page.goto('./');
    await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
    await page.evaluate(async ({project,sample})=>{await window.__loadAllDataObjectIntoApp(project,{filename:sample});},{project,sample});
    const navigator=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await navigator.count())await navigator.first().click();
    const render=page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/});
    if(!await render.count()) await page.locator('.win-tree-subgroup-label').filter({hasText:'光学系'}).click();
    await render.click();
    const host=page.locator('iframe[data-coopt-window="render"]');
    const renderUi=page.frameLocator('iframe[data-coopt-window="render"]');
    const read=async(axis:'XZ'|'YZ')=>{
      const frame=await (await host.elementHandle())?.contentFrame();
      return frame?.evaluate(axis=>{
        const scene=window.scene??window.getScene?.();
        if(!scene)return null;
        const report={mode:scene.userData.renderSectionAxis??'3D',layoutAxis:scene.getObjectByName('coopt-optical-subsystems')?.userData.sectionAxis,
          rays:0,profiles:0,solid:0,offPlane:0,wrongAxis:0,stop:0,edge:0,profile:0,sag:0,stopTips:[] as number[]};
        scene.traverseVisible(object=>{
          if(!object.layers.test((window.camera??window.getCamera?.()).layers))return;
          const {type,profileType,direction,isRayLine,layoutFeature,surfaceIndex}=object.userData;
          const ray=isRayLine || type==='ray' || type==='nonSequentialRay' || /subsystem.*ray/i.test(String(type));
          const artifact=ray||['surfaceProfile','sectionSurfaceCut','lensSurface','connectionLine','apertureStopChevron','semidiaRing','apertureRect','renderWindowDirectFill','thinLensArrow'].includes(type)||layoutFeature==='apertures';
          const attributes=object.geometry?.getAttribute?.('position');
          if(!artifact||!attributes)return;
          if(ray)report.rays++;
          if(type==='surfaceProfile'||type==='sectionSurfaceCut')report.profiles++;
          if(type==='lensSurface'&&object.isMesh)report.solid++;
          if((profileType||direction)&&['XZ','YZ'].includes(profileType||direction)&&(profileType||direction)!==axis) report.wrongAxis++;
          let minZ=Infinity,maxZ=-Infinity;
          for(let i=0;i<attributes.count;i++){
            const point=object.localToWorld(new window.THREE.Vector3().fromBufferAttribute(attributes,i));
            const across=Math.abs(axis==='XZ'?point.x:point.y);
            if(Math.abs(axis==='XZ'?point.y:point.x)>1e-5)report.offPlane++;
            if(type==='apertureStopChevron')report.stop=Math.max(report.stop,across);
            if(type==='apertureStopChevron'&&surfaceIndex===4&&i===1)report.stopTips.push(across);
            if(type==='connectionLine')report.edge=Math.max(report.edge,across);
            if(type==='surfaceProfile'&&surfaceIndex===2){
              report.profile=Math.max(report.profile,across);
              minZ=Math.min(minZ,point.z);maxZ=Math.max(maxZ,point.z);
            }
          }
          if(minZ<=maxZ)report.sag=Math.max(report.sag,maxZ-minZ);
        });
        return report;
      },axis);
    };
    const sections=[];
    for(const [axis,label] of [['XZ','X-Z'],['YZ','Y-Z']] as const){
      await renderUi.getByRole('button',{name:label,exact:true}).click();
      await expect.poll(()=>read(axis),{timeout:45_000}).toMatchObject({mode:axis,layoutAxis:axis,offPlane:0,wrongAxis:0,solid:0});
      await expect.poll(async()=>((await read(axis))?.profiles??0)>0).toBe(true);
      await expect.poll(async()=>((await read(axis))?.rays??0)>0,{timeout:30_000}).toBe(true);
      await expect.poll(async()=>((await read(axis))?.stop??0)>0).toBe(true);
      sections.push((await read(axis))!);
      await page.screenshot({path:test.info().outputPath(label+'.png')});
    }
    if(anisotropic){
      expect(sections[0].profile).toBeCloseTo(12);
      expect(sections[1].profile).toBeCloseTo(5);
      expect(sections[0].sag).toBeGreaterThan(sections[1].sag*4);
      expect(sections[0].stopTips).toEqual([expect.closeTo(10),expect.closeTo(10)]);
      expect(sections[1].stopTips).toEqual([expect.closeTo(4),expect.closeTo(4)]);
      expect(sections[0].edge).toBeGreaterThan(sections[1].edge*2);
    }
    if(!anisotropic){
      await renderUi.getByRole('button',{name:'オプション',exact:true}).click();
      await renderUi.locator('#render-compare-scope').selectOption('all');
      const compared=async()=>{
        const frame=await (await host.elementHandle())?.contentFrame();
        return frame?.evaluate(()=>{
          const scene=window.scene??window.getScene?.();
          const camera=window.camera??window.getCamera?.();
          if(!scene||!camera) return null;
          return scene.children.filter(group=>group.userData.type==='renderCompareGroup' && group.visible)
            .filter(group=>group.children.some(child=>child.visible && child.userData.type==='surfaceProfile'))
            .map(group=>({
              id:group.userData.configId,
              y:group.getWorldPosition(new window.THREE.Vector3()).project(camera).y,
              axis:group.userData.compareAxis,
              offset:group.userData.compareOffsetMm,
            }))
            .sort((a,b)=>b.y-a.y);
        });
      };
      const expectScreenOrder=async(axis:string,anchor:'centered'|'positive'|'negative'='centered')=>{
        await expect.poll(async()=>{
          const rows=await compared();
          if(rows?.length!==3 || rows.some(row=>row.axis!==axis)) return [];
          if(!(rows[0].y>rows[1].y && rows[1].y>rows[2].y)) return [];
          const onAxis=anchor==='positive'?2:anchor==='negative'?0:1;
          if(rows[onAxis].offset!==0) return [];
          return rows.map(row=>row.id);
        },{timeout:45000}).toEqual(['1','2','3']);
      };
      const options=renderUi.getByRole('button',{name:'オプション',exact:true});
      await options.click();
      await expectScreenOrder('YZ');
      await page.screenshot({path:test.info().outputPath('all-YZ.png')});
      await renderUi.getByRole('button',{name:'X-Z',exact:true}).click();
      await expectScreenOrder('XZ');
      await page.screenshot({path:test.info().outputPath('all-XZ.png')});
      await options.click();
      for(const placement of ['positive','negative'] as const){
        await renderUi.locator('#render-compare-direction').selectOption(placement);
        await expectScreenOrder('XZ',placement);
      }
      await renderUi.locator('#render-compare-scope').selectOption('active');
      await expect.poll(compared,{timeout:45000}).toEqual([]);
    }
    await renderUi.getByRole('button',{name:'3D',exact:true}).click();
    await expect.poll(async()=>((await read('XZ'))?.solid??0)>0,{timeout:45_000}).toBe(true);
    await expect.poll(async()=>((await read('XZ'))?.offPlane??0)>0).toBe(true);
    await expect.poll(async()=>(await read('XZ'))?.mode).toBe('3D');
    await page.screenshot({path:test.info().outputPath('3D.png')});
  });
}
