import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { compile } from 'json-schema-to-typescript';
import ts from 'typescript';

const schemas = JSON.parse(execFileSync('cargo', [
  'run', '--locked', '--quiet', '--package', 'co-opt-contracts',
], { encoding: 'utf8' }));
const file = '../../src/shared/contracts/optics.ts';
const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest);
await mkdir('generated', { recursive: true });
for (const schema of Object.values(schemas)) {
  const name = schema.title;
  const contract = source.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === name);
  if (!contract) throw new Error('Missing TypeScript interface ' + name);

  // The Web backend also has optional extensions. Check the native field names in the shared type.
  const shared = new Set(contract.members.map(member => member.name.getText(source)));
  const fields = Object.keys(schema.properties);
  const missing = fields.filter(key => !shared.has(key));
  if (missing.length) throw new Error(name + ' missing from ' + file + ': ' + missing.join(', '));

  const base = 'generated/' + name;
  const types = await compile(schema, name, { bannerComment: '' });
  await writeFile(base + '.schema.json', JSON.stringify(schema, null, 2) + '\n');
  await writeFile(base + '.d.ts', types);
  console.log(name, fields.length, 'native field names checked');
}
