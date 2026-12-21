import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const model = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json', 'utf8'));
async function editor(page: Page, lang = 'ja', dark = false) {
  page.on('dialog', d => d.accept());
  await page.addInitScript(({ lang, dark }) => {
    // BrowserContext init scripts also run inside sandboxed external frames.
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('coopt.ui.language', lang);
    localStorage.setItem('coopt.darkMode', String(dark));
  }, { lang, dark });
  await page.goto('./', { waitUntil:'domcontentloaded' });
  await page.waitForFunction(() => {
    const w = window as any;
    return w.getWASMSystem?.()?.isWASMReady && w.__loadAllDataObjectIntoApp;
  });
  await page.evaluate(data => (window as any).__loadAllDataObjectIntoApp(data, {filename:'triplet.json'}), model);
  await page.getByRole('menubar').getByRole('button', {name:lang === 'ja' ? '最適化' : 'Optimize', exact:true}).click();
  const mdi = page.locator('[data-mdi-window-id="optimize"]');
  const iframe = mdi.locator('iframe[data-coopt-window="optimize"]');
  const frame = iframe.contentFrame();
  const toggle = frame.locator('[data-coopt-action=toggle-monitor]');
  await expect(toggle).toBeVisible();
  return { mdi, iframe, frame, toggle, run:frame.locator('[data-coopt-action=calculate]'),
    stop:frame.locator('[data-coopt-action=stop]'), root:frame.locator('[data-optimizer-view]') };
}

test('method menu groups local fits, escape functions and new starts without mixing their controls', async ({page}) => {
  const {frame, toggle} = await editor(page);
  const select = frame.locator('[data-coopt-optimize-method]');
  const rounds = frame.locator('[data-coopt-optimize-rounds]');
  const hint = frame.locator('#optimize-search-hint');
  const span = frame.locator('[data-coopt-optimize-span]');
  const seed = frame.locator('[data-coopt-optimize-seed]');
  const escapeWidth = frame.getByLabel('エスケープ幅（W）');
  const groups = await select.locator('optgroup').evaluateAll(nodes => nodes.map(group => [
    group.getAttribute('label'), ...Array.from(group.querySelectorAll('option'), o => [o.value, o.text]),
  ]));
  expect(groups).toEqual([
    ['局所最適化', ['kkt-sqp', 'KKT-SQP'], ['slsqp', 'SLSQP'], ['kkt', 'AL + Gauss-Newton'],
      ['lm', 'Levenberg-Marquardt (LM)'], ['cd', '座標降下法（CD）']],
    ['既知の解を避ける', ['global-sqp', 'KKT-SQP（エスケープ関数）'],
      ['global-al', 'AL + Gauss-Newton（エスケープ関数）'], ['global-lm', 'LM（エスケープ関数）']],
    ['開始点を変える', ['global-search', 'KKT-SQP（グローバルサーチ）']],
  ]);
  await expect(rounds).toBeHidden();
  for (const method of ['global-sqp', 'global-al', 'global-lm']) {
    await select.selectOption(method);
    await expect(rounds).toHaveValue('1');
    await expect(hint).toContainText('1回では局所最適化のみ');
    await expect(hint).toContainText('既知の解の近く');
    await expect(escapeWidth).toBeVisible();
    await expect(span).toBeHidden();
    await expect(seed).toBeHidden();
  }
  await toggle.click();
  await expect(frame.locator('.optimize-method')).toContainText('LM（エスケープ関数）');
  await toggle.click();
  await expect(select).toHaveValue('global-lm');
  await select.selectOption('global-search');
  await expect(hint).toContainText('2回目から開始点を変えて');
  await expect(escapeWidth).toBeHidden();
  await expect(span).toBeVisible();
  await expect(seed).toBeVisible();
  await rounds.fill('2');
  await expect(hint).not.toContainText('1回では');
  await select.selectOption('slsqp');
  await expect(rounds).toBeHidden();
  await expect(hint).toBeHidden();
});

