import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { cargoTestTarget } from './cargo-test-target.mjs';

test('host WASM and Tauri tests cannot share the un-hashed Rust library in a custom target', () => {
  const env = { CARGO_TARGET_DIR: 'target shared', CARGO_BUILD_TARGET_DIR: 'other' };
  assert.deepEqual(cargoTestTarget('rust-wasm', env), ['--target-dir', resolve('target shared', 'co-opt-wasm-host-tests')]);
  assert.deepEqual(cargoTestTarget('src-tauri', env), []);
  assert.deepEqual(cargoTestTarget('rust-wasm', {CARGO_BUILD_TARGET_DIR:'cache'}),
    ['--target-dir',resolve('cache','co-opt-wasm-host-tests')]);
  assert.deepEqual(cargoTestTarget('rust-wasm', {}), []);
});
