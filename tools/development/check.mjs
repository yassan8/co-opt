import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const task = process.argv[2];
const tasks = ['architecture', 'contracts', 'console', 'workflows'];
if (task && !tasks.includes(task)) {
  throw new Error('Choose a task from ' + tasks.join(', '));
}

// The source files live outside this small Nx workspace. Always read the current files.
const run = spawnSync(process.execPath, [
  'node_modules/nx/dist/bin/nx.js', 'run-many', '--targets=' + (task || tasks.join(',')),
  '--skip-nx-cache', '--outputStyle=static',
], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    NX_NO_CLOUD: 'true',
    NX_DAEMON: 'false',
    NX_TUI: 'false',
    NX_INTERACTIVE: 'false',
    NX_TELEMETRY: 'false',
  },
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
