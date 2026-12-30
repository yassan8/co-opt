import { expect, test } from '@playwright/test';

test.use({locale:'ja-JP'});

test('surface frames, stable pickups and configuration comparisons agree in the design workspace', async ({page})=>{
  // The same fixture runs on the public deployment. All optical data is created in the isolated browser session.
  await page.route('**/*', route=>{
    const url=new URL(route.request().url());
    const allowed=['localhost','127.0.0.1','yassan8.github.io','cdn.jsdelivr.net','unpkg.com','fonts.googleapis.com','fonts.gstatic.com'];
    return route.request().method()==='GET' && allowed.includes(url.hostname)?route.continue():route.abort();
  });
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(async()=>{
    const rows=['Object','','','Image'].map((role,i)=>({
      id:i,surfaceNumber:i+3,configurationSurfaceId:'demo-'+i,'object type':role,surfType:'Spherical',comment:'demo '+i,
      thickness:10,semidia:5,material:'AIR',radius:60,...(i===1?{surfType:'Aspheric even',coef1:0.001,decenterX:2,tiltY:15,lensCellControls:{tiltY:{mode:'V'}}}:{}),
      ...(i===2?{tiltY:30,lensCellControls:{tiltY:{mode:'S',sourceId:'demo-1',scale:2,offset:0}}}:{}),
    }));
    const make=(id:number,name:string)=>({id,name,source:[],object:[],systemData:{},opticalSubsystems:[
      {id:'demo',source:'rows',name:'Demo',visible:true,rows:structuredClone(rows),positionMm:[0,0,0],rotationDeg:[0,0,0]}]});
    const configurations=[make(1,'Near'),make(2,'Far')];
    configurations[1].opticalSubsystems[0].rows[1].thickness=20;
    if(!await (window as any).__loadAllDataObjectIntoApp({configurations:{activeConfigId:1,configurations,systemRequirements:[],meritFunction:[],optimizationRules:{}}}))
      throw Error('Fixture did not load');
  });
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  const openLde=async()=>{if(await nav.isVisible())await nav.click();await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();};
  await openLde();
  const lens=page.getByRole('region',{name:'レンズデータエディタ',exact:true});
  const cell=(n:number,field:string)=>lens.locator('tr[data-subsystem-surface="'+n+'"] td[data-column="'+field+'"]');
  const pose=lens.getByRole('button',{name:'面の偏心・傾き',exact:true});
  const data=lens.getByRole('button',{name:'レンズ処方',exact:true});
  const select=lens.getByLabel('選択面',{exact:true});
  const xyz=async(n:number)=>(await cell(n,'Calculated XYZ (mm)').innerText()).split(',').map(Number);
  await pose.click();
  await expect(cell(4,'Frame affected')).toHaveText('この面のみ');
  expect(await xyz(4)).toEqual([2,0,10]);
  expect(await xyz(5)).toEqual([0,0,20]);
  await data.click();
  const shape=cell(4,'Surface type');
  await shape.click();await shape.press('F2');await shape.getByRole('combobox').selectOption('Coord Break');
  await pose.click();
  await expect(cell(4,'Frame affected')).toHaveText('後続面の基準座標');
  const downstream=await xyz(5);
  expect(downstream[0]).toBeCloseTo(2+10*Math.sin(Math.PI/12),2);
  expect(downstream[2]).toBeCloseTo(10+10*Math.cos(Math.PI/12),2);
  await cell(4,'Frame affected').press('Control+z');
  await expect(cell(4,'Frame affected')).toHaveText('この面のみ');
  await data.click();
  await select.selectOption('4');
  await lens.getByRole('button',{name:'手前に面を挿入'}).click();
  await expect(select).toHaveValue('5');
  await expect(cell(4,'Source surface number')).toHaveText('—');
  await expect(cell(5,'Source surface number')).toHaveText('4');
  await pose.click();
  await expect(cell(5,'Tilt Y (deg)')).toHaveAttribute('data-control','V');
  await expect(cell(6,'Tilt Y (deg)')).toHaveAttribute('data-control','S');
  await cell(6,'Tilt Y (deg)').dblclick();
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByLabel('参照面').locator('option:checked')).toContainText('S5');
  await dialog.getByRole('button',{name:'キャンセル'}).click();
  await page.getByRole('button',{name:'構成比較',exact:true}).click();
  const matrix=page.getByRole('grid',{name:'構成比較',exact:true});
  const far=matrix.getByRole('gridcell',{name:'S5 · 面間隔 (mm) Far',exact:true});
  await page.getByLabel('差分のみ',{exact:true}).check();
  await expect(far).toHaveText('20');
  await far.dblclick();
  await dialog.getByLabel('値',{exact:true}).fill('25');
  await dialog.getByRole('radio',{name:/最適化変数/}).check();
  await dialog.getByRole('button',{name:'適用'}).click();
  await expect(far).toHaveText('25');
  await expect(far).toHaveAttribute('data-control','V');
  // A floating navigator closes when an MDI panel is activated. Check the
  // visible prescription selector, then reopen navigation to switch models.
  await expect(lens.getByRole('combobox',{name:'構成',exact:true})).toHaveValue('1');
  await openLde();
  if(await nav.isVisible())await nav.click();
  const active=page.getByLabel('使用中の構成',{exact:true}).first();
  await expect(active).toHaveValue('1');
  await active.selectOption('2');
  await expect(cell(4,'Thickness (mm)')).toHaveText('25');
  await expect(cell(4,'Thickness (mm)')).toHaveAttribute('data-control','V');
  await select.selectOption('4');
  await lens.getByRole('button',{name:'拡張データエディタ',exact:true}).click();
  const extended=page.getByRole('region',{name:'拡張データエディタ',exact:true});
  const coefficient=extended.getByRole('gridcell',{name:'A4 値',exact:true});
  await expect(coefficient).toHaveText('0.001');
  await expect(extended.getByRole('gridcell',{name:/偏心/})).toHaveCount(0);
  await coefficient.dblclick();
  await dialog.getByLabel('編集範囲').selectOption('common');
  await dialog.getByLabel('値',{exact:true}).fill('0.002');
  await dialog.getByRole('button',{name:'適用'}).click();
  await extended.getByLabel('構成',{exact:true}).selectOption('1');
  await expect(coefficient).toHaveText('0.002');
  await expect(coefficient).toHaveAttribute('data-value-scope','共通値');
});
