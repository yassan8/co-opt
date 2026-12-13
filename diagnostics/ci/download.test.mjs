import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assetsFor } from '../../src/distribution/assets.mjs';
import { checksumsFile, releases, parseRelease, releaseFiles } from '../../src/distribution/release.mjs';

function set() {
  return {
    draft: false, prerelease: false, tag_name: 'v0.4.0',
    assets: [...releaseFiles('0.4.0'), checksumsFile].map(name => ({
      name, browser_download_url: releases + '/download/v0.4.0/' + name, size: 1,
      state: 'uploaded', digest: 'sha256:' + 'a'.repeat(64),
    })),
  };
}

test('only stable complete releases from this repository are downloadable', () => {
  assert.equal(parseRelease(set()).files.size, 5);
  assert.throws(() => assetsFor('1.2.3', 'macos-x64'));
  for (const change of [
    r => { r.draft = true; },
    r => { r.prerelease = true; },
    r => { r.tag_name = 'v0.4.0-beta'; },
    r => { r.tag_name = 'v0.4.0/../../unsafe'; },
    r => { r.assets.pop(); },
    r => { r.assets.shift(); },
    r => { r.assets.push(r.assets[0]); },
    r => { r.assets[0].size = 0; },
    r => { r.assets[0].state = 'starter'; },
    r => { r.assets[0].digest = 'sha256:123'; },
    r => { r.assets[0].browser_download_url = r.assets[0].browser_download_url.replace('/co-opt/', '/fork/'); },
  ]) {
    const release = set();
    change(release);
    assert.throws(() => parseRelease(release));
  }
});
