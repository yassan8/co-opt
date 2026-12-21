import {expect,test,type Page,type Locator} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {zoneLens,nd} from './fixtures/zone-lens.mjs';
import {exportProject} from './lens-sheet-helpers';
import {faceType} from '../src/analysis/surface-presets.mjs';
import {termKeys} from '../src/analysis/surface-variables.mjs';
import {commonXY,cookeXY} from './fixtures/cooke-xy.mjs';
import {compareResults,transportCases} from '../diagnostics/surface-v1/transport-cases.mjs';

const standardMethods=['kkt-sqp','slsqp','kkt','lm','cd','global-sqp','global-al','global-lm','global-search'];
const fixture=(name:string)=>JSON.parse(readFileSync(name,'utf8'));
const cooke=()=>fixture('Examples/Cooke Triplet Start.json');
const e1=()=>fixture('tests/fixtures/surface-e1.json');
const group=(m:any)=>(m.project??m).configurations.configurations[0].opticalSubsystems.find((g:any)=>g.id==='sequential');
const ready=(page:Page)=>page.waitForFunction(()=>{
  const w=window as any;
  return w.__cooptReactMounted&&w.getWASMSystem?.()?.isWASMReady&&w.coopt?.version===1&&w.__cooptMainReady;
});
const load=async(page:Page,model:unknown)=>{
  expect(await page.evaluate(doc=>(window as any).__loadAllDataObjectIntoApp(doc,{filename:'test.json'}),model)).toBeTruthy();
};
async function run(page:Page,req:unknown) {
  const reply=await page.evaluate(arg=>(window as any).coopt.run(arg),req);
  expect(reply.ok,reply.error).toBeTruthy();
  return reply.results[0].data;
}
const trace=(page:Page)=>run(page,{op:'surface',conditions:{op:'traceWithJacobian',returnRays:true}});

test.use({viewport:{width:1330,height:865}});
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    if(window.top===window && /^https?:$/.test(location.protocol)) localStorage.setItem('coopt.ui.language','ja');
  });
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await ready(page);
});

async function begin(page:Page,model:unknown=cooke()) {
  await load(page,model);
  const consoleBox=page.locator('[data-mdi-window-id="system-text-window"] button').first();
  if (await consoleBox.isVisible())await consoleBox.click();
  await expect(page.locator('[data-coopt-action=surface-editor],dialog.sv-editor')).toHaveCount(0);
}
const typeCell=(page:Page,index=1)=>page.locator('.di-lens-body table:visible tbody tr[data-subsystem-surface]').nth(index).locator('td').nth(1);

const confirmMdi = (page:Page)=>page.locator('dialog.win-mdi-prompt[open] button[type=submit]').click();

test('surface changes and file prompts use the movable MDI dialog, preserving the design on cancel',async({page},info)=>{
  const native:string[]=[];
  page.on('dialog',d=>{native.push(d.message());void d.dismiss();});
  await begin(page);
  await selectType(page,'XY');
  const prompt=page.locator('dialog.win-mdi-prompt[open]');
  const cell=typeCell(page);
  const choose=async()=>{
    await cell.dblclick();
    await cell.locator('select').selectOption('NURBS XYZ');
    await expect(prompt).toHaveAccessibleName('面形状の変更');
    await expect(prompt).toContainText('XY → NURBS XYZ');
  };
  await choose();
  await expect(prompt.getByRole('button',{name:'キャンセル'})).toBeFocused();
  const header=prompt.locator('.win-mdi-titlebar');
  const r=(await header.boundingBox())!;
  await page.mouse.move(r.x+32,r.y+9);
  await page.mouse.down();await page.mouse.move(r.x+152,r.y+55,{steps:6});await page.mouse.up();
  await expect.poll(async()=>(await header.boundingBox())!.x).toBeCloseTo(r.x+120,0);
  await page.screenshot({path:info.outputPath('surface-question.png')});
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(cell).toHaveText('XY');
  await choose();
  await header.getByRole('button',{name:'閉じる'}).click();
  await expect(cell).toHaveText('XY');
  const bar=page.getByRole('menubar');
  const file=()=>bar.getByRole('button',{name:'ファイル',exact:true}).click();
  const menu=page.getByRole('menu');
  const sample=async()=>{
    await file();
    await menu.getByRole('button',{name:/^サンプル/}).click();
    await menu.getByRole('button',{name:'Cooke Triplet Start.json',exact:true}).click();
    await expect(prompt).toContainText('Cooke Triplet Start.json');
  };
  await sample();
  await prompt.getByRole('button',{name:'キャンセル'}).click();
  await expect(cell).toHaveText('XY');
  await file();
  const picker=page.waitForEvent('filechooser');
  await menu.getByRole('button',{name:'開く…',exact:true}).click();
  await (await picker).setFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{')});
  await expect(prompt).toContainText('設計を読み込めませんでした');
  await confirmMdi(page);
  await expect(cell).toHaveText('XY');
  await sample();
  await confirmMdi(page);
  await expect(cell).toHaveText('球面');
  expect(native).toEqual([]);
});

async function selectType(page:Page,choice:string,index=1) {
  const cell=typeCell(page,index);
  await cell.dblclick();
  const select=cell.locator('select');
  const choices=await select.locator('option').allTextContents();
  expect(choices).toEqual(expect.arrayContaining(['XY','Biconic','Chebyshev','Zernike RMS','Forbes Qcon','Forbes Qbfs','Forbes Q2D','NURBS H','NURBS XYZ']));
  expect(choices.join(' ')).not.toMatch(/自由曲面\s*v1|Freeform v1/i);
  await select.selectOption(choice);
  if(choice==='NURBS XYZ'||choice==='Plane')await confirmMdi(page);
  await expect(cell).toHaveText(choice);
}
function controls(page:Page,box:Locator) {
  const button=(name:string)=>box.getByRole('button',{name,exact:true});
  const label=(name:string)=>box.getByLabel(name,{exact:true});
  const download=async(name:string)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button(name).click()]);
    return readFileSync(await file.path(),'utf8');
  };
  const evaluate=async(name:string)=>{
    await button(name).click();
    await expect(button('JSON').or(box.locator('.sv-error'))).toBeVisible();
    await expect(box.locator('.sv-error')).toHaveCount(0);
    return JSON.parse(await download('JSON'));
  };
  const commit=async()=>{
    await button('適用').click();
    await expect(box.getByText('未適用',{exact:true})).toHaveCount(0);
    await expect(box.locator('.sv-error')).toHaveCount(0);
  };
  return {box,button,label,download,evaluate,commit};
}
async function extended(page:Page) {
  await typeCell(page).click();
  await page.getByRole('button',{name:'拡張データエディタ',exact:true}).first().click();
  const mdi=page.locator('.win-mdi-window--extended');
  const panel=mdi.locator('[data-surface-view=shape]');
  await expect(panel).toBeVisible();
  return {...controls(page,panel),mdi,close:()=>mdi.locator('.win-mdi-titlebar').getByRole('button',{name:'閉じる'}).click()};
}
async function openPlot(page:Page,view:'spot'|'opd') {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible()) await nav.click();
  const group=page.locator('.win-tree-subgroup-label').filter({hasText:view==='opd'?'収差':'結像性能'}).first();
  if(!await group.evaluate(el=>el.classList.contains('is-open')))await group.click();
  const item=page.locator('.win-tree-leaf').filter({hasText:view==='opd'?/^OPD(?:試験版)?$/:/^スポットダイアグラム/});
  await item.first().click();
}
async function session(page:Page,view:'pupil'|'spot'|'opd'|'optimization') {
  const pupil=view==='pupil',opt=view==='optimization';
  if (pupil||opt)await page.getByRole('menubar').getByRole('button',{name:pupil?'設定':'最適化',exact:true}).click();
  else await openPlot(page,view);
  const key=pupil?'settings':opt?'optimize':view==='opd'?'analysis-opd':'analysis-spot-diagram';
  const mdi=page.locator('[data-mdi-window-id="'+key+'"]');
  const frame=mdi.locator('iframe').contentFrame();
  if (pupil) await frame.getByRole('tab',{name:'瞳のガウス求積',exact:true}).click();
  if (opt) await frame.locator('[data-coopt-optimize-method]').selectOption('shape-sqp');
  if (view==='opd'||view==='spot') {
    const mode=frame.getByLabel('瞳の計算法');
    await expect(mode).toHaveValue('standard');
    await mode.selectOption('gauss');
  }
  const panel=frame.locator(opt?'[data-optimizer-view]:has(.sv-study)':'[data-surface-view='+view+']');
  await expect(panel).toBeVisible();
  return {...controls(page,panel),close:()=>mdi.locator('.win-mdi-titlebar').getByRole('button',{name:'閉じる'}).click()};
}

test('surface requests use the Web backend with the same input hashes and numerical results as Node WASM',async({page})=>{
  const refs=JSON.parse(execFileSync(process.execPath,['--import','tsx','diagnostics/surface-v1/replay.mjs'],
    {maxBuffer:8*1024**2,encoding:'utf8',windowsHide:true}));
  const cases=transportCases(e1(),fixture('tests/fixtures/surface-v1.json').groups.nurbs);
  expect(refs.length).toBe(cases.length);
  for(const [i,{request,name}] of cases.entries()) {
    const actual=await run(page,request);
    expect(actual.conditions.backend,name).toBe('rust-wasm');
    expect(compareResults(actual,refs[i]).compared,name).toBeGreaterThan(0);
    if(name==='E1'||name==='SQP') {
      const op=name==='E1'?{op:'analyze',name:'spot-diagram'}:{op:'optimize'};
      const alias=await run(page,{...op,model:request.model,surfaceV1:request.conditions});
      expect(alias).toEqual(actual);
    }
  }
});

test('XY opens the conventional multi-field spot chart, with quadrature as a reversible choice',async({page})=>{
  await begin(page,commonXY());
  const output=await run(page,{op:'analyze',name:'spot-diagram',timeoutMs:60000});
  const value=output.responses.find((r:any)=>r.result?.series)?.result;
  expect(value.series).toHaveLength(24);
  expect(value.series.every((s:any)=>s.points.length>0&&Number.isFinite(s.rmsUm))).toBe(true);
  await openPlot(page,'spot');
  const frame=page.locator('[data-mdi-window-id="analysis-spot-diagram"] iframe').contentFrame();
  const mode=frame.getByLabel('瞳の計算法');
  await expect(mode).toHaveValue('standard');
  const list=frame.locator('select:has(option:has-text("XY"))');
  await expect(list).toHaveCount(1);
  await expect(list).not.toContainText('Freeform v1');
  await list.selectOption('1');
  await frame.locator('summary').filter({hasText:'オプション'}).first().click();
  const pattern=frame.locator('select:has(option[value=annular])');
  await pattern.selectOption('grid');
  await frame.locator('summary').filter({hasText:'オプション'}).first().click();
  await frame.locator('[data-coopt-action=calculate]').click();
  await expect(frame.locator('.analysis-window-chart canvas, .analysis-window-chart svg').first()).toBeVisible({timeout:30000});
  await expect(frame.locator('.analysis-window-error')).toHaveCount(0);
  await expect(list).toHaveValue('1');
  await mode.selectOption('gauss');
  await expect(frame.locator('[data-surface-view=spot]')).toBeVisible();
  await mode.selectOption('standard');
  await expect(list).toBeVisible();
  await expect(frame.locator('[data-surface-view=spot]')).toHaveCount(0);
});

test('image-height XY without first-order power can simulate PSF without a fictitious distortion grid',async({page})=>{
  test.setTimeout(150000);
  await begin(page,cookeXY());
  await run(page,{op:'command',text:'OPTION PUPIL 32'});
  const report=await page.evaluate(async()=>{
    const analyze=(options:unknown[]) => (window as any).coopt.run({
      op:'analyze',name:'image-simulation',timeoutMs:120000,options,
    });
    const geometric=await analyze([]);
    const psf=await analyze([{target:{css:'select:has(option[value="psf"])'},value:'psf'}]);
    const data=psf.results?.[0]?.data;
    const result=data?.responses?.[0]?.result;
    return {distortion:geometric.error,ok:psf.ok,error:psf.error,text:data?.text,
      size:[result?.width,result?.height],encodedLength:result?.rgba?.base64?.length};
  });
  expect(report.distortion).toMatch(/近軸焦点距離.*PSFのみ/);
  expect(report.ok,report.error).toBe(true);
  expect(report.text).toMatch(/歪曲マップ\s+未適用/);
  expect(report.text).toContain('30.594 × 30.594 mm');
  expect(report.text).toMatch(/PSFの視野点\s+75\b/);
  expect(report.size).toEqual([1536,1536]);
  expect(report.encodedLength).toBe(1536*1536*4/3*4);
});

