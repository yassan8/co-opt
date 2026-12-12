import {expect,test} from '@playwright/test';
import {lensSurface, sequentialTraceRows} from '../data/optical-subsystems';
import {listDesignVariables, setDesignVariableValue} from '../optimization/design-variables';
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
  if(await nav.count()) await nav.first().click();
  const open=(name:string)=>page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')}).click();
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
  await open('設計意図');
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
  setCellControl(group,surface,'radius',{mode:'V',min:44,max:46,scale:0.02});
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
  expect(saved.configurations.configurations[1].opticalSubsystems[0].rows[1].lensCellControls.radius).toEqual(surface.lensCellControls.radius);
  await load(saved);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.frameLocator('iframe[src*="coopt_optimize_window"]');
  await expect(frame.locator('select[data-coopt-optimize-grid]')).toHaveValue('32');
  await expect(frame.locator('.optimize-progress-settings-grid select').first()).toHaveValue('lm');
  await expect(frame.locator('.optimize-progress-settings-grid input[type=number]').first()).toHaveValue('3');
  await expect(frame.locator('.optimize-progress-details')).toContainText(/変数\s*3/);
  await expect(frame.locator('.optimize-progress-details')).toContainText(/設計要件\s*2/);
});
