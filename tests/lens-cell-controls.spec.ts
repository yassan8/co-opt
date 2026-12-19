import {setLensLimits} from '../data/lens-constraints';
import {expect,test} from '@playwright/test';
import {restoreSqpFeasibility} from '../optimization/sqp-feasibility';
import {glassCandidates,glassRadiusSeed,traceableGlassSeed,violatesGlassPower} from '../optimization/glass-candidates';
import {calculateGlassRefractiveIndex, findCatalogGlass} from '../data/glass';
import {lensSurface, sequentialTraceRows} from '../data/optical-subsystems';
import {designVariableOptions,findPrescriptionParameter,listDesignVariables,prescriptionRowOwner,setDesignVariableValue} from '../optimization/design-variables';
import {cellControl,resolvePickups,setCellControl} from '../data/lens-cell-controls';
import {surfaceIdentity} from '../data/configuration-lens-values';
import {exportProject} from './lens-sheet-helpers';

function fixture() {
  const rows=[{...lensSurface(0,'Object'),thickness:'INF'},
    {...lensSurface(1),thickness:5,radius:45,material:'N-BK7',surfType:'Aspheric even',coef1:1e-6},
    {...lensSurface(2),thickness:60,radius:-45,surfType:'Aspheric even'},lensSurface(3,'Image')];
  const group={id:'singlet',name:'単レンズ',source:'rows' as const,visible:true,positionMm:[0,0,0],rotationDeg:[0,0,0],rows} as any;
  const config={id:1,name:'Config 1',schemaVersion:'1',metadata:{},blocks:[],opticalSystem:[],opticalSubsystems:[group],
    source:[{id:1,wavelength:0.5875618,weight:1,primary:true}],object:[{id:1,xHeightAngle:0,yHeightAngle:0}],systemData:{}} as any;
  return {group,config,project:{configurations:{configurations:[config],activeConfigId:1,
    systemRequirements:[{id:'f',enabled:true,operand:'EFL',configId:'1',op:'=',target:65,tol:0,weight:1}],meritFunction:[],optimizationRules:{}}}};
}
test('pickups resolve chains and reject cycles or missing sources',()=>{
  const {group,config}=fixture();
  const [,a,b,c]=group.rows;
  const link=(from:any,m:number)=>({mode:'S' as const,sourceId:surfaceIdentity(from),scale:m,offset:1});
  setCellControl(group,b,'thickness',link(a,2));setCellControl(group,c,'thickness',link(b,3));
  resolvePickups(config);expect(c.thickness).toBe(34);
  setCellControl(group,a,'thickness',link(c,1));expect(()=>resolvePickups(config)).toThrow(/循環/);
  setCellControl(group,a,'thickness',undefined);group.rows.splice(1,1);
  expect(()=>resolvePickups(config)).toThrow(/参照元/);
});
test('aperture variables retain half sizes when projected into trace rows',()=>{
  const {group,config}=fixture();
  const [circle,rectangle,square]=group.rows.slice(1);
  Object.assign(circle,{semidia:5, __cooptActualSemidia:9});
  Object.assign(rectangle,{apertureShape:'rectangular', _apertureWidth:8, _apertureHeight:4});
  Object.assign(square,{apertureShape:'square', semiX:3});
  setCellControl(group,circle,'semidia',{mode:'V'});
  setCellControl(group,rectangle,'semiX',{mode:'V'});
  setCellControl(group,rectangle,'semiY',{mode:'V'});
  setCellControl(group,square,'semiX',{mode:'V'});
  expect(()=>setCellControl(group,square,'semiY',{mode:'V'})).toThrow();
  expect(circle.__cooptActualSemidia).toBeUndefined();
  const variables=listDesignVariables(config);
  expect(variables.map(v=>v.value)).toEqual([5,4,2,3]);
  const adjustable=variables.find(v=>v.key==='semiX' && v.value===4)!;
  expect(setDesignVariableValue(config,adjustable.id,-1)).toBe(false);
  expect(setDesignVariableValue(config,adjustable.id,1.5)).toBe(true);
  const projected=sequentialTraceRows(group.rows);
  expect(projected[2]).toMatchObject({_apertureWidth:3,_apertureHeight:4});
  expect(projected[3]).toMatchObject({_apertureWidth:6,_apertureHeight:6});
});
test.use({locale:'ja-JP'});

