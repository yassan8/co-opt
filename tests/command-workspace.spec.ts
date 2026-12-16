import { expect, test, type Page } from '@playwright/test';
import { singletExample } from '../src/commands/command-engine';

test.use({ locale: 'ja-JP' });

async function ready(page: Page) {
  await page.goto('?command-workspace-e2e=1', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('光学コマンド入力').waitFor();
  await page.waitForFunction(() => typeof (window as any).__loadAllDataObjectIntoApp === 'function');
}
async function openCommands(page: Page) {
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  await expect(page.getByLabel('光学コマンド入力')).toBeVisible();
}
async function run(page: Page, command: string) {
  await openCommands(page);
  await page.getByLabel('光学コマンド入力').fill(command);
  const button = page.locator('.command-editor__run');
  await button.click();
  await expect(button).toContainText('実行');
  await expect(button).not.toContainText('実行中');
}
async function read(page: Page) {
  return page.evaluate(async () => {
    const host = await import(String('/co-opt/src/commands/browser-command-host.ts'));
    const config = await import(String('/co-opt/data/table-configuration.ts'));
    return { ...host.readCommandDocument(), system: config.loadSystemConfigurations() };
  });
}

test('command-only singlet: real optics, rendering, persistent data, batch undo and redo', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  const before = await read(page);
  await run(page, singletExample());
  await expect(page.locator('.command-workspace__line.is-error')).toHaveCount(0);
  await expect(page.getByRole('log')).toContainText('FIRST ORDER');
  await expect(page.locator('iframe[data-coopt-window="render"]')).toBeAttached();
  const iframe = await page.locator('iframe[data-coopt-window="render"]').elementHandle();
  const renderFrame = await iframe!.contentFrame();
  await renderFrame!.waitForFunction(() => typeof (window as any).drawOpticalSystemSurfaces === 'function');
  await renderFrame!.evaluate(() => {
    const host = window as any; const original = host.drawOpticalSystemSurfaces;
    host.drawOpticalSystemSurfaces = (options: any) => {
      host.__commandDrawnRows = options.opticalSystemData.map((row: any) => ({radius:row.radius,thickness:row.thickness}));
      return original(options);
    };
  });
  await renderFrame!.getByRole('button', {name:'Y-Z',exact:true}).click();
  await renderFrame!.waitForFunction(() => (window as any).__commandDrawnRows?.length === 5 && Number((window as any).__commandDrawnRows[2].radius) === 50);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('coopt.renderSyncRequest') || '{}').rows.length)).toBe(5);
  const after = await read(page);
  expect(after.document.title).toBe('BK7 singlet');
  expect(after.document.rows).toHaveLength(4);
  expect(Number(after.document.rows[1].radius)).toBe(50);
  expect(after.document.rows[1].__commandStop).toBe(true);
  expect(Number(after.document.rows[2].thickness)).toBeGreaterThan(40);
  expect(Number(after.document.rows[2].thickness)).toBeLessThan(55);
  expect(after.document.source[1].wavelength).toBeCloseTo(.5875618,10);
  expect(after.system.configurations).toHaveLength(before.system.configurations.length + 1);
  await run(page, 'RDY S1 70; THI S1 6');
  expect(Number((await read(page)).document.rows[1].radius)).toBe(70);
  await run(page, 'UNDO'); expect(Number((await read(page)).document.rows[1].radius)).toBe(50);
  expect(Number((await read(page)).document.rows[1].thickness)).toBe(5);
  await run(page, 'REDO'); expect(Number((await read(page)).document.rows[1].radius)).toBe(70);
  await page.reload({ waitUntil:'domcontentloaded' });
  await page.getByLabel('光学コマンド入力').waitFor();
  expect(Number((await read(page)).document.rows[1].radius)).toBe(70);
  await expect(page.getByRole('tab',{name:'面データ',exact:true})).toHaveCount(0);
  await expect(page.getByRole('tab',{name:'コマンド',exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});

test('text and JSON share the editor, result area and history', async ({page}) => {
  await ready(page);
  const console = page.locator('.command-workspace');
  await expect(console.getByRole('tab', {name:'JSON',exact:true})).toHaveCount(0);
  const input = console.locator('#coopt-json-request');
  const run = console.locator('#coopt-json-run');
  const result = console.locator('#coopt-json-result');
  const request = '{"op":"command","text":"HELP RDY"}';
  await input.fill(request);
  await input.press('Enter');
  await expect(result).toHaveValue(/"ok":true/);
  expect(JSON.parse(await result.inputValue()).results[0].data).toEqual(expect.arrayContaining([
    expect.objectContaining({tone:'result',text:expect.stringContaining('RDY')})
  ]));
  await expect(input).toHaveValue(request);
  await expect(console.getByRole('log')).toHaveCount(0);
  await console.getByRole('tab',{name:/^履歴/}).click();
  await console.getByRole('button',{name:new RegExp('op.*HELP RDY')}).click();
  await expect(input).toBeFocused();
  await expect(result).toHaveValue(/"ok":true/);
  await input.fill('HELP RDY');
  await run.click();
  await expect(console.getByRole('log')).toContainText('S1 RDY 1000');
  await console.getByRole('tab',{name:/^履歴/}).click();
  await console.getByRole('button',{name:new RegExp('op.*HELP RDY')}).click();
  await expect(result).toHaveValue(/"ok":true/);
  await input.fill('{bad}');
  await run.click();
  await expect(result).toHaveValue(/"ok":false/);
  await input.fill('HELP RDY');
  await input.press('Enter');
  await expect(result).toHaveCount(0);
  await expect(console.getByRole('log')).toContainText('S1 RDY 1000');
  await expect(input).toHaveValue('');
});

test('invalid pasted script rolls back the whole batch and points to the line', async ({page}) => {
  await ready(page); await run(page, singletExample().replace('VIE; GO',''));
  const before = await read(page);
  const input = 'RDY S1 12\nTHI S99 5\nVIE';
  await run(page,input);
  await expect(page.locator('.command-workspace__line.is-error').last()).toContainText('2行目');
  expect((await read(page)).document).toEqual(before.document);
  await expect(page.getByLabel('光学コマンド入力')).toHaveValue(input);
  await expect(page.locator('iframe[data-coopt-window="render"]')).toHaveCount(0);
});

test('unified input, completion, history and reference need no software selection', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('coopt.commands.settings.v1',JSON.stringify({dialect:'codev',height:340})));
  await ready(page);
  await expect(page.getByLabel('コマンド互換モード')).toHaveCount(0);
  await run(page, singletExample().replace('VIE; GO',''));
  expect((await read(page)).document.source[0].wavelength).toBeCloseTo(.4861327,10);
  await run(page,'WL 486.1327 587.5618');
  const nm=(await read(page)).document.source.map((row:any)=>row.wavelength);
  await run(page,'WL 0.4861327 0.5875618');
  expect((await read(page)).document.source.map((row:any)=>row.wavelength)).toEqual(nm);
  const editor=page.getByLabel('光学コマンド入力');
  await editor.fill('rd'); await editor.press('Tab'); await expect(editor).toHaveValue('RDY ');
  await editor.fill('RDY S1 80'); await editor.press('Enter'); await expect(editor).toHaveValue('');
  await editor.press('ArrowUp'); await expect(editor).toHaveValue('RDY S1 80');
  await editor.press('ArrowDown'); await expect(editor).toHaveValue('');
  await page.getByRole('tab',{name:'リファレンス',exact:true}).click();
  await page.getByLabel('コマンドを検索').fill('THI');
  await expect(page.locator('.command-reference__list')).toContainText('THI');
  await page.getByRole('tab',{name:'コマンド',exact:true}).click();
  await editor.press('Control+r'); await expect(page.getByLabel('履歴を検索')).toBeVisible();
});

