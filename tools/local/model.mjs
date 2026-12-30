import { createHash } from 'node:crypto';
import { Console } from 'node:console';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import app from '../../src-tauri/tauri.conf.json' with { type: 'json' };

import { describeInput, localOperations } from './operations.mjs';
export const version = app.version;

// Reserve stdout for JSON, CSV or the MCP transport. The existing optical
// modules also run inside a WebView, so install their minimal Node host first.
globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
globalThis.window = globalThis;
globalThis.self ??= new EventTarget();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} },
});

export function parseJson(text) {
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('Expected valid UTF-8 JSON.'); }
}

export async function analysisRoot(directory) {
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new Error('Expected a design directory.');
  return root;
}

export async function readJson(file, root) {
  if (!file || path.extname(file).toLowerCase() !== '.json') throw new Error('Specify a .json file.');
  if (root && !path.isAbsolute(file)) throw new Error('Specify an absolute design path.');
  if (process.platform === 'win32' && /^[\\/]{2}/.test(file)) throw new Error('Expected a local path.');
  const filename = await realpath(file);
  if (root) {
    const relative = path.relative(root, filename);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Design is outside the configured root.');
    }
  }
  if (path.extname(filename).toLowerCase() !== '.json' || !(await stat(filename)).isFile()) {
    throw new Error('Expected a regular JSON file.');
  }
  const handle = await open(filename, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 50 * 1024 ** 2) throw new Error('Expected a JSON file up to 50 MiB.');
    const bytes = await handle.readFile();
    const model = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const identity = { fileName: path.basename(filename), documentSha256: createHash('sha256').update(bytes).digest('hex') };
    return { model, identity };
  } finally {
    await handle.close();
  }
}

export async function runLocal(op, file, conditions, options = {}) {
  if (!Object.hasOwn(localOperations,op)) throw new Error('Unknown local operation.');
  const definition=localOperations[op];
  if (op === 'catalog') {
    if (conditions!==undefined) return describeInput(conditions);
    const { catalog }=await import('../../src/commands/catalog.mjs');
    const local=Object.fromEntries(Object.entries(localOperations).map(([name,{ tool,example,workspace }]) =>
      [name,{ tool,...example,workspace:!!workspace }]));
    return { ...catalog(),local };
  }
  const { model, identity } = await readJson(file, options.root);
  if (options.directSlsqp) {
    if (op !== 'optimize' || !options.nativeCall) throw Error('Native optimization required.');
    const input = definition.conditions.parse(conditions);
    const { directOptimize } = await import('../../src/analysis/direct-slsqp.mjs');
    return directOptimize(model, identity, input, options.nativeCall);
  }
  const versioned=(op==='analyze'||op==='optimize') && conditions?.surfaceV1!==undefined;
  if (definition.workspace && !versioned) {
    const input=definition.conditions.parse(conditions);
    const { runWorkspace }=await import('./workspace.mjs');
    return runWorkspace(op,model,identity,input,options.signal,options.nativeCall);
  }
  const { runSavedAnalysis } = await import('../../src/analysis/saved-design.mjs');
  return runSavedAnalysis({ op, model, conditions }, identity, options);
}