test('glass radius seed preserves d-line power only on variable radii',()=>{
  const {group,config}=fixture();
  const front=group.rows[1], back=group.rows[2];
  const id=prescriptionRowOwner(group.id,surfaceIdentity(front))+'.material';
  const parameter=findPrescriptionParameter(config,id)!;
  expect(parameter.group).toBe(group);
  expect(parameter.row).toBe(front);
  const oldIndex=findCatalogGlass('N-BK7')!.nd, nextIndex=findCatalogGlass('N-F2')!.nd;
  const x=[45,5,-45];
  const seed=glassRadiusSeed(parameter.group,1,'N-BK7','N-F2',x,r=>r===front ? 0 : r===back ? 2 : -1);
  for(const i of [0,2]) expect((nextIndex-1)/seed[i]).toBeCloseTo((oldIndex-1)/x[i],12);
  expect(seed[1]).toBe(5);
  const fixed=glassRadiusSeed(group,1,'N-BK7','N-F2',x,r=>r===front ? 0 : -1);
  expect(fixed).toEqual([seed[0],5,-45]);
  expect(x).toEqual([45,5,-45]);
});

test('glass radius backtracking only corrects the seed and never certifies an invalid trial',async()=>{
  const seed=[15,5,-30], current=[55,5,-50], visited:number[][]=[];
  const result=await traceableGlassSeed(seed,current,async point=>{
    visited.push(point);
    return point[0]>=40;
  });
  expect(visited).toEqual([[15,5,-30],[35,5,-40],[45,5,-45]]);
  expect(result).toEqual([45,5,-45]);
  expect(await traceableGlassSeed(seed,current,async()=>false)).toBeNull();
  expect(await traceableGlassSeed(seed,current,async p=>p===current)).toBe(current);
  expect(await traceableGlassSeed(seed,current,async()=>true)).toBe(seed);
  await expect(traceableGlassSeed(seed,current,async()=>{throw Error('stop')})).rejects.toThrow('stop');
  expect(seed).toEqual([15,5,-30]);
  expect(current).toEqual([55,5,-50]);
});

test('glass power screening respects tolerance, colours and unsupported cells',()=>{
  const efl={enabled:true,operand:'EFL',op:'<=',target:50,tol:.05,param1:2};
  const reject=(req:any,actual=51)=>violatesGlassPower([{req}],'1',()=>({EFL:actual}));
  expect(reject(efl)).toBe(true);
  expect(reject(efl,50.05)).toBe(false);
  expect(reject(efl,50.05+1e-11)).toBe(false);
  expect(reject(efl,NaN)).toBe(false);
  expect(reject({...efl,op:'=',target:51},50)).toBe(true);
  for (const change of [{configId:'2'},{weight:0},{enabled:false},{operand:'DIST'},
      {param1:'ALL_WEIGHTED'},{param2:'x'}]) expect(reject({...efl,...change})).toBe(false);
  const seen:number[]=[];
  const limits=[2,2,1].map(param1=>({req:{...efl,param1}}));
  expect(violatesGlassPower(limits,'1',req=>{
    seen.push(req.param1);return {EFL:req.param1===1?52:50};
  })).toBe(true);
  expect(seen).toEqual([2,1]);
  expect(violatesGlassPower(limits,'1',()=>null)).toBe(false);
});

test('catalog glass constraint recovery estimates new slopes and respects variable limits',async()=>{
  const limits=async ([a,b]:number[])=>[a+b-3,3-a-b,a-1];
  const bounds=[{min:0,max:1},{min:0,max:4}];
  const start=[1,0];
  const result=await restoreSqpFeasibility(start,null,[1,1],bounds,limits,new Set([0]));
  expect(result).not.toBeNull();
  expect(result![0]).toBeCloseTo(1,8);
  expect(result![1]).toBeCloseTo(2,8);
  expect(start).toEqual([1,0]);
  expect(await restoreSqpFeasibility(start,null,[1,1],[bounds[0],bounds[0]],limits,new Set([0]))).toBeNull();
});

