// The same build is used for the opt-in Web variant and the isolated test.
// Running the test must never replace either production WASM package.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = 'wasm32-unknown-unknown';

export function buildThreadedPackage(destination) {
  const dest = path.resolve(destination);
  const channel = process.env.COOPT_WASM_NIGHTLY || 'nightly';
  if (!/^nightly(?:-\d{4}-\d{2}-\d{2})?$/.test(channel)) throw Error('Expected nightly or nightly-YYYY-MM-DD');
  const targetDir = path.resolve(process.env.CARGO_TARGET_DIR || path.join(root, 'rust-wasm', 'target'));
  const linker = [
    '--import-memory', '--shared-memory', '--max-memory=2147483648',
    '--export=__heap_base', '--export=__data_end', '--export=__wasm_init_tls',
    '--export=__tls_size', '--export=__tls_align', '--export=__tls_base',
  ];
  const env = {...process.env, CARGO_TARGET_DIR:targetDir,
    RUSTFLAGS:['-C target-feature=+simd128,+atomics,+bulk-memory',
      ...linker.map(arg => '-C link-arg='+arg)].join(' ')};
  function run(exe, args) {
    const result = spawnSync(exe,args,{cwd:root,env,stdio:'inherit',windowsHide:true});
    if(result.error) throw result.error;
    if(result.status!==0) throw Error(exe+' exited with status '+result.status);
  }
  run('cargo',['+'+channel,'build','--locked','--release','--target',target,'--features','wasm-threads',
    '-Z','build-std=panic_abort,std','--manifest-path','rust-wasm/Cargo.toml']);
  mkdirSync(dest,{recursive:true});
  run('wasm-bindgen',['--target','web','--out-dir',dest,'--out-name','surface_origins',
    path.join(targetDir,target,'release','surface_origins.wasm')]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('Supply the threaded package directory');
  buildThreadedPackage(process.argv[2]);
}
