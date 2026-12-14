import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from 'js-yaml';

function workflow(file) {
  return load(readFileSync(new URL('../../.github/workflows/' + file + '.yml', import.meta.url), 'utf8'));
}

function checkPaths(ci, pages) {
  const { verified, pages: publish, web, assemble, release, ...others } = ci.jobs;
  assert.ok(assemble && release);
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
  for (const check of ['verify:analysis:integrated', 'verify:optics -- --full', 'verify:browser', 'verify:offline', 'verify:local-api', 'verify:workspace-api']) {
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
  const { capture, ...restore } = desktop.with;
  assert.deepEqual(web.steps.find(s => s.uses === './.github/actions/optics').with, restore);
  assert.equal(capture, "${{ github.event_name == 'workflow_dispatch' || (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')) }}");
  const job = workflow('desktop').jobs.build;
  assert.deepEqual(job.strategy.matrix.include.map(x => x.platform), ['windows-x64', 'macos-arm64']);
  assert.equal(job['runs-on'], '${{ matrix.runner }}');
  assert.equal(job.strategy['fail-fast'], false);
  assert.ok(!job['continue-on-error'] && !job.steps.some(s => s['continue-on-error']));
  assert.ok(job.steps.some(s => s.uses === './.github/actions/optics'));
  const install = job.steps.findIndex(s => s.run?.includes('npm ci'));
  const browser = job.steps.findIndex(s => !s.if && s.run?.includes('playwright install --only-shell chromium'));
  assert.ok(install >= 0 && install < browser);
  assert.ok(browser < job.steps.findIndex(s => s.run?.includes('verify:package')));
  for (const check of ['build:desktop', 'check-desktop', 'verify:desktop', 'stage-desktop.mjs', 'package:tools', 'verify:package', 'release/record.mjs']) {
    assert.ok(job.steps.some(s => !s.if && s.run?.includes(check)), check);
  }
});

function validateDistribution(ci, desktop) {
  const { assemble, release } = ci.jobs;
  assert.equal(ci.permissions.contents, 'read');
  assert.deepEqual(ci.on.push.tags, ['v*']);
  assert.deepEqual(assemble.needs, ['verified', 'wasm']);
  assert.equal(assemble.permissions.contents, 'read');
  assert.match(assemble.if, /needs\.verified\.result == 'success'/);
  assert.match(assemble.if, /github\.event_name == 'workflow_dispatch'/);
  assert.deepEqual(release.needs, ['verified', 'assemble']);
  assert.equal(release.if, "github.repository == 'yassan8/co-opt' && github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') && needs.verified.result == 'success' && needs.assemble.result == 'success'");
  assert.deepEqual(Object.keys(ci.jobs).filter(id => ci.jobs[id].permissions?.contents === 'write'), ['release']);
  const prepare = desktop.jobs.build.steps;
  const kit = prepare.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  let last = -1;
  for (const command of ['package:tools', 'verify:package', 'build:desktop', 'check-desktop', 'verify:desktop', 'stage-desktop.mjs', 'release/record.mjs']) {
    const index = prepare.findIndex(step => !step.if && step.run?.includes(command));
    assert.ok(index > last && index < prepare.indexOf(kit), command + ' must run before upload');
    last = index;
  }
  assert.equal(kit.if, 'inputs.capture');
  for (const up of [kit, assemble.steps.at(-1)]) {
    assert.equal(up.with['retention-days'], 1);
    assert.equal(up.with['if-no-files-found'], 'error');
  }
  const download = release.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with.name, assemble.steps.at(-1).with.name);
  assert.equal(download.with['digest-mismatch'], 'error');
  assert.equal(release.steps.at(-1).env.EXPECTED_CHECKSUM, '${{ needs.assemble.outputs.checksum }}');
  assert.equal(release.steps.at(-1).run, 'node scripts/release/publish.mjs');
  assert.deepEqual(release.steps.filter(s => s.env?.GH_TOKEN), [release.steps.at(-1)]);
}

test('manual builds can assemble assets but only gated version tags can publish', () => {
  const desktop = workflow('desktop');
  validateDistribution(workflow('ci'), desktop);
  const unordered = workflow('desktop');
  const steps = unordered.jobs.build.steps;
  steps.push(...steps.splice(steps.findIndex(step => step.run?.includes('release/record.mjs')), 1));
  assert.throws(() => validateDistribution(workflow('ci'), unordered), assert.AssertionError);
  for (const change of [
    ci => { ci.jobs.assemble.permissions.contents = 'write'; },
    ci => { ci.jobs.release.if = 'always()'; },
    ci => { ci.jobs.release.needs.pop(); },
    ci => { ci.jobs.release.steps.at(-1).env.EXPECTED_CHECKSUM = 'untrusted'; },
  ]) {
    const ci = workflow('ci');
    change(ci);
    assert.throws(() => validateDistribution(ci, desktop), assert.AssertionError);
  }
});