test('catalog glass control excludes placeholders, mirrors, numeric indices and pickup solves',()=>{
  const {group,config}=fixture();
  const row=group.rows[1];
  for(const name of ['AIR','VACUUM','MIRROR','1.55','UNKNOWN']) {
    row.material=name;
    expect(()=>setCellControl(group,row,'material',{mode:'V'})).toThrow();
  }
  row.material='N-BK7';
  const names=glassCandidates(config,row.material,row);
  expect(names[0]).toBe('N-BK7');
  expect(names).toContain('N-F2');
  expect(names).not.toContain('N-BK7HT');
  expect(names).not.toContain('N-BK7HTi');
  expect(()=>setCellControl(group,row,'material',{mode:'S',sourceId:'S2',scale:1,offset:0})).toThrow();
  row.optimizeMaterial='V';
  expect(listDesignVariables(config).map(v=>v.value)).toEqual(['N-BK7']);
  setCellControl(group,row,'material',undefined);
  expect(listDesignVariables(config)).toHaveLength(0);
});

test('V shortcut toggles only the focused editable LDE cell and respects typing, solves and history',async({page})=>{
  const {project,group}=fixture();
  group.id='sequential';
  setCellControl(group,group.rows[2],'radius',{mode:'S',sourceId:surfaceIdentity(group.rows[1]),scale:-1,offset:0});
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'singlet.json'}),project);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const cell=(name:string)=>lens.getByRole('gridcell',{name,exact:true});
  const material=cell('S1 媒質'),radius=cell('S1 曲率半径 (mm)');
  for(const c of [radius,material]){
    await c.click({timeout:5000});
    await expect(c).toHaveAttribute('aria-keyshortcuts','V');
    await page.keyboard.down('v');
    await page.keyboard.down('v');
    await page.keyboard.up('v');
    await expect(c).toHaveAttribute('data-control','V');
    await expect(c).toBeFocused();
    await page.keyboard.press('Shift+v');
    await expect(c).not.toHaveAttribute('data-control','V');
    await expect(c.locator('input')).toHaveCount(0);
  }
  await expect(material).toHaveText('N-BK7');
  const arrows=page.getByRole('menubar').locator('.app-shell__history');
  await arrows.getByRole('button',{name:'元に戻す'}).click();
  await expect(material).toHaveAttribute('data-control','V');
  await arrows.getByRole('button',{name:'やり直す'}).click();
  await expect(material).not.toHaveAttribute('data-control','V');
  await material.press('F2');
  await material.locator('input').press('v');
  await expect(material.locator('input')).toHaveValue('v');
  await material.locator('input').press('Escape');
  await material.dispatchEvent('keydown',{key:'v',isComposing:true});
  await material.dispatchEvent('keydown',{key:'v',ctrlKey:true});
  await expect(material).not.toHaveAttribute('data-control','V');
  await cell('S2 曲率半径 (mm)').press('v');
  await expect(cell('S2 曲率半径 (mm)')).toHaveAttribute('data-control','S');
  await cell('S2 媒質').press('v');
  await expect(cell('S2 媒質')).toHaveText('AIR');
  await expect(cell('S2 媒質')).not.toHaveAttribute('data-control','V');
  await material.press('v');
  await material.press('F2');
  await material.locator('input').fill('N-FS2');
  await material.locator('input').press('Enter');
  const issue=lens.getByRole('alert');
  await expect(issue).toContainText('N-FS2');
  await expect(issue.getByRole('button',{name:'N-F2',exact:true})).toBeVisible();
  await issue.getByRole('button',{name:'N-SF2',exact:true}).click();
  await expect(material).toHaveText('N-SF2');
  await expect(material).toHaveAttribute('data-control','V');
  await material.press('v');
  await expect(material).not.toHaveAttribute('data-control','V');
  await material.press('v');
  await expect(material).toHaveAttribute('data-control','V');
  await material.dblclick();
  const dlg=page.getByRole('dialog',{name:/セルの設定/});
  const bar=dlg.locator('.win-mdi-titlebar');
  await expect(bar).toBeVisible();
  const rect=(await dlg.boundingBox())!;
  expect(rect.width).toBeLessThan(350);
  expect(rect.height).toBeLessThan(230);
  const dx=rect.x>120?-80:80;
  await page.mouse.move(rect.x+30,rect.y+12);
  await page.mouse.down();
  await page.mouse.move(rect.x+30+dx,rect.y+12,{steps:5});
  await page.mouse.up();
  expect((await dlg.boundingBox())!.x).toBeCloseTo(rect.x+dx,0);
  await dlg.getByRole('textbox').fill('N-FS2');
  await dlg.getByRole('button',{name:'適用'}).click();
  await dlg.getByRole('button',{name:'N-F2',exact:true}).click();
  await dlg.getByRole('button',{name:'適用'}).click();
  await expect(material).toHaveText('N-F2');
  await expect(material).toHaveAttribute('data-control','V');
  await material.dblclick();
  const openCatalog=()=>dlg.getByRole('button',{name:/ガラスエディタ/}).click();
  const picker=page.getByRole('dialog',{name:'ガラスエディタ',exact:true});
  await openCatalog();
  await picker.getByRole('searchbox').fill('N-SF2');
  await picker.getByRole('button',{name:'N-SF2',exact:true}).dblclick();
  await expect(dlg.getByRole('textbox')).toHaveValue('N-SF2');
  await expect(material).toHaveText('N-F2');
  await openCatalog();
  await picker.getByRole('searchbox').press('Escape');
  await expect(dlg.getByRole('textbox')).toHaveValue('N-SF2');
  await dlg.getByRole('button',{name:'キャンセル'}).click();
  await expect(material).toHaveText('N-F2');
  await material.dblclick();
  await openCatalog();
  await picker.getByRole('searchbox').fill('N-BK7');
  await picker.getByRole('button',{name:'N-BK7',exact:true}).dblclick();
  await dlg.getByRole('button',{name:'適用'}).click();
  await expect(material).toHaveText('N-BK7');
  await expect(material).toHaveAttribute('data-control','V');
});