test('native MDI controls preserve command draft and transcript when collapsed and restored', async ({page}) => {
  await ready(page); await run(page,"TIT 'MDI test'");
  const command=page.locator('.win-mdi-window--system-console');
  expect(await command.evaluate(el=>el.parentElement?.classList.contains('win-mdi-desktop'))).toBe(true);
  const editor=page.getByLabel('光学コマンド入力');await editor.fill('RDY S1 80');
  await command.getByTitle('ウィンドウを折りたたむ',{exact:true}).click();
  await expect(command).toHaveClass(/is-minimized/);await expect(editor).toBeHidden();
  await openCommands(page);await expect(editor).toHaveValue('RDY S1 80');
  await expect(page.getByRole('log')).toContainText('MDI test');
  await expect(command.getByRole('button',{name:'閉じる',exact:true})).toHaveCount(0);
  await command.getByTitle('ウィンドウを折りたたむ',{exact:true}).click();
  await page.keyboard.press('Control+Backquote');await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('RDY S1 80');await expect(page.getByRole('log')).toContainText('MDI test');
  await command.getByTitle('ウィンドウを最大化',{exact:true}).click();await expect(command).toHaveClass(/is-maximized/);
  const box=await command.boundingBox();const desktop=await page.locator('.win-mdi-desktop').boundingBox();
  expect(box!.width).toBeCloseTo(desktop!.width,0);expect(box!.height).toBeCloseTo(desktop!.height,0);
  await command.getByTitle('元のサイズに戻す',{exact:true}).click();await expect(command).not.toHaveClass(/is-maximized/);
});