test('small optimizer windows keep actions visible at both sides of the old breakpoint', async ({page}, info) => {
  const { frame, iframe, toggle, root, stop } = await editor(page);
  await expect(frame.locator('.optimize-progress-actions button')).toHaveText(['実行','停止']);
  await expect(frame.locator('.optimize-progress-metrics dt')).toHaveText(['評価値','最良値','採択／棄却']);
  await expect(frame.locator('.optimize-iterations')).toContainText('0 / 10');
  await iframe.screenshot({path:info.outputPath('settings.png')});
  let top: number | undefined;
  for (const [width,height] of [[516,360],[515,360],[450,320],[360,300],[320,225],[640,260]]) {
    await iframe.evaluate((el, [width,height]) => {
      el.style.width = width + 'px';
      el.style.height = height + 'px';
    }, [width,height]);
    await expect.poll(() => root.evaluate(el => [el.clientWidth,el.clientHeight])).toEqual([width,height]);
    for (const method of ['global-lm','kkt-sqp']) {
      await frame.locator('[data-coopt-optimize-method]').selectOption(method);
      const layout = await root.evaluate(el => {
        const bar = el.querySelector('.optimize-toolbar')!;
        const body = el.querySelector('.optimize-body')!;
        const buttons = Array.from(bar.querySelectorAll('button'), b => b.getBoundingClientRect());
        const track = el.querySelector('[role=progressbar]')!.getBoundingClientRect();
        const summary = el.querySelector('.optimize-progress-metrics')!.getBoundingClientRect();
        return {
          top: buttons[2].top,
          inline: buttons.every((b,i) => b.top===buttons[0].top && b.bottom<=innerHeight && b.left>=0 &&
            b.right<=innerWidth && b.width>=24 && b.height>=24 && (!i || b.left>=buttons[i-1].right)),
          fits: body.scrollWidth<=body.clientWidth && bar.scrollWidth<=bar.clientWidth,
          ordered: buttons[0].bottom < track.top && track.bottom < summary.top,
          visible: summary.bottom <= innerHeight,
        };
      });
      top ??= layout.top;
      expect(layout.top).toBe(top);
      expect(layout.inline && layout.fits && layout.ordered).toBe(true);
      if (height>=300) expect(layout.visible).toBe(true);
    }
    if (width===360) await iframe.screenshot({path:info.outputPath('settings-360.png')});
  }
  // End the forced iframe sizes before testing the actual MDI host resize.
  await iframe.evaluate(el => { el.style.width='100%'; el.style.height='100%'; });
  await toggle.press('Enter');
  await expect(root).toHaveAttribute('data-optimizer-view','monitor');
  await expect(toggle).toBeFocused();
  await expect(frame.locator('.optimize-progress-metrics')).toBeInViewport({ratio:1});
  const route = frame.locator('.execution-panel summary');
  await route.press('Space');
  await expect(frame.locator('.execution-tools dt').first()).toBeInViewport({ratio:1});
  await frame.locator('.optimize-body').evaluate(el=>el.scrollTop=el.scrollHeight);
  await expect(stop).toBeInViewport({ratio:1});
  await expect(toggle).toBeInViewport({ratio:1});
  await expect(route).toBeInViewport({ratio:1});
  await route.press('Space');
  await expect(frame.locator('.optimize-progress-metrics')).toBeInViewport({ratio:1});
});

