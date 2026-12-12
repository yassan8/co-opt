import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A local launcher may be shared by several working copies. Clean checkouts
// use the installed Vite CLI with its normal foreground lifecycle.
const launcher = fileURLToPath(new URL('../private/dev-launcher.mjs', import.meta.url));
const vite = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
const entry = existsSync(launcher) ? launcher : vite;
const child = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], { stdio: 'inherit' });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
