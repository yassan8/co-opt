import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { flipLensRange } from '../data/lens-flip';
import { calculateParaxialData } from '../raytracing/core/ray-paraxial';
import { resolvePickups } from '../data/lens-cell-controls';
import { displaySurfaceNumber, lensSurface } from '../data/optical-subsystems';

function fixture() {
  const rows = [lensSurface(0,'Object'),
    {...lensSurface(1), radius:50, material:'N-BK7', rindex:1.52, abbe:64, thickness:5, comment:'front',semidia:10},
    {...lensSurface(2,'Stop'), radius:-30, material:'F2', rindex:1.62, abbe:36, thickness:3, comment:'cement',semidia:9},
    {...lensSurface(3), radius:-90, material:'AIR', thickness:28, comment:'rear', semidia:8,surfType:'Aspheric even',conic:-0.5,coef1:0.00002},
    lensSurface(4,'Image')].map((row,i)=>({...row,configurationSurfaceId:'face'+i,surfaceNumber:5+i}));
  const group = {id:'test-lens', source:'rows', name:'Doublet',rows,visible:true,positionMm:[0,0,0],rotationDeg:[0,0,0]};
  const config = {id:1,name:'Test',metadata:{locked:false},source:[],object:[],systemData:{},opticalSubsystems:[group],opticalSystem:[]} as any;
  return config;
}
const flipped = [['rear',90,3,'F2'],['cement',30,5,'N-BK7'],['front',-50,28,'AIR']];
const original = [['front',50,5,'N-BK7'],['cement',-30,3,'F2'],['rear',-90,28,'AIR']];
const prescription = (rows:any[]) => rows.slice(1,4).map(r=>[r.comment,r.radius,r.thickness,r.material]);

test('flip transports gaps, surface shapes, pickups and scenario overrides',()=>{
  const c=fixture(), rows=c.opticalSubsystems[0].rows;
  rows[1].lensCellControls={thickness:{mode:'V'},material:{mode:'V'}};
  rows[2].lensCellControls={radius:{mode:'S',sourceId:'face1',scale:-0.5,offset:-5}};
  rows[3].lensCellControls={thickness:{mode:'S',sourceId:'face1',scale:5,offset:3}};
  rows[3].configurationLensValues={'even:coef1':{common:0.00002}};
  c.scenarios=[{overrides:{'test-lens/face1.thickness':7,'test-lens/face1.material':'N-F2','test-lens/face3.coef1':0.00007}}];
  const baseline=structuredClone(c);
  flipLensRange(c,'test-lens',6,8);
  resolvePickups(c);
  expect(prescription(rows)).toEqual(flipped);
  expect(rows[1]).toMatchObject({semidia:8,rindex:1.62,abbe:36,coef1:-0.00002,conic:-0.5,configurationLensValues:{'even:coef1':{common:0.00002,override:-0.00002}}});
  expect(rows[2]).toMatchObject({semidia:9,'object type':'Stop',rindex:1.52,abbe:64,lensCellControls:{thickness:{mode:'V'},material:{mode:'V'},radius:{scale:-0.5,offset:5}}});
  expect(rows[3]).not.toHaveProperty('rindex');
  expect(rows[3].lensCellControls.thickness.sourceId).toBe('face2');
  expect(c.scenarios[0].overrides).toEqual({'test-lens/face2.thickness':7,'test-lens/face2.material':'N-F2','test-lens/face3.coef1':-0.00007});
  flipLensRange(c,'test-lens',6,8);
  resolvePickups(c);
  expect(c).toEqual(baseline);
});

test('an asymmetric doublet has the same effective focal length and a different back focal distance after flipping',()=>{
  const c=fixture(), rows=c.opticalSubsystems[0].rows;
  rows[0].thickness='INF';
  const before=calculateParaxialData(rows,0.5875618);
  flipLensRange(c,'test-lens',6,8);
  const after=calculateParaxialData(rows,0.5875618);
  expect(Number.isFinite(before.focalLength)).toBe(true);
  expect(after.focalLength).toBeCloseTo(before.focalLength,8);
  expect(Math.abs(after.backFocalLength-before.backFocalLength)).toBeGreaterThan(0.05);
});

