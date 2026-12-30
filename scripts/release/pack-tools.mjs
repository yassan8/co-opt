// Build a self-contained CLI + stdio MCP kit. Never package a local design,
// a development settings file or a directory glob from the checkout.
import assert from 'node:assert/strict';
import { isBuiltin } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import JSZip from 'jszip';
import { build as buildSite } from 'vite';
import { assetsFor } from '../../src/distribution/assets.mjs';
import { platform, version, staging } from './settings.mjs';
import { directExample } from './direct-example.mjs';
import { buildNativeCli } from './cli-native.mjs';
import { rustNotices } from './rust-notices.mjs';

assert.match(process.versions.node, /^24\./, 'Use an official Node.js 24 binary for the release');
const win = process.platform === 'win32';
const zip = new JSZip();
const kit = zip.folder('co-opt-cli-mcp');
function add(name, bytes, executable = false) {
  assert.ok(bytes.length && !kit.file(name), name);
  kit.file(name, bytes, { unixPermissions: executable ? 0o100755 : 0o100644 });
}

add(win ? 'runtime/co-opt-engine.exe' : 'runtime/co-opt-engine', buildNativeCli(), true);
add('legal/native-rust.txt', rustNotices({cli:true, gpu:win}));
const example = directExample();
add('examples/direct-singlet.json', JSON.stringify(example.model,null,2));
add('examples/direct-slsqp.json', JSON.stringify(example.options,null,2));
for (const name of ['native-triplet', 'native-wavefront', 'native-spot', 'native-optimize', 'candidate-unit', 'candidate-conditions']) {
  add('examples/' + name + '.json', readFileSync('tests/fixtures/' + name + '.json'));
}

const { outputFiles, metafile } = await build({
  entryPoints: ['tools/cli/main.mjs'], bundle: true, write: false, platform: 'node',
  target: 'node24', format: 'esm', metafile: true, legalComments: 'eof',
  external: ['playwright-core'],
  define: { 'import.meta.env.BASE_URL': '"/co-opt/"', __COOPT_PACKAGED__:'true' },
  banner: { js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);" }
});
assert.equal(outputFiles.length, 1);
for (const output of Object.values(metafile.outputs)) {
  for (const external of output.imports) assert.ok(isBuiltin(external.path) || external.path==='playwright-core', external.path);
}
add('engine/ts/raytracing/main.mjs', outputFiles[0].contents);
for (const name of ['package.json', 'surface_origins.js', 'surface_origins_bg.wasm', 'LICENSE-SLSQP.txt']) {
  add('engine/pkg/' + name, readFileSync('rust-wasm/pkg/' + name));
}
for (const name of ['model.json', 'conditions.json', 'wavefront.json']) {
  add('examples/' + name, readFileSync('tests/fixtures/mtf-comparison/' + name));
}

// A fresh in-memory build reuses the Desktop site. Do not include the public
// tree, loose design examples, private files or stale chunks from dist-desktop.
const site = await buildSite({ mode:'desktop', logLevel:'error',
  build:{ write:false,copyPublicDir:false } });
for (const part of [site].flat()) {
  for (const chunk of part.output) {
    if (chunk.fileName.startsWith('manual/')) continue;
    assert.match(chunk.fileName,/^(?:index\.html|(?:assets|vendor|legal)\/[a-zA-Z0-9_.-]+)$/);
    add('engine/workspace/' + chunk.fileName,chunk.type === 'asset' ? chunk.source : chunk.code);
  }
}
for (const name of ['themes/dark.css','manual/co-opt-logo.svg','manual/co-opt-tab.svg']) {
  add('engine/workspace/' + name,readFileSync('public/' + name));
}
for (const name of ['index.html','vendor/tabulator.min.js','vendor/lz-string.min.js']) {
  assert.ok(kit.file('engine/workspace/' + name),name);
}
// playwright-core locates its manifest, utility bundles and their notices
// relative to package.json. Ship only the in-process runtime, no browser.
for (const name of ['index.js','index.mjs','package.json','browsers.json','LICENSE','NOTICE','ThirdPartyNotices.txt',
  'lib/bootstrap.js','lib/coreBundle.js','lib/package.js','lib/serverRegistry.js','lib/serverRegistry.js.LICENSE',
  'lib/utilsBundle.js','lib/utilsBundle.js.LICENSE','lib/webp_codec.wasm','lib/webp_codec.LICENSE']) {
  add('engine/node_modules/playwright-core/' + name,readFileSync('node_modules/playwright-core/' + name));
}
add('examples/surface-e1.json', readFileSync('tests/fixtures/surface-e1.json'));
for (const [name, params] of Object.entries({
  'surface-trace': { op: 'traceWithJacobian' },
  'psf-input': { calculator: 'psf' },
  psf: { name: 'psf', pupilGrid: 32, pick: '/responses/0/result/metrics' },
  'multi-field-psf': { name: 'multi-field-psf', pupilGrid: 32 },
  'kkt-sqp': { method: 'kkt-sqp', grid: 32, maxIterations: 10, autoDiff: true, includeModel: true },
  paraxial: { name: 'paraxial' },
})) {
  add('examples/' + name + '.json', JSON.stringify(params, null, 2) + '\n');
}

