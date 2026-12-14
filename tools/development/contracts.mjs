import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { compile } from 'json-schema-to-typescript';
import ts from 'typescript';

const schemas = JSON.parse(execFileSync('cargo', [
  'run', '--locked', '--quiet', '--package', 'co-opt-contracts',
], { encoding: 'utf8' }));
const file = '../../src/shared/contracts/optics.ts';
const program = ts.createProgram([file], { noEmit: true, target: ts.ScriptTarget.Latest });
const source = program.getSourceFile(file);
if (!source) throw new Error('Cannot read ' + file);
const checker = program.getTypeChecker();
await mkdir('generated', { recursive: true });
for (const schema of Object.values(schemas)) {
  const name = schema.title;
  const contract = source.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === name);
  if (!contract) throw new Error('Missing TypeScript interface ' + name);

  // The Web backend also has optional extensions. Check the native field names in the shared type.
  // Include inherited members such as KernelWorkers without exempting any Rust field.
  const members = checker.getPropertiesOfType(checker.getTypeAtLocation(contract));
  const shared = new Set(members.map(member => member.getName()));
  const fields = Object.keys(schema.properties);
  const missing = fields.filter(key => !shared.has(key));
  if (missing.length) throw new Error(name + ' missing from ' + file + ': ' + missing.join(', '));

  const base = 'generated/' + name;
  const types = await compile(schema, name, { bannerComment: '' });
  await writeFile(base + '.schema.json', JSON.stringify(schema, null, 2) + '\n');
  await writeFile(base + '.d.ts', types);
  console.log(name, fields.length, 'native field names checked');
}