test('invalid ranges are atomic and subgroups retain their surface numbers',()=>{
  const c=fixture(), g=c.opticalSubsystems[0];
  for(const range of [[5,7],[7,9],[8,6],[6,6]]) {
    const before=structuredClone(c);
    expect(()=>flipLensRange(c,g.id,...range as [number,number])).toThrow();
    expect(c).toEqual(before);
  }
  g.rows=g.rows.slice(1,-1);
  flipLensRange(c,g.id,6,8);
  expect(displaySurfaceNumber(g,0)).toBe(6);
  expect(g.rows[0].surfaceNumber).toBe(8);
  expect(prescription([{},...g.rows,{}])).toEqual(flipped);
  g.rows[1].tiltX=12;
  const before=structuredClone(c);
  expect(()=>flipLensRange(c,g.id,6,8)).toThrow();
  expect(c).toEqual(before);
});

test.use({locale:'ja-JP'});

async function openLde(page: Page, project: unknown) {
  await page.goto('./');
  await page.waitForFunction(()=>typeof (window as any).__loadAllDataObjectIntoApp==='function');
  await page.evaluate(data=>(window as any).__loadAllDataObjectIntoApp(data),project);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  return page.getByRole('region',{name:'レンズデータエディタ',exact:true});
}

test('configuration comparison matches the LDE action buttons at both window sizes',async({page})=>{
  const sample=new URL('../Examples/Cooke Triplet Start.json',import.meta.url);
  const lens=await openLde(page,JSON.parse(readFileSync(sample,'utf8')));
  const frame=page.locator('.win-mdi-window--intent');
  const compare=frame.getByRole('button',{name:'構成比較',exact:true});
  const glass=lens.getByRole('button',{name:'ガラスエディタ',exact:true});
  const buttonStyle=(el:Element)=>{
    const s=getComputedStyle(el);
    return [s.fontFamily,s.fontSize,s.fontWeight,s.lineHeight,s.height,s.padding,s.color,s.backgroundColor,s.border,s.borderRadius];
  };
  for(const [width,height] of [[890,580],[480,420]]){
    await frame.evaluate((el,[w,h])=>{el.style.width=w+'px';el.style.height=h+'px';},[width,height]);
    await expect(compare).toBeVisible();
    await expect.poll(async()=>compare.evaluate(buttonStyle)).toEqual(await glass.evaluate(buttonStyle));
  }
});

test('a compact design window keeps surface rows and controls in view',async({page})=>{
  const sample=new URL('../Examples/Cooke Triplet Start.json',import.meta.url);
  const lens=await openLde(page,JSON.parse(readFileSync(sample,'utf8')));
  await expect(lens.locator('tr[data-subsystem-surface]')).toHaveCount(9);
  const frame=page.locator('.win-mdi-window--intent');
  for (const [width,height] of [[480,420],[405,360],[360,300],[320,390]]) {
    await frame.evaluate((el,[w,h])=>{el.style.width=w+'px';el.style.height=h+'px';},[width,height]);
    const result=await lens.evaluate(root=>{
      const sheet=root.querySelector('.lens-sheet')!;
      const rect=sheet.getBoundingClientRect();
      const end=rect.top+sheet.clientHeight;
      const rows=Array.from(sheet.querySelectorAll('tbody tr')).filter(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=rect.top && r.bottom<=end+1;
      }).length;
      const controls=Array.from(root.querySelectorAll('.di-context-strip, .asphere-toolbar, .di-surface-actions'));
      return {rows,height:sheet.clientHeight,toolbars:controls.map(el=>[el.clientHeight,el.scrollWidth-el.clientWidth])};
    });
    console.log(width,height,result);
    expect.soft(result.rows).toBeGreaterThanOrEqual(height>=400?6:height>=350?4:3);
    for(const [,overflow] of result.toolbars) expect.soft(overflow).toBeLessThanOrEqual(1);
  }
});

