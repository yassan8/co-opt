// Build the five CUDA Rust entry points from the very same FP64 equations
// used by CubeCL. No device toolchain or network is required in product CI.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = dirname(fileURLToPath(import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8').replaceAll('\r\n', '\n');
const hash = text => createHash('sha256').update(text).digest('hex');
const revision = '42786cc8aaf83bbaa2dafc9eedb1a82eb366f88e';
const arch = 'sm_75';
const entryNames = ['wavefront', 'launch_pupil', 'predict', 'intercept', 'tangents'];

function range(name, start, end) {
  const source = read(name);
  const i = source.indexOf(start);
  const j = source.indexOf(end, i + 1);
  assert(i >= 0 && j > i, 'Review the device boundaries in ' + name);
  return source.slice(i, j);
}

// Rows use a structure of arrays. Mutable Rust slices must never alias
// between lanes, including between the primal and derivative planes.
// Use explicit pointer stores. Bounds and disjointness are enforced by
// the host shape checks and the kernel guard on the linear lane index.
function deviceSource() {
  const aim = read('../../../rust-shared/spherical_aim.rs').trimEnd();
  assert(aim.endsWith('}'));
  const equations = [
    range('../src/wavefront.rs', '#[cube]', 'pub(super) fn '),
    aim.slice(aim.indexOf('#[cube]'), -1),
    range('../src/aim.rs', '#[cube(launch)]', 'pub(super) fn '),
    range('../src/spot.rs', '#[cube]', 'pub(super) fn check'),
  ].join('\n');
  const body = equations
    .replaceAll('#[cube]', '#[inline(always)]')
    .replaceAll('#[cube(launch)]\nfn ', '#[kernel]\n#[launch_bounds(128)]\n#[launch_contract(domain=1, coordinates=u32, block=(128,1,1))]\npub unsafe fn ')
    .replaceAll('ABSOLUTE_POS as usize', 'thread::index_1d().get() as usize')
    .replaceAll('f64::sqrt(', 'cuda_device::float::sqrt_rn_f64(')
    .replaceAll('fma(', 'cuda_device::float::fma_rn_f64(')
    .replaceAll('out: &mut [f64]', 'out: *mut f64, out_len: usize')
    .replaceAll('out.len()', 'out_len')
    .replaceAll('aux: &mut [f64]', 'aux: *mut f64')
    .replaceAll('if out[ray] >', 'if unsafe { *out.add(ray) } >')
    .replace(/^(\s*)(out|aux)\[([^\]\n]+)\] = (.+);$/gm, '$1unsafe { *$2.add($3) = $4; }');
  assert.equal((body.match(/pub unsafe fn /g) ?? []).length, entryNames.length);
  assert(!/out\[|&mut \[|#\[cube|ABSOLUTE_POS/.test(body));
  return [
    '// Generated from co-opt ray kernels. Do not edit this temporary file.',
    '#![allow(unused_variables)]',
    'use cuda_device::{cuda_module, kernel, launch_bounds, launch_contract, thread};',
    '#[cuda_module]',
    'mod kernels {',
    'use super::*;',
    body, '}', 'fn main() {}', '',
  ].join('\n');
}

const source = deviceSource();
const artifact = join(root, 'coopt.ptx');
const manifest = join(root, 'kernel.json');
const [mode, upstream, dest] = process.argv.slice(2);
if (mode === '--check') {
  const ptx = read('coopt.ptx');
  assert.deepEqual(JSON.parse(read('kernel.json')), { revision, arch, source:hash(source), ptx:hash(ptx) },
    'Regenerate the CUDA Rust module after changes to the shared equations.');
  check(ptx);
  console.log('CUDA Rust entry points and source fingerprints verified');
} else {
  assert(mode === '--build' && upstream && dest, 'Use --check or --build <cuda-rust checkout> <empty build directory>');
  const nv = resolve(upstream);
  const work = resolve(dest);
  assert(!existsSync(work) || readdirSync(work).length === 0, 'Use an empty build directory');
  if (existsSync(join(nv, '.git'))) {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd:nv, encoding:'utf8' });
    assert.equal(head.stdout?.trim(), revision, 'Use the pinned NVIDIA/cuda-rust revision');
  }
  const dep = name => JSON.stringify(join(nv,name).replaceAll('\\','/'));
  mkdirSync(join(work, 'src'), {recursive:true});
  writeFileSync(join(work, 'Cargo.toml'), [
    '[package]', 'name="coopt-oxide"', 'version="0.1.0"', 'edition="2024"', 'publish=false',
    '[workspace]', '[dependencies]', 'cuda-core={path='+dep('cuda-core')+'}',
    'cuda-device={path='+dep('cuda-oxide/crates/cuda-device')+'}',
    'cuda-host={path='+dep('cuda-oxide/crates/cuda-host')+'}', '',
  ].join('\n'));
  copyFileSync(join(nv, 'cuda-oxide/rust-toolchain.toml'), join(work, 'rust-toolchain.toml'));
  writeFileSync(join(work, 'src/main.rs'), source);
  const result = spawnSync('cargo', ['oxide', 'build', '--arch', arch, '--no-fmad',
    '--cargo-target-dir', process.env.COOPT_OXIDE_TARGET_DIR || join(work, 'target')], {
    cwd:work, stdio:'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'CUDA Rust compilation failed');
  // Strip debug paths and line mappings. Retain only the PTX instructions.
  const raw = readFileSync(join(work, 'coopt_oxide.ptx'), 'utf8').replaceAll('\r\n','\n');
  const ptx = raw.split(/^\s*\.section\s+\.debug_/m)[0].split('\n')
    .filter(line => !/^\s*\.(loc|file)\b/.test(line))
    .map(line => line.replace(/\/\/.*$/, '').trimEnd()).filter(Boolean).join('\n')+'\n';
  check(ptx);
  writeFileSync(artifact, ptx);
  writeFileSync(manifest, JSON.stringify({revision, arch, source:hash(source), ptx:hash(ptx)}, null, 2)+'\n');
}

function check(ptx) {
  assert(ptx.includes('.target '+arch+'\n'));
  assert(!/\.debug_|\.file\b|\.loc\b|[A-Za-z]:[\\/]|\.extern\b|\.section\b|\/(home|Users)\//.test(ptx));
  const names = [...ptx.matchAll(/\.visible\s+\.entry\s+(\w+)\(/g)].map(m=>m[1]);
  assert.deepEqual(names.sort(), [...entryNames].sort());
  // These signatures must match cudarc's launch arguments in oxide.rs.
  // All buffer pointers are 64-bit device addresses. Lengths are usize.
  const signatures = {
    wavefront: 'ptr u64 ptr u64 ptr u64 u32 f64',
    launch_pupil: 'ptr u64 ptr u64 ptr u64',
    predict: 'ptr u64 ptr u64 ptr u64',
    intercept: 'ptr u64 ptr u64 ptr ptr u64 u32 u32 u32',
    tangents: 'ptr u64 ptr u64 ptr u64 ptr u64 u32 u32 u32',
  };
  for (const name of entryNames) {
    const signature = ptx.split('.entry '+name+'(')[1];
    assert.ok(signature && /^\)\s*\.reqntid 128, 1, 1\s/.test(signature.slice(signature.indexOf(')'))),name);
    const parameters = signature.split(')')[0].trim().split(',').map(field=>{
      const match=/^\.param\s+\.(u32|u64|f64)\s+(\.ptr\s+)?/.exec(field.trim());
      assert.ok(match && (!match[2] || match[1]==='u64'),name);
      return match[2]?'ptr':match[1];
    });
    assert.equal(parameters.join(' '), signatures[name], name);
  }
}