test('sequential surface commands update the same LDE prescription in place', async ({page}) => {
  await ready(page);
  await run(page, 'LEN NEW; INS S1; RDY S1 80');
  let saved = await read(page);
  const count = saved.system.configurations.length;
  await run(page,'INS S2; RDY S2 100');
  saved = await read(page);
  const cfg=saved.system.configurations.find((c:any)=>String(c.id)===String(saved.system.activeConfigId));
  expect(saved.system.configurations).toHaveLength(count);
  expect(cfg).not.toHaveProperty('blocks');
  expect(cfg.opticalSubsystems[0].rows.map((r:any)=>Number(r.radius)).slice(1,3)).toEqual([80,100]);
});

test('MDI command window drags and resizes with the shared design in a compact workspace', async ({page}) => {
  await page.setViewportSize({width:760,height:680});await ready(page);
  const command=page.locator('.win-mdi-window--system-console');
  const initial=(await command.boundingBox())!;
  const title=(await command.locator('.win-mdi-titlebar').boundingBox())!;
  await page.mouse.move(title.x+title.width/2,title.y+15);await page.mouse.down();
  await page.mouse.move(title.x+title.width/2+16,title.y+25,{steps:4});await page.mouse.up();
  await expect.poll(async()=>Math.round((await command.boundingBox())!.x)).toBe(Math.round(initial.x+16));
  const handle=(await command.getByLabel('ウィンドウのサイズ変更').boundingBox())!;
  const beforeResize=(await command.boundingBox())!;
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();
  await page.mouse.move(handle.x+handle.width/2+20,handle.y+handle.height/2+16,{steps:4});await page.mouse.up();
  await expect.poll(async()=>Math.round((await command.boundingBox())!.width)).toBe(Math.round(beforeResize.width+20));
  await expect(page.getByLabel('光学コマンド入力')).toBeVisible();
  const overflow=await page.getByRole('region',{name:'システムコンソール'}).evaluate(el=>el.scrollWidth>el.clientWidth);expect(overflow).toBe(false);
  const background=await command.locator('.win-mdi-titlebar').evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(background).toBe(await page.locator('.win-mdi-window--intent .win-mdi-titlebar').evaluate(el=>getComputedStyle(el).backgroundColor));
  await page.screenshot({path:test.info().outputPath('compact.png')});
});

test('script files are reviewed before execution and IME Enter never executes', async ({page}) => {
  await ready(page);
  const before=await read(page);
  await page.getByLabel('コマンドスクリプトを選択').setInputFiles({name:'demo.mac',mimeType:'text/plain',buffer:Buffer.from("LEN\nTIT 'Script demo'\n",'utf8')});
  const editor=page.getByLabel('光学コマンド入力');
  await expect(editor).toHaveValue("LEN\nTIT 'Script demo'\n");
  expect((await read(page)).system.configurations.length).toBe(before.system.configurations.length);
  await editor.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});
  expect((await read(page)).system.configurations.length).toBe(before.system.configurations.length);
  await editor.press('Enter'); await expect(editor).toHaveValue('');
  expect((await read(page)).document.title).toBe('Script demo');
});