test('all four surface actions fit below a long prescription as the LDE is resized',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const sample=new URL('../Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json',import.meta.url);
  const lens=await openLde(page,JSON.parse(readFileSync(sample,'utf8')));
  await expect(lens.locator('tr[data-subsystem-surface]')).toHaveCount(40);
  await lens.getByLabel('選択面').selectOption('1');
  const actions=lens.getByRole('group',{name:'面操作',exact:true});
  const labels=['面を追加','手前に面を挿入','面を削除','レンズフリップ…'];
  await expect(actions.getByRole('button')).toHaveText(labels);
  const window=page.locator('.win-mdi-window--intent');
  const sheet=lens.locator('.lens-sheet');
  async function expectUnclipped(control: Locator) {
    await expect(control).toBeInViewport({ratio:1});
    const fullyExposed=await control.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return [r.left+2,r.right-2].every(x=>[r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(x,y))));
    });
    expect(fullyExposed).toBe(true);
  }
  for (const [width,height] of [[960,600],[770,520],[635,400],[405,360],[320,390]]) {
    await window.evaluate((el,[w,h])=>{el.style.width=w+'px';el.style.height=h+'px';},[width,height]);
    for (const label of labels) await expectUnclipped(actions.getByRole('button',{name:label,exact:true}));
    const footer = (await actions.boundingBox())!;
    const content = (await window.locator('.win-mdi-content').boundingBox())!;
    expect(Math.abs(content.y + content.height - footer.y - footer.height)).toBeLessThanOrEqual(1);
    const lastButton = (await actions.getByRole('button').last().boundingBox())!;
    const grip = (await window.locator('.win-mdi-resizeHandle').boundingBox())!;
    expect(lastButton.x + lastButton.width).toBeLessThanOrEqual(grip.x);
    const buttons=await actions.getByRole('button').evaluateAll(elements=>elements.map(el=>el.getBoundingClientRect().top));
    expect(new Set(buttons).size).toBe(1);
    if (width===960) {
      const bounds=(await sheet.boundingBox())!;
      const toolbar=(await actions.boundingBox())!;
      expect(bounds.y+bounds.height).toBeLessThanOrEqual(toolbar.y+1);
      await sheet.evaluate(el=>el.scrollTo(el.scrollWidth,el.scrollHeight));
      expect(await sheet.evaluate(el=>el.scrollLeft>0 && el.scrollTop>0)).toBe(true);
      expect((await actions.boundingBox())!.y).toBe(toolbar.y);
    }
    await actions.getByRole('button',{name:'レンズフリップ…'}).click();
    const range=lens.getByRole('form',{name:'レンズを反転'});
    for (const label of ['開始面','終了面']) await expectUnclipped(range.getByLabel(label));
    await expectUnclipped(range.getByRole('button',{name:'キャンセル'}));
    await range.getByRole('button',{name:'キャンセル'}).click();
  }
});

test('the LDE shows why flip is unavailable for a short system or a referenced path',async({page})=>{
  const config=fixture();
  const group=config.opticalSubsystems[0];
  group.rows.splice(1,2);
  config.opticalSubsystems.push({id:'route',source:'route',name:'Imported path',setting:1,first:1,last:2,visible:true});
  const surfaces=[1,2].map(id=>({id,label:'S'+id,prescription:['SREF 1 0','SUT SD'],overrides:[]}));
  config.interferometerPrescription={design:{detectorSurface:2,routes:[{setting:1,surfaces}]}};
  const lens=await openLde(page,{configurations:{activeConfigId:1,configurations:[config]}});
  const button=lens.getByRole('button',{name:'レンズフリップ…'});
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(/2面以上/);
  await lens.getByLabel('編集する光学系').selectOption('route');
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(/参照面/);
});

