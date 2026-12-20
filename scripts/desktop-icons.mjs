// Keep the Web tab and desktop packages on one source. The Tauri CLI also
// produces mobile resources, which belong to separate platform targets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
const check = process.argv.includes('--check');
const source = 'public/manual/co-opt-tab.svg';
const dest = 'src-tauri/icons';
const temp = resolve('node_modules/.cache/co-opt-desktop-icons');
mkdirSync(temp, { recursive: true });
execFileSync(process.execPath, [cli, 'icon', source, '--output', temp], { windowsHide: true });

// ICNS uses a map of chunks. Preserve the data and put the two legacy
// bitmap/mask pairs together so repeated runs have the same file order.
function stableIcns(bytes) {
  assert.equal(bytes.toString('ascii', 0, 4), 'icns');
  assert.equal(bytes.readUInt32BE(4), bytes.length);
  const blocks = [];
  for (let pos = 8; pos < bytes.length;) {
    const size = bytes.readUInt32BE(pos + 4);
    assert.ok(size >= 8 && pos + size <= bytes.length);
    blocks.push(bytes.subarray(pos, pos + size));
    pos += size;
  }
  const order = ['is32', 's8mk', 'il32', 'l8mk'];
  const priority = block => (order.indexOf(block.toString('ascii', 0, 4)) + 1 || 5);
  blocks.sort((a, b) => priority(a) - priority(b) || a.compare(b));
  return Buffer.concat([bytes.subarray(0, 8), ...blocks]);
}

const names = readdirSync(temp).filter(name => /^(?:icon\.(?:icns|ico|png)|(?:\d+x\d+(?:@2x)?|StoreLogo|Square\d+x\d+Logo)\.png)$/.test(name));
for (const file of JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).bundle.icon) {
  assert.ok(names.some(name => file === 'icons/' + name), file + ' missing');
}
for (const name of names) {
  const target = join(dest, name);
  const bytes = readFileSync(join(temp, name));
  const image = name.endsWith('.icns') ? stableIcns(bytes) : bytes;
  if (existsSync(target) && readFileSync(target).equals(image)) continue;
  assert.ok(!check, target + ' differs from ' + source + '. Run npm run icons:desktop.');
  writeFileSync(target, image);
}
console.log((check ? 'Verified ' : 'Updated ') + names.length + ' desktop icons from ' + source);
