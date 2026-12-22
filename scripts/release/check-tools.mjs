// Reopen the ZIP using the OS archive tool and run both transports with the
// extracted executable, including paths containing spaces and non-ASCII text.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { assetsFor } from '../../src/distribution/assets.mjs';
import { platform, version, staging } from './settings.mjs';
import { checkNativeCli } from './check-native-cli.mjs';
import { reference } from '../../diagnostics/ci/references.mjs';

const win = process.platform === 'win32';
const archive = join(staging, assetsFor(version, platform).tools);
mkdirSync('.tmp/verify-packages', {recursive: true});
const folder = mkdtempSync(resolve('.tmp/verify-packages/co-opt 試験 '));
if (win) {
  // Windows tar can replace a Japanese path with '?' on English hosts.
  // Pass both paths as Unicode environment variables to the .NET ZIP reader.
  execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; [IO.Compression.ZipFile]::ExtractToDirectory($env:COOPT_ZIP, $env:COOPT_DEST)"
  ], { env: { ...process.env, COOPT_ZIP: archive, COOPT_DEST: folder }, windowsHide: true });
} else {
  execFileSync('ditto', ['-x', '-k', archive, folder]);
}
const cwd = join(folder, 'co-opt-cli-mcp');
const runtime = join(cwd, 'runtime', win ? 'node.exe' : 'node');
const entry = join(cwd, 'engine/ts/raytracing/main.mjs');
for (const name of ['package.json', 'surface_origins.js', 'surface_origins_bg.wasm', 'LICENSE-SLSQP.txt']) {
  assert.ok(readFileSync('rust-wasm/pkg/' + name).equals(readFileSync(join(cwd, 'engine/pkg', name))), name);
}
const opts = { cwd, encoding: 'utf8', timeout: 120000, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] };
assert.equal(execFileSync(runtime, [entry, '--version'], opts).trim(), version);
const launch = (...args) => win
  ? execFileSync(process.env.ComSpec, ['/d', '/c', 'co-opt.cmd', ...args], opts)
  : execFileSync(join(cwd, 'co-opt'), args, opts);
if (win) checkNativeCli(cwd,launch);

// Run twice via the packaged launcher. The first generation replaces the
// current catalog row. Explicit references must keep the original ranking.
const candidateModel = 'examples/candidate-unit.json';
const candidateSetup = JSON.parse(launch('inspect', '--model', candidateModel)).configurations[0];
assert.equal(candidateSetup.fieldCount, 3);
assert.equal(candidateSetup.wavelengthsNm.length, 3);
const generated = JSON.parse(launch('workflow', '--model', candidateModel, '--conditions', 'examples/candidate-conditions.json'));
const original = generated.results[0].data;
assert.equal(original.preview.stats.workLimitReached, false);
assert.equal(original.preview.rows.length, 10);
assert.deepEqual(original.preview.rows[0].row, ['14.67','3.08','N-BK7','0','25.9']);
for (const {digits} of original.preview.rows) assert.equal([...digits.join('')].sort().join(''), '0123456789');
const checkAgain = {detail:'full', steps:[
  {op:'discrete-groups', exportCsv:'Stock lens'},
  {op:'discrete-groups', generator:{id:'Stock lens', previewOnly:true}},
]};
writeFileSync(join(cwd, 'saved-table.json'), JSON.stringify(generated.results[1].data), {flag:'wx'});
writeFileSync(join(cwd, 'check-table.json'), JSON.stringify(checkAgain), {flag:'wx'});
const reopened = JSON.parse(launch('inspect', '--model', 'saved-table.json')).configurations[0];
assert.equal(reopened.fieldCount, candidateSetup.fieldCount);
assert.deepEqual(reopened.wavelengthsNm, candidateSetup.wavelengthsNm);
const check = JSON.parse(launch('workflow', '--model', 'saved-table.json', '--conditions', 'check-table.json'));
assert.equal(check.results[0].data.csv, original.csv);
assert.deepEqual(check.results[1].data.preview.rows, original.preview.rows);
console.log('Saved and regenerated 10 linked candidates in rank order');
const e1 = 'examples/surface-e1.json';
const [setup] = JSON.parse(launch('inspect', '--model', e1)).configurations;
assert.deepEqual(setup.wavelengthsNm, [550]);
const surface = JSON.parse(launch('surface', '--model', e1, '--conditions', 'examples/surface-trace.json'));
assert.equal(surface.conditions.backend, 'rust-wasm');
const rms = surface.result.rows.find(row => row.id === 'spotRmsUm');
assert.ok(Math.abs(rms.value - 554.1624906463) <= 1e-6);
assert.ok(Math.abs(rms.derivatives[0] / -55837.93099246 - 1) <= 1e-6);
assert.ok(Math.abs(rms.derivatives[1] / -2377223.424748 - 1) <= 1e-6);
const inspected = launch('inspect', '--model', 'examples/model.json');
assert.equal(JSON.parse(inspected).documentSha256, reference.modelSha256);
const lookup = JSON.parse(launch('catalog', '--conditions', 'examples/psf-input.json'));
assert.ok(lookup.schema.properties.parameters.required.includes('gridOpd'));
const psf = JSON.parse(launch('analyze', '--model', 'examples/model.json', '--conditions', 'examples/psf.json'));
assert.ok(Number.isFinite(psf.result?.fwhm?.average), 'Packaged PSF example must return a numerical FWHM');
execFileSync(process.execPath, ['--test', 'tests/local-api.test.mjs'], {
  env: { ...process.env, COOPT_LOCAL_RUNTIME: runtime, COOPT_LOCAL_ENTRY: entry },
  stdio: 'inherit', timeout: 360000, windowsHide: true,
});
console.log('Extracted CLI, MCP stdio and numerical comparison passed on ' + platform);
