import { setEdgeFlatWidth } from '../data/lens-edge-flat';
import { checkSectionFit } from './layout-rays';
import { editCell, exportProject } from './lens-sheet-helpers';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { restrictOpticalGroupToSection } from '../optical/section-plane';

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
      tele.object=[tele.object[0], {id: 2, position:'Angle', xHeightAngle:1, yHeightAngle:2, angle:2, enabled:true}];
    }
    await page.goto('./');
    await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
    await page.evaluate(async ({project,sample})=>{await window.__loadAllDataObjectIntoApp(project,{filename:sample});},{project,sample});
    if (!anisotropic) {
      await page.waitForFunction(() => window.getWASMSystem?.()?.isWASMReady === true);
      const radialFields = await page.evaluate(() => {
        return window.loadSystemConfigurations().configurations.map(config => {
          const field = config.object.at(-1);
          const result = window.convertImageHeightToEffectiveObject(
            field, config.opticalSystem, 0.5875618, 'infinite',
            { skipTsValidation: true, validationTraceBackend: 'rust', disableSolveCache: true, disableWarmStartCache: true },
          );
          const hit = result?.__cooptImageHeightSolve?.hit;
          const sensor = config.opticalSystem.at(-1);
          return {x: field.xHeightAngle, y: field.yHeightAngle, hit, shape: sensor.apertureShape, radius: sensor.semidia};
        });
      });
      expect(radialFields).toHaveLength(3);
      for (const field of radialFields) {
        expect(field).toMatchObject({x: 0, y: 21.633, shape: 'Circular'});
        expect(field.radius).toBeCloseTo(Math.hypot(36, 24) / 2, 6);
        expect(field.hit).toBeTruthy();
        expect(Math.hypot(field.hit.x, field.hit.y - 21.633)).toBeLessThan(1e-5);
      }
    }
    const navigator=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await navigator.count())await navigator.first().click();
    const render=page.locator('.win-tree-leaf').filter({hasText:/^光学配置$/});
    if(!await render.count()) await page.locator('.win-tree-subgroup-label').filter({hasText:'光学系'}).click();
    await render.click();
    const host=page.locator('iframe[data-coopt-window="render"]');
    const renderUi=page.frameLocator('iframe[data-coopt-window="render"]');
    const checkFit=async(axis:string)=>{
      const frame=await (await host.elementHandle())!.contentFrame();
      await checkSectionFit(frame!,axis);
    };
    const read=async(axis:'XZ'|'YZ')=>{
      const frame=await (await host.elementHandle())?.contentFrame();
      return frame?.evaluate(({axis, lastField})=>{
        const scene=window.scene??window.getScene?.();
        if(!scene)return null;
        const report={mode:scene.userData.renderSectionAxis??'3D',separateAssembly:!!scene.getObjectByName('coopt-optical-subsystems'),chevrons:0,
          entranceZ:[] as number[],edge7:[] as number[],meshFlat:false,fieldChief:null as number|null,rays:0,profiles:0,solid:0,offPlane:0,wrongAxis:0,stop:0,edge:0,profile:0,sag:0,stopTips:[] as number[]};
        scene.traverseVisible(object=>{
          if(!object.layers.test((window.camera??window.getCamera?.()).layers))return;
          const {type,profileType,direction,isRayLine,layoutFeature,surfaceIndex}=object.userData;
          const ray=isRayLine || type==='ray' || type==='nonSequentialRay' || /subsystem.*ray/i.test(String(type));
          const artifact=ray||['surfaceProfile','sectionSurfaceCut','lensSurface','connectionLine','apertureStopChevron','semidiaRing','apertureRect','renderWindowDirectFill','thinLensArrow'].includes(type)||layoutFeature==='apertures';
          const attributes=object.geometry?.getAttribute?.('position');
          if(!artifact||!attributes)return;
          if(ray)report.rays++;
          if (isRayLine && /^chief-obj\d+-ray/.test(String(object.userData.objectId))) {
            report.entranceZ.push(attributes.getZ(0));
          }
          if(type==='surfaceProfile' && surfaceIndex===8 && profileType===axis) {
            const get=axis==='XZ'?'getX':'getY';
            report.edge7=[Math.abs(attributes[get](0)),Math.abs(attributes[get](1)),Math.abs(attributes.getZ(0)-attributes.getZ(1))];
          }
          if(type==='lensSurface' && object.userData.surfaceIndex0===7 && object.isMesh) {
            let innerZ:number|undefined,outerZ:number|undefined;
            for(let i=0;i<attributes.count;i++){
              const radius=Math.hypot(attributes.getX(i),attributes.getY(i));
              if(Math.abs(radius-14)<1e-5) innerZ=attributes.getZ(i);
              if(Math.abs(radius-16.5)<1e-5) outerZ=attributes.getZ(i);
            }
            if(innerZ!==undefined && outerZ!==undefined && Math.abs(innerZ-outerZ)<1e-5) report.meshFlat=true;
          }
          if (String(object.userData.objectId).startsWith(`chief-obj${lastField}-ray`)) {
            report.fieldChief = axis === 'XZ' ? attributes.getX(attributes.count-1) : attributes.getY(attributes.count-1);
          }
          if(type==='surfaceProfile'||type==='sectionSurfaceCut')report.profiles++;
          if(type==='lensSurface'&&object.isMesh)report.solid++;
          if((profileType||direction)&&['XZ','YZ'].includes(profileType||direction)&&(profileType||direction)!==axis) report.wrongAxis++;
          let minZ=Infinity,maxZ=-Infinity;
          for(let i=0;i<attributes.count;i++){
            const point=object.localToWorld(new window.THREE.Vector3().fromBufferAttribute(attributes,i));
            const across=Math.abs(axis==='XZ'?point.x:point.y);
            if(Math.abs(axis==='XZ'?point.y:point.x)>1e-5)report.offPlane++;
            if(type==='apertureStopChevron')report.stop=Math.max(report.stop,across);
            if(type==='apertureStopChevron'&&i===1){ report.chevrons++;report.stopTips.push(across); }
            if(type==='connectionLine')report.edge=Math.max(report.edge,across);
            if(type==='surfaceProfile'&&surfaceIndex===2){
              report.profile=Math.max(report.profile,across);
              minZ=Math.min(minZ,point.z);maxZ=Math.max(maxZ,point.z);
            }
          }
          if(minZ<=maxZ)report.sag=Math.max(report.sag,maxZ-minZ);
        });
        return report;
      },{axis, lastField: tele.object.length-1});
    };
    const sections=[];
    for(const [axis,label] of [['XZ','X-Z'],['YZ','Y-Z']] as const){
      await renderUi.getByRole('button',{name:label,exact:true}).click();
      await expect.poll(()=>read(axis),{timeout:45_000}).toMatchObject({mode:axis,separateAssembly:false,chevrons:2,offPlane:0,wrongAxis:0,solid:0});
      await expect.poll(async()=>((await read(axis))?.profiles??0)>0).toBe(true);
      await expect.poll(async()=>((await read(axis))?.rays??0)>0,{timeout:30_000}).toBe(true);
      await expect.poll(async()=>((await read(axis))?.stop??0)>0).toBe(true);
      if (!anisotropic) {
        await expect.poll(async () => (await read(axis))?.fieldChief, {timeout:30_000})
          .toBeCloseTo(axis === 'XZ' ? 0 : 21.633, 4);
        expect((await read(axis))?.edge7).toEqual([16.5,14,0]);
      }
      const section = (await read(axis))!;
      expect(section.entranceZ.length).toBeGreaterThan(1);
      expect(new Set(section.entranceZ).size).toBe(1);
      sections.push(section);
      await checkFit(axis);
      await page.screenshot({path:test.info().outputPath(label+'.png')});
    }
    if(anisotropic){
      expect(sections[0].profile).toBeCloseTo(12);
      expect(sections[1].profile).toBeCloseTo(5);
      expect(sections[0].sag).toBeGreaterThan(sections[1].sag*4);
      expect(sections[0].stopTips).toEqual([expect.closeTo(10,5),expect.closeTo(10,5)]);
      expect(sections[1].stopTips).toEqual([expect.closeTo(4,5),expect.closeTo(4,5)]);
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
              fieldChief:group.children.find(line=>line.visible && String(line.userData.objectId).startsWith('chief-obj7-ray'))?.geometry?.getAttribute('position')?.array.slice(-3),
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
          if(rows.some(row=>!row.fieldChief || Math.abs(row.fieldChief[0])>1e-4 || Math.abs(row.fieldChief[1]-(axis==='YZ'?21.633:0))>1e-4)) return [];
          if(!(rows[0].y>rows[1].y && rows[1].y>rows[2].y)) return [];
          const onAxis=anchor==='positive'?2:anchor==='negative'?0:1;
          if(rows[onAxis].offset!==0) return [];
          return rows.map(row=>row.id);
        },{timeout:45000}).toEqual(['1','2','3']);
      };
      const options=renderUi.getByRole('button',{name:'オプション',exact:true});
      await options.click();
      await expectScreenOrder('YZ');
      await checkFit('YZ');
      await page.screenshot({path:test.info().outputPath('all-YZ.png')});
      await renderUi.getByRole('button',{name:'X-Z',exact:true}).click();
      await expectScreenOrder('XZ');
      await checkFit('XZ');
      await page.screenshot({path:test.info().outputPath('all-XZ.png')});
      await options.click();
      for(const placement of ['positive','negative'] as const){
        await renderUi.locator('#render-compare-direction').selectOption(placement);
        await expectScreenOrder('XZ',placement);
      }
      await renderUi.locator('#render-compare-scope').selectOption('active');
      await expect.poll(compared,{timeout:45000}).toEqual([]);
      const projection = renderUi.locator('#render-project-section-rays');
      await expect(projection).toBeChecked();
      await projection.uncheck();
      await expect.poll(async()=>[ (await read('XZ'))?.fieldChief, ((await read('XZ'))?.rays??0)>0 ]).toEqual([null,true]);
      await projection.check();
      await expect.poll(async()=>(await read('XZ'))?.fieldChief).toBeCloseTo(0,4);
    }
    await renderUi.getByRole('button',{name:'3D',exact:true}).click();
    await expect.poll(async()=>((await read('XZ'))?.solid??0)>0,{timeout:45_000}).toBe(true);
    await expect.poll(async()=>((await read('XZ'))?.offPlane??0)>0).toBe(true);
    await expect.poll(async()=>(await read('XZ'))?.mode).toBe('3D');
    if (anisotropic) {
      for (const [index, axis] of (['XZ','YZ'] as const).entries()) {
        const sectionHit = sections[index].fieldChief;
        expect(Math.abs(sectionHit ?? 0)).toBeGreaterThan(0.01);
        await expect.poll(async()=>(await read(axis))?.fieldChief).toBeCloseTo(sectionHit!,4);
      }
    } else {
      await expect.poll(async()=>(await read('YZ'))?.fieldChief).toBeCloseTo(21.633,4);
      await expect.poll(async()=>(await read('YZ'))?.meshFlat).toBe(true);
    }
    const starts3D = (await read('YZ'))!.entranceZ;
    expect(starts3D.length).toBeGreaterThan(1);
    expect([...new Set(starts3D)]).toEqual([sections[0].entranceZ[0]]);
    await page.screenshot({path:test.info().outputPath('3D.png')});
  });
}

