import { publish, repo } from './publisher.mjs';
import { readUpload } from './manifest.mjs';

async function github(method, path, payload) {
  const upload = Buffer.isBuffer(payload);
  const domain = upload ? 'uploads.github.com' : 'api.github.com';
  const response = await fetch('https://' + domain + '/repos/' + repo + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(upload ? 120000 : 30000),
    headers: {
      Authorization: 'Bearer ' + process.env.GH_TOKEN,
      Accept: 'application/vnd.github+json',
      'Content-Type': upload ? 'application/octet-stream' : 'application/json',
      'User-Agent': 'co-opt-release',
    },
    body: upload ? payload : JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(method + ' ' + path + ' HTTP ' + response.status);
  return response.json();
}

const files = readUpload('.tmp/release', process.env.EXPECTED_CHECKSUM);
console.log('Published ' + await publish(process.env, files, github));