const singletEfl=(n:number)=>1/((n-1)*(2/45-(n-1)*5/(n*45**2)));
for (const route of ['main','subsystem','mixed'] as const) test('catalog glass improves singlet EFL via '+route,async({page})=>{
  test.setTimeout(60000);
  const {project,group}=fixture();
  group.id='sequential';
  const mixed=route==='mixed';
  const target=mixed ? 37.5 : singletEfl(1.62004);
  if(mixed) await page.addInitScript(()=>localStorage.setItem('coopt.glassMap.defaultManufacturers','["SCHOTT"]'));
  project.configurations.systemRequirements[0].target=target;
  project.configurations.optimizationRules={runSettings:{method:'kkt-sqp',maxIterations:2,autoRender:false}};
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'singlet.json'}),project);
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const material=lens.getByRole('gridcell',{name:'S1 媒質',exact:true});
  const openNav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await openNav.count()) await openNav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  await material.dblclick({timeout:5000});
  const dialog=page.getByRole('dialog',{name:/セルの設定/});
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  await dialog.getByRole('radio',{name:/最適化変数/}).check();
  await dialog.getByRole('button',{name:'適用'}).click();
  await expect(material).toHaveAttribute('data-control','V');
  if(mixed){
    const radius=lens.getByRole('gridcell',{name:'S1 曲率半径 (mm)',exact:true});
    await radius.press('v');
    await expect(radius).toHaveAttribute('data-control','V');
  }
  await material.evaluate(cell=>{
    const seen:string[]=[];
    (window as any).previewMaterials=seen;
    const observer=new MutationObserver(()=>{
      if(cell.getAttribute('aria-readonly')==='true') seen.push(cell.textContent?.trim() ?? '');
    });
    window.addEventListener('coopt:optimizer-lens-preview',(event:any)=>{
      if(event.detail.phase==='start') observer.observe(cell,{childList:true,characterData:true,subtree:true});
      if(event.detail.phase==='end') observer.disconnect();
    });
  });
  if(route==='main'){
    await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
    const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
    await expect(frame.locator('.optimize-progress-details')).toContainText(/変数\s*1/);
    await frame.locator('button[data-coopt-action=calculate]').press('Enter');
    await expect(frame.locator('.optimize-progress-status')).toHaveText('完了',{timeout:20000});
  } else {
    const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await nav.count()) await nav.first().click();
    await page.locator('.win-tree-leaf').filter({hasText:/^拡張データエディタ$/}).click();
    const ext=page.getByRole('region',{name:'拡張データエディタ',exact:true});
    await ext.getByRole('button',{name:'この光学系を最適化'}).click();
    await expect(ext.locator('output')).toContainText('→',{timeout:20000});
  }
  const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('systemConfigurations')!).configurations[0].opticalSubsystems[0].rows);
  await expect.poll(async()=>(await read())[1].material).not.toBe('N-BK7');
  const rows=await read();
  expect(await page.evaluate(()=>(window as any).previewMaterials)).toContain(rows[1].material);
  // Equal-index glasses from other catalogs can be closer at the actual wavelength.
  const efl=(name:string)=>singletEfl(calculateGlassRefractiveIndex(findCatalogGlass(name)!,0.5875618));
  const chosen=findCatalogGlass(rows[1].material)!;
  const n=calculateGlassRefractiveIndex(chosen,0.5875618);
  const r=Number(rows[1].radius);
  const actual=1/((n-1)*(1/r+1/45-(n-1)*5/(n*r*45)));
  console.log({route,material:rows[1].material,initial:efl('N-BK7'),target,actual});
  expect(Math.abs(actual-target)).toBeLessThan(0.02);
  if(mixed){
    expect(r).not.toBe(45);
    expect(chosen.manufacturer).toBe('SCHOTT');
  } else expect(r).toBe(45);
  expect(rows[1]).toMatchObject({thickness:5,lensCellControls:{material:{mode:'V'}}});
  expect(rows[2].radius).toBe(-45);
  const exported=await exportProject(page);
  expect(exported.configurations.configurations[0].opticalSubsystems[0].rows[1].material).toBe(rows[1].material);
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'saved.json'}),exported);
  await expect(material).toHaveAttribute('data-control','V');
  await expect(material).toHaveText(rows[1].material);
});


