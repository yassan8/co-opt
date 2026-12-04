import { expect, test } from '@playwright/test';
import { editCell, pasteCells, exportProject } from './lens-sheet-helpers';
import { lensSurface, scanInputSignature } from '../data/optical-subsystems';
import { editConfigurationLensValue, invalidateLensRequirements, resolveLensTarget, surfaceIdentity } from '../data/configuration-lens-values';
import type { SystemConfiguration } from '../data/table-configuration';

const groupId='zoom';
const makeRows=()=>[lensSurface(0,'Object'),{...lensSurface(1),surfType:'Aspheric even',comment:'Zoom lens',coef1:0.001,thickness:10},lensSurface(2,'Image')];
const project = () => ({
  activeConfigId:1,systemRequirements:[],meritFunction:[],optimizationRules:{},
  configurations:['広角端','望遠端'].map((name,i)=>({
    id:i+1,name,schemaVersion:'1',metadata:{},blocks:[],source:[],object:[],systemData:{},
    opticalSystem:makeRows(),opticalSubsystems:[{id:groupId,name:'Zoom optics',visible:true,source:'rows',rows:makeRows(),positionMm:[0,0,0],rotationDeg:[0,0,0]}],
  })),
} as SystemConfiguration);
const target={groupId,surfaceId:surfaceIdentity(makeRows()[1])};

test('explicit scope preserves legacy differences, ignores missing surfaces and separates coefficient families',()=>{
  const system=project();
  const [wide,tele]=system.configurations.map(config=>resolveLensTarget(config,target)!.row);
  tele.thickness=24;
  editConfigurationLensValue(system,target,'thickness','common',12);
  expect([wide.thickness,tele.thickness]).toEqual([12,24]);
  system.activeConfigId=2;
  editConfigurationLensValue(system,target,'thickness','reset');
  expect(tele.thickness).toBe(12);
  const signature=scanInputSignature(system.configurations[1]);
  editConfigurationLensValue(system,target,'thickness','override',12);
  expect(scanInputSignature(system.configurations[1])).toBe(signature);
  editConfigurationLensValue(system,target,'thickness','override',0);
  expect(tele.thickness).toBe(0);
  tele.surfType='Aspheric odd';
  system.activeConfigId=1;
  editConfigurationLensValue(system,target,'coef1','common',0.003);
  expect([wide.coef1,tele.coef1]).toEqual([0.003,0.001]);
  system.configurations[1].opticalSubsystems=[];
  system.activeConfigId=2;
  expect(()=>editConfigurationLensValue(system,target,'thickness','override',99)).toThrow(/unused/i);
});

test('only requirements whose effective configuration changed become pending',()=>{
  const system=project();
  system.activeConfigId=2;
  system.systemRequirements=[
    {id:'wide',configId:1,operand:'EFL',current:42,status:'OK'},
    {id:'tele',configId:'望遠端',operand:'EFL',current:84,status:'OK'},
    {id:'active',configId:'',operand:'EFL',current:84,status:'OK'},
    {id:'disabled',configId:2,operand:'EFL',enabled:false,current:84,status:'OFF'},
  ];
  expect([...invalidateLensRequirements(system,new Set(['2']))]).toEqual(['tele','active']);
  expect(system.systemRequirements.map(row=>[row.current,row.status]))
    .toEqual([[42,'OK'],[null,'Pending'],[null,'Pending'],[84,'OFF']]);
});