test('a mixed XY and spherical project keeps pupil, OPD and V through save and re-open',async({page})=>{
  await begin(page);
  await selectType(page,'XY');
  const shape=await extended(page);
  const id='triplet-s1.d1.xy.2.1';
  await shape.label(id).fill('0.003141592653589793');
  await shape.label('可変 '+id).check();
  await shape.commit();
  await shape.close();
  const pupil=await session(page,'pupil');
  await pupil.label('面積平均').selectOption('stop');
  await pupil.box.getByRole('combobox',{name:/波面基準/}).selectOption('detector');
  await pupil.commit();
  await pupil.close();
  const spot=await session(page,'spot');
  const before=await spot.evaluate('表示');
  expect(before.result.passed).toBe(48);
  expect(before.result.spotRmsUm).toBeCloseTo(3206.19294354,6);
  expect(before.result.waveRms).toBeCloseTo(0.04416875359,8);
  expect(before.result.gradient.variables).toEqual(['triplet-s1.base.c',id]);
  const csv=await spot.download('CSV');
  expect(csv).toContain(id);
  expect(csv).toContain('spotRmsUm,um,'+before.result.spotRmsUm);
  await spot.close();
  const opd=await session(page,'opd');
  expect((await opd.evaluate('表示')).result.waveRms).toBe(before.result.waveRms);
  await opd.close();
  const saved=await run(page,{op:'save'});
  expect(saved.kind).toBe('co-opt.surface-project');
  expect(saved.readerRequirements.surface).toBe(1);
  compareResults(await trace(page),before);
  await page.reload({waitUntil:'domcontentloaded'});
  await ready(page);
  await load(page,saved);
  compareResults(await trace(page),before);
  const reply=await page.evaluate(()=>(window as any).coopt.run({
    op:'surface',conditions:{op:'traceWithJacobian',samplingTarget:'fft'},
  }));
  expect(reply.ok).toBeFalsy();
});

test('new XYZ control meshes show variable axes, support mixed selections and preserve saved V flags',async({page})=>{
  await begin(page);
  await selectType(page,'NURBS XYZ');
  const file=await run(page,{op:'save'});
  const settings=group(file).surfaceV1;
  expect(settings.optimization.variables).toHaveLength(72);
  const result=(await trace(page)).result;
  expect(result.gradient.variables).toEqual(settings.gradient.variables);
  const derivatives=result.rows.find((r:any)=>r.id==='spotRmsUm').derivatives;
  expect(derivatives).toHaveLength(72);
  // A flat patch remains flat when only X and Y vary.
  expect(Math.max(...derivatives.map(Math.abs))).toBeLessThan(1e-8);
  expect(settings.gradient.variables).toEqual(settings.optimization.variables.map((v:any)=>v.id));
  const view=await extended(page);
  await expect(view.box.locator('.sv-net-v')).toHaveCount(36);
  await expect(view.mdi.locator('.extended-face-options [aria-selected=true]')).toContainText('V XY');
  await expect(view.box.getByText(/全点の Z が 0/)).toBeVisible();
  await expect(view.button('P 0 0')).toContainText('V XY');
  await expect(view.label('可変 triplet-s1.patch.0.0.logW')).toBeDisabled();
  await view.button('P 2 3').click();
  await view.label('可変 triplet-s1.patch.2.3.x').uncheck();
  await view.label('可変 triplet-s1.patch.2.3.z').check();
  await expect(view.button('P 2 3')).toContainText('V YZ');
  await expect(view.label('全点の V X')).toHaveJSProperty('indeterminate',true);
  await view.commit();
  await view.close();
  await load(page,await run(page,{op:'save'}));
  const again=await extended(page);
  await expect(again.button('P 2 3')).toContainText('V YZ');
  await expect(again.mdi.locator('.extended-face-options [aria-selected=true]')).toContainText('V XYZ');
  await expect(again.box.getByText(/全点の Z が 0/)).toHaveCount(0);
  await expect(again.button('P 5 5')).toContainText('V XY');
  await again.box.getByText('制御メッシュの再作成',{exact:true}).click();
  await again.label('nU').fill('4');
  await again.button('平面のメッシュに置換').click();
  await confirmMdi(page);
  await expect(again.box.locator('.sv-net-v')).toHaveCount(24);
  await again.commit();
  expect(group(await run(page,{op:'save'})).surfaceV1.optimization.variables).toHaveLength(48);
  await again.mdi.getByRole('button',{name:'面比較',exact:true}).click();
  const table=again.mdi.locator('[data-layout=comparison]');
  for(const [axis,value] of [['X','24/24'],['Y','24/24'],['Z','0/24'],['w','0/23']]){
    await expect(table.getByRole('gridcell',{name:'S1 V '+axis,exact:true})).toHaveText(value);
  }
});

test('height and XYZ nets expose independent log weight gradients and shape measurements',async({page})=>{
  await begin(page);
  await selectType(page,'NURBS H');
  const point=async(id:string,z:string,w:string,handle:string)=>{
    const shape=await extended(page);
    if (id.includes('.nurbsHeight.')) {
      // This test isolates H and logW from the inherited base curvature.
      await expect(shape.label('可変 triplet-s1.base.c')).toBeChecked();
      await shape.label('可変 triplet-s1.base.c').uncheck();
    }
    if(id.includes('.patch.')){
      await shape.label('全点の V X').uncheck();
      await shape.label('全点の V Y').uncheck();
    }
    await shape.button(handle).click();
    await shape.label(id).fill(z);
    await shape.label('可変 '+id).check();
    const weight=id.slice(0,-1)+'logW';
    await shape.label(weight).fill(w);
    await shape.label('可変 '+weight).check();
    await shape.commit();
    if(id.includes('nurbsHeight')){
      await shape.box.locator('summary').filter({hasText:'形状評価'}).click();
      await page.evaluate(()=>(window as any).__cooptSetDarkMode(true));
      await expect(shape.box.locator('details math')).toHaveCSS('color','rgb(255, 255, 255)');
      await expect(shape.box.locator('.sv-eq math')).toHaveCSS('color','rgb(255, 255, 255)');
      await page.evaluate(()=>(window as any).__cooptSetDarkMode(false));
      const m=await shape.evaluate('形状を評価');
      expect(m.result.rows.find((r:any)=>r.id==='areaMm2').value).toBeCloseTo(Math.PI*81,8);
    }
    await shape.close();
    const pupil=await session(page,'pupil');
    await pupil.label('面積平均').selectOption('stop');
    await pupil.commit();
    await pupil.close();
    const {result}=await trace(page);
    expect(result.gradient.variables).toEqual([id,weight]);
    return result.rows.find((r:any)=>r.id==='spotRmsUm').derivatives;
  };
  const a=await point('triplet-s1.d1.nurbsHeight.3.2.h','.002','1.13','P 3 2');
  expect(a[0]).toBeCloseTo(926.59386345,5);
  expect(a[1]).toBeCloseTo(1.28890271,6);
  await selectType(page,'NURBS XYZ');
  const b=await point('triplet-s1.patch.2.3.z','.003','1.2','P 2 3');
  expect(b[0]).toBeCloseTo(918.19199317,5);
  expect(b[1]).toBeCloseTo(1.09174924,6);
  expect((await trace(page)).result.spotRmsUm).toBeCloseTo(3208.94730196,5);
});

test('Qcon annular RMS survives opening other designs in the same tab',async({page})=>{
  test.setTimeout(180000);
  await begin(page);
  await selectType(page,'Qcon');
  const initial=await run(page,{op:'save'});
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.length===4);

  async function measure(model:unknown) {
    await load(page,model);
    const cells=await page.evaluate(async()=>{
      const editor=(window as any).systemRequirementsEditor;
      await editor.evaluateAndUpdateNow({reason:'update-button'});
      const spot=editor.getData().find(r=>r.operand==='SPOT_SIZE_ANNULAR');
      return editor.getConditionResult(spot.id).cells.map(c=>c.status==='FAIL'?null:c.current);
    });
    expect(cells).toHaveLength(24);
    expect(cells.every(Number.isFinite)).toBe(true);
    return cells;
  }

  const expected=await measure(initial);
  // Exercise different prescriptions and then reopen the exact same model.
  // In particular the 486 nm spot at field 3 was sensitive to prior angles.
  for(const radius of [24,25]) {
    const other=structuredClone(initial);
    const first=group(other).rows[1];
    first.radius=radius;
    if(first.configurationLensValues?.[':radius'])first.configurationLensValues[':radius'].override=radius;
    const changed=await measure(other);
    expect(changed.some((v,i)=>Math.abs(v-expected[i])>1)).toBe(true);
    const actual=await measure(initial);
    for(const [i,v] of actual.entries())expect(Math.abs(v-expected[i]),'cell '+i).toBeLessThanOrEqual(1e-6);
  }
});

test('changing files during a spot evaluation keeps the next field angles independent',async({page})=>{
  test.setTimeout(120000);
  await begin(page);
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.length===4);
  const model=await run(page,{op:'save'});
  const values=await page.evaluate(async doc=>{
    const w=window as any, editor=w.systemRequirementsEditor, merit=w.meritFunctionEditor;
    const serial=merit.calculateOperandValueAsync, pooled=merit.poolSurfaceSpot;
    async function measure(){
      await editor.evaluateAndUpdateNow({reason:'update-button'});
      const spot=editor.getData().find(r=>r.operand==='SPOT_SIZE_ANNULAR');
      return editor.getConditionResult(spot.id).cells.map(c=>c.current);
    }
    const before=await measure();
    let opening:Promise<boolean>|undefined;
    let count=0, peak=0;
    // Interrupt after six results, whether cells are evaluated one by
    // one or dispatched to workers and delivered out of field order.
    const observe=original=>async function(op,...args){
      const value=await original.call(this,op,...args);
      if(original===pooled)peak=Math.max(peak,args[1].workers.length);
      if(op.operand==='SPOT_SIZE_ANNULAR'&&++count===6){
        opening=w.__loadAllDataObjectIntoApp(doc,{filename:'same-design.json'});
      }
      return value;
    };
    merit.calculateOperandValueAsync=observe(serial);
    merit.poolSurfaceSpot=observe(pooled);
    try {
      await editor.evaluateAndUpdateNow({reason:'update-button'});
      if(!opening||!await opening)throw Error('Design did not reopen during evaluation');
    } finally {
      merit.calculateOperandValueAsync=serial;
      merit.poolSurfaceSpot=pooled;
    }
    return {before,after:await measure(),peak,cores:navigator.hardwareConcurrency};
  },model);
  expect(values.peak).toBeLessThanOrEqual(2);
  if(values.cores>=2)expect(values.peak).toBeGreaterThan(0);
  expect(values.before).toHaveLength(24);
  expect(values.after).toHaveLength(24);
  expect([...values.before,...values.after].every(Number.isFinite)).toBe(true);
  for(const [i,v] of values.after.entries())expect(Math.abs(v-values.before[i]),'cell '+i).toBeLessThanOrEqual(1e-6);
});

// CI always exercises the failing AL-GN start. The optional matrix uses
// the same UI, 24 conditions and save/reopen check on every prescription.
// Non-zero departures exercise the basis derivatives. A preset alone may
// describe exactly the same plane as another preset at the start.
async function setDeparture(page:Page, choice:string) {
  const doc=await run(page,{op:'save'});
  const g=group(doc),row=g.rows[1],shape=row.shape,id=row.configurationSurfaceId;
  const vars=g.surfaceV1.optimization.variables;
  if(choice==='NURBS XYZ') {
    shape.points[2][2][2]=0.02;
    vars.splice(0,vars.length,...['x','y'].map(axis=>({id:id+'.patch.2.2.'+axis,lower:-4,upper:-2})),
      {id:id+'.patch.2.2.z',lower:-0.15,upper:0.15});
  } else if(choice==='NURBS H') {
    shape.deformations[0].points[2][2][0]=0.02;
    vars.push({id:id+'.d1.nurbsHeight.2.2.h',lower:-0.15,upper:0.15});
  } else if(shape.deformations.length) {
    const d=shape.deformations[0],t=d.terms[0],factor=d.kind==='radial'?1/9**4:1;
    t.a=0.003*factor;
    const key=[id,d.id,d.kind,...termKeys(d.kind).map((k:string)=>t[k])].join('.');
    vars.push({id:key,lower:-0.03*factor,upper:0.03*factor});
  } else if(choice==='Biconic') Object.assign(shape.base,{cx:0.037,cy:0.042});
  else if(choice==='Toroidal Y') Object.assign(shape.base,{a:0.037,b:0.042});
  else if(choice==='Conic') Object.assign(shape.base,{c:0.04,k:-0.3});
  else throw Error('Missing non-zero test for '+choice);
  g.surfaceV1.gradient={mode:'adRequired',variables:vars.map((v:any)=>v.id)};
  await load(page,doc);
  const saved=group(await run(page,{op:'save'}));
  expect(saved.rows[1].shape).toEqual(shape);
  expect(saved.surfaceV1.optimization.variables).toEqual(vars);
}

