import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { appendSummary, typeReport } from './summary.mjs';

const list = new URL('./type-errors.json', import.meta.url);
const normalize = text => text.replaceAll('\\', '/').replaceAll(process.cwd().replaceAll('\\', '/') + '/', '');

// Line numbers move when code is inserted. Match the file, TypeScript code and complete
// diagnostic, retaining multiplicity so another occurrence is still a new failure.
export function compare(expected, actual) {
  const counts = new Map();
  for (const key of expected) counts.set(key, (counts.get(key) ?? 0) + 1);
  const added = [];
  for (const item of actual) {
    const left = counts.get(item.key) ?? 0;
    if (left) counts.set(item.key, left - 1);
    else added.push(item);
  }
  return { added, fixed: [...counts.values()].reduce((sum, n) => sum + n, 0) };
}

function run() {
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const project = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  if (project.errors.length) throw Error(ts.formatDiagnostics(project.errors, ts.createCompilerHost(project.options)));
  const program = ts.createProgram({
    rootNames: project.fileNames, options: { ...project.options, noEmit: true },
    projectReferences: project.projectReferences,
  });
  const diagnostics = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
  const errors = diagnostics.map(d => {
    const name = d.file ? normalize(path.relative(process.cwd(), d.file.fileName)) : '<project>';
    const where = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
    const message = normalize(ts.flattenDiagnosticMessageText(d.messageText, ' '));
    return { key: name + ' TS' + d.code + ' ' + message, line: (where?.line ?? 0) + 1 };
  });
  if (process.argv.includes('--record')) {
    if (process.env.GITHUB_ACTIONS) throw Error('CI cannot regenerate the diagnostic baseline');
    if (errors.length) throw Error('Resolve all TypeScript errors before updating the version.');
    const baseline = { typescript: ts.version, errors: [] };
    writeFileSync(list, JSON.stringify(baseline, null, 2) + '\n');
    console.log('Recorded', errors.length, 'errors. Review the diff before committing.');
    return;
  }
  const baseline = JSON.parse(readFileSync(list, 'utf8'));
  if (baseline.typescript !== ts.version) throw Error('TypeScript version changed. Review the baseline.');
  const { added, fixed } = compare(baseline.errors, errors);
  appendSummary(typeReport(errors.length, added.length, fixed));
  console.log('TypeScript', ts.version, 'checked', program.getSourceFiles().length, 'files.', errors.length,
    'errors,', added.length, 'new,', fixed, 'resolved.');
  for (const { key, line } of added.slice(0, 40)) console.error('New at line ' + line + ': ' + key);
  if (errors.length) process.exitCode = 1;
  if (fixed) console.warn('Remove resolved entries with npm run verify:types -- --record and review the diff.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) run();
