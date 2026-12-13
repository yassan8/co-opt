import { appendFileSync, readFileSync } from 'node:fs';
import { buildInfo, assemble, readUpload } from './manifest.mjs';
import { checksumsFile } from '../../src/distribution/release.mjs';

const info = buildInfo(process.env);
const output = '.tmp/release';
const hash = assemble('.tmp/incoming', output, info);
const files = readUpload(output, hash);
console.log('Verified ' + files.size + ' files at ' + info.commit);
appendFileSync(process.env.GITHUB_OUTPUT, 'checksum=' + hash + '\n');
appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
  '### co-opt v' + info.version, '', 'Commit ' + info.commit, 'Optical engine SHA-256 ' + info.engine,
  '', '~~~', readFileSync(output + '/' + checksumsFile, 'utf8').trim(), '~~~',
  process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    ? '**Rehearsal only. No tag or release was created.**' : 'Staged for a tagged release.', '',
].join('\n'));
