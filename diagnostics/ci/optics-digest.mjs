import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const files = ['package.json', 'surface_origins.js', 'surface_origins_bg.wasm', 'LICENSE-SLSQP.txt'];
export function opticsDigest(dir) {
  const hash = createHash('sha256');
  for (const name of files) {
    const data = readFileSync(dir + '/' + name);
    assert.ok(data.length, name + ' is empty');
    hash.update(name + ':' + data.length + ':').update(data);
  }
  return hash.digest('hex');
}
