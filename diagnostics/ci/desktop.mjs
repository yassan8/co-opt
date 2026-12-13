import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { inputs, waveCases, verifyWave, verifyMtf, finiteClose } from './references.mjs';

const html = readFileSync('dist-desktop/index.html', 'utf8');
assert.doesNotMatch(html, /(?:src|href)=["'](?:https?:|\/co-opt\/)/i);
for (const asset of ['vendor/tabulator.min.js','vendor/tabulator.min.css','vendor/lz-string.min.js']) {
  assert.ok(html.includes('"/' + asset + '"') && readFileSync('dist-desktop/' + asset).length > 0, asset);
}
const dir = resolve('.tmp/desktop-verification');
mkdirSync(dir, { recursive: true });
const probe = { ...inputs(), waves: waveCases.map(row => row.conditions) };
await build({
  stdin: {
    contents: "import { verify } from './diagnostics/ci/desktop-probe.mjs'; verify(" + JSON.stringify(probe) + ");",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'browser', target: 'es2020', outfile: dir + '/probe.js',
});

const cargo = spawnSync('cargo', [
  'build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
  '--features', 'tauri/custom-protocol', '--example', 'verify_desktop',
], { stdio: 'inherit', env: { ...process.env, COOPT_TAURI_TEST_MANIFEST: '1' } });
assert.ifError(cargo.error);
assert.equal(cargo.status, 0, 'Desktop verification build failed');
const win = process.platform === 'win32';
const program = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target',
  'release/examples/verify_desktop' + (win ? '.exe' : ''));
const child = spawnSync(program, [], {
  windowsHide: true, encoding: 'utf8', timeout: 200000, maxBuffer: 4 * 1024 ** 2,
  env: { ...process.env, ...(win && {
    WEBVIEW2_USER_DATA_FOLDER: dir + '/profile', APPDATA: dir + '/roaming', LOCALAPPDATA: dir + '/local',
  }) },
});
assert.ifError(child.error);
if (child.stderr) process.stderr.write(child.stderr);
assert.equal(child.status, 0, 'WebView process failed');
const key = 'COOPT_DESKTOP_RESULT=';
const results = child.stdout.split(/\r?\n/).filter(line => line.startsWith(key));
assert.equal(results.length, 1, 'Expected one result from the bundled WebView');
const { error, native, mtf, waves } = JSON.parse(results[0].slice(key.length));
assert.ok(!error, error);
assert.equal(native.backend, 'native-rust-mtf-map');
assert.deepEqual(native.sampledFrequenciesLpmm, [0, 25, 50]);
for (const [i, sag] of [1, Math.SQRT1_2, 0].entries()) {
  finiteClose(native.sampledMtfSagittal[i], sag, 1e-9, 'native sagittal MTF');
  finiteClose(native.sampledMtfTangential[i], 1, 1e-9, 'native tangential MTF');
}
assert.equal(waves.length, waveCases.length);
for (const [index, row] of waves.entries()) {
  assert.equal(row.rms.unit, 'waves');
  assert.equal(row.conditions.field, waveCases[index].conditions.field);
  assert.equal(row.conditions.referenceSphere.mode, 'exit-pupil');
  assert.deepEqual(row.conditions.removedTerms, []);
  verifyWave(row.rms.value, row.samples.valid, waveCases[index]);
}
console.log({ os: process.platform, arch: process.arch, nativeMtfValues: 6,
  desktopWavefrontCases: waves.length, desktopMtf: verifyMtf(mtf) });
