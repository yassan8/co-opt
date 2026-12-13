import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { platforms, assetsFor } from '../../src/distribution/assets.mjs';
import { releaseFiles, checksumsFile } from '../../src/distribution/release.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const releaseVersion = JSON.parse(readFileSync('src-tauri/tauri.conf.json')).version;
export const releaseTag = 'v' + releaseVersion;

export function buildInfo(env) {
  assert.equal(env.GITHUB_REPOSITORY, 'yassan8/co-opt');
  assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
  assert.match(env.EXPECTED_OPTICS, /^[0-9a-f]{64}$/);
  return { version: releaseVersion, commit: env.GITHUB_SHA, engine: env.EXPECTED_OPTICS };
}

function readFile(dir, name) {
  const filename = join(dir, name);
  assert.ok(lstatSync(filename).isFile(), name + ' must be a file');
  const bytes = readFileSync(filename);
  assert.ok(bytes.length > 0, name + ' is empty');
  return bytes;
}

export function record(dir, os, info) {
  const files = {};
  for (const name of Object.values(assetsFor(info.version, os))) {
    const bytes = readFile(dir, name);
    files[name] = { size: bytes.length, sha256: sha(bytes) };
  }
  return { ...info, platform: os, files };
}

// Fail before uploading the kit as well as when assembling it on Linux.
export function verifyKit(dir, os, info) {
  assert.ok(lstatSync(dir).isDirectory(), 'Expected package directory');
  const manifest = JSON.parse(readFile(dir, 'verification.json'));
  const expected = record(dir, os, info);
  assert.deepEqual(manifest, expected, 'Input, digest or commit changed: ' + os);
  assert.deepEqual(readdirSync(dir).sort(), [...Object.keys(expected.files), 'verification.json'].sort());
  return expected;
}

function checksums(files) {
  return [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, bytes]) => sha(bytes) + '  ' + name + '\n').join('');
}

// Read exactly one checked artifact for each platform. Do not merge duplicate
// directories or fall back to assets from a different run or attempt.
export function assemble(root, destination, info) {
  const dirs = readdirSync(root);
  assert.deepEqual(dirs.sort(), platforms.map(p => 'co-opt-' + p).sort());
  const files = new Map();
  for (const os of platforms) {
    const dir = join(root, 'co-opt-' + os);
    const expected = verifyKit(dir, os, info);
    for (const name of Object.keys(expected.files)) {
      const bytes = readFile(dir, name);
      assert.equal(sha(bytes), expected.files[name].sha256);
      files.set(name, bytes);
    }
  }
  const list = checksums(files);
  mkdirSync(destination, { recursive: true });
  for (const [name, bytes] of files) writeFileSync(join(destination, name), bytes, { flag: 'wx' });
  writeFileSync(join(destination, checksumsFile), list, { flag: 'wx' });
  return sha(list);
}

export function readUpload(dir, expected) {
  const files = new Map();
  for (const name of releaseFiles(releaseVersion)) files.set(name, readFile(dir, name));
  const list = readFile(dir, checksumsFile);
  assert.equal(sha(list), expected, 'Changed checksum list');
  assert.equal(list.toString('utf8'), checksums(files), 'Unexpected package bytes');
  files.set(checksumsFile, list);
  assert.deepEqual(readdirSync(dir).sort(), [...files.keys()].sort());
  return files;
}
