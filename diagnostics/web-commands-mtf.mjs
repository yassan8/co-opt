import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const [url, baselinePath, outputDirectory] = process.argv.slice(2);
if (!outputDirectory) throw Error('Usage: node diagnostics/web-commands-mtf.mjs URL CLI_mtf.json OUTPUT_DIR');
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const address = new URL(route.request().url());
    return address.protocol === 'blob:' || address.origin === new URL(url).origin ? route.continue() : route.abort();
  });
  const panelUrl = new URL(url);
  panelUrl.searchParams.set('commands','');
  await page.goto(panelUrl.href, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => typeof window.coopt?.run === 'function', null, {timeout:60000});
  // Keep the reference inputs in the test suite, outside the Web distribution.
  const hashes = {};
  const request = {op:'mtf'};
  for (const name of ['model','conditions']) {
    const bytes = fs.readFileSync(new URL('../tests/fixtures/mtf-comparison/'+name+'.json',import.meta.url));
    request[name] = JSON.parse(bytes.toString('utf8'));
    hashes[name+'Sha256'] = createHash('sha256').update(bytes).digest('hex');
    assert.equal(hashes[name+'Sha256'],baseline[name+'Sha256']);
  }
  console.log('Inputs match CLI. Calculating the complete MTF series in Edge.');
  const input = page.locator('#coopt-json-request');
  const run = page.locator('#coopt-json-run');
  const resultBox = page.locator('#coopt-json-result');
  await input.fill(JSON.stringify(request));
  const waitForProgress = () => page.waitForFunction(() => {
    const p = document.querySelector('.command-json progress');
    return p?.value > 0 && p.value < p.max && {completed:p.value, total:p.max};
  }, null, {timeout:120000});
  const waitForResult = () => page.waitForFunction(() => {
    return !document.querySelector('#coopt-json-run')?.disabled &&
      document.querySelector('#coopt-json-result')?.value.length > 0;
  }, null, {timeout:900000});
  await run.click();
  await waitForProgress();
  await page.locator('#coopt-json-cancel').click();
  await waitForResult();
  const cancelled = JSON.parse(await resultBox.inputValue());
  assert.ok(!cancelled.ok && /cancelled/i.test(cancelled.error), cancelled.error);
  const started = Date.now();
  await run.click();
  const firstProgress = await (await waitForProgress()).jsonValue();
  assert.equal(firstProgress.total,226);
  await waitForResult();
  const finished = Date.now();
  const result = JSON.parse(await resultBox.inputValue());
  assert.ok(await run.isEnabled());
  assert.ok(!(await page.locator('.command-json progress').count()));
  const panelStatus = await page.locator('.command-json [role=status]').innerText();
  assert.ok(result.ok,result.error);
  const report = result.results[0].data;
  fs.mkdirSync(outputDirectory,{recursive:true});
  fs.writeFileSync(path.join(outputDirectory,'web-mtf.json'),JSON.stringify(report));
  assert.deepEqual(report.conditions,baseline.conditions);
  assert.deepEqual(report.resolvedSpectra,baseline.resolvedSpectra);
  const key = r => JSON.stringify([r.configurationId,r.imageHeightMm,r.method,r.spectrum,r.pupilGrid,r.frequencyLpMm]);
  assert.deepEqual(report.records.map(key), baseline.records.map(key));
  const expected = new Map(baseline.records.map(row=>[key(row),row]));
  assert.equal(expected.size,baseline.records.length);
  assert.equal(report.records.length,expected.size);
  const tolerance=1e-9;
  let maximumAbsoluteError=0, comparedValues=0;
  const byConfiguration = {};
  for (const row of report.records) {
    const k=key(row), ref=expected.get(k);
    assert.ok(ref,k); expected.delete(k);
    assert.ok(Math.abs(row.fieldAngleDeg-ref.fieldAngleDeg)<1e-10,k);
    const group=(byConfiguration[row.configurationId] ??= {comparedValues:0,maximumAbsoluteError:0});
    for (const axis of ['sagittal','tangential']) {
      assert.ok(Number.isFinite(row[axis]) && Number.isFinite(ref[axis]),k+' '+axis);
      const error=Math.abs(row[axis]-ref[axis]);
      group.comparedValues++; group.maximumAbsoluteError=Math.max(group.maximumAbsoluteError,error);
      maximumAbsoluteError=Math.max(maximumAbsoluteError,error); comparedValues++;
    }
  }
  assert.equal(expected.size,0);
  const summary={...hashes,browser:browser.version(),elapsedSeconds:(finished-started)/1000, firstProgress, panelStatus, cancelledAndRetried:true,
    rows:report.records.length,comparedValues,maximumAbsoluteError,absoluteTolerance:tolerance,byConfiguration,passed:maximumAbsoluteError<=tolerance};
  fs.writeFileSync(path.join(outputDirectory,'mtf-parity.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(summary); assert.ok(summary.passed);
} finally { await browser.close(); }