test('switching during KKT-SQP preserves one run, supports stop and restores the same frame', async ({page}, info) => {
  test.setTimeout(100_000);
  const { mdi, iframe, frame, toggle, root, run, stop } = await editor(page);
  // The desktop itself can scroll as the lens table is updated. The MDI
  // coordinates in the desktop must survive each switch exactly.
  const bounds = () => mdi.evaluate(el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
  const original = await bounds();
  const cap = frame.locator('[data-coopt-optimize-iterations]');
  const view = await (await iframe.elementHandle())!.contentFrame();
  await view!.evaluate(() => (window as any).__testIdentity = 'same');
  await page.evaluate(() => {
    const w = window as any;
    w.__cooptInitMeritFunctionEditor();
    w._initialTable = w.meritFunctionEditor.table;
  });
  await frame.getByText('実行の詳細',{exact:true}).click();
  const output = frame.getByRole('button',{name:'途中結果の書き出し'});
  await expect(output).toBeEnabled();
  await cap.fill('12');
  await run.click();
  await expect(stop).toBeEnabled();
  await expect(output).toBeDisabled();
  await toggle.click();
  await expect(root).toHaveAttribute('data-optimizer-view','monitor');
  await expect(cap).not.toBeVisible();
  await expect(frame.locator('.optimize-progress-status')).toHaveText('実行中');
  const status = page.locator('.win-statusbar-pane').filter({hasText:'最適化：'});
  await expect(status).toHaveText('最適化： 実行中');
  const fold = mdi.locator('.win-mdi-titlebar button').first();
  await fold.click();
  await expect(status).toHaveText('最適化： 実行中');
  await fold.click();
  await expect.poll(async()=> (await mdi.boundingBox())!.width).toBeLessThanOrEqual(386);
  await expect.poll(async()=> (await mdi.boundingBox())!.height).toBeLessThanOrEqual(246);
  await expect(frame.locator('.optimize-progress-metrics dd').first()).toHaveText(/[0-9]/,{timeout:30000});
  await expect(frame.locator('.optimize-progress-heading time')).not.toHaveText('00:00:00');
  await mdi.screenshot({path:info.outputPath('monitor.png')});
  await toggle.click();
  await expect.poll(bounds).toEqual(original);
  await expect(output).toBeDisabled();
  await expect(cap).toHaveValue('12');
  await expect(cap).toBeDisabled();
  await toggle.click();
  await frame.locator('.execution-panel summary').click();
  await frame.locator('.optimize-body').evaluate(el=>el.scrollTop=el.scrollHeight);
  await expect(stop).toBeInViewport({ratio:1});
  await stop.click();
  await expect(run).toBeEnabled({timeout:30000});
  await expect(frame.locator('.execution-panel')).toHaveAttribute('data-execution','cancelled');
  await expect(status).toHaveText('最適化： 停止しました');
  await toggle.click();
  await expect(output).toBeEnabled();
  await cap.fill('2');
  await toggle.click();
  await run.click();
  await expect(frame.locator('[data-optimize-state=done]')).toBeVisible({timeout:45000});
  await expect(frame.locator('.optimize-iterations')).toContainText('2 / 2');
  await expect(frame.locator('.optimize-progress-percent')).toHaveText('100%');
  await expect(frame.locator('.execution-panel')).toHaveAttribute('data-execution','completed');
  await expect(status).toHaveText('最適化： 完了');
  await toggle.click();
  await expect.poll(bounds).toEqual(original);
  await expect(frame.locator('[data-coopt-optimize-grid]')).toHaveValue('32');
  await expect(frame.locator('input[data-coopt-ad]')).toBeChecked();
  expect(await view!.evaluate(() => (window as any).__testIdentity)).toBe('same');
  expect(await page.evaluate(() => {
    const w = window as any;
    for (let i=0; i<5; i++) w.__cooptInitMeritFunctionEditor();
    return !!w._initialTable && w._initialTable===w.meritFunctionEditor.table;
  })).toBe(true);
});

test('monitor preserves a maximized layout and the normal size on reopening', async ({page},info) => {
  const { mdi, frame, toggle, root } = await editor(page,'en',true);
  const orig = await mdi.boundingBox();
  const title = mdi.locator('.win-mdi-titlebar');
  await title.locator('button').nth(1).click();
  await expect(mdi).toHaveClass(/is-maximized/);
  const large = await mdi.boundingBox();
  await toggle.press('Space');
  await expect(mdi).not.toHaveClass(/is-maximized/);
  await expect(toggle).toHaveText('Show settings');
  await expect(frame.locator('body')).toHaveClass(/dark-mode/);
  await mdi.screenshot({path:info.outputPath('dark-en.png')});
  await toggle.press('Enter');
  await expect.poll(()=>mdi.boundingBox()).toEqual(large);
  await title.locator('button').nth(1).click();
  await expect.poll(()=>mdi.boundingBox()).toEqual(orig);
  await toggle.click();
  await title.locator('button').last().click();
  await expect(mdi).toHaveCount(0);
  await page.getByRole('menubar').getByRole('button',{name:'Optimize',exact:true}).click();
  await expect(root).toHaveAttribute('data-optimizer-view','settings');
  await expect.poll(()=>mdi.boundingBox()).toEqual(orig);
});