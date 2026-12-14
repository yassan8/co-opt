// Keep native attributions with the installed desktop application. Only
// package names, versions and license texts belong in the output (no paths).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const host = execFileSync('rustc', ['-vV'], { encoding:'utf8' }).match(/^host: ([\w.-]+)/m)[1];
const metadata = JSON.parse(execFileSync('cargo', [
  'metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--format-version', '1',
  '--locked', '--filter-platform', host,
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
const bodies = new Map(), lines = ['co-opt Desktop · Rust dependencies', ''];
// surface_origins is our own local Rust library. Visit its dependencies,
// but do not generate a third-party crates.io URL for local project code.
const core = resolve('rust-wasm/Cargo.toml');
const deps = metadata.packages.filter(p => visited.has(p.id) && p.id !== metadata.resolve.root
  && !(p.name === 'surface_origins' && !p.source && resolve(p.manifest_path) === core));
assert.ok(deps.some(p => p.name === 'tauri') && deps.some(p => p.name === 'rustfft'));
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
for (const [id, content] of bodies) lines.push('', '--- ' + id + ' ---', content);
const file = 'dist-desktop/legal/third-party.txt';
const header = '\n\n=== co-opt native dependencies ===\n';
const base = readFileSync(file,'utf8').split(header)[0];
const text = lines.join('\n') + '\n';
assert.ok(!text.includes(process.cwd()) && !text.includes(metadata.target_directory));
writeFileSync(file, base + header + text);
console.log('Desktop attributions: ' + deps.length + ' Rust packages, ' + bodies.size + ' distinct texts');
