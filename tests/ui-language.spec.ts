import { test, expect } from '@playwright/test';

test.use({ locale: 'en-US' });

test('language follows Settings across the workspace, an open analysis and reload', async ({ page, context }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.frameLocator('iframe[src*="coopt_settings_window"]');
  const language = settings.locator('#ui-language');
  await expect(language).toHaveValue('en');

  const psf = await context.newPage();
  await psf.goto('?coopt_analysis_window=1&coopt_analysis=psf', { waitUntil: 'domcontentloaded' });
  await expect(psf.getByText('Options', { exact: true })).toBeVisible();
  await language.selectOption('ja');
  await expect(page.getByRole('button', { name: 'ファイル', exact: true }).first()).toBeVisible();
  await expect(settings.getByText('表示言語', { exact: true })).toBeVisible();
  await expect(psf.getByText('オプション', { exact: true })).toBeVisible();
  await expect(psf.locator('html')).toHaveAttribute('lang', 'ja');

  await psf.reload({ waitUntil: 'domcontentloaded' });
  await expect(psf.getByText('オプション', { exact: true })).toBeVisible();
  await language.selectOption('en');
  await expect(page.getByRole('button', { name: 'File', exact: true }).first()).toBeVisible();
  await expect(psf.getByText('Options', { exact: true })).toBeVisible();
  await expect(psf.locator('html')).toHaveAttribute('lang', 'en');
});