const mode=process.env.COOPT_S1_MATRIX;
const nonzero=mode==='nonzero',escapeRounds=mode==='escape';
const longS1Run=mode==='40';
const s1Matrix=mode==='1'||nonzero||escapeRounds||longS1Run;
const deformable=['Conic','Biconic','Toroidal Y','NURBS XYZ','Radial','XY','Chebyshev','Zernike RMS',
  'Forbes Qcon','Forbes Qbfs','Forbes Q2D','NURBS H'];
const s1Types=nonzero?deformable:s1Matrix?
  ['Spherical','Toric','Aspheric even','Aspheric odd','Qcon','Plane',...deformable]:['Chebyshev'];
const s1Methods=nonzero?['kkt','kkt-sqp','global-al']:
  escapeRounds?['global-sqp','global-al','global-lm']:
  s1Matrix?['kkt','kkt-sqp','global-al','lm','global-lm','cd']:['kkt'];
function checkBaseShape(choice:string,start:any,end:any) {
  const before=start.shape?.base,base=end.shape?.base;
  for(const k of ['k','kx','ky'])expect(base?.[k]).toBe(before?.[k]);
  expect(end.conic??0).toBe(start.conic??0);
  if(choice==='Plane'||choice==='NURBS XYZ')return;
  const curvatures=choice==='Toric'?[1/end.radiusX,1/end.radiusY]:
    choice==='Biconic'?[base.cx,base.cy]:choice==='Toroidal Y'?[base.a,base.b]:
    base?[base.c]:[1/end.radius];
  for(const c of curvatures){
    expect(c).toBeGreaterThanOrEqual(1/32);
    expect(c).toBeLessThanOrEqual(1/20);
  }
}
for(const choice of s1Types) for(const method of s1Methods) {
  test('Cooke S1 · '+choice+' · '+method+(nonzero?' · nonzero':escapeRounds?' · two rounds':longS1Run?' · 40 steps':'')+' · all annular fields after reopening',async({page},info)=>{
    test.setTimeout(s1Matrix?5400000:180000);
    await begin(page);
    if(choice!=='Spherical') {
      const cell=typeCell(page,1);
      await cell.dblclick();
      await cell.locator('select').selectOption(choice);
      if(choice==='Plane'||choice==='NURBS XYZ')await confirmMdi(page);
      await expect(cell.locator('select')).toHaveCount(0);
    }
    if(nonzero)await setDeparture(page,choice);
    const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
    if(await nav.isVisible())await nav.click();
    await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
    await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.length===4);
    const measure=async()=>{
      const model=await run(page,{op:'save'});
      const first=group(model).rows[1];
      expect(faceType(first)).toBe(choice);
      const result=await page.evaluate(async()=>{
        const editor=(window as any).systemRequirementsEditor;
        await editor.evaluateAndUpdateNow({reason:'update-button'});
        const rows=editor.getData(),spot=rows.find(r=>r.operand==='SPOT_SIZE_ANNULAR');
        const cells=editor.getConditionResult(spot.id).cells;
        return {rows,cells:cells.map(c=>({value:c.current,status:c.status})),rms:spot.current};
      });
      expect(result.cells).toHaveLength(24);
      expect(result.cells.every(c=>c.status!=='FAIL'&&Number.isFinite(c.value)&&c.value>=0)).toBe(true);
      const rms=Math.sqrt(result.cells.reduce((sum,c)=>sum+c.value**2,0)/24);
      expect(result.rms).toBeCloseTo(rms,6);
      return {...result,first};
    };
    const before=await measure();
    // With zero coefficients every preset represents the same plane.
    if(!nonzero)expect(Math.abs(before.rms-2785.1223654332985)).toBeLessThanOrEqual(1e-6);
    await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
    const frame=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
    await frame.locator('[data-coopt-optimize-method]').selectOption(method);
    const iterations=frame.locator('[data-coopt-optimize-iterations]');
    await iterations.fill(longS1Run?'40':'10');
    await frame.locator('[data-coopt-optimize-grid]').selectOption('32');
    await expect(frame.locator('[data-coopt-optimize-method]')).toHaveValue(method);
    await expect(iterations).toHaveValue(longS1Run?'40':'10');
    if(escapeRounds) {
      const loops=frame.getByRole('spinbutton',{name:'探索回数',exact:true});
      await loops.fill('2');
      await expect(loops).toHaveValue('2');
    }
    const verifyWorkerRms=longS1Run&&choice==='Spherical'&&method==='kkt-sqp';
    if(verifyWorkerRms)await frame.locator('body').evaluate(()=>{(window as any).__COOPT_SPOT_PROFILE=true});
    const monitor=frame.locator('.optimize-progress-header');
    if(escapeRounds||method==='cd') {
      await monitor.evaluate(el=>{
        const seen={steps:[] as number[],lastScore:NaN,minScore:Infinity};
        const observer=new MutationObserver(()=>{
          if(!el.querySelector('[data-optimize-state=running]'))return;
          const n=Number.parseInt(el.querySelector('.optimize-iterations b')?.textContent??'',10);
          if(Number.isFinite(n)&&seen.steps.at(-1)!==n)seen.steps.push(n);
          const title=el.querySelector('.optimize-progress-metrics dd')?.getAttribute('title');
          if(title&&Number.isFinite(Number(title))) {
            seen.lastScore=Number(title);
            seen.minScore=Math.min(seen.minScore,seen.lastScore);
          }
        });
        observer.observe(el,{subtree:true,childList:true,attributes:true,characterData:true});
        (el as any).readTrace=()=>{observer.disconnect();return seen};
      });
    }
    await frame.locator('button[data-coopt-action=calculate]').click();
    const status=frame.locator('.optimize-progress-status');
    await expect(status).toHaveAttribute('data-optimize-state',/^(done|error|stopped)$/,{timeout:s1Matrix?5300000:145000});
    const notice=await frame.locator('body').innerText();
    expect(await status.getAttribute('data-optimize-state'),notice).toBe('done');
    if(escapeRounds||method==='cd') {
      const seen:{steps:number[],lastScore:number,minScore:number}=await monitor.evaluate(el=>(el as any).readTrace());
      expect(seen.steps.length).toBeGreaterThan(1);
      expect(seen.steps).toEqual([...seen.steps].sort((a,b)=>a-b));
      if(method==='cd') {
        const finalScore=Number(await frame.locator('.optimize-progress-metrics dd').first().getAttribute('title'));
        expect(seen.lastScore).toBeCloseTo(finalScore,5);
        expect(seen.minScore).toBeCloseTo(finalScore,5);
      }
    }
    if(escapeRounds) {
      const count=await frame.locator('.optimize-iterations').innerText();
      const [completed,limit]=(count.match(/\d+/g)??[]).map(Number);
      expect(limit).toBe(20);
      expect(completed).toBeGreaterThan(choice==='Chebyshev'?10:0);
      expect(completed).toBeLessThanOrEqual(limit);
    }
    const strict=verifyWorkerRms?await frame.locator('body').evaluate(()=>{
      const profile=(window as any).OptimizationMVP.getLastProfile();
      return profile.strictConditions.filter((r:any)=>r.operand==='SPOT_SIZE_ANNULAR');
    }):null;
    const displayedScore=Number(await frame.locator('.optimize-progress-metrics dd').first().getAttribute('title'));
    const finalCells=await page.evaluate(()=>{
      const ed=(window as any).systemRequirementsEditor;
      const spot=ed.getData().find((r:any)=>r.operand==='SPOT_SIZE_ANNULAR');
      return ed.getConditionResult(spot.id).cells.map((c:any)=>c.current);
    });
    const saved=await run(page,{op:'save'});
    await load(page,saved);
    const after=await measure();
    await info.attach('observations',{contentType:'application/json',body:JSON.stringify({choice,method,before,after,notice})});
    expect(after.rms).toBeLessThan(before.rms);
    if(verifyWorkerRms){
      expect(strict).toHaveLength(24);
      for(let k=0;k<24;k++){
        expect(Number(strict[k].field)).toBe(1+Math.floor(k/3));
        expect(Number(strict[k].wavelength)).toBe(1+k%3);
        expect(Math.abs(strict[k].residual-after.cells[k].value)).toBeLessThanOrEqual(1e-6);
      }
    }
    checkBaseShape(choice,before.first,after.first);
    expect(finalCells).toHaveLength(24);
    for(let k=0;k<24;k++){
      expect(Number.isFinite(finalCells[k])).toBe(true);
      expect(Math.abs(finalCells[k]-after.cells[k].value)).toBeLessThanOrEqual(1e-6);
    }
    const limits=after.rows.filter(r=>r.sqpRole==='constraint');
    expect(limits.map(r=>r.operand)).toEqual(['EFL','EFL','FNO_IMG']);
    if(['kkt','kkt-sqp','global-sqp','global-al'].includes(method)) {
      expect(Math.abs(displayedScore-after.rms)).toBeLessThanOrEqual(1e-6);
      expect(limits.every(r=>r.status==='OK')).toBe(true);
    } else {
      // This prescription has unit weights, one interval on EFL and an F-number target.
      const [lo,hi,fno]=limits;
      const penalty=Math.max(0,lo.target-lo.current)+Math.max(0,hi.current-hi.target)
        +Math.abs(fno.current-fno.target);
      expect(Math.abs(displayedScore-(after.rms+penalty))).toBeLessThanOrEqual(1e-6);
    }
    if(!nonzero&&choice==='Chebyshev'&&method==='kkt') {
      expect(after.first.shape.base.k).toBe(0);
      expect(after.rms).toBeLessThan(100);
    }
  });
}

test('changing a variable radius to Toric keeps independent X/Y bounds and the configuration override',async({page})=>{
  await begin(page);
  const cell=typeCell(page,1);
  await cell.dblclick();
  await cell.locator('select').selectOption('Toric');
  const model=await run(page,{op:'save'});
  await load(page,model);
  const row=group(await run(page,{op:'save'})).rows[1];
  expect(row.surfType).toBe('Toric');
  for(const axis of ['radiusX','radiusY']){
    expect(row[axis]).toBe(0);
    expect(row.lensCellControls[axis]).toEqual({mode:'V'});
    expect(row.lensConstraints[axis]).toEqual({min:20,max:32});
    expect(row.configurationLensValues[':'+axis]).toEqual({common:23,override:0});
  }
  expect(row.lensCellControls.radius).toBeUndefined();
  await cell.dblclick();
  await cell.locator('select').selectOption('Spherical');
  const restored=group(await run(page,{op:'save'})).rows[1];
  expect(restored.lensCellControls).toEqual({radius:{mode:'V'},thickness:{mode:'V'}});
  expect(restored.lensConstraints).toEqual({radius:{min:20,max:32},thickness:{min:3.8,max:6}});
});