test.use({locale:'ja-JP'});
test('decimal places only format displayed lens values across editors and reload',async({page})=>{
  const system=project();
  const row=system.configurations[0].opticalSubsystems![0];
  if(row.source!=='rows') throw Error('Expected native lens rows');
  Object.assign(row.rows[1],{thickness:12.3456789012345,coef1:-0.000000123456789,comment:'000123'});
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async configurations=>{await (window as any).__loadAllDataObjectIntoApp({configurations},{filename:'precision.json'});},system);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.count()) await nav.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^設計意図$/}).click();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  await lens.getByLabel('選択面').selectOption('1');
  const spacing=lens.getByRole('gridcell',{name:'S1 面間隔 (mm)',exact:true});
  const before=await exportProject(page);
  const settings=page.locator('.win-mdi-window').filter({has:page.locator('iframe[src*="coopt_settings_window"]')});
  const digits=settings.frameLocator('iframe').getByLabel('小数点以下の桁数');
  const open=()=>page.getByRole('button',{name:'設定',exact:true}).click();
  const close=()=>settings.locator('.win-mdi-titlebar').getByRole('button',{name:'閉じる',exact:true}).click();
  await open(); await expect(digits).toHaveValue('auto'); await digits.selectOption('2');
  await expect(spacing).toHaveText('12.35'); await close();
  await expect(lens.getByRole('gridcell',{name:'S1 コメント',exact:true})).toHaveText('000123');
  await spacing.click(); await spacing.press('F2');
  await expect(spacing.getByRole('textbox')).toHaveValue('12.3456789012345');
  await spacing.getByRole('textbox').press('Enter');
  await lens.getByLabel('選択面').selectOption('1');
  await lens.getByRole('button',{name:'拡張データエディタ',exact:true}).click();
  const ext=page.getByRole('region',{name:'拡張データエディタ',exact:true});
  const a4=ext.getByRole('gridcell',{name:'A4 値',exact:true});
  await expect(a4).toHaveText('-0.00');
  await a4.click();
  const copied=await a4.evaluate(td=>{
    const clipboardData=new DataTransfer();
    td.dispatchEvent(new ClipboardEvent('copy',{clipboardData,bubbles:true,cancelable:true}));
    return clipboardData.getData('text/plain');
  });
  expect(Number(copied)).toBe(row.rows[1].coef1);
  await open(); await digits.selectOption('0'); await expect(spacing).toHaveText('12');
  await digits.selectOption('15'); await expect(a4).toHaveText('-0.000000123456789'); await close();
  const after=await exportProject(page);
  expect(after.configurations.configurations.map((c:any)=>c.opticalSubsystems)).toEqual(before.configurations.configurations.map((c:any)=>c.opticalSubsystems));
  await page.reload(); await open(); await expect(digits).toHaveValue('15');
  await digits.selectOption('auto'); await expect(digits).toHaveValue('auto');
});
test('GUI and console share the zoom surface, overrides, and undo history',async ({page})=>{
  test.setTimeout(180000);
  await page.goto('./');
  const install=async(system:SystemConfiguration)=>{
    await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
    await page.evaluate(async configurations=>{await (window as any).__loadAllDataObjectIntoApp({configurations},{filename:'zoom.json'});},system);
  };
  const system=project();
  system.configurations.push({...structuredClone(system.configurations[1]),id:3,name:'面なし',opticalSubsystems:[]});
  await install(system);
  const navigator=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await navigator.count()) await navigator.first().click();
  const leaf=(name:string)=>page.locator('.win-tree-leaf').filter({hasText:new RegExp('^'+name+'$')});
  const lde=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const showLde=async()=>{
    await leaf('設計意図').click();
    await page.getByRole('tab',{name:'レンズデータエディタ',exact:true}).click();
    await expect(lde).toBeVisible();
  };
  await showLde();
  const config=lde.getByLabel('構成',{exact:true});
  await expect(lde.getByRole('button',{name:'非球面を編集',exact:true})).toHaveCount(0);
  await lde.getByLabel('形状・座標列').check();
  const coefficient=lde.getByRole('gridcell',{name:'S1 A4',exact:true});
  const surface=lde.getByLabel('選択面');
  const scope=lde.getByLabel('LDE・係数エディタの数値編集範囲');
  const read=():Promise<SystemConfiguration>=>page.evaluate(()=>JSON.parse(localStorage.getItem('systemConfigurations')!));
  const values=async(field:string)=>(await read()).configurations.slice(0,2).map((c:any)=>c.opticalSubsystems[0].rows[1][field]);
  await surface.selectOption('1');
  await scope.selectOption('common');
  await editCell(coefficient,'0.002','Tab');
  await expect.poll(()=>values('coef1')).toEqual([0.002,0.002]);
  await scope.selectOption('auto');
  await editCell(coefficient,'0.003','Tab');
  await expect.poll(()=>values('coef1')).toEqual([0.003,0.003]);
  await leaf('システムコンソール').click();
  const consoleInput=page.getByRole('textbox',{name:'光学コマンド入力'});
  const command=async(text:string)=>{await consoleInput.fill(text);await consoleInput.press('Enter');await expect(consoleInput).toHaveValue('');};
  await command('LDE COMMON A4 0.004');
  await expect.poll(()=>values('coef1')).toEqual([0.004,0.004]);
  await command('LDE SHOW');
  await expect(page.getByRole('log',{name:'コマンド実行結果'})).toContainText('A4 = 0.004 · 共通値');
  await showLde();
  await config.selectOption('2');
  await expect(surface).toHaveValue('1');
  const settings=page.getByRole('grid',{name:'面の構成別設定',exact:true});
  const matrix=page.getByRole('tabpanel',{name:'構成',exact:true});
  await lde.getByRole('button',{name:'面の構成別設定',exact:true}).click();
  const commonSpacing=settings.getByRole('gridcell',{name:'面間隔 (mm) 共通値',exact:true});
  await pasteCells(commonSpacing,'11\t11\t21');
  await expect.poll(()=>values('thickness')).toEqual([11,21]);
  await expect(matrix.getByLabel('構成',{exact:true})).toHaveValue('2');
  await expect(settings.getByRole('gridcell',{name:'面間隔 (mm) 面なし',exact:true})).toHaveAttribute('aria-readonly','true');
  await commonSpacing.press('Control+z');
  await expect.poll(()=>values('thickness')).toEqual([10,10]);
  await matrix.getByRole('button',{name:'レンズデータエディタでこの面を開く'}).click();
  await scope.selectOption('override');
  const spacing=lde.getByRole('gridcell',{name:'S1 面間隔 (mm)',exact:true});
  await spacing.click();await spacing.press('F2');
  await spacing.getByRole('textbox').fill('25');await spacing.getByRole('textbox').press('Enter');
  await expect.poll(()=>values('thickness')).toEqual([10,25]);
  await surface.selectOption('1');
  await lde.getByRole('button',{name:'面の構成別設定'}).click();
  await expect(settings.getByRole('gridcell',{name:'面間隔 (mm) 望遠端'})).toHaveText('25');
  await expect(settings.getByRole('gridcell',{name:'面間隔 (mm) 望遠端'})).toHaveAttribute('data-value-scope','構成別上書き');
  await page.evaluate(()=>{(window as any).showSaveFilePicker=async()=>({
    name:'zoom.json',createWritable:async()=>({write:async(text:string)=>{(window as any).savedZoom=JSON.parse(text);},close:async()=>{}}),
  });});
  await page.getByRole('menubar').getByRole('button',{name:'ファイル',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'名前をつけて保存…',exact:true}).click();
  await page.waitForFunction(()=>!!(window as any).savedZoom);
  const saved=await page.evaluate(()=>(window as any).savedZoom.configurations as SystemConfiguration);
  await leaf('システムコンソール').click();
  await command('LDE RESET THICKNESS');
  await expect.poll(()=>values('thickness')).toEqual([10,10]);
  await command('UNDO');
  await expect.poll(()=>values('thickness')).toEqual([10,25]);
  await command('REDO');
  await expect.poll(()=>values('thickness')).toEqual([10,10]);
  await showLde();
  await config.selectOption('3');
  await page.getByRole('tab',{name:'構成',exact:true}).click();
  await expect(matrix.getByText('この構成では未使用',{exact:true}).last()).toBeVisible();
  await matrix.getByLabel('構成',{exact:true}).selectOption('2');
  await matrix.getByRole('button',{name:'レンズデータエディタでこの面を開く'}).click();
  await expect(surface).toHaveValue('1');
  await page.reload();await install(saved);
  if(await navigator.count()) await navigator.first().click();
  await showLde();
  await surface.selectOption('1');
  await lde.getByRole('button',{name:'面の構成別設定'}).click();
  await expect(settings.getByRole('gridcell',{name:'面間隔 (mm) 望遠端'})).toHaveAttribute('data-value-scope','構成別上書き');
  await expect.poll(()=>values('thickness')).toEqual([10,25]);
});
