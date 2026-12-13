import assert from 'node:assert/strict';
import { sha, releaseTag, releaseVersion } from './manifest.mjs';
import { parseRelease, releaseFiles, checksumsFile } from '../../src/distribution/release.mjs';

export const repo = 'yassan8/co-opt';
const tagPath = '/git/ref/tags/' + releaseTag;

async function verifyTag(get, commit) {
  let { object } = await get(tagPath);
  if (object?.type === 'tag') {
    assert.match(object.sha, /^[a-f0-9]{40}$/);
    ({ object } = await get('/git/tags/' + object.sha));
  }
  assert.equal(object?.type, 'commit');
  assert.equal(object.sha, commit, 'Tag no longer points to the tested commit');
}

function requireNewVersion(prior) {
  const current = releaseVersion.split('.').map(Number);
  for (const release of prior) {
    assert.notEqual(release.tag_name, releaseTag, 'A release or draft already exists');
    if (release.prerelease || release.draft || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) continue;
    const previous = release.tag_name.slice(1).split('.').map(Number);
    const position = previous.findIndex((part, i) => part !== current[i]);
    assert.ok(position >= 0 && previous[position] < current[position], 'Refusing to replace a newer release');
  }
}

function verifyAsset(asset, name, buffer) {
  assert.equal(asset.name, name);
  assert.equal(asset.state, 'uploaded');
  assert.equal(asset.size, buffer.length);
  assert.equal(asset.digest, 'sha256:' + sha(buffer), 'Digest mismatch for ' + name);
}

// No writes until the tag, repository, published main workflow, and local
// file set have all been checked. Never delete or overwrite an existing asset.
export async function publish(env, files, request) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_REF, 'refs/tags/' + releaseTag);
  const commit = env.GITHUB_SHA;
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.deepEqual([...files.keys()].sort(), [...releaseFiles(releaseVersion), checksumsFile].sort());
  const get = path => request('GET', path);
  const repository = await get('');
  assert.equal(repository.id, 1017121613);
  assert.equal(repository.visibility, 'public');
  assert.equal(repository.default_branch, 'main');
  assert.equal(repository.archived, false);
  const result = await get('/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&head_sha=' + commit);
  assert.ok(result.workflow_runs.some(run => run.event === 'push' && run.head_branch === 'main'
    && run.head_sha === commit && run.conclusion === 'success'), 'No successful main deployment for this commit');
  requireNewVersion(await get('/releases?per_page=100'));
  await verifyTag(get, commit);

  const draft = await request('POST', '/releases', {
    tag_name: releaseTag, target_commitish: commit, name: 'co-opt ' + releaseTag,
    draft: true, prerelease: false,
    body: [
      'Windows x64 · macOS Apple Silicon · Desktop · CLI + MCP',
      '',
      '[ダウンロードと使い方](https://yassan8.github.io/co-opt/download/?lang=ja) · [Downloads and setup](https://yassan8.github.io/co-opt/download/?lang=en)',
      '',
      'Windows版は証明書署名なし、Mac版はアドホック署名のみでAppleの公証はありません。実行前にSHA256SUMS.txtと照合してください。',
      'The Windows build is unsigned. The Mac app is ad hoc signed and not notarized. Check SHA256SUMS.txt before use.',
      '',
      'Source ' + commit,
    ].join('\n'),
  });
  assert.ok(Number.isSafeInteger(draft.id) && draft.id > 0);
  assert.equal(draft.draft, true);
  assert.equal(draft.tag_name, releaseTag);
  const endpoint = '/releases/' + draft.id;
  for (const [name, bytes] of files) {
    const result = await request('POST', endpoint + '/assets?name=' + encodeURIComponent(name), bytes);
    verifyAsset(result, name, bytes);
  }
  const saved = await get(endpoint);
  assert.equal(saved.draft, true);
  assert.equal(saved.tag_name, releaseTag);
  assert.equal(saved.assets.length, files.size);
  for (const [name, bytes] of files) verifyAsset(saved.assets.find(a => a.name === name), name, bytes);
  await verifyTag(get, commit);
  const release = await request('PATCH', endpoint, { draft: false, make_latest: 'true' });
  const parsed = parseRelease(release);
  assert.equal(parsed.tag, releaseTag);
  for (const [name, bytes] of files) assert.equal(parsed.files.get(name).digest, sha(bytes));
  return parsed.href;
}