test('XY retains the standard optimizer and all 24 annular spot measurements',async({page})=>{
  await begin(page,cookeXY());
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await expect(page.locator('#table-system-requirements')).toBeVisible();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.length===4);
  const recalculate=()=>page.evaluate(async()=>{
    const editor=(window as any).systemRequirementsEditor;
    await editor.evaluateAndUpdateNow({reason:'update-button'});
    return {rows:editor.getData(),result:editor.getConditionResult(3)};
  });
  const {rows,result}=await recalculate();
  expect(rows[2]).toMatchObject({operand:'SPOT_SIZE_ANNULAR',param4:'1024'});
  expect(rows[2].status).not.toBe('FAIL');
  expect(result.cells).toHaveLength(24);
  expect(result.cells.every(r=>Number.isFinite(r.current)&&r.current>0)).toBeTruthy();
  expect(result.rmsValue).toBeCloseTo(2786.276588391508,6);
  expect(result.cells.at(-1).current).toBeCloseTo(2642.25162060360,6);
  const checkMatrix=async(cells:{current:number}[])=>{
    await page.getByRole('gridcell',{name:'3 制約',exact:true}).click();
    const toggle=page.getByRole('button',{name:/内訳/});
    await toggle.click();
    const grid=page.locator('table[aria-label="内訳"]');
    await expect(grid).toBeVisible();
    await expect(grid.locator('td')).toHaveCount(24);
    await expect(grid.locator('td.is-failed')).toHaveCount(0);
    const shown=await grid.locator('td').allTextContents();
    shown.forEach((v,i)=>expect(Number(v)).toBeCloseTo(cells[i].current,5));
    await expect(grid.locator('td').last()).toBeInViewport();
    await toggle.click();
    await expect(grid).toBeHidden();
  };
  await checkMatrix(result.cells);
  const study=page.locator('.sv-targets');
  await study.locator('summary').click();
  await expect(study.getByLabel('瞳の通過率の下限 (%)')).toBeVisible();
  await expect(study.getByText(/0 で無効/)).toBeVisible();
  await study.locator('summary').click();
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  const select=frame.locator('[data-coopt-optimize-method]');
  await expect(select).toHaveValue('kkt-sqp');
  expect(await select.locator('option').evaluateAll(opts=>opts.map(o=>(o as HTMLOptionElement).value)))
    .toEqual([...standardMethods,'shape-sqp']);
  await select.selectOption({label:'SLSQP'});
  await expect(select).toHaveValue('slsqp');
  await expect(frame.locator('[data-coopt-optimize-constraints]')).toBeChecked();
  await expect(frame.getByRole('progressbar')).toBeVisible();
  await expect(frame.getByText(/光線追跡|変数ID|最低透過率|瞳の通過率の下限/)).toHaveCount(0);
  await select.selectOption('global-al');
  await expect(frame.getByLabel('必須制約をALで守る')).toBeChecked();
  await select.selectOption('lm');
  await expect(frame.locator('[data-coopt-optimize-constraints]')).toHaveCount(0);
  await expect(select).toHaveValue('lm');
  await select.selectOption('kkt-sqp');
  await frame.locator('[data-coopt-optimize-iterations]').fill('2');
  await frame.locator('[data-coopt-optimize-grid]').selectOption('8');
  await frame.locator('button[data-coopt-action=calculate]').click();
  await expect(frame.locator('[data-optimize-state=done]')).toBeVisible({timeout:90000});
  await expect(frame.getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');
  const counters=await frame.locator('body').evaluate(el=>(el.ownerDocument.defaultView as any).OptimizationMVP.getLastProfile().counts);
  expect(counters.kktAdSurfaceRows).toBeGreaterThanOrEqual(24);
  const saved=await run(page,{op:'save'});
  const group0=group(saved);
  expect(group0.rows[1].shape.deformations[0].terms[0].a).not.toBe(group(cookeXY()).rows[1].shape.deformations[0].terms[0].a);
  expect(group0.rows[1].shape.base.c).toBe(0);
  await load(page,saved);
  const after=await recalculate();
  expect(after.result.cells.filter(c=>Number.isFinite(c.current))).toHaveLength(24);
  expect(after.result.rmsValue).toBeLessThan(result.rmsValue);
  await checkMatrix(after.result.cells);
  expect(after.rows.filter(r=>r.sqpRole==='constraint').map(r=>r.status)).toEqual(['OK','OK','OK']);
});

test('coefficient trial uses its own field and leaves the Cooke XY prescription intact on discard',async({page},info)=>{
  await begin(page,commonXY());
  const before=group(await run(page,{op:'save'}));
  const {box,button,evaluate}=await session(page,'optimization');
  const method=box.locator('[data-coopt-optimize-method]');
  await expect(method.locator('option:checked')).toHaveText('KKT-SQP（面係数の試算）');
  await expect(method).toHaveAccessibleDescription(/候補を適用.*設計は変わりません/);
  await expect(box.locator('[data-trial-sampling]')).toContainText('視野 1 · 587.5618 nm · 変数 1');
  await expect(box.locator('.sv-study')).toContainText('［評価・制約］→［面係数の試算条件］');
  const windowBox=page.locator('[data-mdi-window-id="optimize"]');
  await windowBox.screenshot({path:info.outputPath('trial-start.png')});
  const {conditions,result}=await evaluate('実行');
  expect(conditions.resolved.wavelengthNm).toBeCloseTo(587.5618,6);
  expect(result.parameters.map(p=>p.id)).toEqual(['triplet-s1.d1.xy.2.1']);
  expect(result.cost).toBeLessThan(result.initialCost);
  expect(result.decision).toBe('verifiedCandidate');
  expect(result.convergence.status).toBe('converged');
  expect(result.convergence.tests.map(t=>t.test)).toEqual(expect.arrayContaining(['double','phaseShift']));
  await expect(button('候補を適用')).toBeVisible();
  await expect(box.locator('.sv-study [role=status]')).toContainText('瞳積分の安定性と試算の制約を確認済み');
  expect(group(await run(page,{op:'save'})).rows).toEqual(before.rows);
  await windowBox.screenshot({path:info.outputPath('trial-result.png')});
  await button('破棄').click();
  await expect(button('候補を適用')).toHaveCount(0);
  expect(group(await run(page,{op:'save'})).rows).toEqual(before.rows);
  await method.selectOption('kkt-sqp');
  await expect(page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame()
    .locator('[data-coopt-optimize-method]')).toHaveAttribute('title',/評価・制約の表/);
});

test('A saved pupil alone keeps the conventional optimizer',async({page})=>{
  const model=cooke();
  group(model).surfaceV1={version:1,pupilRule:{version:1,kind:'gaussDisk',domain:'stop',rings:5}};
  await begin(page,model);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  const select=frame.locator('[data-coopt-optimize-method]');
  await expect(select).toHaveValue('kkt-sqp');
  expect(await select.locator('option').evaluateAll(opts=>opts.map(o=>(o as HTMLOptionElement).value)))
    .toEqual(standardMethods);
  await select.selectOption({label:'SLSQP'});
  await expect(select).toHaveValue('slsqp');
  await expect(frame.locator('[data-coopt-optimize-constraints]')).toBeChecked();
  await expect(frame.getByRole('progressbar')).toBeVisible();
  await expect(frame.locator('[data-coopt-action=toggle-monitor]')).toBeVisible();
});

test('NURBS XYZ distinguishes a small step from a verified pupil and never applies a held trial',async({page})=>{
  test.setTimeout(180000);
  await begin(page);
  await selectType(page,'NURBS XYZ');
  await setDeparture(page,'NURBS XYZ');
  const doc=await run(page,{op:'save'}),s1=group(doc).rows[1].shape;
  const first=await session(page,'optimization');
  const held=await first.evaluate('実行');
  expect(held.result.stopReason).toBe('stepTolerance');
  expect(held.result.decision).toBe('hold');
  await expect(first.box.getByText(/瞳の分割で通過率/)).toBeVisible();
  await expect(first.button('候補を適用')).toHaveCount(0);
  expect(group(await run(page,{op:'save'})).rows[1].shape).toEqual(s1);
  await first.close();
  group(doc).surfaceV1.pupilRule.boundary='transmitted';
  await load(page,doc);
  const second=await session(page,'optimization');
  const verified=await second.evaluate('実行');
  expect(verified.result.decision).toBe('verifiedCandidate');
  expect(verified.result.cost).toBeLessThan(verified.result.initialCost);
  await expect(second.button('候補を適用')).toBeVisible();
  expect(group(await run(page,{op:'save'})).rows[1].shape).toEqual(s1);
});