const notice = [];
const packages = new Set();
for (const name of Object.keys(metafile.inputs)) {
  const match = name.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) packages.add(match[1]);
}
for (const dir of [...packages].sort()) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')));
  const files = readdirSync(dir).filter(f => /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i.test(f));
  assert.ok(files.length, 'Missing third-party notice: ' + pkg.name);
  notice.push(pkg.name + '@' + pkg.version + '  ' + pkg.license);
  for (const file of files) notice.push(file + '\n' + readFileSync(join(dir, file), 'utf8'));
}
add('legal/bundled-js.txt', notice.join('\n\n'));
add('legal/third-party.txt', readFileSync('public/legal/third-party.txt'));

let license;
const licenseFile = process.env.COOPT_NODE_LICENSE || join(dirname(process.execPath), 'LICENSE');
try {
  license = readFileSync(licenseFile, 'utf8');
} catch (error) {
  if (error.code !== 'ENOENT' || process.env.COOPT_NODE_LICENSE) throw error;
  const response = await fetch('https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE',
    { redirect: 'error', signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, 'Node.js license could not be retrieved');
  license = await response.text();
}
assert.ok(license.startsWith('Node.js is licensed for use as follows:') && license.length > 50000,
  'Supply the license for the exact Node.js version with COOPT_NODE_LICENSE');
add('runtime/NODE-LICENSE.txt', license);
add(win ? 'runtime/node.exe' : 'runtime/node', readFileSync(process.execPath), true);
if (win) {
  add('co-opt.cmd', '@echo off\r\nsetlocal\r\n"%~dp0runtime\\node.exe" "%~dp0engine\\ts\\raytracing\\main.mjs" %*\r\nexit /b %errorlevel%\r\n');
} else {
  add('co-opt', '#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -P "$(dirname "$0")" && pwd)\nexec "$base/runtime/node" "$base/engine/ts/raytracing/main.mjs" "$@"\n', true);
}

const run = win ? '.\\co-opt.cmd' : './co-opt';
const host = win ? 'C:/optics/co-opt-cli-mcp' : '/Users/me/optics/co-opt-cli-mcp';
const modelRoot = win ? 'C:/optics/designs' : '/Users/me/optics/designs';
const toml = [
  '[mcp_servers.co-opt]',
  'command = "' + host + '/runtime/' + (win ? 'node.exe' : 'node') + '"',
  'args = ["' + host + '/engine/ts/raytracing/main.mjs", "mcp", "--root", "' + modelRoot + '"]',
].join('\n');
add('codex.example.toml', toml + '\n');
add('README.txt', [
  'co-opt ' + version + '  |  ' + platform + '  |  Node.js ' + process.version,
  '',
  'ZIPを展開し、co-opt-cli-mcp フォルダーでターミナルを開きます。Node.jsの追加インストールやAI契約は不要です。',
  'Extract the ZIP and open a terminal in co-opt-cli-mcp. The CLI needs no AI subscription or separate Node.js installation.',
  '',
  run + ' catalog',
  run + ' inspect --model examples/surface-e1.json',
  run + ' surface --model examples/surface-e1.json --conditions examples/surface-trace.json --out surface.csv',
  'E1 は 550 nm、軸上、48点と主光線。スポットRMSは約 554.16249 µm。曲率と4次係数に対する感度も出力します。',
  'E1 uses 48 pupil points and a separate on-axis chief ray at 550 nm. Expect a spot RMS of 554.16249 µm and two derivatives.',
  '',
  run + ' inspect --model examples/model.json',
  run + ' catalog --conditions examples/psf-input.json',
  run + ' calculate --model examples/model.json --conditions examples/paraxial.json --out paraxial.csv',
  run + ' wavefront-rms --model examples/model.json --conditions examples/wavefront.json --out wave.csv',
  run + ' mtf --model examples/model.json --conditions examples/conditions.json --out mtf.json',
  '',
  'analyze、通常のoptimize、workflow はインストール済みのEdge、Chrome、Playwright Chromiumのいずれかをオフラインで使います。',
  'The workspace uses a local sandboxed Edge, Chrome or Playwright Chromium in offline mode. Other commands need no browser.',
  run + ' analyze --model examples/model.json --conditions examples/psf.json --out psf.csv',
  '',
  '離散変数グループの候補生成と保存  /  Generate and save linked lens candidates',
  run + ' inspect --model examples/candidate-unit.json',
  run + ' workflow --model examples/candidate-unit.json --conditions examples/candidate-conditions.json --out unit-result.json',
  'https://github.com/yassan8/co-opt/blob/main/documentation/candidate-generation.md',
  '',
  'Mac (Apple Silicon) / Windows x64: Native CPU, parallel wavefront RMS and browser-free SLSQP',
  '対応する単色の同軸系は --direct-slsqp でブラウザを起動せずに最適化できます。',
  run + ' inspect --model examples/direct-singlet.json',
  run + ' optimize --engine native --direct-slsqp --threads 2 --model examples/direct-singlet.json --conditions examples/direct-slsqp.json --out direct.json',
  run + ' wavefront-rms --model examples/native-triplet.json --conditions examples/native-wavefront.json --engine native --threads 2 --out wave-native.json',
  'https://github.com/yassan8/co-opt/blob/main/documentation/local-analysis.md',
  ...(win ? [
    '',
    'Windows x64では --engine native でCPU並列、--engine cuda でCubeCL、--engine cuda-oxide でCUDA Rustを選択できます。',
    '未指定時は従来どおりWASMです。GPUが利用できないときはCPUで再計算します。',
    'Use --engine native for CPU, cuda for CubeCL, cuda-oxide for CUDA Rust or wasm for comparison.',
    'The engine uses one Rayon pool per command. Start with --threads 8 and compare with 1.',
    run + ' inspect --model examples/native-triplet.json',
    run + ' wavefront-rms --model examples/native-triplet.json --conditions examples/native-wavefront.json --engine native --threads 8 --out cpu.json',
    run + ' wavefront-rms --model examples/native-triplet.json --conditions examples/native-wavefront.json --engine cuda --threads 8 --out gpu.json',
    run + ' wavefront-rms --model examples/native-triplet.json --conditions examples/native-wavefront.json --engine cuda-oxide --threads 8 --out oxide.json',
    run + ' spot-rms --model examples/native-triplet.json --conditions examples/native-spot.json --engine cuda-oxide --threads 8 --out spot.csv',
    run + ' optimize --model examples/native-triplet.json --conditions examples/native-optimize.json --engine native --threads 8 --out optimized.json',
    'JSONのexecutionで実績を確認します。threads は設定値、rayonWorkersObserved は1バッチで実際に参加した最大人数です。',
    'Check execution.cudaOxide, execution.cubecl, wavefront.cudaRays, spots.cudaTracedRays and fallbacks in the output JSON.',
    'https://github.com/yassan8/co-opt/blob/main/documentation/architecture/cli-native.md',
  ] : []),
  '',
  '出力先には新しいファイルを指定します。条件はこのサンプル専用です。自分の設計では波長、視野、像高、焦点距離、波面基準を確認してください。',
  'Use new output files. Review wavelengths, fields, image heights, focal lengths and wavefront references before using other models.',
  '',
  'Codexの例は codex.example.toml にあります。本体と設計フォルダーの絶対パスを置き換え、読み取ってよい設計だけを指定してください。',
  'Adapt the absolute paths in codex.example.toml for a local stdio connection. Limit the design directory to files you intend to share.',
  'MCPクライアントの利用条件や料金を確認してください。設定は自動では変更されません。',
  'Review your MCP client’s terms and costs. Client settings are not changed automatically.',
  '',
  'https://github.com/yassan8/co-opt/blob/main/documentation/local-analysis.md',
  'https://github.com/yassan8/co-opt/blob/main/README.md',
  'Third-party notices are in legal/ and runtime/NODE-LICENSE.txt.',
].join('\n') + '\n');

mkdirSync(staging, { recursive: true });
const name = assetsFor(version, platform).tools;
writeFileSync(join(staging, name), await zip.generateAsync({
  platform: 'UNIX', type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 },
}));
console.log(name + ' built for ' + process.platform + '/' + process.arch);
