import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from 'js-yaml';

function workflow(file) {
  return load(readFileSync(new URL('../../.github/workflows/' + file + '.yml', import.meta.url), 'utf8'));
}

function checkPaths(ci, pages) {
  const { verified, pages: publish, web, ...others } = ci.jobs;
  const expected = ['web', ...Object.keys(others)].sort();
  for (const id of ['web', 'native', 'types', 'development', 'wasm', 'desktop']) assert.ok(expected.includes(id));
  assert.equal(verified.name, 'Co-opt verification');
  assert.equal(verified.if, 'always()');
  assert.deepEqual([...verified.needs].sort(), expected);
  const gate = verified.steps.at(-1);
  assert.equal(gate.env.RESULTS, '${{ toJSON(needs) }}');
  assert.ok(gate.run.includes(`jq -e 'length == ${expected.length} and all(.[]; .result == "success")' <<< "$RESULTS"`));
  assert.deepEqual(Object.keys(pages.on), ['workflow_call']);
  assert.equal(publish.uses, './.github/workflows/pages.yml');
  assert.deepEqual(publish.needs, ['verified', 'web']);
  for (const job of [publish, pages.jobs.deploy]) {
    assert.match(job.if, /github\.event_name == 'push'/);
    assert.match(job.if, /github\.ref == 'refs\/heads\/main'/);
  }
  assert.match(publish.if, /needs\.verified\.result == 'success'/);
  assert.equal(publish.with.artifact, '${{ needs.web.outputs.artifact }}');
  assert.equal(publish.with.download, '${{ needs.web.outputs.download }}');
  assert.ok(pages.jobs.deploy.steps.some(s => s.run?.includes('echo "$DOWNLOAD  download.html" | sha256sum --check -')));
  const upload = web.steps.findIndex(s => s.uses?.startsWith('actions/upload-pages-artifact@'));
  for (const check of ['verify:analysis:integrated', 'verify:optics -- --full', 'verify:browser', 'verify:offline', 'verify:local-api']) {
    const index = web.steps.findIndex(s => s.run?.includes(check));
    assert.ok(index >= 0 && index < upload, check + ' must precede the upload');
  }
  assert.equal(web.steps[upload].with.path, './dist');
  const deploy = pages.jobs.deploy.steps.find(s => s.uses?.startsWith('actions/deploy-pages@'));
  assert.equal(deploy.with.artifact_name, '${{ inputs.artifact }}');
  for (const id of expected) {
    assert.ok(!ci.jobs[id]['continue-on-error'], id + ' silently tolerates errors');
    assert.ok(!ci.jobs[id].steps?.some(step => step['continue-on-error']), id + ' ignores failed steps');
  }
}

test('the actual workflow gates the tested Pages artifact', () => {
  checkPaths(workflow('ci'), workflow('pages'));
});

test('dropping a required job or restoring a second deployment path is detected', () => {
  for (const change of [
    ci => ci.jobs.verified.needs.pop(),
    ci => { ci.jobs.web['continue-on-error'] = true; },
    ci => { ci.jobs.unchecked = {}; },
    (ci, pages) => { pages.on.push = {}; },
    ci => { ci.jobs.pages.with.artifact = 'latest'; },
  ]) {
    const ci = workflow('ci'), pages = workflow('pages');
    change(ci, pages);
    assert.throws(() => checkPaths(ci, pages), assert.AssertionError);
  }
});

test('both supported desktop packages must run the same checked WASM and real WebView', () => {
  const { desktop, web } = workflow('ci').jobs;
  assert.equal(desktop.uses, './.github/workflows/desktop.yml');
  assert.equal(desktop.needs, 'wasm');
  assert.equal(web.needs, 'wasm');
  assert.deepEqual(web.steps.find(s => s.uses === './.github/actions/optics').with, desktop.with);
  const job = workflow('desktop').jobs.build;
  assert.deepEqual(job.strategy.matrix.include.map(x => x.platform), ['windows-x64', 'macos-arm64']);
  assert.equal(job['runs-on'], '${{ matrix.runner }}');
  assert.equal(job.strategy['fail-fast'], false);
  assert.ok(!job['continue-on-error'] && !job.steps.some(s => s['continue-on-error']));
  assert.ok(job.steps.some(s => s.uses === './.github/actions/optics'));
  for (const check of ['build:desktop', 'check-desktop', 'verify:desktop', 'stage-desktop.mjs']) {
    assert.ok(job.steps.some(s => !s.if && s.run?.includes(check)), check);
  }
});