test('E1 runs KKT-SQP on a draft, then applies a single reversible change',async({page})=>{
  const model=cooke(),raw=e1();
  const c=model.configurations.configurations[0],g=c.opticalSubsystems[0],rows=g.rows;
  const e1face={...rows[1],id:1,configurationSurfaceId:'S1',shape:raw.surfaces[0].shape,surfType:'Freeform v1',semidia:6,radius:25,thickness:60,material:'1.5'};
  delete e1face.lensCellControls;delete e1face.conic;
  g.rows=[rows[0],e1face,{...rows.at(-1),id:2,configurationSurfaceId:'S2'}];
  g.surfaceV1={version:1,fieldNumber:1,field:{kind:'parallel',direction:[0,0,1]},wavelengthNm:550,originZMm:-10,pupilRadiusMm:4,pupilRule:raw.pupilRule,optimization:{iterations:5,minimumThroughput:.98,variables:[{id:'S1.base.c',lower:.039,upper:.055,scale:.01}],targets:[{id:'spotRmsUm',target:0,scale:100}]}};
  c.systemData.entrancePupilDiameterMm=8;
  c.sourceSets[0].rows=[{...c.sourceSets[0].rows[1],wavelength:.55}];
  c.object=c.object.slice(0,1);
  c.systemRequirements=[];
  await begin(page,model);
  const before=await trace(page);
  const {box,button,evaluate}=await session(page,'optimization');
  await expect(box.getByRole('progressbar')).toBeVisible();
  await expect(box.getByText(/光線追跡|変数ID|最低透過率/)).toHaveCount(0);
  await expect(box.locator('[data-trial-sampling]')).toContainText('指定光束 · 550 nm · 変数 1');
  expect(before.result.spotRmsUm).toBeCloseTo(554.1624906463,6);
  const candidate=await evaluate('実行');
  await expect(box.getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');
  expect(candidate.result.decision).toBe('verifiedCandidate');
  expect(candidate.result.feasible).toBeTruthy();
  expect(candidate.result.accepted).toBeGreaterThan(0);
  expect((await trace(page)).result.spotRmsUm).toBe(before.result.spotRmsUm);
  await button('候補を適用').click();
  await expect(button('候補を適用')).toHaveCount(0);
  const after=await trace(page);
  expect(after.result.spotRmsUm).toBeCloseTo(.96949509977,6);
  const arrows=page.getByRole('menubar').locator('.app-shell__history');
  await arrows.getByRole('button',{name:'元に戻す'}).click();
  expect((await trace(page)).result.spotRmsUm).toBe(before.result.spotRmsUm);
  await arrows.getByRole('button',{name:'やり直す'}).click();
  compareResults(await trace(page),after);
});

test('return to legacy sampling restores the original lens variables, without an envelope',async({page})=>{
  await begin(page);
  const original=await run(page,{op:'save'});
  await selectType(page,'XY');
  let settings=await session(page,'pupil');
  await settings.label('一次光線写像').check();
  await settings.button('Y').click();
  await settings.commit();
  await settings.close();
  const {result}=await trace(page);
  expect(result.firstOrder.valid).toBe(true);
  expect(result.firstOrder.azimuthRad).toBe(Math.PI/2);
  const shape=await extended(page);
  const c=shape.label('可変 triplet-s1.base.c');
  await expect(c).toBeChecked();
  await expect(shape.label('可変 triplet-s1.base.k')).not.toBeChecked();
  expect(Number(await shape.label('triplet-s1.base.c lower').inputValue())).toBeCloseTo(1/32,12);
  expect(Number(await shape.label('triplet-s1.base.c upper').inputValue())).toBeCloseTo(1/20,12);
  await c.uncheck();
  await shape.button('移行前の面に戻す').click();
  await shape.button('適用').click();
  await expect(shape.box).toBeHidden();
  await shape.close();
  settings=await session(page,'pupil');
  page.once('dialog',event=>event.accept());
  await settings.button('従来の瞳設定に戻す').click();
  await expect(settings.button('従来の瞳設定に戻す')).toHaveCount(0);
  const restored=await run(page,{op:'save'});
  expect(restored.readerRequirements).toBeUndefined();
  expect(group(restored).surfaceV1).toBeUndefined();
  expect(group(restored).rows[1]).toEqual(group(original).rows[1]);
});

test('quadrature settings apply to a conventional lens, keep the workspace history and update open spot results',async({page})=>{
  await begin(page);
  const settings=await session(page,'pupil');
  await settings.label('面積平均').selectOption('stop');
  await settings.label('リング数').fill('5');
  await settings.commit();
  await settings.close();
  const spot=await session(page,'spot');
  expect((await spot.evaluate('表示')).result.pointCount).toBe(120);
  const arrows=page.getByRole('menubar').locator('.app-shell__history');
  await arrows.getByRole('button',{name:'元に戻す'}).click();
  await expect(spot.box).toBeHidden();
  expect((await run(page,{op:'save'})).readerRequirements).toBeUndefined();
  await arrows.getByRole('button',{name:'やり直す'}).click();
  await expect(spot.box).toBeVisible();
  expect((await spot.evaluate('表示')).result.pupilRule).toMatchObject({rings:5,spokes:24});
});

test('freeform layout draws actual transmitted rays for all eight image heights and uses the XY surface mesh',async({page})=>{
  const unsupported:string[]=[];
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('UNSUPPORTED_SHAPE'))unsupported.push(m.text());});
  await begin(page);
  await selectType(page,'XY');
  const shape=await extended(page);
  await shape.label('triplet-s1.d1.xy.2.1').fill('0.003141592653589793');
  await shape.commit();
  await shape.close();
  const pupil=await session(page,'pupil');
  await pupil.label('面積平均').selectOption('stop');
  await pupil.commit();
  await pupil.close();
  const menu=page.getByRole('menubar');
  await menu.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('menu').getByRole('button',{name:'光学配置',exact:true}).click();
  const frame=page.locator('iframe[data-coopt-window="render"]').contentFrame();
  const read=()=>frame.locator('body').evaluate(()=>{
    const w=window as any;
    const scene=w.scene??w.getScene?.(),camera=w.camera??w.getCamera?.();
    const summary=scene?.userData.surfaceLayout;
    const axis=scene?.userData.renderSectionAxis??'3D';
    let visible=0,maxSag=0;
    const chiefs:number[]=[];
    scene?.traverseVisible(o=>{
      if(!o.layers.test(camera.layers))return;
      const attr=o.geometry?.getAttribute('position');
      if(o.userData.surfaceShape==='graph'){
        for(let i=0;i<attr.count;i++)maxSag=Math.max(maxSag,Math.abs(attr.getZ(i)));
      }
      if(!o.userData.isRayLine)return;
      for(const span of o.userData.raySpans??[{start:0,count:attr.count,objectId:o.userData.objectId}]){
        visible++;
        const hit=/^chief-obj(\d+)/.exec(span.objectId);
        if(hit)chiefs[Number(hit[1])]=o.localToWorld(new w.THREE.Vector3().fromBufferAttribute(attr,span.start+span.count-1)).y;
      }
    });
    return {axis,visible,chiefs,maxSag,...summary};
  });
  const config=cooke().configurations.configurations[0];
  for(const [label,axis] of [['Y-Z','YZ'],['X-Z','XZ'],['3D','3D']]) {
    await frame.getByRole('button',{name:label,exact:true}).click();
    await expect.poll(read).toMatchObject({axis,engine:'rust-wasm',domain:'stop',failed:0,faces:[1]});
    await expect.poll(async()=>{const r=await read();return r.visible>8 && r.visible===r.passed;}).toBe(true);
    const r=await read();
    expect(r.passed+r.blocked).toBe(r.attempted);
    expect((Object.values(r.blockedBySurface) as number[]).reduce((s,n)=>s+n,0)).toBe(r.blocked);
    if(r.blocked){
      const badge=frame.locator('[data-layout-kernel]');
      await expect(badge).toContainText('遮蔽光線 '+r.blocked);
      const tooltip=await badge.getAttribute('title');
      for(const [id,n] of Object.entries(r.blockedBySurface))expect(tooltip).toContain(id+' × '+n);
    }
    expect(r.chiefs.length).toBe(8);
    if(axis!=='XZ')for(const [i,f] of config.object.entries())expect(r.chiefs[i]).toBeCloseTo(f.yHeightAngle,5);
    if(axis==='3D') {
      expect(r.maxSag).toBeGreaterThan(.001);
      expect(r.maxSag).toBeLessThan(.00122);
    }
  }
  const center=await session(page,'pupil');
  await center.label('面積平均').selectOption('entrance');
  await center.label('視野').selectOption('2');
  await center.label('開始面 Z (mm)').fill('-10');
  await center.button('絞り主光線に合わせる').click();
  await expect(center.button('原点に戻す')).toBeVisible();
  await center.commit();
  await center.close();
  await frame.getByRole('button',{name:'Y-Z',exact:true}).click();
  await expect.poll(read).toMatchObject({axis:'YZ',domain:'stop',failed:0});
  await expect.poll(async()=> (await read()).chiefs.length).toBe(8);
  // Tabulator also holds the optical rows during the host → renderer handoff.
  // A missing legacy shape value must stay blank, not turn into NaN.
  expect(await page.evaluate(()=>{
    const row=(window as any).tableOpticalSystem.getData()[1];
    return ['axis','conic',...Array.from({length:10},(_,i)=>'coef'+(i+1))]
      .filter(key=>Number.isNaN(row[key]));
  })).toEqual([]);
  const anchored=await read();
  for(const [i,f] of config.object.entries())expect(anchored.chiefs[i]).toBeCloseTo(f.yHeightAngle,5);
  expect(unsupported).toEqual([]);
});

test('EDE changes presets and preserves the true face type in the LDE and saved project',async({page})=>{
  await begin(page);
  await selectType(page,'Biconic');
  const editor=await extended(page);
  const selector=editor.mdi.locator('select[aria-label="面形状"]');
  await expect(editor.label('triplet-s1.base.cx')).toBeVisible();
  await editor.label('triplet-s1.base.cx').fill('0.01');
  await editor.commit();
  const save=()=>run(page,{op:'save'});
  const row=async()=> (await save()).project.configurations.configurations[0].opticalSubsystems[0].rows[1];
  expect((await row()).shape.base.cx).toBe(.01);
  const spec=group(await save()).surfaceV1.optimization.variables.find(v=>v.id==='triplet-s1.base.cx');
  expect(spec).toMatchObject({lower:1/32,upper:1/20,projectInitial:true});
  for(const [type,kind] of [['XY','xy'],['Chebyshev','chebyshev'],['Zernike RMS','zernikeRMS'],['Forbes Qcon','qcon'],['Forbes Qbfs','qbfs'],['Forbes Q2D','q2d']]) {
    await selector.selectOption(type);
    await confirmMdi(page);
    await expect(typeCell(page)).toHaveText(type);
    expect((await row()).shape.deformations[0].kind).toBe(kind);
    const answer=await editor.evaluate('面を確認');
    expect(answer.conditions.resolved.shape.deformations[0].kind).toBe(kind);
  }
});

test('transmitted pupil controls persist, show actual area, and share the OPD setting',async({page})=>{
  await begin(page,fixture('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json'));
  const settings=await session(page,'pupil');
  const mode=settings.label('積分範囲');
  await expect(mode).toHaveValue('fixed');
  await mode.selectOption('transmitted');
  await expect(settings.label('積分変数')).toHaveValue('squaredRadius');
  await settings.label('境界探索の分割数').fill('12');
  await settings.label('リング数').fill('8');
  await settings.label('開始面 Z (mm)').fill('-10');
  await settings.label('波面基準').selectOption('detector');
  await settings.commit();
  await settings.close();
  const saved=await run(page,{op:'save'});
  expect(group(saved).surfaceV1.pupilRule).toMatchObject({boundary:'transmitted',rings:8,radialScan:12});
  const spot=await session(page,'spot');
  const data=await spot.evaluate('表示');
  const b=data.result.pupilBoundary;
  expect(b.limitingSurfaceIds).toEqual(['s14']);
  expect(b.integrationTraces).toBe(8);
  expect(data.result.pointCount).toBe(288);
  expect(b.clearFraction).toBeCloseTo(.9875512423,9);
  expect(data.result.spotRmsUm).toBeCloseTo(10.073297065,6);
  await expect(spot.box.locator('[data-sv-boundary]')).toContainText('s14');
  await spot.close();
  await load(page,saved);
  const opd=await session(page,'opd');
  const wave=await opd.evaluate('表示');
  expect(wave.result.waveRms).toBeCloseTo(.6443311155,8);
  expect(wave.result.pupilBoundary).toEqual(b);
  await expect(opd.box.getByRole('img',{name:'残差OPD'})).toBeVisible();
  const key=opd.box.locator('.sv-opd-key');
  await expect(key).toHaveText(/^−([\d.e+-]+) λ \+\1$/);
  await opd.box.locator('.sv-spot button').click();
  await expect(opd.box.getByRole('img',{name:'スポット'})).toBeVisible();
  await opd.close();
  const restored=await session(page,'pupil');
  await expect(restored.label('積分範囲')).toHaveValue('transmitted');
  await restored.label('積分範囲').selectOption('fixed');
  await restored.commit();
  const s=group(await run(page,{op:'save'})).surfaceV1.pupilRule;
  expect(s.boundary).toBeUndefined();
  expect(s.radialScan).toBeUndefined();
});

test('off-axis entrance centre is a fixed stop-chief launch which can be recalculated and cleared', async({page})=>{
  await begin(page,fixture('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json'));
  const s=await session(page,'pupil');
  await s.label('視野').selectOption('2');
  await s.label('開始面 Z (mm)').fill('-10');
  await s.label('積分範囲').selectOption('transmitted');
  await expect(s.label('積分変数')).toHaveValue('radius');
  await s.label('積分変数').selectOption('squaredRadius');
  await expect(s.box.locator('[data-sv-radius-note]')).toBeVisible();
  await s.label('視野').selectOption('1');
  await expect(s.box.locator('[data-sv-radius-note]')).toHaveCount(0);
  await s.label('視野').selectOption('2');
  await expect(s.label('積分変数')).toHaveValue('squaredRadius');
  await s.label('積分変数').selectOption('radius');
  await expect(s.box.locator('[data-sv-radius-note]')).toHaveCount(0);
  await s.label('リング数').fill('12');
  await s.label('波面基準').selectOption('detector');
  await s.button('絞り主光線に合わせる').click();
  await expect(s.box.locator('[data-sv-center]')).toContainText('-4.979');
  await s.commit();
  await s.close();
  const saved=await run(page,{op:'save'});
  const {pupilPose,field,editor}=group(saved).surfaceV1;
  expect(pupilPose.originMm[1]).toBeCloseTo(-4.97929880941,8);
  expect(field.initialSlopes[1]).toBeCloseTo(.107212255519,9);
  expect(editor.centerFromStop).toBe(true);
  // A model written by CLI users need not contain optimizer settings.
  delete group(saved).surfaceV1.optimization;
  await load(page,saved);
  const opd=await session(page,'opd');
  const {result:r,conditions}=await opd.evaluate('表示');
  const replay=await run(page,{op:'surface',model:saved,conditions:conditions.requested});
  expect(conditions.resolved.optimization).toBeUndefined();
  expect(conditions.requestSha256).toBe(replay.conditions.requestSha256);
  expect(r.pupilBoundary.arcCount).toBe(2);
  expect(r.pointCount).toBe(624);
  expect(r.pupilBoundary.reflectedNodes).toBe(312);
  expect(r.spotRmsUm).toBeCloseTo(10.31149881,6);
  expect(r.waveRms).toBeCloseTo(.930261222,7);
  await expect(opd.box.locator('[data-sv-boundary]')).toContainText('鏡映');
  await opd.close();
  const restored=await session(page,'pupil');
  await restored.button('再計算').click();
  await expect(restored.button('原点に戻す')).toBeEnabled();
  await restored.label('視野').selectOption('1');
  await expect(restored.button('原点に戻す')).toHaveCount(0);
  await expect(restored.label('開始面 Z (mm)')).toHaveValue('-10');
  await restored.commit();
  await restored.close();
  const a=group(await run(page,{op:'save'})).surfaceV1;
  expect(a.field).toBeUndefined();
  expect(a.pupilPose).toBeUndefined();
  expect(a.editor.centerFromStop).toBeUndefined();
});

