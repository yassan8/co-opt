// wasm-pack recreates package.json. Keep notices beside standalone binaries.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const dir = process.argv[2];
const notice = 'LICENSE-SLSQP.txt';
const manifest = join(dir, 'package.json');
const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
if (pkg.name !== 'surface_origins' || !Array.isArray(pkg.files)) throw Error('Unexpected wasm package');
const source = name => readFileSync(new URL('../rust-wasm/src/slsqp/' + name, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
writeFileSync(join(dir, notice), source('NOTICE') + '\n' + source('LICENSE'));
if (!pkg.files.includes(notice)) {
  pkg.files.push(notice);
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');
}
