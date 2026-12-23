// Keep native attributions with the desktop application and CLI. Only
// package names, versions and license texts belong in the output (no paths).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

export function rustNotices({ cli = false, gpu = process.env.COOPT_BUNDLE_GPU === '1' } = {}) {
  const manifest = cli ? 'src-tauri/cli-engine/Cargo.toml' : 'src-tauri/Cargo.toml';
  const product = cli ? 'CLI' : 'Desktop';
  const host = execFileSync('rustc', ['-vV'], { encoding:'utf8' }).match(/^host: ([\w.-]+)/m)[1];
  const metadata = JSON.parse(execFileSync('cargo', [
    'metadata', '--manifest-path', manifest, '--format-version', '1',
    '--locked', '--filter-platform', host,
    ...(gpu ? ['--features','cuda,cubecl-cuda,cuda-oxide'] : []),
  ], { maxBuffer:64 * 1024 ** 2, encoding:'utf8' }));
  const nodes = new Map(metadata.resolve.nodes.map(node => [node.id, node.deps]));
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    for (const dep of nodes.get(id)) {
      if (dep.dep_kinds.some(kind => kind.kind === null)) visit(dep.pkg);
    }
  }
  visit(metadata.resolve.root);
  const bodies = new Map(), lines = [`co-opt ${product} · Rust dependencies`, ''];
  // Visit every transitive dependency of local crates without generating
  // nonexistent third-party package URLs for our own code.
  const local = new Set(['rust-wasm/Cargo.toml','crates/co-opt-gpu/Cargo.toml'].map(path=>resolve(path)));
  const deps = metadata.packages.filter(p => visited.has(p.id) && p.id !== metadata.resolve.root
    && !(!p.source && local.has(resolve(p.manifest_path))));
  assert.ok(deps.some(p => p.name === (cli ? 'rayon' : 'tauri')) && deps.some(p => p.name === 'rustfft'));
  for (const item of deps) {
    const dir = dirname(item.manifest_path);
    const refs = [];
    const entries = readdirSync(dir, { withFileTypes:true });
    for (const entry of entries) {
      if (!entry.isFile() || !/^(?:licen[cs]es?|copying|notice|copyright)(?:[._-].*)?$/i.test(entry.name)) continue;
      const content = readFileSync(join(dir,entry.name), 'utf8').trim();
      if (!content) continue;
      const id = createHash('sha256').update(content).digest('hex').slice(0,16);
      bodies.set(id, content);
      refs.push(id);
    }
    lines.push([item.name, item.version, item.license || 'See upstream', ...refs,
      'https://crates.io/crates/' + item.name + '/' + item.version].join('  '));
  }
  if (gpu) {
    for(const name of ['cubecl','cudarc','cubecl-llvm']) assert.ok(deps.some(p=>p.name===name),name);
    const oxide = file => readFileSync(new URL('../../crates/co-opt-gpu/oxide/'+file, import.meta.url),'utf8');
    const {revision} = JSON.parse(oxide('kernel.json'));
    lines.push('', 'NVIDIA CUDA Rust · cuda-oxide · https://github.com/NVIDIA/cuda-rust/tree/'+revision,
      'GPU programs generated from co-opt optical equations with cuda-oxide.',
      oxide('LICENSE'), oxide('THIRD_PARTY_NOTICES'));
    // The LLVM backend links a native compiler, not only the Rust wrappers.
    const bundle=metadata.packages.find(p=>p.name==='tracel-llvm-bundler');
    assert.equal(bundle?.version.split('-')[0], '23.1.0','Review the bundled LLVM license version');
    const llvm=readFileSync(new URL('./llvm-23.1.0-LICENSE.txt',import.meta.url),'utf8').replace(/\r\n/g,'\n');
    assert.equal(createHash('sha256').update(llvm).digest('hex'),'8d85c1057d742e597985c7d4e6320b015a9139385cff4cbae06ffc0ebe89afee');
    lines.push('', 'LLVM 23.1.0 · https://github.com/llvm/llvm-project/blob/llvmorg-23.1.0/llvm/LICENSE.TXT',llvm);
  }
  for (const [id, content] of bodies) lines.push('', '--- ' + id + ' ---', content);
  const text = lines.join('\n') + '\n';
  assert.ok(!text.includes(process.cwd()) && !text.includes(metadata.target_directory));
  console.log(product + ' attributions: ' + deps.length + ' Rust packages, ' + bodies.size + ' distinct texts');
  return text;
}
