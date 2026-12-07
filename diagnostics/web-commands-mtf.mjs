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
  await page.goto(url, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => typeof window.coopt?.run === 'function', null, {timeout:60000});
  const hashes = {};
  for (const name of ['model','conditions']) {
    const res = await page.request.get(new URL('examples/mtf-comparison/'+name+'.json',url).href);
    assert.ok(res.ok(),name);
    hashes[name+'Sha256'] = createHash('sha256').update(await res.body()).digest('hex');
    assert.equal(hashes[name+'Sha256'],baseline[name+'Sha256']);
  }
  console.log('Inputs match CLI. Calculating the complete MTF series in Edge.');
  const started = Date.now();
  const result = await page.evaluate(() => window.coopt.run({op:'mtf',example:'z28-400'}));
  assert.ok(result.ok,result.error);
  const report = result.results[0].data;
  fs.mkdirSync(outputDirectory,{recursive:true});
  fs.writeFileSync(path.join(outputDirectory,'web-mtf.json'),JSON.stringify(report));
  assert.deepEqual(report.conditions,baseline.conditions);
  assert.deepEqual(report.resolvedSpectra,baseline.resolvedSpectra);
  const key = r => JSON.stringify([r.configurationId,r.imageHeightMm,r.method,r.spectrum,r.pupilGrid,r.frequencyLpMm]);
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
  const summary={...hashes,browser:browser.version(),elapsedSeconds:(Date.now()-started)/1000,
    rows:report.records.length,comparedValues,maximumAbsoluteError,absoluteTolerance:tolerance,byConfiguration,passed:maximumAbsoluteError<=tolerance};
  fs.writeFileSync(path.join(outputDirectory,'mtf-parity.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(summary); assert.ok(summary.passed);
} finally { await browser.close(); }