test('LDE spacing and Undo update the visible surfaces and rays in each layout view', async ({ page }) => {
  const { group, project } = fixture();
  group.id = 'sequential';
  await page.goto('./');
  await page.waitForFunction(() => typeof window.__loadAllDataObjectIntoApp === 'function');
  await page.evaluate(data => window.__loadAllDataObjectIntoApp(data, { filename: 'singlet.json' }), project);

  await page.getByRole('menubar').getByRole('button', { name: '表示', exact: true }).click();
  await page.getByRole('menu').getByRole('button', { name: '光学配置', exact: true }).click();
  const layout = page.locator('iframe[data-coopt-window="render"]');
  const cell = page.locator('.di-lens-body table:visible tbody tr').nth(1).locator('[data-column="Thickness (mm)"]');

  // A surfaces-only pass can look correct before the ray pass restores old geometry.
  // Observe both in the same frame, without switching views after an edit.
  const geometry = () => layout.evaluate(frame => {
    const w = (frame as HTMLIFrameElement).contentWindow;
    const scene = w?.scene ?? w?.getScene?.();
    const camera = w?.camera ?? w?.getCamera?.();
    let imageZ = -Infinity;
    let rayEndZ = -Infinity;
    scene?.traverseVisible((node: any) => {
      const positions = node.geometry?.attributes.position;
      if (!positions || !node.layers.test(camera.layers)) return;
      const data = node.userData;
      const image = scene.userData.renderSectionAxis
        ? data.type === 'surfaceProfile' && data.surfaceIndex === 4
        : data.type === 'lensSurface' && data.surfaceIndex0 === 3;
      if (image) imageZ = node.localToWorld(node.position.clone().fromBufferAttribute(positions, 0)).z;
      if (data.rayType === 'crossBeam') {
        const end = node.localToWorld(node.position.clone().fromBufferAttribute(positions, positions.count - 1));
        rayEndZ = Math.max(rayEndZ, end.z);
      }
    });
    return { axis: scene?.userData.renderSectionAxis ?? '3D', imageZ, rayEndZ };
  });

  for (const view of ['3D', 'Y-Z', 'X-Z']) {
    const axis = view.replace('-', '');
    const button = page.frameLocator('iframe[data-coopt-window="render"]').getByRole('button', { name: view, exact: true });
    if (view !== '3D') await button.press('Enter');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(geometry).toEqual({ axis, imageZ: 65, rayEndZ: 65 });
    await cell.focus();
    await cell.press('F2');
    const input = cell.getByRole('textbox');
    await input.fill('7');
    await input.press('Enter');
    await expect(cell).toHaveText('7');
    await expect.poll(geometry).toEqual({ axis, imageZ: 67, rayEndZ: 67 });

    if (view === 'X-Z') {
      // A round trip must retain the edit, including when returning to 3D.
      await page.frameLocator('iframe[data-coopt-window="render"]').getByRole('button', { name: '3D', exact: true }).press('Enter');
      await expect.poll(geometry).toEqual({ axis: '3D', imageZ: 67, rayEndZ: 67 });
      await button.press('Enter');
      await expect.poll(geometry).toEqual({ axis, imageZ: 67, rayEndZ: 67 });
    }

    await page.getByRole('menubar').getByRole('button', { name: '編集', exact: true }).click();
    await page.getByRole('menu').getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect(cell).toHaveText('5');
    await expect.poll(geometry).toEqual({ axis, imageZ: 65, rayEndZ: 65 });
  }
});
test('asphere coefficient reduces the real RMS spot error of the selected subsystem',async({page},info)=>{
  test.setTimeout(120000);
  const {group,project,config}=fixture();
  group.rows.splice(1,0,{...lensSurface(1,'Stop'),semidia:3});
  group.rows.forEach((row,i)=>row.id=i);
  group.rows[2].coef1=0.0002;
  setCellControl(group,group.rows[2],'coef1',{mode:'V'});
  setCellControl(group,group.rows[3],'thickness',{mode:'S',kind:'focus'});
  project.configurations.systemRequirements=[{id:'spot',enabled:true,operand:'SPOT_SIZE_ANNULAR',configId:'1',op:'=',target:0,tol:0,weight:1,param4:'31'} as any];
  config.object[0].position='Angle';
  await page.goto('./');await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async project=>{await (window as any).__loadAllDataObjectIntoApp(project,{filename:'asphere.json'});},project);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^拡張データエディタ$/}).click();
  const editor=page.getByRole('region',{name:'拡張データエディタ',exact:true});
  await editor.getByRole('button',{name:'この光学系を最適化'}).click();
  // The first non-empty output is the evaluation counter, before the final scores.
  await expect(editor.locator('output')).toContainText('→', { timeout: 60000 });
  const result=await editor.locator('output').innerText();
  const debug=await page.evaluate(()=>(window as any).__cooptLastSpotSizeDebug);
  expect(result,JSON.stringify(debug)).toContain('→');
  const scores=result.split(' · ').pop()!.split(' → ').map(parseFloat);
  expect(scores[0]).toBeGreaterThan(0);
  expect(scores[1]).toBeLessThan(scores[0]*0.95);
  expect(debug.spotOpticalRowsSource).toBe('opticalSystemData');
  await info.attach('spot-score',{body:result,contentType:'text/plain'});
});
test('native cell controls round-trip through the two sheets and console and drive the WASM optimizer',async({page},info)=>{
  test.setTimeout(150000);
  const {project}=fixture();
  await page.goto('./');await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  const load=async(data:unknown)=>{await page.evaluate(async data=>{await (window as any).__loadAllDataObjectIntoApp(data,{filename:'singlet.json'});},data);};
  await load(project);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  const open=async(name:string)=>{
    if(await nav.isVisible()) await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click({timeout:10000});
  };
  await open('拡張データエディタ');
  const ext=page.getByRole('region',{name:'拡張データエディタ',exact:true});
  await expect(ext.getByRole('region',{name:'面形状・係数'})).toBeVisible();
  const surfaces=ext.getByRole('listbox',{name:'面一覧'});
  await surfaces.getByRole('option',{name:/^S1\b/}).click();
  const a4=ext.getByRole('gridcell',{name:'A4 値',exact:true});
  await a4.dblclick();
  const props=page.getByRole('dialog',{name:/セルの設定/});
  await props.getByRole('radio',{name:/最適化変数/}).check();
  await props.getByRole('button',{name:'適用'}).click();await expect(a4).toHaveAttribute('data-control','V');
  const mark=ext.getByRole('gridcell',{name:'A4 V／S',exact:true});
  await expect(mark).toHaveText('V');
  const sheet=ext.locator('.lens-sheet');
  const width=await sheet.evaluate(el=>{el.style.maxWidth='320px';return el.clientWidth;});
  expect(width).toBeGreaterThan(200);
  expect(await sheet.evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(width+1);
  await sheet.evaluate(el=>el.style.removeProperty('max-width'));
  await page.locator('.win-mdi-window--extended').screenshot({path:info.outputPath('extended.png')});
  const filter=ext.getByRole('checkbox',{name:'V／S のみ'});
  await filter.check();await expect(ext.getByRole('rowheader')).toHaveText(['A4']);
  await surfaces.getByRole('option',{name:/^S2\b/}).click();
  await expect(surfaces.getByRole('option')).toHaveCount(4);
  await expect(ext.getByText('選択面のこのタブに V／S 指定の項目はありません。')).toBeVisible();
  await filter.uncheck();
  await mark.dblclick();
  await expect(props).toHaveAccessibleName(/S2 · A4/);
  await props.getByRole('radio',{name:/参照面に連動/}).check();
  await props.getByRole('button',{name:'適用'}).click();
  await filter.check();await expect(mark).toHaveText('S');await expect(a4).toHaveAttribute('aria-readonly','true');
  await ext.getByRole('button',{name:'面比較'}).click();
  const compared=ext.getByRole('gridcell',{name:'S2 A4',exact:true});
  await expect(compared).toHaveAttribute('data-control','S');
  await ext.getByRole('button',{name:'面ごと'}).click();
  await expect(mark).toHaveText('S');
  await mark.press('Enter');
  await props.getByRole('radio',{name:'固定'}).check();await props.getByRole('button',{name:'適用'}).click();
  await expect(mark).toHaveCount(0);
  await open('システムコンソール');
  const input=page.getByLabel('光学コマンド入力');
  const cmd=async(line:string)=>{await input.fill(line);await input.press('Enter');await expect(input).toHaveValue('');};
  await cmd('LDE SYSTEM 単レンズ');await cmd('LDE SURFACE S1');await cmd('S1 LDE FIX A4');await cmd('S1 LDE V RDY');
  await cmd('S2 LDE S RDY S1 -1 0');await cmd('LDE SURFACE S2');
  await cmd('LDE S THICKNESS FOCUS');
  await cmd('LDE SHOW');await expect(page.getByRole('log')).toContainText('S ← S1');
  await expect(page.getByRole('log')).toContainText('S FOCUS');
  await open('光学系編集');
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const radius=(r:number)=>lens.getByRole('gridcell',{name:'S'+r+' 曲率半径 (mm)',exact:true});
  await expect(radius(1)).toHaveAttribute('data-control','V');await expect(radius(2)).toHaveAttribute('data-control','S');
  await expect(radius(2)).toHaveAttribute('aria-readonly','true');
  await expect(lens.getByRole('button',{name:'この光学系を最適化'})).toHaveCount(0);
  await open('拡張データエディタ');
  await ext.getByRole('button',{name:'この光学系を最適化'}).click();
  await expect(ext.locator('output')).toContainText('→',{timeout:30000});
  const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('systemConfigurations')!));
  const saved=await read();
  const rows=saved.configurations[0].opticalSubsystems[0].rows;
  expect(rows[1].radius).toBeGreaterThan(60);expect(rows[1].radius).toBeLessThan(72);
  expect(rows[2].radius).toBe(-rows[1].radius);
  const n=1.5168, power=(n-1)*(2/rows[1].radius-(n-1)*5/(n*rows[1].radius**2));
  expect(1/power).toBeCloseTo(65,1);
  expect(rows[2].thickness).toBeCloseTo((1-5*(n-1)/(n*rows[1].radius))/power,1);
  const exported=await exportProject(page);
  await info.attach('optical-result',{body:JSON.stringify({radius:rows[1].radius,oppositeRadius:rows[2].radius,focus:rows[2].thickness,efl:1/power}),contentType:'application/json'});
  await open('システムコンソール');await cmd('UNDO');
  expect((await read()).configurations[0].opticalSubsystems[0].rows[1].radius).toBe(45);
  await cmd('LDE OPTIMIZE');await expect(page.getByRole('log')).toContainText('→');
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await load(exported);
  const restored=(await read()).configurations[0].opticalSubsystems[0].rows;
  expect(cellControl(restored[2],'radius')?.mode).toBe('S');
  expect(cellControl(restored[1],'radius')?.mode).toBe('V');
  expect(cellControl(restored[2],'thickness')).toMatchObject({mode:'S',kind:'focus'});
});