test('a peripheral field shows crossings of real aperture limits only on the pupil',async({page})=>{
  await begin(page,fixture('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json'));
  const s=await session(page,'pupil');
  await s.label('視野').selectOption('8');
  await s.label('開始面 Z (mm)').fill('-10');
  await s.label('積分範囲').selectOption('transmitted');
  await s.label('積分変数').selectOption('radius');
  await s.label('リング数').fill('12');
  await s.box.getByRole('checkbox',{name:'自動',exact:true}).uncheck();
  await s.label('方位数').fill('104');
  await s.label('波面基準').selectOption('detector');
  await s.button('絞り主光線に合わせる').click();
  await expect(s.box.locator('[data-sv-center]')).toContainText('-40.154');
  await s.commit();
  await s.close();
  const opd=await session(page,'opd');
  const {result:r}=await opd.evaluate('表示');
  expect(r.pointCount).toBe(1248);
  expect(r.pupilBoundary.apertureCrossings).toHaveLength(2);
  expect(r.pupilBoundary.samplesPerArc.reduce((a:number,b:number)=>a+b,0)).toBe(104);
  expect(r.throughput).toBeCloseTo(.347364192362,9);
  expect(r.spotRmsUm).toBeCloseTo(5.7152970618,6);
  expect(r.waveRms).toBeCloseTo(2.37820290699,7);
  await expect(opd.box.locator('[data-sv-boundary]')).toContainText('制限面の切替');
  await expect(opd.box.locator('[data-sv-switch]')).toHaveCount(2);
  await opd.box.locator('.sv-spot button').click();
  await expect(opd.box.locator('[data-sv-switch]')).toHaveCount(0);
});

test('each special LDE surface compiles in the extended editor and survives save and reload',async({page})=>{
  // Values are stored in English even when the visible cell has a Japanese name.
  const presets=[
    ['Plane','plane'],['Conic','conic'],['Biconic','biconic'],['Toroidal Y','toroidalY'],
    ['NURBS XYZ','nurbsPatch'],['Radial','radial'],['XY','xy'],['Chebyshev','chebyshev'],
    ['Zernike RMS','zernikeRMS'],['Forbes Qcon','qcon'],['Forbes Qbfs','qbfs'],
    ['Forbes Q2D','q2d'],['NURBS H','nurbsHeight'],
  ];
  await begin(page);
  await selectType(page,'XY');
  const cell=typeCell(page);
  const saveShape=async()=>{
    const file=await run(page,{op:'save'});
    return {file,shape:group(file).rows[1].shape};
  };
  for(const [value,kind] of presets){
    await test.step(value,async()=>{
      await cell.dblclick();
      const options=cell.locator('select');
      const caption=await options.locator('option[value="'+value+'"]').textContent();
      expect(caption).toBeTruthy();
      await options.selectOption({value});
      await confirmMdi(page);
      await expect(cell).toHaveText(caption!);
      const {file,shape}=await saveShape();
      expect(shape.deformations?.[0]?.kind??shape.base?.kind??shape.kind).toBe(kind);
      const view=await extended(page);
      await expect(view.mdi.locator('select[aria-label="面形状"]')).toHaveValue(value);
      const eq=view.box.locator('.sv-eq');
      await expect(eq.locator('math').first()).toBeVisible();
      await expect(eq.locator('code')).toHaveCount(0);
      if(!['plane','nurbsPatch'].includes(kind)){
        await view.label('数値を代入').check();
        await expect(eq.locator('math').first()).toBeVisible();
        await expect(eq.locator('code')).toHaveCount(0);
      }
      const checked=await view.evaluate('面を確認');
      expect(checked.conditions.resolved.shape).toEqual(shape);
      await view.close();
      await load(page,file);
      await expect(cell).toHaveText(caption!);
      expect((await saveShape()).shape).toEqual(shape);
    });
  }
});

test('ordinary surfaces omit unused grating parameters in the extended editor and comparison',async({page})=>{
  const doc=commonXY();
  Object.assign(group(doc).rows[2],{groovesPerMm:0,diffractionOrder:0});
  await begin(page,doc);
  await typeCell(page,2).click();
  await page.getByRole('button',{name:'拡張データエディタ',exact:true}).first().click();
  const mdi=page.locator('.win-mdi-window--extended');
  await expect(mdi.locator('.sv-eq math').first()).toBeVisible();
  await expect(mdi.getByRole('option',{selected:true}).filter({hasText:'S2'}).first()).toBeVisible();
  await expect(mdi.locator('.sv-eq-note')).toContainText('半径 R');
  await expect(mdi.locator('.sv-eq math').first()).not.toContainText('k');
  await expect(mdi).not.toContainText(/刻線密度|回折次数/);
  await mdi.getByRole('button',{name:'面比較',exact:true}).click();
  await expect(mdi.locator('[data-layout=comparison]')).toBeVisible();
  await expect(mdi).not.toContainText(/刻線密度|回折次数/);
});

test('nominal checks and the displayed equation follow the draft without changing the saved design',async({page})=>{
  await begin(page);
  await typeCell(page).click();
  await page.getByRole('button',{name:'拡張データエディタ',exact:true}).first().click();
  const mdi=page.locator('.win-mdi-window--extended');
  await expect(mdi.locator('.sv-eq math').first()).toBeVisible();
  await mdi.locator('.win-mdi-titlebar').getByRole('button',{name:'閉じる'}).click();
  await selectType(page,'XY');
  const view=await extended(page),eq=view.box.locator('.sv-eq');
  const positions=await eq.locator('math semantics > mtable > mtr').evaluateAll(rows=>
    rows.map(row=>[...row.querySelectorAll('mo')].find(op=>op.textContent==='=')!.getBoundingClientRect().left));
  expect(positions.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...positions)-Math.min(...positions)).toBeLessThan(1);
  await view.label('TeX').check();
  const source=view.label('TeX ソース');
  await expect(source).toHaveValue(/\\Delta z_\{1\}=A\\left\(x\/L_x\\right\)\^\{2\}\\left\(y\/L_y\\right\)/);
  await expect(source).not.toHaveValue(/A_\{2,1\}/);
  await view.label('triplet-s1.d1.xy.2.1').fill('0.00123');
  await expect(source).toHaveValue(/A=0\.00123\\,\\mathrm\{mm\}/);
  await view.label('数値を代入').check();
  await expect(source).toHaveValue(/0\.00123/);
  await view.label('TeX').uncheck();
  await expect(eq.locator('math').last()).toBeVisible();
  await eq.getByRole('button').click();
  await expect(eq.locator('math')).toHaveCount(0);
  const survey=view.box.locator('details').filter({hasText:'形状評価'});
  await survey.locator('summary').first().click();
  await expect(survey.getByText(/公差解析/)).toBeVisible();
  const choose=survey.getByRole('combobox',{name:'測定項目'});
  const formula=survey.locator('math annotation').last();
  await expect(formula).toContainText('\\langle d\\rangle_w');
  await view.label('ピストン除去').uncheck();
  await expect(formula).not.toContainText('\\langle d\\rangle_w');
  await view.label('面積').selectOption('actual');
  const result=await view.evaluate('形状を評価');
  expect(result.result.rows.find((r:any)=>r.id==='departureRms').value).toBeGreaterThan(0);
  await expect(view.box.getByText('高さ差 RMS',{exact:true})).toBeVisible();
  await choose.selectOption('thickness');
  await expect(formula).toContainText('back');
  const thick=await view.evaluate('形状を評価');
  expect(thick.result.rows.find((r:any)=>r.id==='centerThickness').value).toBeCloseTo(Number(group(cooke()).rows[1].thickness),10);
  await expect(view.box.getByText('中心厚さ',{exact:true})).toBeVisible();
  await choose.selectOption('localGeometry');
  await expect(formula).toContainText('\\kappa');
  const local=await view.evaluate('形状を評価');
  expect(local.result.rows.find((r:any)=>r.id==='normal.z').value).toBeCloseTo(1,10);
  await expect(view.box.getByText('単位法線 Z',{exact:true})).toBeVisible();
  await view.close();
  expect(group(await run(page,{op:'save'})).rows[1].shape.deformations[0].terms[0].a).toBe(0);
});

// Observe before replacing the project. The status bar may start the one
// shared preview before the optimizer opens, especially in offline WebKit.
async function observeXYReadings(page:Page) {
  await page.evaluate(()=>{
    const w=window as any, evaluate=w.__cooptEvaluateCommittedRequirements;
    let generation=0;
    const reset=()=>{generation++; w.xyReadings=[]; w.xyEvaluations=0;};
    reset();
    window.addEventListener('coopt:project-replaced',reset);
    w.__cooptEvaluateCommittedRequirements=async (rows:any[], displayOnly=false)=>{
      const id=generation;
      if (displayOnly) w.xyEvaluations++;
      const result=await evaluate(rows,displayOnly);
      if (displayOnly && id===generation) w.xyReadings=result.map((r:any)=>r.current);
      return result;
    };
  });
}

// The reference RMS is the third row. The displayed score also includes
// the two 50 ± 0.05 mm EFL bounds and the image-space f/4.6 target.
async function checkXYScore(page:Page,score:Locator,referenceRms:string) {
  const readings=()=>page.evaluate(()=>{
    const w=window as any;
    return (w.systemRequirementsEditor?.getData()?.map((r:any)=>r.current) ?? w.xyReadings ?? []) as number[];
  });
  await expect.poll(async()=>Number((await readings())?.[2]).toFixed(6),{timeout:30000}).toBe(referenceRms);
  const vals=await readings();
  expect(vals).toHaveLength(4);
  const [lower,upper,rms,fno]=vals;
  expect(vals.every(Number.isFinite)).toBe(true);
  expect(upper).toBeCloseTo(lower,10);
  const total=Math.max(49.95-lower,0)+Math.max(upper-50.05,0)+rms+Math.abs(fno-4.6);
  await expect(score).toHaveText(total.toFixed(6),{timeout:30000});
}

test('a zero XY surface can regain power with c and A variable and k fixed',async({page})=>{
  test.setTimeout(160000);
  await observeXYReadings(page);
  const input=commonXY({zero:true});
  const face=group(input).rows[1].shape;
  face.base.c=0;
  face.deformations[0].terms[0].a=0;
  await begin(page,input);
  const edt=await extended(page);
  const varC=edt.label('可変 triplet-s1.base.c');
  await expect(edt.box.getByText(/基底面は平面で固定中/)).toBeVisible();
  await expect(varC).not.toBeChecked();
  await expect(edt.label('可変 triplet-s1.d1.xy.2.1')).toBeChecked();
  const scale=edt.label('triplet-s1.d1.xy.Lx');
  await scale.fill('0');
  await expect(edt.box.getByRole('alert')).toContainText('正規化長');
  await expect(edt.button('適用')).toBeDisabled();
  await scale.fill('9');
  await expect(edt.box.getByRole('alert')).toHaveCount(0);
  await varC.check();
  const widths=await edt.box.locator('.sv-shape .sv-scroll').evaluateAll(els=>els.map(el=>el.scrollWidth-el.clientWidth));
  expect(widths).toEqual([0,0]);
  await expect(edt.label('可変 triplet-s1.base.k')).not.toBeChecked();
  await expect(edt.box.getByText(/基底面は平面で固定中/)).toHaveCount(0);
  await edt.commit();
  await edt.close();
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const f=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  const score=f.locator('.optimize-progress-metrics dd').first();
  await checkXYScore(page,score,'2816.668079');
  await f.locator('body').evaluate(b=>{(b.ownerDocument.defaultView as any).__COOPT_SPOT_PROFILE=true;});
  const it=f.locator('[data-coopt-optimize-iterations]');
  await it.fill('10');await it.press('Tab');
  await f.locator('select[data-coopt-optimize-grid]').selectOption('32');
  await f.locator('[data-coopt-action=calculate]').click();
  await expect(f.locator('[data-optimize-state=done]')).toBeVisible({timeout:100000});
  const profile=await f.locator('body').evaluate(b=>(b.ownerDocument.defaultView as any).OptimizationMVP.getLastProfile());
  expect(profile.counts.kktCurvatureStartTrials).toBeGreaterThan(0);
  expect(profile.counts.kktAdRayNormalCalls).toBeGreaterThan(0);
  expect(profile.counts.kktCandidateEvalCount).toBeLessThan(22);
  expect(profile.counts.kktStrictFinalVerificationCalls).toBe(1);
  const hits=profile.strictConditions.filter((v:any)=>v.operand==='SPOT_SIZE_ANNULAR');
  expect(hits).toHaveLength(24);
  const rms=Math.sqrt(hits.reduce((sum:number,v:any)=>sum+v.residual**2,0)/hits.length);
  expect(rms).toBeGreaterThan(0);
  expect(rms).toBeLessThan(24);
  const doc=await run(page,{op:'save'}), g=group(doc);
  const s=g.rows[1].shape;
  expect(s.base.c).toBeGreaterThan(0);
  expect(s.base.k).toBe(0);
  expect(Math.abs(s.deformations[0].terms[0].a)).toBeGreaterThan(1e-6);
  expect(g.surfaceV1.optimization.variables.map((v:any)=>v.id).sort()).toEqual(['triplet-s1.base.c','triplet-s1.d1.xy.2.1']);
  expect(doc.project.systemRequirements[2].current).toBeCloseTo(rms,6);
  expect(doc.project.systemRequirements.filter(r=>r.sqpRole==='constraint').every(r=>r.status==='OK')).toBe(true);
  await load(page,input);
  await checkXYScore(page,score,'2816.668079');
  await load(page,doc);
  await expect(score).toHaveText(rms.toFixed(6),{timeout:30000});
});

