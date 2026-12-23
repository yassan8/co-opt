// Build exactly the Windows binary reported by this Cargo invocation. A stale
// release directory or a developer override must never select a different exe.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';

export function buildNativeCli() {
  assert.equal(process.platform + '-' + process.arch,'win32-x64');
  execFileSync(process.execPath,['crates/co-opt-gpu/oxide/build.mjs','--check'],{windowsHide:true,stdio:'inherit'});
  const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ??
    (process.env.RUSTFLAGS || '').split(/\s+/).filter(Boolean);
  for (const [source, target] of [[homedir(),'/local'],[process.cwd(),'/co-opt']]) {
    const flag = '--remap-path-prefix=' + source + '=' + target;
    if (!flags.includes(flag)) flags.push(flag);
  }
  // LLVM's release C++ headers otherwise embed an absolute UTF-16 build
  // path in assert() messages. Rust runtime checks remain enabled.
  const cpp = (process.env.CXXFLAGS || '').split(/\s+/).filter(Boolean);
  if (!cpp.includes('/DNDEBUG')) cpp.push('/DNDEBUG');
  const raw = execFileSync('cargo', [
    'build', '--release', '--locked', '--manifest-path', 'src-tauri/cli-engine/Cargo.toml',
    '--features', 'cuda,cubecl-cuda,cuda-oxide', '--message-format=json-render-diagnostics',
  ], {
    env:{...process.env,CXXFLAGS:cpp.join(' '),CARGO_ENCODED_RUSTFLAGS:flags.join('\x1f')}, windowsHide:true,
    stdio:['ignore','pipe','inherit'], encoding:'utf8', maxBuffer:64 * 1024 ** 2,
  });
  const bins = raw.trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(
    m=>m.reason==='compiler-artifact' && m.executable && m.target.name==='co-opt-engine');
  assert.equal(bins.length,1,'Cargo must produce one native CLI engine');
  assert.ok(bins[0].features.includes('cubecl-cuda') && bins[0].features.includes('cuda') && bins[0].features.includes('cuda-oxide'));
  assert.equal(basename(bins[0].executable),'co-opt-engine.exe');
  const exe = readFileSync(bins[0].executable);
  assert.equal(exe.readUInt16LE(0x00),0x5a4d,'Windows executable');
  assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c)+4),0x8664,'Windows x64');
  for (const path of [homedir(),process.cwd()]) {
    for (const pattern of [path,path.replaceAll('\\','/')]) {
      assert.ok(!exe.includes(pattern) && !exe.includes(Buffer.from(pattern,'utf16le')),
        'A local build path was found in the native CLI engine.');
    }
  }
  return exe;
}