test('Save As keeps inactive requirements, shared variables, bounds and restart settings before opening the editor',async({page})=>{
  const {group,config,project}=fixture();
  const surface=group.rows[1];
  // Input from a file that predates the separate variable limits.
  surface.lensCellControls={radius:{mode:'V',min:44,max:46,scale:0.02}};
  surface.configurationLensValues={':radius':{common:45}};
  setCellControl(group,group.rows[2],'thickness',{mode:'V'});
  const other=structuredClone(config);
  other.id=2;
  other.name='Config 2';
  other.opticalSubsystems[0].rows[2].thickness=64;
  project.configurations.configurations.push(other);
  const requirements=project.configurations.systemRequirements;
  requirements.push({...requirements[0],id:'s',configId:'2',target:66});
  const runSettings={method:'lm',maxIterations:3,maxEscapeLoops:1,width:1,height:0.1,grid:32,autoRender:false};
  project.configurations.optimizationRules={runSettings};
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  const load=async(data:unknown)=>expect(await page.evaluate(data=>(window as any).__loadAllDataObjectIntoApp(data),data)).toBeTruthy();
  await load({...project,systemRequirements:requirements});
  const saved=await exportProject(page);
  expect(saved.systemRequirements.map((r:any)=>r.configId)).toEqual(['1','2']);
  expect(saved.configurations.optimizationRules.runSettings).toEqual(runSettings);
  for (const cfg of saved.configurations.configurations) {
    const row=cfg.opticalSubsystems[0].rows[1];
    expect(row.lensCellControls.radius).toEqual({mode:'V',scale:0.02});
    expect(row.lensConstraints.radius).toEqual({min:44,max:46});
  }
  await load(saved);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
  await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
  await expect(frame.locator('.optimize-progress-settings-grid select').first()).toHaveValue('lm');
  await expect(frame.locator('.optimize-progress-settings-grid input[type=number]').first()).toHaveValue('3');
  await expect(frame.locator('.optimize-progress-details')).toContainText(/変数\s*3/);
  await expect(frame.locator('.optimize-progress-details')).toContainText(/評価・制約\s*2/);
});

