import {test,expect,type Page,type Locator} from '@playwright/test';
import {readFileSync, writeFileSync} from 'node:fs';
import {PDFDocument} from 'pdf-lib';
import {prepare} from './triplet-fixture';

test.use({locale:'ja-JP',viewport:{width:1500,height:940}});
async function setup(page:Page,n:number,parabola=false) {
  let saved:any;
  await prepare(page,data=>{
    const rows=data.configurations.configurations[0].opticalSubsystems[0].rows;
    const radii=[32,-36,55,-85];
    for(let i=0;i<=n;i++){
      Object.assign(rows[i+1],{radius:radii[i],semidia:8,conic:0,
        thickness:i===n?5:[4,3,3.2][i],material:i===n?'AIR':['N-BK7','N-F2','N-BK7'][i]});
    }
    if(parabola){rows[1].conic=-1;rows[2].radius='INF';}
    if(n===2){rows[4].radius='INF';rows[4].material='AIR';}
    saved=data;
  });
  const nav=page.getByRole('button',{name:'ナビゲーターを開く',exact:true});
  if(await nav.isVisible())await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^レンズ図面$/}).click();
  const panel=page.locator('#mdi-aux-analysis-lens-drawing');
  await expect(panel.locator('.ld-choice select')).toBeVisible();
  return {panel,saved};
}
async function exportDxf(page:Page,panel:Locator,mode:'drawing'|'outline'|'half',filename:string) {
  const labels={drawing:'図面（寸法・表付き）',outline:'断面輪郭のみ',half:'回転用の半断面'};
  await panel.getByRole('button',{name:'DXF出力',exact:true}).click();
  const pending=page.waitForEvent('download',{timeout:12000});
  await panel.getByRole('button',{name:labels[mode],exact:true}).click();
  const file=await pending;
  await file.saveAs(filename);
  const text=readFileSync(filename,'utf8');
  expect(text).toContain('9\r\n$INSUNITS\r\n70\r\n4\r\n');
  expect(text).toContain('9\r\n$ACADVER\r\n1\r\nAC1021\r\n');
  expect(text.endsWith('0\r\nEOF\r\n')).toBe(true);
  expect(text).not.toMatch(/NaN|Infinity|undefined/);
  const entities=text.split('2\r\nENTITIES\r\n')[1].split('0\r\nENDSEC')[0].trimEnd().split('\r\n');
  const rows:Record<string,string>[]=[];
  for(let i=0;i<entities.length;i+=2) {
    const key=entities[i];
    if(key==='0')rows.push({});
    rows[rows.length-1][key]=entities[i+1];
  }
  return {name:file.suggestedFilename(),rows,text};
}

