#!/usr/bin/env node
import { withEngine } from '../local/native-engine.mjs';
import { localOperations } from '../local/operations.mjs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseJson, readJson, runLocal, version } from '../local/model.mjs';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { csvChunks } from './csv.mjs';

const help = `co-opt ${version}
${Object.entries(localOperations).map(([op, entry]) =>
  '  co-opt ' + op + (entry.needsModel === false ? '' : ' --model design.json') + (entry.conditions ? ' --conditions ' + op + '.json' : '')
).join('\n')}
  co-opt export-coating --model lens.json --surface S1 [--reverse] [--configuration <id>] --out film.json
  co-opt apply-coating --model lens.json --surface S1 --conditions film.json [--reverse] [--configuration <id>] --out new.json
  co-opt mcp --root <design-directory>

analyze, workflow and default optimize use an offline Edge, Chrome or Playwright Chromium.
--direct-slsqp          optimize --engine native only. Browser-free for supported centered lenses.
Use catalog for IDs and examples, catalog --conditions examples/psf-input.json for one schema.
Other operations require no browser. Use a UTF-8 file to preserve JSON quotes with co-opt.cmd.
--conditions accepts a JSON file or inline JSON. All calculations run locally.
--engine native|cuda|cuda-oxide|wasm|auto  wavefront-rms, spot-rms, surface, optimize or workflow
                         Default WASM. Auto selects installed native CPU or WASM.
                         Windows x64: cuda uses CubeCL, cuda-oxide uses NVIDIA CUDA Rust. Both retry on CPU.
                         See JSON execution for the observed engine and accepted GPU rays.
                         For surface lightTrace, physicalTrace, physicalProfile, diffractionOrders,
                         filmSpectrum or filmDesign use native or wasm. For Metal/Vulkan
                         use native and specify waveMap.engine = gpu in physicalTrace
                         or angleMap.engine = gpu in filmSpectrum. Check JSON for fallbacks.
--threads 1..64         Rayon worker limit for native CPU or CUDA with CPU fallback
--format json|csv      Default JSON, or CSV for --out *.csv
--out <new-file>       Default stdout. Existing files are never overwritten.
`;

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'mcp') {
    const { startServer } = await import('../mcp/server.mjs');
    return startServer(argv.slice(1));
  }
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: {
      'direct-slsqp': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
      model: { type: 'string' }, conditions: { type: 'string' }, format: { type: 'string' },
      surface:{type:'string'},configuration:{type:'string'},reverse:{type:'boolean'},
      out: { type: 'string' }, engine:{type:'string'}, threads:{type:'string'},
    },
  });
  if (values.help || !argv.length) return process.stdout.write(help);
  if (values.version) return process.stdout.write(version + '\n');
  const [op] = positionals;
  if (values['direct-slsqp'] && op !== 'optimize') throw Error('Use --direct-slsqp with optimize.');
  if (positionals.length===1&&op==='export-coating'){
    const {exportCoating}=await import('./apply-coating.mjs');
    return process.stdout.write(JSON.stringify(await exportCoating(values))+'\n');
  }
  if (positionals.length===1&&op==='apply-coating'){
    const {applyCoating}=await import('./apply-coating.mjs');
    return process.stdout.write(JSON.stringify(await applyCoating(values))+'\n');
  }
  if (positionals.length !== 1 || !Object.hasOwn(localOperations, op)) throw new Error(help);
  if(values.surface!==undefined||values.reverse!==undefined||values.configuration!==undefined)
    throw Error('--surface, --configuration and --reverse are only for apply-coating or export-coating.');
  if (localOperations[op].needsModel === false) {
    if (values.model) throw new Error(op + ' takes no model.');
  } else if (!values.model) throw new Error('Specify --model <saved-design.json>.');
  const format = values.format ?? (values.out?.toLowerCase().endsWith('.csv') ? 'csv' : 'json');
  if (!['json', 'csv'].includes(format)) throw new Error('Expected --format json or csv.');
  if (values.out && path.extname(values.out).toLowerCase() !== '.' + format) {
    throw new Error('The output extension must match the requested format.');
  }
  let conditions;
  if (!localOperations[op].conditions && (op !== 'catalog' || values.conditions === undefined)) {
    if (values.conditions !== undefined) throw new Error(op + ' takes no conditions.');
  } else {
    const input = values.conditions?.trim();
    if (!input) throw new Error('Specify --conditions <file.json> or inline JSON.');
    conditions = input.startsWith('{') || input.startsWith('[') ? parseJson(input) : (await readJson(input)).model;
  }
  const directSlsqp = values['direct-slsqp'];
  if (directSlsqp && (op !== 'optimize' || values.engine !== 'native' || format !== 'json'))
    throw Error('Use --direct-slsqp with optimize --engine native and JSON output.');
  const data = await withEngine(op, values, nativeCall => runLocal(op, values.model, conditions, {nativeCall, directSlsqp}));
  if (format === 'csv') {
    const destination=values.out ? createWriteStream(values.out,{ flags:'wx' }) : process.stdout;
    await pipeline(csvChunks(op,data),destination);
  } else {
    const output=JSON.stringify(data,null,2)+'\n';
    if (values.out) await writeFile(values.out, output, { flag: 'wx' });
    else process.stdout.write(output);
  }
}

main().catch(error => {
  console.error('co-opt:', error.message);
  process.exitCode = 1;
});
