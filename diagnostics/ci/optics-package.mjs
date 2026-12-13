import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';

const files = ['package.json', 'surface_origins.js', 'surface_origins_bg.wasm'];
function digest(dir) {
  const hash = createHash('sha256');
  for (const name of files) {
    const data = readFileSync(dir + '/' + name);
    assert.ok(data.length, name + ' is empty');
    hash.update(name + ':' + data.length + ':').update(data);
  }
  return hash.digest('hex');
}

const source = 'rust-wasm/pkg';
const target = 'public/rust-wasm/pkg';
switch (process.argv[2]) {
  case 'record':
    assert.match(process.env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/);
    appendFileSync(process.env.GITHUB_OUTPUT,
      'artifact=optics-' + process.env.GITHUB_RUN_ATTEMPT + '\ndigest=' + digest(source) + '\n');
    break;
  case 'install': {
    const dir = '.tmp/optics';
    assert.equal(digest(dir), process.env.EXPECTED_OPTICS, 'WASM download does not match this run');
    for (const dest of [source, target]) {
      mkdirSync(dest, { recursive: true });
      for (const name of files) copyFileSync(dir + '/' + name, dest + '/' + name);
      assert.equal(digest(dest), process.env.EXPECTED_OPTICS);
    }
    break;
  }
  case 'check-web':
  case 'check-desktop': {
    const dir = process.argv[2] === 'check-web' ? 'dist' : 'dist-desktop';
    const hash = digest(dir + '/rust-wasm/pkg');
    assert.equal(hash, digest(source));
    if (process.env.EXPECTED_OPTICS) assert.equal(hash, process.env.EXPECTED_OPTICS);
    console.log(dir + ' optics SHA-256: ' + hash);
    break;
  }
  default: throw new Error('Expected record, install, check-web or check-desktop');
}