for(const n of [1,2,3]){
  test('DXF profiles and dimensioned sheets with A4 PDF, elements '+n,async({page},info)=>{
    const {panel,saved}=await setup(page,n);
    writeFileSync(info.outputPath('lens-'+n+'.json'),JSON.stringify(saved,null,2));
    const svg=panel.locator('.ld-scroll svg');
    const selected=panel.locator('.ld-choice option:checked');
    await expect(selected).toContainText(n===1?'単体':n+'枚接合');
    await expect(svg).toContainText('R 32 CX');
    await expect(svg).toContainText('仮置き');
    await expect(svg).toContainText(n===1?'R 36 CX':'R 36 CX/CC');
    await expect(svg.locator('polyline[stroke-width="0.42"]')).toHaveCount(n+3);
    if(n>1){
      await panel.getByLabel('単体図も出力').check();
      await panel.getByLabel('接合剤').fill('未選定');
      await expect(panel.getByLabel('プレビューのページ').locator('option')).toHaveCount(n+1);
      await panel.getByLabel('プレビューのページ').selectOption('2');
      await expect(svg).toContainText('R 36 CC');
      await panel.getByLabel('プレビューのページ').selectOption('0');
    }
    await panel.getByLabel('外径 (mm)',{exact:true}).fill('18');
    await panel.getByLabel('図名').fill(n===1?'単レンズ　検討用':n+'枚接合レンズ　検討用');
    await panel.getByLabel('図番').fill('EX-0'+n);
    await panel.getByLabel('改訂').fill('A');
    await panel.getByLabel('注記').fill('寸法確認用');
    await expect(svg).toContainText('φ18');
    await expect(svg).toContainText('φe  16');
    await expect(svg).toContainText(n===1?'1.565155':'P2');
    await page.evaluate(()=>document.fonts.ready);
    await panel.screenshot({path:info.outputPath('drawing-'+n+'.png')});
    const dl=page.waitForEvent('download',{timeout:18000});
    const error=panel.getByRole('alert').waitFor({state:'visible',timeout:18000}).then(async()=>{throw Error(await panel.getByRole('alert').innerText());});
    await panel.getByRole('button',{name:'PDF出力'}).click();
    const file=await Promise.race([dl,error]);
    expect(file.suggestedFilename()).toEqual('EX-0'+n+'-lens.pdf');
    const path=info.outputPath('lens-'+n+'.pdf');
    await file.saveAs(path);
    // The embedded face must include composite Japanese symbols and digits.
    const pdf=await PDFDocument.load(readFileSync(path));
    expect(readFileSync(path).length).toBeGreaterThan(1_000_000);
    expect(pdf.getPageCount()).toBe(n===1?1:n+1);
    for(const p of pdf.getPages()){
      expect(p.getWidth()*25.4/72).toBeCloseTo(297,6);
      expect(p.getHeight()*25.4/72).toBeCloseTo(210,6);
    }
    for (const mode of ['drawing','outline','half'] as const) {
      const {name,rows,text}=await exportDxf(page,panel,mode,info.outputPath('lens-'+n+'-'+mode+'.dxf'));
      expect(name).toBe('EX-0'+n+'-lens'+(mode==='drawing'?'':'-'+mode)+'.dxf');
      const assembly=rows.filter(r=>r[8]==='PROFILE');
      const arcs=assembly.filter(r=>r[0]==='ARC');
      expect(arcs.map(r=>Number(r[40]))).toEqual([32,36,55,85].slice(0,n+1));
      expect(arcs.map(r=>Number(r[10]))).toEqual([32,-32,62,-74.8].slice(0,n+1));
      expect(assembly.filter(r=>r[0]==='LINE')).toHaveLength(2*n);
      const heights=assembly.filter(r=>r[0]==='LINE').map(r=>Number(r[20]));
      expect(Math.max(...heights)).toBe(9);
      expect(Math.min(...heights)).toBe(mode==='half'?0:-9);
      expect(rows.filter(r=>r[0]==='ARC')).toHaveLength(n===1?2:3*n+1);
      if(mode==='drawing') {
        expect(rows.filter(r=>r[0]==='SOLID')).toHaveLength(0);
        const arrows=rows.filter(r=>r[0]==='LWPOLYLINE'&&r[8]==='DIM'&&r[70]==='1'&&r[90]==='3');
        expect(arrows).toHaveLength(n+6);
        for(const label of ['φ18','寸法確認用','EX-0'+n,'N-BK7'])expect(text).toContain(label);
        if(n>1)expect(text).toContain('EX-0'+n+'-P'+n);
      }else expect(rows.every(r=>r[8].startsWith('PROFILE'))).toBe(true);
    }
    if(n===1){
      const frame=panel.locator('.ld-container');
      await frame.evaluate(el=>{el.style.width='505px';});
      await panel.getByRole('button',{name:'DXF出力',exact:true}).click();
      const menu=panel.locator('.ld-cad-choices');
      await expect(menu).toBeVisible();
      await expect(panel.locator('.ld-dxf')).toBeFocused();
      const bounds=await frame.evaluate(el=>{
        const box=(key:string)=>el.querySelector(key)!.getBoundingClientRect();
        const container=el.getBoundingClientRect(),m=box('.ld-cad-choices');
        return {inside:m.left>=container.left&&m.right<=container.right,
          room:box('.ld-body').top>=box('.ld-toolbar + *').bottom};
      });
      expect(bounds).toEqual({inside:true,room:true});
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await frame.evaluate(el=>el.style.removeProperty('width'));
      const choice=panel.locator('.ld-choice select');
      await expect(choice.locator('option')).toHaveCount(3);
      await choice.selectOption({index:1});
      await expect(svg).toContainText('N-F2');
      await expect(svg).not.toContainText('EX-01');
    }
  });
}
test('invalid diameter and crossing faces block export and clear stale results',async({page})=>{
  const {panel}=await setup(page,1);
  const field=panel.getByLabel('外径 (mm)',{exact:true}),save=panel.getByRole('button',{name:'PDF出力'});
  await expect(save).toBeEnabled();
  for(const [v,msg] of [['15','最大の有効径'],['26','交差']]){
    await field.fill(v);
    await expect(panel.getByRole('alert')).toContainText(msg);
    await expect(save).toBeDisabled();
    await expect(panel.getByRole('button',{name:'DXF出力'})).toBeDisabled();
    await expect(panel.locator('.ld-scroll svg')).toHaveCount(0);
  }
  await field.fill('18');
  await expect(save).toBeEnabled();
  await panel.getByLabel('外径公差').fill('0.1');
  await expect(panel.locator('.ld-scroll svg')).toContainText('φ18 ±0.1');
});

test('DXF keeps the real scale of a plane and parabolic profile at different preview zooms',async({page},info)=>{
  const {panel}=await setup(page,1,true);
  const svg=panel.locator('.ld-scroll svg');
  await expect(svg).toContainText('R∞');
  await panel.getByLabel('図番').fill('A/B');
  const before=await exportDxf(page,panel,'outline',info.outputPath('asphere.dxf'));
  await panel.getByLabel('表示倍率').selectOption('300');
  const after=await exportDxf(page,panel,'outline',info.outputPath('zoom.dxf'));
  expect(after.text===before.text).toBe(true);
  expect(before.name).toBe('A_B-lens-outline.dxf');
  const points=before.rows.filter(r=>r[0]==='LWPOLYLINE');
  expect(points).toHaveLength(1);
  expect(Number(points[0][90])).toBeGreaterThanOrEqual(1025);
  expect(Number(points[0][10])).toBeCloseTo(8*8/(2*32),10);
  expect(Number(points[0][20])).toBe(8);
  expect(before.rows.filter(r=>r[0]==='LINE')).toHaveLength(3);
  await exportDxf(page,panel,'half',info.outputPath('asphere-half.dxf'));
});
