import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const sizes = [[1024, 768], [715, 632], [450, 575], [340, 526], [320, 458]] as const;

function layoutProblems({ catalog, open }: { catalog: boolean; open: boolean }) {
  const issues: string[] = [];
  const visible = (el: HTMLElement) => !!el.getClientRects().length && el.clientHeight > 0;
  const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(visible);
  const checkBounds = (el: HTMLElement, label: string, fitHeight = false) => {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 2) {
      issues.push(label + ' outside the available width');
    }
    if (fitHeight && (r.top < -1 || r.bottom > innerHeight + 1)) issues.push(label + ' off screen');
  };
  const [view] = all('.analysis-window-page, .render-window-page');
  if (!view) return ['view missing'];
  checkBounds(view, 'view');
  const [bar] = all('.analysis-window-commandbar,.render-window-commandbar,.scan-bar');
  if (!bar) return ['command bar missing'];
  checkBounds(bar, 'command bar', true);
  const panels = all('.execution-panel');
  if (catalog) {
    if (panels.length || !all('.analysis-reference-note').length) issues.push('expected a catalog notice');
  } else {
    if (panels.length !== 1) issues.push('expected one calculation summary');
    else checkBounds(panels[0], 'calculation summary', true);
    const [action] = all('[data-coopt-action="calculate"],button[data-coopt-action="render-3d"]');
    if (!action) issues.push('main action missing');
    else {
      checkBounds(action, 'main action', true);
      if (action.offsetHeight < 24 || action.offsetWidth < 24) issues.push('small main action');
    }
  }
  for (const field of all('.analysis-window-field,.optimize-progress-actions')) {
    checkBounds(field, field.className);
  }
  if (open) {
    const [popup] = all('.analysis-window-options__panel');
    if (!popup) return [...issues, 'options did not open'];
    checkBounds(popup, 'options', true);
    const box = popup.getBoundingClientRect();
    if (box.top < bar.getBoundingClientRect().bottom - 1) issues.push('options over command bar');
    for (const control of all('.analysis-window-options__panel :is(input, select, button, .analysis-window-field)')) {
      const r = control.getBoundingClientRect();
      if (r.left < box.left - 1 || r.right > box.right + 1) issues.push('options clip a control');
    }
    for (const el of all('.analysis-window-options > summary, [data-coopt-action="calculate"]')) {
      const r = el.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!el.contains(target)) issues.push('options cover ' + el.tagName);
    }
  }
  return issues;
}

test('every catalog view keeps the run controls and execution summary reachable', async ({page}, info) => {
  test.setTimeout(300_000);
  execFileSync(process.execPath, ['--import', 'tsx', 'diagnostics/web-commands-fixture.mjs', info.outputDir], {windowsHide:true});
  const model = JSON.parse(readFileSync(info.outputPath('singlet.json'), 'utf8'));
  await page.context().addInitScript(() => {
    // BrowserContext init scripts also run inside sandboxed external frames.
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('coopt.ui.language', 'ja');
  });
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => {
    const w = window as any;
    return w.getWASMSystem?.()?.isWASMReady && w.__loadAllDataObjectIntoApp && w.coopt?.version === 1;
  });
  const ids: string[] = await page.evaluate(async model => {
    const w = window as any;
    await w.__loadAllDataObjectIntoApp(model, {filename:'singlet.json'});
    return w.coopt.catalog().analyses.flatMap((group:any) => group.items.map((item:any) => item.value));
  }, model);
  expect(ids.length).toBeGreaterThanOrEqual(23);
  expect(new Set(ids).size).toBe(ids.length);
  for (const kind of [...ids, 'system-data', 'optimize', 'render', 'glass-map']) {
    await test.step(kind, async () => {
      const query = kind === 'optimize' || kind === 'render'
        ? 'coopt_' + kind + '_window=1' : 'coopt_analysis_window=1&coopt_analysis=' + kind;
      const [view] = await Promise.all([
        page.waitForEvent('popup'),
        page.evaluate(query => { window.open('./?' + query, '_blank'); }, query),
      ]);
      try {
        await view.waitForFunction(() => (window as any).__cooptMainReady);
        const catalog = kind === 'glass-map';
        await expect(view.locator(catalog ? '.analysis-reference-note' : '.execution-panel')).toBeVisible();
        const options = view.locator('.analysis-window-options > summary:visible').first();
        for (const [width,height] of sizes) {
          await view.setViewportSize({width,height});
          const layout = (open:boolean) => view.evaluate(layoutProblems, {catalog,open});
          await expect.poll(() => layout(false), {message:kind+' at '+width+'px',timeout:4000}).toEqual([]);
          if (await options.isVisible()) {
            await options.press('Enter');
            await expect.poll(() => layout(true), {message:kind+' options at '+width+'px',timeout:4000}).toEqual([]);
            await options.press('Enter');
            await expect(view.locator('.analysis-window-options__panel:visible')).toHaveCount(0);
          }
        }
      } catch (e) {
        await view.screenshot({path:info.outputPath(kind+'.png')}).catch(() => {});
        throw e;
      } finally {
        await view.close();
      }
    });
  }
});