test('LDE and console flip the same surfaces and undo restores the saved prescription',async({page})=>{
  const c=fixture();
  const other={...structuredClone(c),id:2,name:'Other'};
  const lens=await openLde(page,{configurations:{activeConfigId:1,configurations:[c,other],systemRequirements:[],meritFunction:[],optimizationRules:{}}});
  const row=(i:number)=>lens.locator('tr[data-subsystem-surface="'+i+'"]');
  await row(6).getByRole('rowheader').click();
  await row(8).getByRole('rowheader').click({modifiers:['Shift']});
  await lens.getByRole('button',{name:'レンズフリップ…'}).click();
  const form=lens.getByRole('form',{name:'レンズを反転'});
  await expect(form.getByLabel('開始面')).toHaveValue('6');
  await expect(form.getByLabel('終了面')).toHaveValue('8');
  await form.getByRole('button',{name:'レンズを反転'}).click();
  await expect(row(6)).toContainText('rear');
  const snapshot=async()=>await page.evaluate(async()=>{
    const saved=await (window as any).coopt.run({op:'save'});
    return saved.results[0].data.configurations.configurations.map((c:any)=>c.opticalSubsystems[0].rows);
  });
  const command=(text:string)=>page.evaluate(async text=>{
    const r=await (window as any).coopt.run({op:'command',text});
    if (!r.ok) throw Error(r.error);
  },text);
  let rows=await snapshot();
  expect(prescription(rows[0])).toEqual(flipped);
  expect(prescription(rows[1])).toEqual(original);
  await command('UNDO');
  expect(prescription((await snapshot())[0])).toEqual(original);
  await command('FLIP S6 S8');
  expect((await snapshot())[0]).toEqual(rows[0]);
  await command('LDE FLIP S6..S8');
  expect(prescription((await snapshot())[0])).toEqual(original);
  await command('UNDO');
  expect(prescription((await snapshot())[0])).toEqual(flipped);
  await command('REDO');
  expect(prescription((await snapshot())[0])).toEqual(original);
  await page.reload();
  await page.waitForFunction(()=>typeof (window as any).coopt?.run==='function');
  expect(prescription((await snapshot())[0])).toEqual(original);
});

test('LDE row grip moves a whole surface, preserves end surfaces and updates the extended editor',async({page})=>{
  const c=fixture();
  c.opticalSubsystems[0].rows.forEach((face:any,i:number)=>{face.id=10+i;});
  c.opticalSubsystems[0].rows[3].lensCellControls={radius:{mode:'V'}};
  const lens=await openLde(page,{configurations:{activeConfigId:1,configurations:[c],systemRequirements:[],meritFunction:[],optimizationRules:{}}});
  const grip=(n:number)=>lens.getByRole('button',{name:'行を移動 S'+n,exact:true});
  await expect(grip(5)).toHaveCount(0);
  await expect(grip(9)).toHaveCount(0);
  await grip(8).press('ArrowDown');
  await expect(lens.getByLabel('選択面')).toHaveValue('8');
  await grip(8).dragTo(lens.locator('tr[data-subsystem-surface="6"]'),{targetPosition:{x:20,y:3}});
  await expect(lens.getByLabel('選択面')).toHaveValue('6');
  await grip(6).press('ArrowDown');
  await expect(lens.getByLabel('選択面')).toHaveValue('7');
  const exported=await page.evaluate(async()=>{
    const result=await (window as any).coopt.run({op:'save'});
    if(!result.ok) throw Error(result.error);
    return result.results[0].data.configurations.configurations[0].opticalSubsystems[0].rows;
  });
  expect(exported.map((row:any)=>row.id)).toEqual([10,11,12,13,14]);
  expect(exported[2]).toMatchObject({configurationSurfaceId:'face3',radius:-90,thickness:28,material:'AIR',coef1:0.00002,lensCellControls:{radius:{mode:'V'}}});
  await lens.getByRole('button',{name:'拡張データエディタ',exact:true}).click();
  await expect(page.locator('.extended-face-options [aria-selected=true]')).toContainText('S7rear');
  expect(await page.locator('.extended-face-options .sheet-row-grip').count()).toBe(0);
  const undo=await page.evaluate(()=>(window as any).coopt.run({steps:[{op:'command',text:'UNDO'},{op:'command',text:'UNDO'},{op:'save'}]}));
  expect(undo.ok).toBe(true);
  expect(prescription(undo.results[2].data.configurations.configurations[0].opticalSubsystems[0].rows)).toEqual(original);
});
