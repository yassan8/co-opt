import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

test.use({ locale: 'en-US' });

for (const [edition, label] of [['JA', 'Manual (日本語)'], ['EN', 'Manual (ENG)']]) {
  test('Help opens the current ' + edition + ' manual in another tab', async ({ page, context }) => {
    const directory = join(process.cwd(), 'public', 'manual');
    const revisions = readdirSync(directory).filter(name => new RegExp('^co-opt_Manual_' + edition + '_rev[0-9]+[.]pdf$').test(name));
    const latest = revisions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)!;
    await page.goto('./', { waitUntil: 'domcontentloaded' });
    await page.locator('.win-menubar').getByRole('button', { name: 'Help', exact: true }).click();
    const link = page.getByRole('link', { name: label, exact: true });
    const href = await link.getAttribute('href');
    expect(href?.split('/').pop()).toBe(latest);
    const destination = new URL(href!, page.url()).href;
    const [response] = await Promise.all([
      context.waitForEvent('response', res => res.url() === destination && res.request().isNavigationRequest()),
      context.waitForEvent('page'),
      link.click(),
    ]);
    expect(response.status()).toBe(200);
    const pdf = await page.request.get(destination);
    expect((await pdf.body()).equals(readFileSync(join(directory, latest)))).toBeTruthy();
  });
}

test('navigator uses a single arrow to expand and collapse', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  const navigator = page.getByRole('complementary', { name: 'Workspace navigator' });
  const open = navigator.getByRole('button', { name: 'Open navigator', expanded: false });
  const close = navigator.getByRole('button', { name: 'Collapse navigator', expanded: true });

  async function checkArrow(button: typeof open, pointsRight: boolean) {
    const arrow = button.locator('svg path');
    await expect(arrow).toBeVisible();
    const geometry = await arrow.evaluate(element => {
      const path = element as SVGPathElement;
      const frame = path.closest('button')!.getBoundingClientRect();
      const bounds = path.getBoundingClientRect();
      const tail = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!);
      return {
        offsetY: (bounds.top + bounds.bottom - frame.top - frame.bottom) / 2,
        pointsRight: tail.x < bounds.left + bounds.width / 2,
      };
    });
    expect(Math.abs(geometry.offsetY)).toBeLessThan(0.5);
    expect(geometry.pointsRight).toBe(pointsRight);
  }

  await expect(navigator.getByRole('button')).toHaveCount(1);
  await expect(navigator).toHaveText('');
  await checkArrow(open, true);
  await open.click();
  await checkArrow(close, false);
  await expect(navigator.getByText('Workspace', { exact: true })).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await close.press('Enter');
  await expect(navigator).toHaveText('');
  await expect(open).toBeFocused();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await checkArrow(open, true);
});

test('creates and selects a named configuration, then opens Optimize directly', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  const rail = page.getByRole('button', { name: 'Open navigator', expanded: false });
  if (await rail.isVisible()) await rail.click();
  const group = page.locator('.win-tree-group-label', { hasText: 'Workspace' });
  if ((await group.innerText()).includes('▸')) await group.click();
  await page.locator('.win-tree-leaf').filter({ hasText: /^Design Intent$/ }).click();
  await page.getByRole('button',{name:'Configuration comparison',exact:true}).click();
  const panel = page.locator('.win-mdi-window--configuration');
  const rows = panel.locator('.config-order-row');
  const count = await rows.count();
  const originalId = await panel.locator('.config-order-row.active').getAttribute('data-config-id');
  // The configuration editor must also work when the source editor has not mounted.
  const sourceSnapshot = () => page.evaluate(() => {
    const state = (window as any).__cooptSystemConfig;
    const active = state.configurations.find((config: {id: string | number}) => String(config.id) === String(state.activeConfigId));
    return active.sourceSets.map((set: {rows: unknown[]}) => set.rows);
  });
  const originalSources = await sourceSnapshot();
  expect(originalSources.flat().length).toBeGreaterThan(0);
  await page.evaluate(() => { (window as any).tableSource = undefined; });
  await panel.locator('#add-config-btn').click();
  const name = panel.getByRole('textbox', {name: 'Configuration name'});
  await name.fill('Comparison design');
  await name.press('Enter');
  await expect(rows).toHaveCount(count + 1);
  await expect(panel.locator('.config-order-row.active .config-order-name')).toHaveText(/^Comparison design\s*★?$/);
  expect(await sourceSnapshot()).toEqual(originalSources);
  await panel.locator('[data-config-id="' + originalId + '"]').click();
  await expect(panel.locator('.config-order-row.active')).toHaveAttribute('data-config-id', originalId!);
  await page.locator('.win-menubar').getByRole('button', {name: 'Optimize', exact: true}).click();
  await expect(page.frameLocator('iframe[src*="coopt_optimize_window"]').getByRole('button', {name: 'Run', exact: true})).toBeVisible();
});