test('connected and port-routed rays project in layout coordinates while off-plane outlines stay hidden', () => {
  for (const axis of ['XZ', 'YZ'] as const) {
    for (const project of [true, false]) {
      const root = new THREE.Group();
      const assembly = new THREE.Group();
      assembly.position.set(3, 4, 5);
      assembly.rotateZ(Math.PI / 6);
      root.add(assembly);
      for (const type of ['subsystemRays', 'nonSequentialRay', 'connectionLine']) {
        const positions = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 2, 3)];
        const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(positions), new THREE.LineBasicMaterial());
        line.userData.type = type;
        assembly.add(line);
      }
      const end = assembly.localToWorld(new THREE.Vector3(1, 2, 3));
      restrictOpticalGroupToSection(root, axis, project);
      const lines = assembly.children.filter(child => child.visible) as THREE.LineSegments[];
      expect(lines.map(line => line.userData.type)).toEqual(project ? ['subsystemRays', 'nonSequentialRay'] : []);
      for (const line of lines) {
        const actual = line.localToWorld(new THREE.Vector3().fromBufferAttribute(line.geometry.getAttribute('position'), 1));
        expect(actual.x).toBeCloseTo(axis === 'XZ' ? end.x : 0, 6);
        expect(actual.y).toBeCloseTo(axis === 'YZ' ? end.y : 0, 6);
        expect(actual.z).toBeCloseTo(end.z, 6);
      }
    }
  }
});

