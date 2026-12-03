import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({ locale: 'en-US' });

test('Help opens the current revision of the manual in another tab', async ({ page, context }) => {
  const directory = join(process.cwd(), 'public', 'manual');
  const revisions = readdirSync(directory).filter(name => /^co-opt_Manual_rev\d+\.pdf$/.test(name));
  const latest = revisions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)!;
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.locator('.win-menubar').getByRole('button', { name: 'Help', exact: true }).click();
  const link = page.getByRole('link', { name: 'Manual (PDF)' });
  const href = await link.getAttribute('href');
  expect(href?.split('/').pop()).toBe(latest);
  const destination = new URL(href!, page.url()).href;
  const [navigation] = await Promise.all([
    context.waitForEvent('response', res => res.url() === destination && res.request().isNavigationRequest()),
    context.waitForEvent('page'),
    link.click(),
  ]);
  expect(navigation.status()).toBe(200);
  const pdf = await page.request.get(destination);
  expect(pdf.ok()).toBeTruthy();
  expect((await pdf.body()).equals(readFileSync(join(directory, latest)))).toBeTruthy();
});

test('Settings changes the workspace and open analyses and persists across reload', async ({ page, context }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[src*="coopt_settings_window"]');
  const toggle = settings.getByRole('checkbox', { name: 'Enable Dark Mode' });
  const menu = page.locator('.win-menubar');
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

  const navigator = page.locator('.win-tree-rail-label');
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
  const table = page.locator('.win-mdi-content #table-system-requirements');
  await expect(table.locator('th').first()).toHaveCSS('background-color', 'rgb(34, 48, 67)');
  await expect(table.locator('select').first()).toHaveCSS('background-color', 'rgb(16, 24, 34)');
  await open('Prescription Import');
  await expect(page.locator('.win-mdi-content .literature-import-panel__step').first()).toHaveCSS('background-color', 'rgb(25, 35, 49)');
});