test('Settings changes the workspace and open analyses and persists across reload', async ({ page, context }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[src*="coopt_settings_window"]');
  const toggle = settings.getByRole('checkbox', { name: 'Enable Dark Mode' });
  const menu = page.locator('.win-menubar');
  const themeLink = page.locator('link#coopt-theme');
  const themeUrl = new URL((await themeLink.getAttribute('href'))!, page.url());
  const stylesheet = await page.request.get(themeUrl.href);
  expect(stylesheet.ok()).toBeTruthy();
  const revision = createHash('sha256').update(await stylesheet.body()).digest('hex').slice(0, 16);
  expect(themeUrl.searchParams.get('v')).toBe(revision);
  const light = await menu.evaluate(element => getComputedStyle(element).backgroundColor);

  const psf = await context.newPage();
  await psf.goto('?coopt_analysis_window=1&coopt_analysis=psf', { waitUntil: 'domcontentloaded' });
  const options = psf.getByText('Options', { exact: true });
  await options.click();
  await toggle.check();
  await expect(menu).toHaveCSS('background-color', 'rgb(25, 35, 49)');
  await expect(settings.locator('body')).toHaveClass(/dark-mode/);
  await expect(psf.locator('.analysis-window-options__panel')).toHaveCSS('background-color', 'rgb(25, 35, 49)');
  await expect(options).toBeVisible();
  await psf.reload({ waitUntil: 'domcontentloaded' });
  await expect(psf.locator('body')).toHaveClass(/dark-mode/);

  await toggle.uncheck();
  await expect(menu).toHaveCSS('background-color', light);
  await expect(psf.locator('body')).not.toHaveClass(/dark-mode/);
});

test('dark mode paints the contents of the workspace editors', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[src*="coopt_settings_window"]');
  await settings.getByRole('checkbox', { name: 'Enable Dark Mode' }).check();

  const navigator = page.getByRole('button', { name: 'Open navigator', expanded: false });
  if (await navigator.isVisible()) await navigator.click();
  const group = page.locator('.win-tree-group-label', { hasText: 'Workspace' });
  if ((await group.innerText()).includes('▸')) await group.click();
  const open = (name: string) => page.locator('.win-tree-leaf').getByText(name, { exact: true }).or(
    page.locator('.win-tree-leaf').filter({ hasText: new RegExp('^' + name + '$') })
  ).first().click();
  await open('Source');
  await expect(page.locator('.win-mdi-content #table-source thead').first()).toHaveCSS('background-color', 'rgb(34, 48, 67)');
  await open('Field');
  await expect(page.locator('.win-mdi-content #table-object thead').first()).toHaveCSS('background-color', 'rgb(34, 48, 67)');
  await open('Requirements');
  await page.getByRole('button',{name:'Add requirement',exact:true}).click();
  const table = page.locator('.win-mdi-content #table-system-requirements');
  await expect(table.locator('th').first()).toHaveCSS('background-color', 'rgb(34, 48, 67)');
  await expect(table.locator('select').first()).toHaveCSS('background-color', 'rgb(16, 24, 34)');
  await open('Patent Data Import (Beta)');
  await expect(page.locator('.win-mdi-content .literature-import-panel__step').first()).toHaveCSS('background-color', 'rgb(25, 35, 49)');
  const patent = page.locator('.win-mdi-content .literature-import-panel__step').first();
  await patent.locator('summary').click();
  await expect(patent.locator('textarea')).toHaveCSS('background-color', 'rgb(34, 48, 67)');
  await open('System Console');
  const consoleWindow = page.locator('.win-mdi-window').filter({has: page.locator('.win-mdi-title', {hasText: 'System Console'})}).first();
  await expect(consoleWindow).toBeVisible();
  const lightSurfaces = await consoleWindow.locator('.win-mdi-content').evaluate(element =>
    [element, ...element.querySelectorAll('div, form, input, textarea')].filter(node => {
      if (!(node instanceof HTMLElement) || !node.offsetWidth || !node.offsetHeight) return false;
      const rgb = getComputedStyle(node).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      return rgb && Math.min(...rgb.slice(1).map(Number)) >= 184;
    }).map(node => node.className)
  );
  expect(lightSurfaces).toEqual([]);
});
