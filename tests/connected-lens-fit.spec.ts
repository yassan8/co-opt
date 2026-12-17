import { expect,test } from '@playwright/test';
import { fitConnectedSystem } from '../optimization/connected-lens-fit';
import { readFileSync } from 'node:fs';
import { connectedComponent,connectedEvaluation } from '../analysis/connected-requirements';
import { createRowSubsystem,lensSurface } from '../data/optical-subsystems';
import { setCellControl } from '../data/lens-cell-controls';
import { surfaceIdentity } from '../data/configuration-lens-values';
import type { Configuration } from '../data/table-configuration';

function fixture(){
  const make=(name:string,radius:number)=>createRowSubsystem(name,[lensSurface(0,'Object'),
    {...lensSurface(1),radius,material:'N-BK7'},{...lensSurface(2),radius:-radius,thickness:10},lensSurface(3,'Image')]);
  const a=make('Front',40),b=make('Rear',60),c=make('Spare',120);
  for(const g of [a,b,c]){
    setCellControl(g,g.rows[1],'radius',{mode:'V'});
    setCellControl(g,g.rows[2],'radius',{mode:'S',sourceId:surfaceIdentity(g.rows[1]),scale:-1,offset:0});
  }
  const config={id:1,name:'Pair',metadata:{},schemaVersion:'1',opticalSystem:[],object:[],blocks:[],systemData:{},
    source:[{wavelength:.5875618,primary:true}],opticalSubsystems:[b,c,a],subsystemRouting:'explicit',
    subsystemConnections:[{from:a.id,to:b.id,align:true}]} as Configuration;
  return {config,a,b,c};
}
test('connected evaluation uses physical separation, isolates unused systems and detects ambiguous components',async()=>{
  const {config,a,b,c}=fixture();
  const noScan=async()=>{throw Error('Unexpected camera evaluation');};
  const read=(operand:string)=>connectedEvaluation(config,noScan)({operand});
  expect(await read('CONNECTED_LENGTH')).toBeCloseTo(20,9);
  const power=(r:number)=>2*(1.5168-1)/r;
  expect(await read('CONNECTED_EFL')).toBeCloseTo(1/(power(40)+power(60)-10*power(40)*power(60)),2);
  b.positionMm[2]=4;
  expect(await read('CONNECTED_EFL')).toBeCloseTo(1/(power(40)+power(60)-14*power(40)*power(60)),2);
  config.subsystemConnections!.push({from:b.id,to:a.id,align:false});
  expect(()=>connectedComponent(config,a.id)).toThrow(/循環/);
  config.subsystemConnections!.pop();
  const extra=createRowSubsystem('Extra',[lensSurface(0)]);
  config.opticalSubsystems!.push(extra);config.subsystemConnections!.push({from:c.id,to:extra.id,align:false});
  expect(()=>connectedComponent(config)).toThrow(/複数/);
  expect(connectedComponent(config,'Front').opticalSubsystems?.map(g=>g.id)).toEqual([a.id,b.id]);
});
test('catalog glass search keeps the original connected component intact and uses distinct trial cache keys',async()=>{
  const {config,a,b}=fixture();
  for(const g of [a,b]) setCellControl(g,g.rows[1],'radius',undefined);
  setCellControl(a,a.rows[1],'material',{mode:'V'});
  const front=2*(1.62004-1)/40, rear=2*(1.5168-1)/60;
  const target=1/(front+rear-10*front*rear);
  const previews:unknown[]=[];
  const fit=await fitConnectedSystem(config,a.id,[{operand:'CONNECTED_EFL',target,op:'=',weight:1,tol:0}],
    async()=>{throw Error('Unexpected camera evaluation');},undefined,undefined,{
      onGlassAccepted:changes=>previews.push(changes),
    });
  expect(previews).toEqual([[{groupId:a.id,index:1,value:'N-F2'}]]);
  expect(fit.glassChanges).toEqual([{groupId:a.id,index:1,original:'N-BK7',value:'N-F2'}]);
  expect(fit.score).toBeLessThan(fit.before);
  expect(fit.values[0]).toBeCloseTo(target,2);
  expect(a.rows[1].material).toBe('N-BK7');
  expect(fit.evaluations).toBeGreaterThan(1);
  expect(fit.evaluations).toBeLessThanOrEqual(12);
});
test.use({locale:'ja-JP'});
test('a saved connected optimization project reopens with configuration-specific targets and pickup controls',async({page})=>{
  const file=process.env.COOPT_CONNECTED_FIT_EXAMPLE;
  test.skip(!file,'This check opens the user-selected integrated project.');
  const project=JSON.parse(readFileSync(file!,'utf8'));
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async p=>{await window.__loadAllDataObjectIntoApp(p,{filename:'connected.json'});},project);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});if(await nav.count())await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>!!window.systemRequirementsEditor?.getData);
  const actual=await page.evaluate(()=>{
    const saved=JSON.parse(localStorage.getItem('systemConfigurations')!);
    const rows=window.systemRequirementsEditor.getData();
    return saved.configurations.map(c=>({
      name:c.name,links:c.subsystemConnections.length,
      rules:c.opticalSubsystems.flatMap(g=>g.rows.flatMap(r=>Object.values(r.lensCellControls??{}).map((control:any)=>control.mode))),
      goals:rows.filter(r=>String(r.configId)===String(c.id)).map(r=>[r.operand,r.param2,r.target]),
    }));
  });
  expect(actual).toHaveLength(2);
  for(const c of actual){
    expect(c.links).toBe(4);expect(c.rules).toEqual(['V','S']);
    expect(c.goals).toHaveLength(8);
    expect(c.goals.map(g=>Number(g[1]))).toEqual([10,10,20,20,30,30,40,40]);
    expect(c.goals.every(g=>g[2]>0)).toBe(true);
  }
});
test('one connected scan supplies all requested widths and rejects a missing profile',async()=>{
  const {config,a,b,c}=fixture();
  const exit=createRowSubsystem('Detector',[lensSurface(0),lensSurface(1)]);
  config.opticalSubsystems!.push(exit);
  config.subsystemConnections=[{from:a.id,to:b.id,align:true},{from:a.id,to:c.id,align:true},
    {from:b.id,to:exit.id,align:true},{from:c.id,to:exit.id,align:false}];
  config.importedSourceSpectrum=[{wavelengthNm:460,powerWPerNm:1},{wavelengthNm:640,powerWPerNm:1}];
  let scans=0;
  const evaluate=connectedEvaluation(config,async request=>{
    scans++;expect(request.design.routes.length).toBe(2);
    return [{gapUm:10,fringeRmsDn:2,profileRmsUm:null},{gapUm:20,fringeRmsDn:3,profileRmsUm:.5}];
  });
  expect(await evaluate({operand:'FRINGE_RMS_DN',param2:10})).toBe(2);
  expect(await evaluate({operand:'PROFILE_RMS_UM',param2:20,param1:a.id})).toBe(.5);
  await expect(evaluate({operand:'PROFILE_RMS_UM',param2:10})).rejects.toThrow(/全位置/);
  await expect(evaluate({operand:'FRINGE_RMS_DN',param2:15})).rejects.toThrow(/谷幅/);
  expect(scans).toBe(1);
});
test('connected LDE and console optimize both lenses against the same Requirements value, with pickups and undo',async({page})=>{
  const {config,a,b,c}=fixture();
  const rows=[{id:1,operand:'CONNECTED_EFL',configId:'1',target:28,op:'=',weight:1,tol:0,enabled:true}];
  await page.goto('./');
  await page.waitForFunction(()=>typeof window.__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async({config,rows})=>{
    await window.__loadAllDataObjectIntoApp({systemRequirements:rows,configurations:{activeConfigId:1,configurations:[config],systemRequirements:rows,meritFunction:[],optimizationRules:{}}},{filename:'pair.json'});
  },{config,rows});
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});if(await nav.count())await nav.first().click();
  const open=async(title:string)=>{if(await nav.isVisible())await nav.click();await page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+title+'$')}).click();};
  await open('光学系編集');
  const lde=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  await lde.getByRole('button',{name:'接続系を最適化'}).click();
  await expect(lde.locator('output')).toContainText('→',{timeout:60000});
  const check=async()=>page.evaluate(async({row,ids})=>{
    const current=await window.meritFunctionEditor.calculateOperandValueAsync(row);
    const groups=JSON.parse(localStorage.getItem('systemConfigurations')!).configurations[0].opticalSubsystems;
    return {current,radii:ids.map(id=>groups.find(g=>g.id===id).rows.slice(1,3).map(r=>r.radius))};
  },{row:rows[0],ids:[a.id,b.id,c.id]});
  const result=await check();
  expect(result.current).toBeCloseTo(28,5);
  expect(result.radii[0][0]).not.toBe(40);expect(result.radii[1][0]).not.toBe(60);
  for(const [positive,negative] of result.radii) expect(negative).toBe(-positive);
  expect(result.radii[2][0]).toBe(120);
  await open('システムコンソール');
  const input=page.getByLabel('光学コマンド入力');
  const command=async(text:string)=>{await input.fill(text);await input.press('Enter');await expect(input).toHaveValue('');};
  await command('UNDO');expect((await check()).radii).toEqual([[40,-40],[60,-60],[120,-120]]);
  await command('LDE SYSTEM Front');await command('LDE OPTIMIZE CONNECTED');
  expect((await check()).current).toBeCloseTo(28,5);
  await open('評価・制約');
  const requirements=page.getByRole('region',{name:'評価・制約',exact:true});
  await requirements.locator('.requirements-react-detailsButton').first().click();
  const detail=requirements.getByRole('grid',{name:/^詳細/});
  const component=detail.getByRole('gridcell',{name:'接続系 値',exact:true});
  await component.dblclick();
  const options=component.getByRole('combobox').locator('option');
  await expect(options).toHaveCount(3);
  expect(await options.evaluateAll(items=>items.map(item=>(item as HTMLOptionElement).value))).toEqual(['',b.id,a.id]);
  await component.getByRole('combobox').press('Escape');
  const operand=requirements.getByRole('gridcell',{name:'1 制約',exact:true});
  await operand.dblclick();
  await operand.getByRole('combobox').selectOption('FRINGE_RMS_DN');
  const gap=detail.getByRole('gridcell',{name:'谷幅 (µm) 値',exact:true});
  await gap.dblclick();
  await expect(gap.getByRole('combobox').locator('option')).toHaveText(['谷幅を選択','10 µm','20 µm','30 µm','40 µm']);
});
