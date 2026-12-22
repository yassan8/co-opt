// Append the Desktop notices once, including when the build is retried.
import { readFileSync, writeFileSync } from 'node:fs';
import { rustNotices } from './rust-notices.mjs';

const file = 'dist-desktop/legal/third-party.txt';
const header = '\n\n=== co-opt native dependencies ===\n';
writeFileSync(file, readFileSync(file,'utf8').split(header)[0] + header + rustNotices());
