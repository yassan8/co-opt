import { resolve } from 'node:path';

// The standalone crate emits a cdylib and an un-hashed libsurface_origins.rlib.
// A Tauri dependency built in the same debug directory may link a different
// set of serde features. Do not let a stand-alone test replace its artifacts.
export function cargoTestTarget(crate, env = process.env) {
  const root = env.CARGO_TARGET_DIR || env.CARGO_BUILD_TARGET_DIR;
  if (crate !== 'rust-wasm' || !root) return [];
  return ['--target-dir', resolve(root, 'co-opt-wasm-host-tests')];
}