test('glass map limits filter every replacement, not the original lens or an unrelated surface',()=>{
  const {config,group}=fixture();
  const row=group.rows[1];
  const f2=findCatalogGlass('N-F2')!;
  const glassRange={ndMin:f2.nd-.00001,ndMax:f2.nd+.00001,vdMin:f2.vd-.01,vdMax:f2.vd+.01};
  setCellControl(group,row,'material',{mode:'V',glassRange});
  const reopened=JSON.parse(JSON.stringify(row));
  const selected=glassCandidates(config,row.material,reopened);
  expect(selected[0]).toBe('N-BK7');
  expect(selected).toContain('N-F2');
  for(const name of selected.slice(1)){
    const g=findCatalogGlass(name)!;
    expect(g.nd).toBeGreaterThanOrEqual(glassRange.ndMin);
    expect(g.nd).toBeLessThanOrEqual(glassRange.ndMax);
    expect(g.vd).toBeGreaterThanOrEqual(glassRange.vdMin);
    expect(g.vd).toBeLessThanOrEqual(glassRange.vdMax);
  }
  expect(glassCandidates(config,row.material,reopened,{candidates:['N-SF11']})).not.toContain('N-SF11');
  expect(()=>setCellControl(group,row,'material',{mode:'V',glassRange:{...glassRange,ndMin:1.9}})).toThrow();
  setCellControl(group,row,'material',{mode:'V'});
  expect(glassCandidates(config,row.material,row)).toContain('N-SF11');
});
test('radius and air-gap bounds are checked and reach the optimizer',()=>{
  const {config,group}=fixture();
  const row=group.rows[1];
  expect(()=>setLensLimits(row,'radius',{min:46,max:44})).toThrow();
  expect(()=>setLensLimits(row,'radius',{max:NaN})).toThrow();
  setCellControl(group,row,'radius',{mode:'V'});
  setCellControl(group,group.rows[2],'thickness',{mode:'V'});
  setLensLimits(row,'radius',{min:40,max:50});
  setLensLimits(group.rows[2],'thickness',{min:55,max:65});
  for(const p of listDesignVariables(config)){
    const limits=designVariableOptions(config,p.id)?.optimize;
    expect([limits.min,limits.max]).toEqual(p.key==='radius'?[40,50]:[55,65]);
  }
});