test('flat width edits preserve the mechanical diameter and survive project reload',async({page})=>{
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async project=>window.__loadAllDataObjectIntoApp(project,{filename:'rim.json'}),fixture());
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const flat=lens.getByRole('gridcell',{name:'S7 平コバ幅 (mm)',exact:true});
  const clear=lens.getByRole('gridcell',{name:'S7 開口半径 (mm)',exact:true});
  await expect(flat).toContainText('2.5');
  await editCell(flat,'1.5');
  await expect(clear).toHaveText(/15(?:\.0+)?/);
  const saved=await exportProject(page);
  const {activeConfigId, configurations} = saved.configurations;
  expect(activeConfigId).toBe(fixture().configurations.activeConfigId);
  const face=configurations.find(c=>c.id===activeConfigId).opticalSubsystems[0].rows[7];
  expect(face).toMatchObject({semidia:15,edgeFlatWidthMm:1.5});
  await page.evaluate(async project=>window.__loadAllDataObjectIntoApp(project,{filename:'rim-roundtrip.json'}),saved);
  await expect(flat).toContainText('1.5');
  await editCell(flat,'0');
  await expect(clear).toContainText('16.5');
});

test('Wide S6 flat clips real rays without blocking image-height layout or further LDE edits', async ({page}) => {
  await page.goto('./');
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function' && window.getWASMSystem?.()?.isWASMReady);
  await page.evaluate(project => window.__loadAllDataObjectIntoApp(project, {filename:'wide-flat.json'}), fixture());
  await page.getByRole('menubar').getByRole('button', {name:'表示', exact:true}).click();
  await page.getByRole('menu').getByRole('button', {name:'光学配置', exact:true}).click();
  const host = page.locator('iframe[data-coopt-window="render"]');
  const frame = (await (await host.elementHandle())!.contentFrame())!;
  await frame.getByRole('button', {name:'Y-Z', exact:true}).click();
  const read = () => frame.evaluate(() => {
    const scene = window.scene ?? window.getScene?.();
    const camera = window.camera ?? window.getCamera?.();
    if (!scene || !camera || scene.userData.renderSectionAxis !== 'YZ') return null;
    const result = {outer:0, inner:0, maxRadius:0, chiefs:0, edgeChief:false, edgeRays:0};
    scene.traverseVisible(line => {
      if (!line.layers.test(camera.layers)) return;
      const data = line.userData;
      const pts = line.geometry?.getAttribute?.('position');
      if (data.type === 'surfaceProfile' && data.surfaceIndex === 7 && data.profileType === 'YZ') {
        result.outer = Math.abs(pts.getY(0));
        result.inner = Math.abs(pts.getY(1));
      }
      if (!data.isRayLine) return;
      for (const {start, objectId} of data.raySpans) {
        const chief = objectId.startsWith('chief-');
        if (chief) result.chiefs++;
        if (objectId.includes('-obj7-ray')) {
          result.edgeRays++;
          result.edgeChief ||= chief;
        }
        result.maxRadius = Math.max(result.maxRadius, Math.abs(pts.getY(start + 6)));
      }
    });
    return result;
  });
  await expect.poll(read).toMatchObject({chiefs:8, edgeChief:true});
  const nav = page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if (await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens = page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const flat = lens.getByRole('gridcell',{name:'S6 平コバ幅 (mm)',exact:true});
  const clear = lens.getByRole('gridcell',{name:'S6 開口半径 (mm)',exact:true});

  await editCell(flat,'2.5');
  await expect(clear).toHaveText(/^14(?:\.0+)?/);
  await expect.poll(read).toMatchObject({outer:16.5, inner:14, chiefs:7, edgeRays:0});
  expect((await read())!.maxRadius).toBeLessThanOrEqual(14.00001);
  const active = await page.evaluate(() => window.getActiveConfiguration());
  expect(active.object).toHaveLength(8);
  expect(active.opticalSystem[6]).toMatchObject({semidia:14, edgeFlatWidthMm:2.5});

  // With a smaller flat the chief is still blocked, but part of the pupil transmits.
  await editCell(flat,'1');
  await expect.poll(read).toMatchObject({inner:15.5, edgeChief:false});
  const partial = (await read())!;
  expect(partial.edgeRays).toBeGreaterThan(0);
  expect(partial.maxRadius).toBeLessThanOrEqual(15.50001);

  await editCell(flat,'0');
  await expect(clear).toHaveText(/^16\.50*/);
  await expect.poll(read).toMatchObject({outer:16.5, chiefs:8, edgeChief:true});
});

test('machining a Q-con flat preserves its normalization radius', ()=>{
  const row={surfType:'Qcon',semidia:12,qconNrad:undefined as number|undefined};
  expect(setEdgeFlatWidth(row,2)).toBe(true);
  expect(row).toMatchObject({semidia:10,edgeFlatWidthMm:2,qconNrad:12});
  expect(setEdgeFlatWidth(row,12)).toBe(false);
  expect(row.semidia).toBe(10);
  expect(setEdgeFlatWidth(row,0)).toBe(true);
  expect(row.semidia).toBe(12);
  expect(row).not.toHaveProperty('edgeFlatWidthMm');
});
