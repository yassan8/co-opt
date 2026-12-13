import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { catalog } from '../../src/commands/web-api.mjs';

const commands = catalog();
const operations = Object.keys(commands.operations).sort();
assert.deepEqual(operations, Object.keys(commands.operationNamesJa).sort());
assert.ok(commands.calculators.includes(commands.operations.compute.name));
assert.ok(commands.console.some(entry => entry.name === commands.operations.command.text));
await mkdir('generated', { recursive: true });
await writeFile('generated/console-catalog.json', JSON.stringify(commands, null, 2) + '\n');
console.log(commands.console.length, 'console commands,', operations.length, 'JSON operations,',
  commands.calculators.length, 'calculators');
