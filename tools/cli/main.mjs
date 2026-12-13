#!/usr/bin/env node
import { savedOperations } from '../../src/analysis/operation-schema.mjs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseJson, readJson, runLocal, version } from '../local/model.mjs';
import { asCsv } from './csv.mjs';

const help = `co-opt ${version}
${Object.entries(savedOperations).map(([op, entry]) =>
  '  co-opt ' + op + ' --model design.json' + (entry.conditions ? ' --conditions ' + op + '.json' : '')
).join('\n')}
  co-opt mcp --root <design-directory>

--conditions accepts a JSON file or inline JSON. All calculations run locally.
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
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
      model: { type: 'string' }, conditions: { type: 'string' }, format: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (values.help || !argv.length) return process.stdout.write(help);
  if (values.version) return process.stdout.write(version + '\n');
  const [op] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(savedOperations, op)) throw new Error(help);
  if (!values.model) throw new Error('Specify --model <saved-design.json>.');
  const format = values.format ?? (values.out?.toLowerCase().endsWith('.csv') ? 'csv' : 'json');
  if (!['json', 'csv'].includes(format)) throw new Error('Expected --format json or csv.');
  if (values.out && path.extname(values.out).toLowerCase() !== '.' + format) {
    throw new Error('The output extension must match the requested format.');
  }
  let conditions;
  if (op === 'inspect') {
    if (values.conditions !== undefined) throw new Error('inspect takes no conditions.');
  } else {
    const input = values.conditions?.trim();
    if (!input) throw new Error('Specify --conditions <file.json> or inline JSON.');
    conditions = input.startsWith('{') || input.startsWith('[') ? parseJson(input) : (await readJson(input)).model;
  }
  const data = await runLocal(op, values.model, conditions);
  const output = format === 'csv' ? asCsv(op, data) : JSON.stringify(data, null, 2) + '\n';
  if (values.out) await writeFile(values.out, output, { flag: 'wx' });
  else process.stdout.write(output);
}

main().catch(error => {
  console.error('co-opt:', error.message);
  process.exitCode = 1;
});
