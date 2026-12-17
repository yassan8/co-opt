import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { latestApi, releaseFiles, releases, checksumsFile } from '../src/distribution/release.mjs';

test('the tab uses the square iris from the manual logo with a content revision', async ({page,request}) => {
  await page.goto('./',{waitUntil:'domcontentloaded'});
  const icon = page.locator('link[rel~="icon"]');
  await expect(icon).toHaveCount(1);
  const url = new URL(await icon.evaluate((link:HTMLLinkElement)=>link.href));
  expect(url.pathname).toBe(new URL('manual/co-opt-tab.svg',page.url()).pathname);
  const response = await request.get(url.toString());
  expect(response.headers()['content-type']).toContain('image/svg+xml');
  const logo = await response.body();
  expect(logo.toString()).toContain('viewBox="12.5 25 110 110"');
  expect(logo.toString()).toContain('data-part="iris"');
  expect(url.searchParams.get('v')).toBe(createHash('sha256').update(logo).digest('hex').slice(0,16));
  await page.goto('./manual/ja/index.html');
  const manual = await page.locator('link[rel~="icon"]').evaluate((link:HTMLLinkElement)=>link.href);
  expect(new URL(manual).pathname).toBe(url.pathname);
  expect(await (await request.get(manual)).body()).toEqual(logo);
  await expect(page.locator("img.manual-logo").first()).toHaveAttribute("src",/co-opt-logo\.svg$/);
});

const tag = 'v1.2.3';
const files = [...releaseFiles(tag.slice(1)), checksumsFile];
function published() {
  return {
    tag_name: tag, draft: false, prerelease: false,
    assets: files.map(name => ({ name, size: 17483520, state: 'uploaded',
      browser_download_url: releases + '/download/' + tag + '/' + name,
      digest: 'sha256:' + 'a'.repeat(64) })),
  };
}

test('Help opens a separate downloads page and preserves the workspace', async ({ page, context }) => {
  await context.route(latestApi, route => route.fulfill({ status: 404, json: {} }));
  await page.goto('./', {waitUntil:'domcontentloaded'});
  await page.locator('.win-menubar').getByRole('button', { name: 'Help', exact: true }).click();
  const link = page.getByRole('link', { name: /Downloads \(Desktop/ });
  await expect(link).toHaveAttribute('href', '/co-opt/download/?lang=en');
  await expect(link).toHaveAttribute('rel', /noopener/);
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await expect(tab.locator('.notice')).toHaveAttribute('data-state','waiting');
  await expect(tab.getByRole('heading', { name:'Downloads' })).toBeVisible();
  await expect(tab.locator('a.download')).toHaveCount(0);
  await expect(tab.locator('#desktop .action a')).toHaveAttribute('href','../');
  expect(await tab.evaluate(() => 'coopt' in window)).toBe(false);
  await expect(page.locator('.win-menubar')).toBeVisible();
});

test('the published set follows OS and language and fits small displays', async ({ page }) => {
  await page.route(latestApi, route => route.fulfill({ json: published() }));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('./download/?lang=ja&os=windows-x64');
  await expect(page.locator('.notice')).toHaveAttribute('data-state','available');
  await expect(page.locator('#desktop a.download')).toHaveAttribute('href', /windows-x64-setup\.exe$/);
  await expect(page.locator('#tools a.download')).toHaveAttribute('href', /cli-mcp-1\.2\.3-windows-x64\.zip$/);
  await page.locator('label').filter({hasText: 'Apple Silicon'}).click();
  await expect(page.locator('#desktop a.download')).toHaveAttribute('href', /desktop-1\.2\.3-macos-arm64\.zip$/);
  await expect(page.locator('#tools a.download')).toHaveAttribute('href', /cli-mcp-1\.2\.3-macos-arm64\.zip$/);
  await page.locator('#tools summary').click();
  await expect(page.locator('#tools code')).toContainText('a'.repeat(64));
  await expect(page.locator('#checksums')).toHaveAttribute('href', releases + '/download/' + tag + '/' + checksumsFile);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#language').click();
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await expect(page.locator('#desktop a.download')).toHaveAttribute('href', /macos-arm64\.zip$/);
  expect(await page.evaluate(() => document.querySelectorAll('script[src*="/main-"],script[src*="/app-"]').length)).toBe(0);
});

test('a failed lookup or incomplete release never offers stale downloads', async ({ page }) => {
  const invalid = published();
  invalid.assets[1].browser_download_url = 'https://example.org/untrusted.zip';
  let count = 0;
  await page.route(latestApi, route => {
    count++;
    if (count === 1) return route.fulfill({ status: 403 });
    return route.fulfill({ json: count === 2 ? invalid : published() });
  });
  await page.goto('./download/?lang=ja');
  for (const attempt of [1, 2]) {
    await expect.poll(() => count).toBe(attempt);
    await expect(page.locator('.notice')).toHaveAttribute('data-state','unavailable');
    await expect(page.locator('a.download')).toHaveCount(0);
    await expect(page.locator('#history')).toHaveAttribute('href',releases);
    await page.getByRole('button',{name:'再試行'}).click();
  }
  await expect(page.locator('a.download')).toHaveCount(2);
  await expect(page.locator('a[href*="example.org"]')).toHaveCount(0);
});
