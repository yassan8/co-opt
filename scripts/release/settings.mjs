import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { platforms } from '../../src/distribution/assets.mjs';

export const version = JSON.parse(readFileSync('src-tauri/tauri.conf.json')).version;
export const platform = ({ win32: 'windows', darwin: 'macos' })[process.platform] + '-' + process.arch;
export const staging = resolve('.tmp/packages');
assert.ok(platforms.includes(platform), 'Run packaging on Windows x64 or an Apple Silicon Mac');
if (process.env.COOPT_PLATFORM) assert.equal(platform, process.env.COOPT_PLATFORM);