test('common XY with zero LDE radii refreshes once per edit, compares feasible starts and survives reopening',async({page})=>{
  test.setTimeout(160000);
  await observeXYReadings(page);
  await begin(page,commonXY({zero:true}));
  // Exercise the cached case deterministically. Opening the monitor must
  // reuse the completed status-bar score without tracing another ray set.
  const total=page.locator('.requirements-total strong');
  await checkXYScore(page,total,'1468.021188');
  expect(await page.evaluate(()=>(window as any).xyEvaluations)).toBe(1);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const f=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  const score=f.locator('.optimize-progress-metrics dd').first();
  await checkXYScore(page,score,'1468.021188');
  expect(await page.evaluate(()=>(window as any).xyEvaluations)).toBe(1);
  const it=f.locator('[data-coopt-optimize-iterations]');
  await it.fill('3');await it.press('Tab');
  await f.locator('select[data-coopt-optimize-grid]').selectOption('32');
  await f.locator('[data-coopt-action=calculate]').click();
  await expect(f.locator('[data-optimize-state=done]')).toBeVisible({timeout:100000});
  const counters=await f.locator('body').evaluate(b=>(b.ownerDocument.defaultView as any).OptimizationMVP.getLastProfile().counts);
  expect(counters.kktFeasibleStartTrials).toBe(2);
  expect(counters.kktStrictSpotReuses).toBeGreaterThan(0);
  expect(counters.kktStrictFinalVerificationCalls).toBe(1);
  const final=Number(await score.textContent());
  expect(final).toBeGreaterThan(0);
  expect(final).toBeLessThan(43.061);
  const doc=await run(page,{op:'save'});
  expect(doc.project.systemRequirements[2].current).toBeCloseTo(final,5);
  expect(doc.project.systemRequirements.filter(r=>r.sqpRole==='constraint').every(r=>r.status==='OK')).toBe(true);
  await load(page,commonXY());
  await expect(f.locator('[data-optimize-state=idle]')).toBeVisible();
  await checkXYScore(page,score,'78.751986');
  await load(page,doc);
  await expect(score).toHaveText(final.toFixed(6),{timeout:30000});
});

test('an XY table completion never schedules another optical sweep, including after closing the optimizer',async({page})=>{
  test.setTimeout(90000);
  await begin(page,commonXY());
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await page.waitForFunction(()=>Number((window as any).systemRequirementsEditor?.getData()?.[2]?.current)>0);
  await page.evaluate(()=>{
    const w=window as any, editor=w.systemRequirementsEditor, original=editor.evaluateAndUpdateNow;
    w.previews=0;
    editor.evaluateAndUpdateNow=function(options) {
      if(options?.reason==='optimize-window-prerun') w.previews++;
      return original.call(this,options);
    };
  });
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const modal=page.locator('[data-mdi-window-id="optimize"]');
  const f=modal.locator('iframe').contentFrame();
  await checkXYScore(page,f.locator('.optimize-progress-metrics dd').first(),'78.751986');
  const pending=await page.evaluate(()=>(window as any).previews);
  await page.evaluate(()=>{
    for(let i=0;i<4;i++) window.dispatchEvent(new CustomEvent('coopt:requirements-updated'));
    window.dispatchEvent(new Event('coopt:system-configurations-updated'));
  });
  // Wait past the old 1.5 s timer to protect against both sources of work.
  await page.waitForTimeout(1850);
  expect(await page.evaluate(()=>(window as any).previews)).toBe(pending);
  await modal.locator('.win-mdi-titlebar button').last().click();
  await expect(modal).toHaveCount(0);
  await load(page,commonXY({zero:true}));
  await page.waitForTimeout(390);
  expect(await page.evaluate(()=>(window as any).previews)).toBe(pending);
});

test('closing an optimization releases its document while keeping undo and redo',async({page,browserName})=>{
  test.setTimeout(90000);
  await observeXYReadings(page);
  await begin(page,commonXY({zero:true}));
  const cdp=browserName==='chromium' ? await page.context().newCDPSession(page) : null;
  const documents=async()=>{
    if(!cdp)return 0;
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Memory.getDOMCounters')).documents;
  };
  const initialDocs=await documents();
  const monitor=page.locator('[data-mdi-window-id="optimize"]');
  const f=monitor.locator('iframe').contentFrame();
  const radius=async()=>Number(group(await run(page,{op:'save'})).rows[2].radius);
  expect(await radius()).toBe(0);
  for(const optimize of [false,true]){
    await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
    await checkXYScore(page,f.locator('.optimize-progress-metrics dd').first(),'1468.021188');
    // Catch a client injected into the iframe even if the CDN is blocked.
    await expect(f.locator('script[src*="/pagead/js/adsbygoogle.js"]')).toHaveCount(0);
    if(optimize){
      const it=f.locator('[data-coopt-optimize-iterations]');
      await it.fill('2');await it.press('Tab');
      await f.locator('select[data-coopt-optimize-grid]').selectOption('8');
      await f.locator('[data-coopt-action=calculate]').click();
      await expect(f.locator('[data-optimize-state=done]')).toBeVisible({timeout:30000});
    }
    await monitor.locator('.win-mdi-titlebar button').last().click();
    await expect(monitor).toHaveCount(0);
    if(cdp)await expect.poll(documents,{timeout:7000}).toBeLessThanOrEqual(initialDocs);
  }
  await cdp?.detach();
  const result=await radius();
  expect(Number.isFinite(result)&&result!==0).toBe(true);
  const arrows=page.getByRole('menubar').locator('.app-shell__history');
  await arrows.getByRole('button',{name:'元に戻す'}).click();
  await expect.poll(radius).toBe(0);
  await arrows.getByRole('button',{name:'やり直す'}).click();
  await expect.poll(radius).toBe(result);
});

const zoneOp=(powerMode:string,more:object={})=>({op:'surface',conditions:{
  op:'zonePower',surfaceIndex:1,wavelengthNm:587.5618,powerMode,innerMm:1.5,outerMm:3,...more,
}});
async function zoneMean(page:Page,basis:string) {
  const {result}=await run(page,zoneOp(basis,{rings:32}));
  return result.rows.find((r:any)=>r.id==='meanDptr').value;
}
async function openZoneEditor(page:Page) {
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^評価・制約$/}).click();
  await expect(page.locator('#table-system-requirements')).toBeVisible();
  await page.waitForFunction(()=>(window as any).systemRequirementsEditor?.getData()?.[0]?.operand==='ZONE_POWER');
}
async function zoneValues(page:Page) {
  return page.evaluate(async()=>{
    const editor=(window as any).systemRequirementsEditor;
    await editor.evaluateAndUpdateNow({reason:'update-button'});
    return editor.getData().map((r:any)=>({value:r.current,status:r.status,mode:r.param2,inner:r.param4,outer:r.param5}));
  });
}

test('multi-zone conversion, split, merge, two power bases and draft-only edits',async({page},info)=>{
  await begin(page);
  const cell=typeCell(page);
  await cell.dblclick();
  await cell.locator('select').selectOption('Multi-zone asphere');
  await expect(cell).toContainText('マルチゾーン非球面');
  const pick=await extended(page);
  await expect(pick.label('ゾーン 2 内半径 (mm)')).toHaveValue('4.5');
  await pick.button('選択ゾーンを分割').click();
  await expect(pick.label('ゾーン 2 内半径 (mm)')).toHaveValue('2.25');
  await pick.button('内側と結合').click();
  await expect(pick.label('ゾーン 2 内半径 (mm)')).toHaveValue('4.5');
  await pick.label('ゾーン 2 内半径 (mm)').fill('10');
  await pick.label('ゾーン 2 内半径 (mm)').press('Tab');
  await expect(pick.button('適用')).toBeDisabled();
  await pick.button('変更を破棄').click();
  await pick.close();

  await load(page,zoneLens());
  expect(await zoneMean(page,'surface')).toBeCloseTo(22,8);
  const edit=await extended(page);
  await edit.button('ゾーン 2').click();
  const panel=edit.box.locator('.sv-power');
  const preview=edit.box.locator('.sv-power-result');
  const solve=async(mode:string,target:number)=>{
    await panel.locator('select').first().selectOption(mode);
    await edit.label('平均の目標 (Dptr)').fill(String(target));
    await edit.button('曲率 c を求める').click();
    await expect(preview.or(edit.box.locator('.sv-error'))).toBeVisible();
    await expect(edit.box.locator('.sv-error')).toHaveCount(0);
    await expect(preview).toContainText('平均 '+target+' D');
  };
  await solve('surface',23);
  expect(Number(await edit.label('demo-s1.base.zone.z2.c').inputValue())).toBeCloseTo(23/(1000*(nd-1)),9);
  expect(await zoneMean(page,'surface')).toBeCloseTo(22,8);
  await solve('system',23);
  await expect(preview).toContainText('光学系全体');
  await edit.mdi.screenshot({path:info.outputPath('zone-editor.png')});
  await edit.commit();
  await edit.close();
  expect(await zoneMean(page,'system')).toBeCloseTo(23,7);
  expect(await zoneMean(page,'surface')).toBeLessThan(22.8);
});

test('multi-zone saved design, physical radius selector, three merit functions and reuse',async({page},info)=>{
  await begin(page,zoneLens());
  const system=await zoneMean(page,'system');
  expect(system).toBeGreaterThan(22);
  await openZoneEditor(page);
  const values=await zoneValues(page);
  expect(values).toHaveLength(5);
  console.log('Two-zone power, d line (D):',JSON.stringify(values));
  // Equal area mean is insufficient. The inner plateau misses by 1.5 D.
  const profile=(await run(page,zoneOp('system',{profileSamples:65}))).result.points;
  const minimum=Math.min(...profile.map((p:any)=>p.powerDptr));
  expect(values[3].status).not.toBe('OK');
  expect(minimum).toBeLessThan(system);
  for(const [i,expected] of [22,2,0,20,minimum].entries()){
    expect(values[i].status).not.toBe('FAIL');
    expect(values[i].value).toBeCloseTo(expected,7);
  }
  const doc=await exportProject(page);
  writeFileSync(info.outputPath('Two-zone-20-22D.json'),JSON.stringify(doc,null,2)+'\n');
  // Hold the file's idle work until the user has changed the first operand.
  // The calculation must read the edit, even if the file had the same row IDs.
  await page.evaluate(()=>{
    const w=window as any, idle=w.requestIdleCallback;
    const pending:Array<()=>void>=[];
    w.requestIdleCallback=(cb:IdleRequestCallback,options?:IdleRequestOptions)=>{
      if(options?.timeout!==250 && idle) return idle.call(window,cb,options);
      pending.push(()=>cb({didTimeout:true,timeRemaining:()=>0}));
      return -pending.length;
    };
    w.resumeFileEvaluation=()=>new Promise<void>(resolve=>{
      w.requestIdleCallback=idle;
      const editor=w.systemRequirementsEditor, evaluate=editor.evaluateAndUpdateNow;
      editor.evaluateAndUpdateNow=async function(options:any){
        await evaluate.call(this,options);
        if(options?.reason==='load-file-seq-initial'){
          editor.evaluateAndUpdateNow=evaluate;
          resolve();
        }
      };
      pending.forEach(run=>run());
    });
  });
  await load(page,doc);
  expect(await zoneMean(page,'system')).toBeCloseTo(system,9);
  expect(await zoneMean(page,'surface')).toBeCloseTo(22,8);
  await page.getByRole('gridcell',{name:'1 制約',exact:true}).click();
  await page.locator('button.requirements-react-detailsButton').click();
  await expect(page.locator('.zone-power-limit').first()).toContainText('目標から最も離れた屈折力');
  const selector=page.getByLabel('ゾーンから半径を入力');
  await selector.selectOption('0');
  await page.evaluate(()=>(window as any).resumeFileEvaluation());
  const after=await zoneValues(page);
  expect(after[0]).toMatchObject({inner:'0',outer:'1.5'});
  expect(after[0].value).toBeCloseTo(20,8);
  await selector.selectOption('1');
  expect((await zoneValues(page))[0].value).toBeCloseTo(22,8);
  await selector.selectOption('zone:z1');
  expect((await zoneValues(page))[0]).toMatchObject({inner:'zone:z1',outer:''});
  expect((await zoneValues(page))[0].value).toBeCloseTo(20,8);
  await selector.selectOption('zone:z2');
  expect((await zoneValues(page))[0].value).toBeCloseTo(22,8);
  // An explicit read can arrive while a scheduled sweep is still
  // evaluating the previous zone. Hold that sweep at an operand without
  // relying on worker speed, requestIdleCallback or a timeout.
  const overlapping=await page.evaluate(async()=>{
    const w=window as any, table=w.systemRequirementsEditor, merit=w.meritFunctionEditor;
    await table._evaluationPromise;
    const batch=merit.parallelSurfaceConditions;
    let release!:()=>void, signal!:()=>void;
    const entered=new Promise<void>(resolve=>{signal=resolve;});
    const held=new Promise<void>(resolve=>{release=resolve;});
    merit.parallelSurfaceConditions=async function(...args:any[]){
      merit.parallelSurfaceConditions=batch;
      signal();
      await held;
      return batch.apply(this,args);
    };
    const previous=table.evaluateAndUpdateNow({reason:'scheduled'});
    await entered;
    const rows=table.getData().map((row:any)=>({...row}));
    rows[0].param4='zone:z1';
    table.setData(rows);
    const read=table.evaluateAndUpdateNow({reason:'update-button'});
    release();
    await read;
    const {param4:inner,current:value}=table.getData()[0];
    await previous;
    return {inner,value};
  });
  expect(overlapping.inner).toBe('zone:z1');
  expect(overlapping.value).toBeCloseTo(20,8);
});

