import { savedOperations } from '../../src/analysis/operation-schema.mjs';
import { z } from 'zod';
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

const tools = new Set();
const definitions = {};
for (const [op, { tool, conditions, label, example }] of Object.entries(savedOperations)) {
  assert.equal(commands.operationNamesJa[op], label);
  assert.deepEqual(commands.operations[op], example);
  assert.ok(!tools.has(tool), 'Duplicate MCP tool name ' + tool);
  tools.add(tool);
  if (conditions) conditions.parse(example.conditions);
  definitions[op] = { tool, example, conditions: conditions ? z.toJSONSchema(conditions) : null };
}
await writeFile('generated/saved-operations.json', JSON.stringify(definitions, null, 2) + '\n');
