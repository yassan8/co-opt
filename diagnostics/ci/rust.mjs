import { spawnSync } from 'node:child_process';
import { cargoTestTarget } from './cargo-test-target.mjs';

const crate = process.argv[2];
if (!['src-tauri', 'rust-wasm'].includes(crate)) throw new Error('Unknown crate');
const child = spawnSync('cargo', ['test', '--locked', '--manifest-path', crate + '/Cargo.toml', '--lib', ...cargoTestTarget(crate)], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, CARGO_TERM_COLOR: 'never' },
});
if (child.error) throw child.error;
process.stdout.write(child.stdout);
if (child.status !== 0 || !/^test result: ok\. [1-9]\d* passed; 0 failed;/m.test(child.stdout)) {
  throw new Error(crate + ' did not report a successful, nonempty Rust test suite');
}
