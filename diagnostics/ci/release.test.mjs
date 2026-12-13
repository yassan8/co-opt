import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetsFor, platforms } from '../../src/distribution/assets.mjs';
import { releases, checksumsFile } from '../../src/distribution/release.mjs';
import { sha, releaseVersion, releaseTag, record, verifyKit, assemble, readUpload } from '../../scripts/release/manifest.mjs';
import { publish, repo } from '../../scripts/release/publisher.mjs';

const info = { version: releaseVersion, commit: 'a'.repeat(40), engine: 'b'.repeat(64) };
const env = {
  GITHUB_SHA: info.commit, GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/' + releaseTag,
};
function setup() {
  mkdirSync('.tmp/verify-packages', { recursive: true });
  const root = mkdtempSync('.tmp/verify-packages/manifest-');
  const input = join(root, 'incoming'), output = join(root, 'release');
  for (const os of platforms) {
    const dir = join(input, 'co-opt-' + os);
    mkdirSync(dir, { recursive: true });
    for (const name of Object.values(assetsFor(info.version, os))) writeFileSync(join(dir, name), name);
    writeFileSync(join(dir, 'verification.json'), JSON.stringify(record(dir, os, info)));
  }
  return { input, output };
}

test('assembly rejects a mixed commit, a changed optical engine, extra files or an altered ZIP', () => {
  const { input, output } = setup();
  const hash = assemble(input, output, info);
  const files = readUpload(output, hash);
  assert.equal(files.size, 5);
  assert.equal(files.get(checksumsFile).toString().trim().split('\n').length, 4);
  assert.throws(() => readUpload(output, '0'.repeat(64)));
  const mac = assetsFor(info.version, 'macos-arm64').tools;
  writeFileSync(join(output, mac), 'modified download');
  assert.throws(() => readUpload(output, hash), /Unexpected package bytes/);
  for (const field of ['engine', 'commit']) {
    assert.throws(() => assemble(input, output, { ...info, [field]: 'other' }), /digest or commit/);
  }
  const dir = join(input, 'co-opt-macos-arm64');
  assert.equal(verifyKit(dir, 'macos-arm64', info).platform, 'macos-arm64');
  writeFileSync(join(dir, 'unplanned.txt'), 'confidential');
  assert.throws(() => verifyKit(dir, 'macos-arm64', info), /unplanned/);
  assert.throws(() => assemble(input, output, info), /unplanned/);
  writeFileSync(join(dir, mac), 'modified build');
  assert.throws(() => assemble(input, output, info), /digest or commit/);
});

function simulate(options = {}) {
  const writes = [], uploaded = [];
  let tagReads = 0;
  const request = async (method, path, body) => {
    if (method !== 'GET') writes.push([method, path, body]);
    if (path === '') return { id: 1017121613, default_branch: 'main', visibility: 'public', archived: false };
    if (path.startsWith('/git/ref/')) {
      tagReads++;
      return { object: options.annotated ? { type: 'tag', sha: '1'.repeat(40) } :
        { type: 'commit', sha: options.move === tagReads ? 'd'.repeat(40) : info.commit } };
    }
    if (path.startsWith('/git/tags/')) return { object: { type: 'commit', sha: info.commit } };
    if (path.startsWith('/actions/')) return { workflow_runs: [
      { event: 'push', head_branch: 'main', conclusion: options.ci ?? 'success', head_sha: info.commit },
    ] };
    if (path.startsWith('/releases?')) return options.prior ?? [];
    if (path === '/releases' && method === 'POST') {
      assert.equal(body.draft, true);
      return { id: 10, ...body };
    }
    if (path.startsWith('/releases/10/assets?')) {
      const name = decodeURIComponent(path.split('=')[1]);
      const asset = {
        name, size: body.length, digest: 'sha256:' + sha(body), state: 'uploaded',
        browser_download_url: releases + '/download/' + releaseTag + '/' + name,
      };
      uploaded.push(asset);
      return options.badUpload ? { ...asset, digest: 'sha256:' + '0'.repeat(64) } : asset;
    }
    assert.equal(path, '/releases/10');
    return { draft: method !== 'PATCH', prerelease: false, tag_name: releaseTag,
      assets: options.lost ? uploaded.slice(1) : uploaded };
  };
  return { writes, request };
}

test('only a verified tag can publish, after the draft contains exactly the checked bytes', async () => {
  const { input, output } = setup();
  const files = readUpload(output, assemble(input, output, info));
  for (const annotated of [false, true]) {
    const sim = simulate({ annotated });
    assert.equal(await publish(env, files, sim.request), releases + '/tag/' + releaseTag);
    assert.deepEqual(sim.writes.map(w => w[0]), [...Array(6).fill('POST'), 'PATCH']);
    assert.deepEqual(sim.writes.at(-1)[2], {draft:false, make_latest:'true'});
  }
  for (const options of [{ ci:'failure' }, { move:1 }, { prior:[{tag_name:releaseTag, draft:true}] },
    { prior:[{tag_name:'v9999.0.0'}] }, { badUpload:true }, { lost:true }, { move:2 }]) {
    const sim = simulate(options);
    await assert.rejects(() => publish(env, files, sim.request));
    assert.ok(!sim.writes.some(([method]) => method === 'PATCH'));
    if (!options.badUpload && !options.lost && options.move !== 2) assert.equal(sim.writes.length, 0);
  }
  for (const invalid of [{GITHUB_EVENT_NAME:'workflow_dispatch'}, {GITHUB_REPOSITORY:'other/fork'},
    {GITHUB_REF:'refs/heads/main'}, {GITHUB_REF:'refs/tags/v1.0.0-beta'}]) {
    const sim = simulate();
    await assert.rejects(() => publish({ ...env, ...invalid }, files, sim.request));
    assert.equal(sim.writes.length, 0);
  }
});
