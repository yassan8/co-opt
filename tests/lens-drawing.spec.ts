import {test,expect,type Page} from '@playwright/test';
import {readFileSync, writeFileSync} from 'node:fs';
import {PDFDocument} from 'pdf-lib';
import {prepare} from './triplet-fixture';

test.use({locale:'ja-JP',viewport:{width:1500,height:940}});
async function setup(page:Page,n:number) {
  let saved:any;
  await prepare(page,data=>{
    const rows=data.configurations.configurations[0].opticalSubsystems[0].rows;
    const radii=[32,-36,55,-85];
    for(let i=0;i<=n;i++){
      Object.assign(rows[i+1],{radius:radii[i],semidia:8,conic:0,
        thickness:i===n?5:[4,3,3.2][i],material:i===n?'AIR':['N-BK7','N-F2','N-BK7'][i]});
    }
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
for(const n of [1,2,3]){
  test('A4 vector drawing and component PDF, elements '+n,async({page},info)=>{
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
    if(n===1){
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
    await expect(panel.locator('.ld-scroll svg')).toHaveCount(0);
  }
  await field.fill('18');
  await expect(save).toBeEnabled();
  await panel.getByLabel('外径公差').fill('0.1');
  await expect(panel.locator('.ld-scroll svg')).toContainText('φ18 ±0.1');
});
