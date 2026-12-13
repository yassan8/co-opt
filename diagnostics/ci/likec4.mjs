import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const source = readFileSync('documentation/architecture/co-opt.c4', 'utf8');
const ids = [...source.matchAll(/^\s*view\s+(\w+)[^{\n]*\{/gm)].map(match => match[1]);
const views = [...source.matchAll(/^\s*view\s+(\w+)[^{\n]*\{\s*title\s+'([^']+)'/gm)];
assert.deepEqual(views.map(match => match[1]), ids, 'Each view needs a title');
for (const id of ['index', 'automationFlow', 'priorities', 'ciToday', 'implemented', 'instructions']) {
  assert.ok(ids.includes(id), 'Missing architecture view: ' + id);
}
const url = pathToFileURL('tools/development/generated/likec4/index.html').href;
const browser = await chromium.launch({
  headless: true,
  channel: process.platform === 'win32' && process.env.COOPT_CHROMIUM !== '1' ? 'msedge' : undefined,
});
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 930 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [, id, title] of views) {
    await page.goto(url + '#/view/' + id + '/');
    await page.waitForFunction(title => document.body.innerText.includes(title)
      && document.querySelectorAll('.react-flow__node').length > 0, title, { timeout: 15000 });
    await page.locator('.react-flow__node').first().waitFor({ state: 'visible', timeout: 10000 });
    assert.deepEqual(errors, [], id + ': diagram rendering error');
    console.log('LikeC4 offline: ' + id + ' — ' + title);
  }
  console.log(views.length + ' diagrams verified');
} finally {
  await browser.close();
}
