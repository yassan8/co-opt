import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const triplet = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json', 'utf8'));
const ready = (page: Page) => page.waitForFunction(() =>
  window.getWASMSystem?.()?.isWASMReady && window.__cooptMainReady && window.__cooptCanSaveForUpdate?.());

async function open(page: Page, load = true) {
  await page.goto('./?v=previous&coopt_analytics=off&keep=1#workspace', { waitUntil: 'domcontentloaded' });
  await ready(page);
  if (load) {
    await page.evaluate(m => window.__loadAllDataObjectIntoApp(m, {filename: 'working.json'}), triplet);
    await ready(page);
  }
}

async function announce(page: Page) {
  await page.route('**/*__coopt_vcheck*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/name="coopt-build" content="[\da-f]+"/,
      'name="coopt-build" content="feef123456789abc"');
    await route.fulfill({ response, body });
  });
}

async function check(page: Page) {
  await page.getByRole('menubar').getByRole('button', {name:'Help', exact:true}).click();
  await page.getByRole('button', {name:'Check for updates…'}).click();
  return page.getByRole('dialog', {name:'co-opt update'});
}

async function accept(page: Page) {
  await page.getByRole('dialog', {name:'co-opt update'}).getByRole('button', {name:'OK', exact:true}).click();
  await page.waitForURL(url => url.searchParams.get('v') !== 'previous', {waitUntil:'domcontentloaded',timeout:30_000});
  await ready(page);
}

test('update preserves the current tab, edits and unrun optimizer settings, and refreshes only application code', async ({page,context}) => {
  const dialogs: string[] = [];
  page.on('dialog', async d => {dialogs.push(d.type()); await d.accept();});
  await announce(page);
  await open(page);
  const nav = page.getByRole('button', {name:/^Open navigator$/i});
  if (await nav.isVisible()) await nav.click();
  await page.locator('.win-tree-leaf').filter({hasText:/^(Requirements|Targets)$/}).first().click();
  await page.waitForFunction(() => !!window.systemRequirementsEditor);
  await page.getByRole('menubar').getByRole('button', {name:'Optimize',exact:true}).click();
  const frame = page.frameLocator('iframe[data-coopt-window="optimize"]');
  await frame.locator('[data-coopt-optimize-iterations]').fill('17');
  await frame.locator('[data-coopt-optimize-grid]').selectOption('16');
  await expect(frame.locator('[data-coopt-optimize-method]')).toHaveValue('kkt-sqp');
  expect(await frame.locator('body').evaluate(el => !!el.ownerDocument.defaultView?.__cooptVersionWatcherInstalled)).toBe(false);
  const other = await context.newPage();
  await open(other, false);
  await other.evaluate(() => sessionStorage.setItem('lastPsfError','other-tab'));
  await page.bringToFront();
  await page.evaluate(async () => {
    localStorage.setItem('coopt.darkMode','true');
    localStorage.setItem('coopt.optimization.debug','true');
    localStorage.setItem('coopt.forceInfinitePupilMode','false');
    localStorage.setItem('unrelated.preference', 'keep');
    sessionStorage.setItem('unrelated.document', 'keep');
    for (const area of [sessionStorage, localStorage]) {
      area.setItem('lastPsfError', 'obsolete');
      area.setItem('lastWavefrontSnapshot', 'obsolete');
      area.setItem('lastPsfMeta', 'obsolete');
    }
    const cache = await caches.open('shared');
    for (const url of ['./assets/old.js', './rust-wasm/pkg/old.wasm', './model.json', '/elsewhere/assets/old.js']) {
      await cache.put(url, new Response('unrelated'));
    }
    const rows = window.systemRequirementsEditor.getData();
    rows[0] = {...rows[0], weight:3.25, target:49.917, current:98765432, _contribution:98765432};
    window.systemRequirementsEditor.setData(rows);
  });
  const prompt = await check(page);
  await expect(prompt).toContainText('recommend clearing the calculation cache');
  const wasm = page.waitForResponse(r => r.url().endsWith('.wasm') && r.request().resourceType() === 'fetch');
  await accept(page);
  expect((await wasm).ok()).toBe(true);
  const url = new URL(page.url());
  expect(url.searchParams.get('keep')).toBe('1');
  expect(url.hash).toBe('#workspace');
  expect(url.searchParams.has('__coopt_vcheck')).toBe(false);
  expect(dialogs).toEqual([]);
  const after = await page.evaluate(async () => {
    const cfg = window.loadSystemConfigurations();
    const cache = await caches.open('shared');
    return {
      name:cfg.configurations[0].name, fields:cfg.configurations[0].object.length,
      requirement:cfg.systemRequirements[0], run:cfg.optimizationRules.runSettings,
      settings:['coopt.darkMode','coopt.optimization.debug','coopt.forceInfinitePupilMode',
        'coopt.analytics.disabled','unrelated.preference'].map(k => localStorage.getItem(k)),
      other:sessionStorage.getItem('unrelated.document'),
      old:[sessionStorage,localStorage].some(area =>
        ['lastPsfError','lastWavefrontSnapshot','lastPsfMeta'].some(k => area.getItem(k) === 'obsolete')),
      pending:sessionStorage.getItem('coopt.refreshCalculations.v1'),
      cache:(await cache.keys()).map(r => new URL(r.url).pathname).sort(),
    };
  });
  expect(after.name).toBe(triplet.configurations.configurations[0].name);
  expect(after.fields).toBe(8);
  expect(after.run).toMatchObject({method:'kkt-sqp',maxIterations:17,grid:16});
  expect(after.requirement).toMatchObject({weight:3.25, target:49.917});
  expect(after.requirement.current).not.toBe(98765432);
  expect(after.requirement._contribution).not.toBe(98765432);
  expect(after.settings).toEqual(['true','true','false','1','keep']);
  expect(after.other).toBe('keep');
  expect(after.old).toBe(false);
  expect(after.pending).toBeNull();
  expect(after.cache).toEqual(['/co-opt/model.json','/elsewhere/assets/old.js']);
  expect(await other.evaluate(() => sessionStorage.getItem('lastPsfError'))).toBe('other-tab');
});

