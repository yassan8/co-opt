import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { assetsFor } from '../src/distribution/assets.mjs';

const { version } = JSON.parse(readFileSync('src-tauri/tauri.conf.json'));
const platform = ({ win32: 'windows', darwin: 'macos' })[process.platform] + '-' + process.arch;
if (process.env.COOPT_PLATFORM) assert.equal(platform, process.env.COOPT_PLATFORM);
const dest = resolve('.tmp/packages', assetsFor(version, platform).desktop);
const release = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'release');
const bundle = join(release, 'bundle');
mkdirSync('.tmp/packages', { recursive: true });
if (platform === 'windows-x64') {
  const dir = join(bundle, 'nsis');
  const files = readdirSync(dir).filter(name => name.endsWith('_' + version + '_x64-setup.exe'));
  assert.equal(files.length, 1, 'expected one NSIS installer for this version');
  const installer = join(dir, files[0]);
  const data = readFileSync(installer);
  assert.equal(data.subarray(0, 2).toString(), 'MZ');
  assert.ok(data.includes(Buffer.from('NullsoftInst')), 'invalid NSIS header');
  const exe = readFileSync(join(release, 'co-opt-pro.exe'));
  assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c) + 4), 0x8664, 'expected AMD64');
  if (process.env.GITHUB_ACTIONS) {
    const listing = execFileSync('7z', ['l', installer], { encoding: 'utf8' });
    assert.doesNotMatch(listing, /(?:optimizer_profile|spot_batch_profile|verify_desktop)\.exe/i);
    assert.match(listing, /co-opt(-pro)?\.exe/i, 'missing application in NSIS archive');
  }
  copyFileSync(installer, dest);
} else {
  const app = join(bundle, 'macos', 'co-opt.app');
  const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  run('ditto', '-c', '-k', '--keepParent', app, dest);
  mkdirSync('.tmp/verify-packages', { recursive: true });
  const extracted = mkdtempSync(resolve('.tmp/verify-packages/mac-'));
  run('ditto', '-x', '-k', dest, extracted);
  const copy = join(extracted, 'co-opt.app');
  const info = key => run('plutil', '-extract', key, 'raw', '-o', '-', join(copy, 'Contents/Info.plist'));
  assert.equal(info('CFBundleShortVersionString'), version);
  assert.deepEqual(readdirSync(join(copy, 'Contents/MacOS')), [info('CFBundleExecutable')]);
  assert.equal(run('lipo', '-archs', join(copy, 'Contents/MacOS', info('CFBundleExecutable'))), 'arm64');
  run('codesign', '--verify', '--deep', '--strict', copy);
}
assert.ok(statSync(dest).size > 1024 * 1024, 'unexpectedly small desktop package');
console.log(dest + ' (' + statSync(dest).size + ' bytes)');
