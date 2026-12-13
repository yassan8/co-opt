import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture, inputs, reference, waveCases, verifyMtf, verifyWave } from '../diagnostics/ci/references.mjs';
import { asCsv } from '../tools/cli/csv.mjs';

const executable = process.env.COOPT_LOCAL_RUNTIME || process.execPath;
const command = process.env.COOPT_LOCAL_ENTRY
  ? [process.env.COOPT_LOCAL_ENTRY]
  : ['--import', 'tsx', 'tools/cli/main.mjs'];
const cwd = fileURLToPath(new URL('../', import.meta.url));
const model = fileURLToPath(new URL('model.json', fixture));
const conditions = waveCases.map(row => row.conditions);

function cli(args, success = true) {
  const result = spawnSync(executable, [...command, ...args], {
    cwd, windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 ** 2, encoding: 'utf8',
  });
  assert.ifError(result.error);
  if (!success) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    return result.stderr;
  }
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('CLI writes a new CSV file, preserves inputs and rejects invalid references', async t => {
  const dir = path.join(cwd, 'node_modules/.cache');
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(path.join(dir, 'api test-'));
  const file = path.join(tmp, 'wave.json'), output = path.join(tmp, 'result.csv');
  t.after(async () => {
    for (const f of [file, output]) await unlink(f).catch(() => {});
    await rmdir(tmp);
  });
  await writeFile(file, JSON.stringify(conditions));
  const args = ['wavefront-rms', '--model', model, '--conditions', file, '--out', output];
  assert.equal(cli(args), '');
  const csv = await readFile(output, 'utf8');
  const rows = csv.trim().split('\r\n');
  assert.equal(rows.length, 5);
  assert.match(rows[0], /rmsWaves,rmsUm,gridSize,validSamples/);
  for (const [i, row] of rows.slice(1).entries()) {
    const fields = row.split(',');
    verifyWave(Number(fields[3]), Number(fields[6]), waveCases[i]);
    assert.equal(fields.at(-1), reference.modelSha256);
  }
  assert.match(cli(args, false), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), csv);
  const invalid = { ...conditions[0], referenceMode: 'optalix-direct' };
  assert.match(cli(['wavefront-rms', '--model', model, '--conditions', JSON.stringify(invalid)], false), /sphere radius/i);
  assert.match(cli(['inspect', '--model', model, '--out', file], false), /EEXIST/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), conditions);
  assert.match(asCsv('inspect', {configurations:[{id:'=test', name:'a,"b"'}]}), /'=test,"a,""b"""/);
});

test('stdio negotiates MCP and returns the same saved-model results as CLI', { timeout: 180000 }, async t => {
  const server = spawn(executable, [...command, 'mcp', '--root', fileURLToPath(fixture)], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let errors = '';
  server.stderr.setEncoding('utf8').on('data', text => { errors = (errors + text).slice(-2048); });
  t.after(() => { server.stdin.end(); if (server.exitCode == null) server.kill(); });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(message) {
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await lines.next();
    assert.ok(!line.done, errors || 'server closed before the response');
    const response = JSON.parse(line.value);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  }
  const init = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'co-opt-tests', version: '1' },
  });
  assert.equal(init.protocolVersion, '2025-11-25');
  send({ method: 'notifications/initialized' });
  const catalog = await request('tools/list', {});
  const ops = { inspect: 'coopt_inspect_design', 'wavefront-rms': 'coopt_wavefront_rms', mtf: 'coopt_mtf' };
  assert.deepEqual(catalog.tools.map(tool => tool.name).sort(), Object.values(ops).sort());
  assert.ok(catalog.tools.every(tool => tool.annotations.readOnlyHint === true));
  const call = (op, args) => request('tools/call', { name: ops[op], arguments: args });
  const denied = await call('inspect', { path: path.join(cwd, 'package.json') });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /outside/);
  for (const [op, input] of [['inspect'], ['wavefront-rms', conditions], ['mtf', inputs().conditions]]) {
    const response = await call(op, { path: model, conditions: input });
    assert.ok(!response.isError, response.content[0].text.slice(0, 240));
    const viaMcp = response.structuredContent;
    assert.deepEqual(JSON.parse(response.content[0].text), viaMcp);
    const args = [op, '--model', model];
    if (input) args.push('--conditions', JSON.stringify(input));
    const viaCli = JSON.parse(cli(args));
    assert.deepEqual(viaMcp, viaCli, op + ' must return identical results over both transports');
    if (op === 'inspect') {
      assert.equal(viaCli.documentSha256, reference.modelSha256);
      assert.equal(viaCli.configurations.length, 3);
    } else if (op === 'wavefront-rms') {
      assert.equal(viaCli.results.length, waveCases.length);
      viaCli.results.forEach((row, i) => {
        verifyWave(row.rms.value, row.samples.valid, waveCases[i]);
        assert.equal(row.rms.unit, 'waves');
        assert.equal(row.model.documentSha256, reference.modelSha256);
        assert.equal(row.conditions.field, conditions[i].field);
        assert.equal(row.conditions.imageSurface, 39);
        assert.equal(row.conditions.wavelengthNm, 550);
        assert.deepEqual(row.conditions.removedTerms, []);
      });
    } else {
      assert.equal(verifyMtf(viaCli).comparedValues, 96);
      const csv = cli([...args, '--format', 'csv']);
      assert.equal(csv.trim().split('\r\n').length, 49);
      assert.match(csv, /frequencyLpMm,sagittal,tangential/);
    }
  }
  const missing = await call('wavefront-rms', {path: model, conditions: [{...conditions[0], field: 999}]});
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /existing saved field/);
});