test('automatic notice waits for an idle workbench, cancel keeps results and Help allows retry', async ({page}) => {
  await page.clock.install();
  await announce(page);
  await open(page);
  await page.clock.runFor(1500);
  await page.evaluate(() => {
    sessionStorage.setItem('lastPsfError','keep');
    window.__cooptOptimizerIsRunning = true;
  });
  const prompt = page.getByRole('dialog',{name:'co-opt update'});
  await page.clock.fastForward(31_000);
  await expect(prompt).toHaveCount(0);
  await page.evaluate(() => { window.__cooptOptimizerIsRunning = false; });
  await page.clock.fastForward(31_000);
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button',{name:'Cancel'}).click();
  await page.clock.fastForward(301_000);
  await expect(prompt).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('v')).toBe('previous');
  expect(await page.evaluate(() => sessionStorage.getItem('lastPsfError'))).toBe('keep');
  await expect(await check(page)).toContainText('A new version');
});

test('latest version can clear stale results without resetting the project', async ({page}) => {
  await open(page);
  await page.evaluate(() => sessionStorage.setItem('lastPsfError','obsolete'));
  await expect(await check(page)).toContainText('latest version');
  await accept(page);
  expect(await page.evaluate(() => sessionStorage.getItem('lastPsfError'))).toBeNull();
  expect(await page.evaluate(() => window.loadSystemConfigurations().systemRequirements.length)).toBe(4);
});

test('a truncated WASM response or a full tab store never triggers a reload', async ({page}) => {
  await open(page);
  const name = await page.evaluate(() => {
    sessionStorage.setItem('lastPsfError','keep');
    return window.getActiveConfiguration().name;
  });
  const broken = '**/*.wasm';
  await page.route(broken, route => route.fulfill({contentType:'application/wasm',body:Buffer.from([0,97,115,109,1])}));
  const prompt = await check(page);
  const ok = prompt.getByRole('button',{name:'OK',exact:true});
  await ok.click();
  await expect(prompt).toContainText('Could not load the update');
  await prompt.locator('footer').getByRole('button',{name:'Close'}).click();
  await page.unroute(broken);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key,value) {
      if (this === sessionStorage && key === 'systemConfigurations') throw new DOMException('full','QuotaExceededError');
      write.call(this,key,value);
    };
  });
  await check(page);
  await ok.click();
  await expect(prompt).toContainText('Cannot preserve the current design');
  expect(new URL(page.url()).searchParams.get('v')).toBe('previous');
  expect(await page.evaluate(() => sessionStorage.getItem('lastPsfError'))).toBe('keep');
  expect(await page.evaluate(() => window.getActiveConfiguration().name)).toBe(name);
});

test('opening a tab from an older build drops derived fields before reading its design', async ({page}) => {
  page.on('dialog', d => d.accept());
  await open(page);
  const fields = await page.evaluate(() => {
    const cfg = window.loadSystemConfigurations();
    const rows = cfg.systemRequirements;
    rows[0] = {...rows[0], weight:2.75, current:7623456, score:7623456,
      _violation:7623456, _contribution:7623456, status:'stale'};
    // Previous releases had no build stamp. Their unload handlers can
    // still write final results after the user has accepted the update.
    window.addEventListener('beforeunload', () => {
      sessionStorage.removeItem('coopt.calculationBuild.v1');
      sessionStorage.setItem('systemConfigurations',JSON.stringify(cfg));
      sessionStorage.setItem('systemRequirementsData',JSON.stringify(rows));
      sessionStorage.setItem('coopt.optimizeProgress','stale');
      sessionStorage.setItem('coopt.optimizeRowsSync','stale');
      sessionStorage.setItem('lastWavefrontSnapshot','stale');
    });
    return window.getActiveConfiguration().object.map((r:any) => r.yHeightAngle);
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await ready(page);
  const result = await page.evaluate(() => ({
    row:window.loadSystemConfigurations().systemRequirements[0],
    fields:window.getActiveConfiguration().object.map((r:any) => r.yHeightAngle),
    stale:['coopt.optimizeProgress','coopt.optimizeRowsSync','lastWavefrontSnapshot']
      .filter(k => sessionStorage.getItem(k) === 'stale'),
    version:sessionStorage.getItem('coopt.calculationBuild.v1'),
  }));
  expect(result.fields).toEqual(fields);
  expect(result.row.weight).toBe(2.75);
  expect(Object.values(result.row)).not.toContain(7623456);
  expect(result.row.status).not.toBe('stale');
  expect(result.stale).toEqual([]);
  expect(result.version).toBeTruthy();
});