test('multi-zone power profiles separate the two slopes and preserve longitudinal aberration',async({page},info)=>{
  await begin(page,zoneLens());
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  const section=page.locator('.win-tree-subgroup-label').filter({hasText:'収差'}).first();
  if(!await section.evaluate(el=>el.classList.contains('is-open')))await section.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^球面収差$/}).first().click();
  const mdi=page.locator('[data-mdi-window-id="analysis-spherical-aberration"]');
  const frame=mdi.locator('iframe').contentFrame();
  const quantity=frame.locator('#spherical-quantity'),mode=frame.locator('#power-mode');
  const plot=frame.locator('.analysis-window-chart');
  await expect(quantity).toHaveValue('longitudinal');
  const render=async()=>{
    await frame.locator('button[data-coopt-action=calculate]').click();
    await expect(plot.locator('canvas').first().or(frame.locator('.analysis-window-error'))).toBeVisible();
    await expect(frame.locator('.analysis-window-error')).toHaveCount(0);
  };
  await quantity.selectOption('absolute');
  await expect(frame.locator('#power-surface')).toHaveValue('1');
  await render();
  const series=()=>plot.evaluate((node:any)=>({x:node.data[1].x,labels:node.data.map((d:any)=>d.name),layout:node.layout}));
  const a=await series();
  expect(a.layout.shapes[0].y0).toBe(1.5);
  expect(a.x[0]).toBeCloseTo(20,8);
  expect(a.x.at(-1)).toBeCloseTo(22,8);
  expect(a.x.filter(x=>x===null)).toHaveLength(1);
  expect(a.labels).toHaveLength(3);
  await mdi.screenshot({path:info.outputPath('zone-surface.png')});
  await mode.selectOption('system');
  await render();
  const b=await series();
  expect(b.x[0]).toBeCloseTo(20/(1-2*.020/nd),8);
  await mdi.screenshot({path:info.outputPath('zone-system.png')});
  await quantity.selectOption('paraxial');
  await render();
  const relative=await series();
  expect(relative.x[0]).toBe(0);
  expect(relative.x.at(-1)).toBeCloseTo(b.x.at(-1)-b.x[0],8);
  await quantity.selectOption('longitudinal');
  await expect(mode).toHaveCount(0);
  await render();
});
test('multi-zone keeps a single shared V at the join and uses the LDE aperture at the rim',async({page},info)=>{
  await begin(page,zoneLens());
  const edit=await extended(page);
  const join=edit.label('可変 demo-s1.base.zone.z2.innerMm');
  await join.check();
  await edit.label('demo-s1.base.zone.z2.innerMm').fill('1.37');
  await edit.button('ゾーン 2').click();
  await expect(join).toBeChecked();
  await expect(edit.label('ゾーン 2 内半径 (mm)')).toHaveValue('1.37');
  await edit.label('可変 外半径（LDE開口半径）').check();
  await edit.mdi.screenshot({path:info.outputPath('zone-radii.png')});
  await edit.commit();
  await edit.close();
  const model=await run(page,{op:'save'});
  const saved=group(model);
  expect(saved.rows[1].lensCellControls.semidia.mode).toBe('V');
  expect(saved.surfaceV1.optimization.variables.map(v=>v.id).filter(id=>id.endsWith('innerMm'))).toEqual(['demo-s1.base.zone.z2.innerMm']);
  await load(page,model);
  const again=await extended(page);
  await again.button('ゾーン 2').click();
  await expect(again.label('可変 demo-s1.base.zone.z2.innerMm')).toBeChecked();
  await expect(again.label('可変 外半径（LDE開口半径）')).toBeChecked();
  await again.label('可変 外半径（LDE開口半径）').uncheck();
  await again.commit();
  await again.close();
  expect(group(await run(page,{op:'save'})).rows[1].lensCellControls?.semidia).toBeUndefined();
});

test('multi-zone optimization example finds the 1:3 area ratio and paraxial image location',async({page},info)=>{
  await begin(page,fixture('Examples/Multi-zone Asphere Optimization Start.json'));
  await openZoneEditor(page);
  const before=await zoneValues(page);
  const record=(data:object)=>writeFileSync(info.outputPath('power-optimization.json'),JSON.stringify({before,...data},null,2));
  record({state:'initial'});
  expect(before[0].inner).toBe('zone:z2');
  const c=21/(1000*(nd-1));
  expect(before[0].value).toBeCloseTo(21/Math.hypot(1,3*c),8);
  expect(before[2].value).toBeCloseTo(19.5,7);
  expect(before[3].value).toBeCloseTo(1.7245141252,7);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  await frame.locator('[data-coopt-optimize-method]').selectOption('kkt-sqp');
  await frame.locator('[data-coopt-optimize-iterations]').fill('10');
  await frame.locator('[data-coopt-optimize-grid]').selectOption('32');
  const start=Date.now();
  await frame.locator('button[data-coopt-action=calculate]').click();
  const status=frame.locator('.optimize-progress-status');
  await expect(status).toHaveAttribute('data-optimize-state',/^(done|error|stopped)$/,{timeout:60000});
  const ms=Date.now()-start;
  const display=await frame.locator('body').innerText();
  const after=await zoneValues(page);
  const model=await run(page,{op:'save'});
  writeFileSync(info.outputPath('power-final.json'),JSON.stringify(model,null,2));
  const rows=group(model).rows;
  const boundary=rows[1].shape.base.zones[1].innerMm,distance=Number(rows[2].thickness);
  record({after,display,boundary,distance,ms});
  console.log('multi-zone sample',ms,boundary,distance,after.map(row=>row.value));
  expect(await status.getAttribute('data-optimize-state'),display).toBe('done');
  for(const [i,target] of [22,1.5,20,0].entries()) expect(after[i].value).toBeCloseTo(target,5);
  // Independently verify the actual chart at a much denser set of heights.
  const dense=async()=> {
    const {result}=await run(page,zoneOp('surface',{innerMm:0,profileSamples:1025}));
    expect(result.validSamples).toBe(result.points.length);
    return Math.max(...result.points.map(({powerDptr:p,radiusMm:h}:any)=>Math.abs(p-(h<boundary?20:22))));
  };
  expect(await dense()).toBeLessThan(1e-7);
  expect(after.map(row=>row.status)).toEqual(['OK','OK','OK','OK']);
  expect(boundary).toBeCloseTo(1.5,5);
  expect(distance).toBeCloseTo(50-2/nd,5);
  await load(page,model);
  const restored=await zoneValues(page);
  expect(await dense()).toBeLessThan(1e-7);
  for(const [i,row] of after.entries())expect(restored[i].value).toBeCloseTo(row.value,8);
});


test('multi-zone KKT-SQP changes only the selected annulus, closing the power error',async({page})=>{
  await begin(page,zoneLens({outer:21,goals:true}));
  await openZoneEditor(page);
  const before=await zoneValues(page);
  expect(before[0].value).toBeCloseTo(21,8);
  await page.getByRole('menubar').getByRole('button',{name:'最適化',exact:true}).click();
  const frame=page.locator('[data-mdi-window-id="optimize"] iframe').contentFrame();
  await frame.locator('[data-coopt-optimize-method]').selectOption('kkt-sqp');
  await frame.locator('[data-coopt-optimize-iterations]').fill('10');
  await frame.locator('button[data-coopt-action=calculate]').click();
  const status=frame.locator('.optimize-progress-status');
  await expect(status).toHaveAttribute('data-optimize-state',/^(done|error|stopped)$/,{timeout:60000});
  expect(await status.getAttribute('data-optimize-state'),await frame.locator('body').innerText()).toBe('done');
  const after=await zoneValues(page);
  console.log('KKT-SQP, surface power (D):',before[0].value,'→',after[0].value);
  expect(after[0].value).toBeCloseTo(22,5);
  const zones=group(await run(page,{op:'save'})).rows[1].shape.base.zones;
  expect(zones[0].c).toBeCloseTo(20/(1000*(nd-1)),11);
  expect(zones[1].c).toBeCloseTo(22/(1000*(nd-1)),8);
});

test('multi-zone CSV retains every wavelength and clearing V releases a merge',async({page},info)=>{
  await begin(page,zoneLens());
  const edit=await extended(page);
  await edit.button('ゾーン 2').click();
  await expect(edit.button('内側と結合')).toBeDisabled();
  await edit.label('可変 demo-s1.base.zone.z2.c').uncheck();
  await edit.button('内側と結合').click();
  await expect(edit.button('ゾーン 2')).toHaveCount(0);
  await edit.button('変更を破棄').click();
  await edit.close();
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  const section=page.locator('.win-tree-subgroup-label').filter({hasText:'収差'}).first();
  if(!await section.evaluate(el=>el.classList.contains('is-open')))await section.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^球面収差$/}).first().click();
  const f=page.locator('[data-mdi-window-id="analysis-spherical-aberration"] iframe').contentFrame();
  await f.locator('#spherical-quantity').selectOption('absolute');
  const csv=f.getByRole('button',{name:'半径別CSV'});
  for (const mode of ['surface','system']){
    await f.locator('#power-mode').selectOption(mode);
    await expect(csv).toBeDisabled();
    await f.locator('button[data-coopt-action=calculate]').click();
    await expect(csv).toBeEnabled();
    const download=page.waitForEvent('download');
    await csv.click();
    const file=info.outputPath('dptr-'+mode+'.csv');
    await (await download).saveAs(file);
    const [head,...lines]=readFileSync(file,'utf8').trim().split(/\r?\n/);
    expect(head).toContain('powerMode,powerReference,wavelengthNm,radiusMm,powerDptr,status');
    const points=lines.map(line=>line.split(','));
    expect(new Set(points.map(p=>Number(p[3]))).size).toBe(3);
    expect(points.every(p=>p[1]===mode&&p[2]==='absolute'&&p[6]==='ok')).toBeTruthy();
    const primary=points.filter(p=>Math.abs(Number(p[3])-587.5618)<1e-6);
    expect(primary.length).toBeGreaterThan(4);
    expect(Number(primary[0][5])).toBeCloseTo(mode==='surface'?20:20/(1-.04/nd),9);
    expect(Number(primary.at(-1)[4])).toBeCloseTo(3,8);
  }
});
