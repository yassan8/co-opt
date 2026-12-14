import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { localOperations, lookup, toolConditions } from '../local/operations.mjs';
import { analysisRoot, runLocal, version } from '../local/model.mjs';

const pathSchema = z.string().min(1).describe('Absolute saved co-opt JSON path inside the configured design directory');

export async function startServer(args) {
  const { values } = parseArgs({ args, options: { root: { type: 'string' } } });
  const root = await analysisRoot(values.root ?? process.cwd());
  const server = new McpServer({ name: 'co-opt', version }, {
    instructions: 'Inspect a saved design before analysis. Never infer a wavelength-specific reference sphere radius.',
  });
  // The optical engine holds shared WASM state. Serialize concurrent requests.
  let queue = Promise.resolve();
  for (const [op, { tool: name, description, conditions, needsModel }] of Object.entries(localOperations)) {
    const inputSchema = z.strictObject(needsModel === false ? { conditions:lookup.optional() } :
      conditions ? { path: pathSchema, conditions:toolConditions[op] ?? conditions } : { path: pathSchema });
    server.registerTool(name, {
      description, inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: !localOperations[op].workspace, openWorldHint: false },
    }, async (input, extra) => {
      const task = queue.then(() => runLocal(op, input.path, input.conditions, { root, signal: extra?.signal }));
      queue = task.then(() => undefined, () => undefined);
      try {
        const result = await task;
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
