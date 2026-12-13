import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { platform, staging } from './settings.mjs';
import { buildInfo, record } from './manifest.mjs';
import { opticsDigest } from '../../diagnostics/ci/optics-digest.mjs';

const info = buildInfo(process.env);
assert.equal(info.engine, opticsDigest('dist-desktop/rust-wasm/pkg'));
assert.equal(info.engine, opticsDigest('rust-wasm/pkg'));
const metadata = record(staging, platform, info);
const filename = join(staging, 'verification.json');
writeFileSync(filename, JSON.stringify(metadata, null, 2) + '\n');
assert.deepEqual(JSON.parse(readFileSync(filename)), metadata);
console.log(metadata);
