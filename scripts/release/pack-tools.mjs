// Build a self-contained CLI + stdio MCP kit. Never package a local design,
// a development settings file or a directory glob from the checkout.
import assert from 'node:assert/strict';
import { isBuiltin } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import JSZip from 'jszip';
import { assetsFor } from '../../src/distribution/assets.mjs';
import { platform, version, staging } from './settings.mjs';

assert.match(process.versions.node, /^24\./, 'Use an official Node.js 24 binary for the release');
const win = process.platform === 'win32';
const zip = new JSZip();
const kit = zip.folder('co-opt-cli-mcp');
function add(name, bytes, executable = false) {
  assert.ok(bytes.length && !kit.file(name), name);
  kit.file(name, bytes, { unixPermissions: executable ? 0o100755 : 0o100644 });
}

const { outputFiles, metafile } = await build({
  entryPoints: ['tools/cli/main.mjs'], bundle: true, write: false, platform: 'node',
  target: 'node24', format: 'esm', metafile: true, legalComments: 'eof',
  define: { 'import.meta.env.BASE_URL': '"/co-opt/"' },
  banner: { js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);" }
});
assert.equal(outputFiles.length, 1);
for (const output of Object.values(metafile.outputs)) {
  for (const external of output.imports) assert.ok(isBuiltin(external.path), external.path);
}
add('engine/ts/raytracing/main.mjs', outputFiles[0].contents);
for (const name of ['package.json', 'surface_origins.js', 'surface_origins_bg.wasm']) {
  add('engine/pkg/' + name, readFileSync('rust-wasm/pkg/' + name));
}
for (const name of ['model.json', 'conditions.json', 'wavefront.json']) {
  add('examples/' + name, readFileSync('tests/fixtures/mtf-comparison/' + name));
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
  run + ' inspect --model examples/model.json',
  run + ' wavefront-rms --model examples/model.json --conditions examples/wavefront.json --out wave.csv',
  run + ' mtf --model examples/model.json --conditions examples/conditions.json --out mtf.json',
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
