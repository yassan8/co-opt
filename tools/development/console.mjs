import { savedOperations } from '../../src/analysis/operation-schema.mjs';
import { describeInput,localOperations } from '../local/operations.mjs';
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
for (const [op, { tool, conditions, label, example }] of Object.entries(localOperations)) {
  if (Object.hasOwn(savedOperations,op)) {
    assert.equal(commands.operationNamesJa[op], label);
    assert.deepEqual(commands.operations[op], example);
  }
  assert.ok(!tools.has(tool), 'Duplicate MCP tool name ' + tool);
  tools.add(tool);
  if (conditions) conditions.parse(example.conditions);
  definitions[op] = { tool, example, conditions: conditions ? z.toJSONSchema(conditions) : null };
}
assert.deepEqual(localOperations.analyze.conditions.shape.name.options,commands.analyses.flatMap(group=>group.items.map(item=>item.value)));
assert.deepEqual(localOperations.workflow.conditions.shape.steps.element.options.map(step=>step.shape.op.value).sort(),operations);
for (const calculator of commands.calculators) assert.ok(describeInput({calculator}).schema);
for (const step of operations) assert.ok(describeInput({step}).schema);
await writeFile('generated/saved-operations.json', JSON.stringify(definitions, null, 2) + '\n');
