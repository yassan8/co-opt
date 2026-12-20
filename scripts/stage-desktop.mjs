import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { assetsFor } from '../src/distribution/assets.mjs';

import { platform, staging, version } from './release/settings.mjs';

const dest = join(staging, assetsFor(version, platform).desktop);
const release = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'release');
const bundle = join(release, 'bundle');
mkdirSync(staging, { recursive: true });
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
  // Check the actual icon payloads, including the small taskbar sizes.
  const ico = readFileSync('src-tauri/icons/icon.ico');
  const count = ico.readUInt16LE(4);
  assert.ok(count > 0, 'empty Windows icon');
  for (let i = 0; i < count; i++) {
    const entry = 6 + 16 * i;
    const size = ico[entry] || 256;
    const start = ico.readUInt32LE(entry + 12);
    const image = ico.subarray(start, start + ico.readUInt32LE(entry + 8));
    assert.ok(image.length && exe.includes(image), 'missing ' + size + 'px application icon');
    assert.ok(data.includes(image), 'missing ' + size + 'px installer icon');
  }
  console.log('Verified ' + count + ' icon sizes in the application and installer');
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
  const icon = info('CFBundleIconFile');
  assert.equal(icon, 'icon.icns');
  assert.ok(readFileSync(join(copy, 'Contents/Resources', icon)).equals(readFileSync('src-tauri/icons/icon.icns')),
    'the packaged application icon differs from the source ICNS');
  console.log('Verified macOS application icon in the extracted bundle');
  assert.deepEqual(readdirSync(join(copy, 'Contents/MacOS')), [info('CFBundleExecutable')]);
  assert.equal(run('lipo', '-archs', join(copy, 'Contents/MacOS', info('CFBundleExecutable'))), 'arm64');
  run('codesign', '--verify', '--deep', '--strict', copy);
}
assert.ok(statSync(dest).size > 1024 * 1024, 'unexpectedly small desktop package');
console.log(dest + ' (' + statSync(dest).size + ' bytes)');