test('System Console combines command results and the existing diagnostic writer in one MDI', async ({page}) => {
  await ready(page);
  await expect(page.locator('[data-mdi-window-id="system-text-window"]')).toHaveCount(1);
  await expect(page.locator('[data-mdi-window-id="command-workspace"]')).toHaveCount(0);
  await page.getByRole('button',{name:'表示',exact:true}).click();
  await expect(page.getByRole('button',{name:'Command',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'システムコンソール',exact:true}).click();
  await run(page,'HELP RDY');
  await page.waitForFunction(()=>typeof (window as any).__cooptTextWindowWrite==='function');
  await page.evaluate(()=> (window as any).__cooptTextWindowWrite('Existing diagnostic output'));
  const log=page.getByRole('log');
  await expect(log).toContainText('S1 RDY 1000');
  await expect(log).toContainText('Existing diagnostic output');
  await page.locator('.win-mdi-window--system-console').getByTitle('ウィンドウを折りたたむ',{exact:true}).click();
  await page.evaluate(()=> (window as any).__cooptTextWindowWrite('Diagnostic while console is collapsed'));
  await openCommands(page);await expect(log).toContainText('Diagnostic while console is collapsed');
  await page.evaluate(()=> (window as any).__cooptTextWindowWrite(Array.from({length:3001},(_,i)=>'diagnostic '+i).join('\n')));
  await expect(log).toContainText('diagnostic 3000');
  await page.evaluate(()=> (window as any).__cooptTextWindowWrite('New output after buffer limit'));
  await expect(log).toContainText('New output after buffer limit');
});


test('readable surface commands update the prescription from the console', async ({page}) => {
  await ready(page);
  await run(page, 'LEN NEW; RDY S1 48; THICKNESS S1 4; GLASS S1 N-BK7; APERTURE_RADIUS S1 5');
  expect(Number((await read(page)).document.rows[1].radius)).toBe(48);
  const editor = page.getByLabel('光学コマンド入力');
  await editor.fill('radi');
  await editor.press('Tab');
  await expect(editor).toHaveValue('RADIUS ');
  await editor.fill('radius S1 56');
  await editor.press('Enter');
  await expect(editor).toHaveValue('');
  expect(Number((await read(page)).document.rows[1].radius)).toBe(56);
  await run(page, 'UNDO');
  expect(Number((await read(page)).document.rows[1].radius)).toBe(48);
});

test('Design Intent owns surface data and commands preserve coordinate breaks and both lens surfaces', async ({page}) => {
  await ready(page);
  await page.evaluate(async () => {
    const c = await import(String('/co-opt/data/table-configuration.ts'));
    const system = c.loadSystemConfigurations();
    const cfg = system.configurations[0];
    const surface=(id:number, extra:object={})=>({id, 'object type':'', surfType:'Spherical',radius:'INF',thickness:0,semidia:5,material:'AIR',...extra});
    cfg.metadata = { locked:false };
    cfg.opticalSystem = [surface(0,{'object type':'Object',thickness:'INF'}),...Array.from({length:20},(_,i)=>surface(i+1)),
      surface(21,{surfType:'CoordTrans',decenterX:2,decenterY:-3,decenterZ:1,tiltX:0,tiltY:5,tiltZ:0,order:0,coordReturn:'none',toSurf:0}),
      surface(22,{radius:50,thickness:4,material:'N-BK7'}),surface(23,{radius:-50}),surface(24,{'object type':'Image'})];
    cfg.opticalSubsystems=[{id:'sequential',name:'Test lens',source:'rows',rows:cfg.opticalSystem,visible:true,rotationDeg:[0,0,0],positionMm:[0,0,0]}];
    system.activeConfigId = cfg.id;
    c.saveSystemConfigurations(system);
    await c.loadActiveConfigurationToTables({applyToUI: true});
    window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
  });
  const consoleWindow = page.locator('.win-mdi-window--system-console');
  const editor = page.getByLabel('光学コマンド入力');
  await editor.fill('SUR');
  await page.getByRole('tab', {name:'履歴'}).click();
  await consoleWindow.getByTitle('ウィンドウを折りたたむ',{exact:true}).click();
  const navigator = page.getByRole('button', { name:'ナビゲーターを開く',exact:true });
  if (await navigator.count()) await navigator.first().click();
  await page.locator('.win-tree-leaf').filter({hasText:/^光学系編集$/}).click();
  await expect(page.getByRole('grid',{name:'Test lens'})).toBeVisible();
  await expect(consoleWindow.getByRole('table')).toHaveCount(0);
  await openCommands(page);
  await expect(editor).toHaveValue('SUR');
  await editor.fill('S21; THI 8'); await editor.press('Enter');
  await expect(page.getByRole('log')).toContainText('座標変換の編集');
  await editor.fill('S23; RDY -65'); await editor.press('Enter');
  await expect.poll(async () => Number((await read(page)).document.rows[23].radius)).toBe(-65);
  const state = await read(page);
  expect(state.document.rows[21].decenterX).toBe(2);
  expect(state.document.rows[22].material).toBe('N-BK7');
  const pose = await page.evaluate(async () => {
    const trace = await import(String('/co-opt/raytracing/core/ray-tracing.ts'));
    const render = JSON.parse(localStorage.getItem('coopt.renderSyncRequest')!);
    const origins = trace.calculateSurfaceOrigins(render.rows);
    return { before: origins[20].origin, after: origins[21].origin, rotation: origins[22].rotationMatrix };
  });
  expect(pose.after.x - pose.before.x).toBeCloseTo(2);
  expect(pose.after.y - pose.before.y).toBeCloseTo(-3);
  expect(pose.after.z - pose.before.z).toBeCloseTo(1);
  expect(Math.abs(pose.rotation[0][2])).toBeCloseTo(Math.sin(5 * Math.PI / 180));
  await editor.fill('VIE'); await editor.press('Enter');
  const iframe = await page.locator('iframe[data-coopt-window="render"]').elementHandle();
  const renderFrame = await iframe!.contentFrame();
  await renderFrame!.waitForFunction(() => typeof (window as any).drawOpticalSystemSurfaces === 'function');
  await renderFrame!.evaluate(() => {
    const render = window as any;
    const draw = render.drawOpticalSystemSurfaces;
    render.drawOpticalSystemSurfaces = (options: any) => {
      const ct = options.opticalSystemData.find((row: any) => row.surfType === 'CoordTrans');
      render.__drawnTransform = ct && [ct.decenterX, ct.decenterY, ct.decenterZ, ct.tiltY, ct.order];
      return draw(options);
    };
  });
  await renderFrame!.getByRole('button', {name: 'Y-Z', exact: true}).click();
  await expect.poll(() => renderFrame!.evaluate(() => (window as any).__drawnTransform)).toEqual([2, -3, 1, 5, 0]);
});

test('all LDE reference examples are directly selectable at wide and narrow widths',async({page})=>{
  await ready(page);
  await page.getByRole('tab',{name:'リファレンス',exact:true}).click();
  await page.getByLabel('コマンドを検索').fill('LDE');
  const forms=page.getByRole('group',{name:'LDE',exact:true});
  const window=page.locator('.win-mdi-window--system-console');
  for (const width of [980,360]) {
    await window.evaluate((el,width)=>{el.style.width=width+'px';},width);
    await expect(forms.getByRole('button').first()).toHaveText('LDE SHOW');
    await expect(forms.getByRole('button',{name:'LDE OPTIMIZE CONNECTED',exact:true})).toBeVisible();
    await expect(forms.getByRole('button',{name:'LDE CLEAR',exact:true})).toBeVisible();
    expect(await forms.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await forms.evaluate(el=>el.getBoundingClientRect().height)).toBeLessThan(320);
  }
  await forms.getByRole('button',{name:'S1 LDE V RDY',exact:true}).click();
  await expect(page.getByLabel('光学コマンド入力')).toHaveValue('S1 LDE V RDY');
  await page.getByRole('tab',{name:'リファレンス',exact:true}).click();
  await page.getByLabel('コマンドを検索').fill('波長');
  await page.getByRole('group',{name:'REF',exact:true}).getByRole('button',{name:'REF 2'}).click();
  await expect(page.getByLabel('光学コマンド入力')).toHaveValue('REF 2');
});
