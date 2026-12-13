// Only the validated content set is trusted. Ignore ZIP compression, directory timestamps and file order.
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
const commit = 'aa6abb827d852dac62e30a3add14a4bf1b49c176';
const expected = 'aea191940907ffa71bbb4a7c853169d232c81f15bbc481465e5d5ec50b8ccb39';
const output = fileURLToPath(new URL('../data/rii.generated.json', import.meta.url));
const url = 'https://codeload.github.com/polyanskiy/refractiveindex.info-database/zip/' + commit;
const hash = (data) => createHash('sha256').update(data).digest('hex');
const names = { ohara: 410, schott: 156, hoya: 190, hikari: 363, sumita: 176, cdgm: 314 };
async function fetchArchive() {
  if (process.env.RII_ZIP) return readFile(process.env.RII_ZIP);
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok)
    throw Error('RII download: HTTP ' + response.status + ' (set RII_ZIP for offline preparation)');
  return Buffer.from(await response.arrayBuffer());
}
async function generate() {
  const archive = await fetchArchive();
  if (archive.length > 64000000) throw Error('RII archive too large');
  const zip = await JSZip.loadAsync(archive);
  if (zip.comment !== commit) throw Error('Unexpected RII Git commit');
  const entries = Object.keys(zip.files)
    .sort()
    .filter((f) =>
      /^[^/]+\/database\/data\/(specs\/(ohara|schott|hoya|hikari|sumita|cdgm)\/optical\/[^/]+\.yml|main\/SiO2\/nk\/Malitson\.yml)$/.test(
        f,
      ),
    );
  if (entries.length !== 1610) throw Error('Unexpected RII path count');
  const digest = createHash('sha256'),
    records = [],
    seen = new Set();
  for (const file of entries) {
    const e = zip.files[file],
      path = file.slice(file.indexOf('/') + 1);
    if (e.unsafeOriginalName !== file || e._data.uncompressedSize > 500000) throw Error('Unexpected RII entry');
    const bytes = await e.async('nodebuffer');
    digest.update(path + '\0' + hash(bytes) + '\n');
    const text = bytes.toString('utf8');
    const silica = path.includes('/SiO2/');
    const maker = silica ? 'Special' : path.split('/')[3];
    const name = silica ? 'SILICA' : path.split('/').pop().slice(0, -4);
    const key = maker + '/' + name.toUpperCase().replace(/\s/g, '');
    if (seen.has(key)) throw Error('Duplicate ' + key);
    seen.add(key);
    if (!silica) names[maker]--;
    // Narrow parser for the pinned YAML subset. DATA can also contain tabulated extinction.
    const m = text.match(/- type:\s*formula ([123])\s+wavelength_range: ([^\n]+)\s+coefficients: ([^\n]+)/);
    if (!m) throw Error('Missing formula ' + path);
    const coefficients = m[3].trim().split(/\s+/).map(Number);
    const [min, max] = m[2].trim().split(/\s+/).map(Number);
    if (!(min > 0 && max > min) || !coefficients.every(Number.isFinite) || coefficients.length % 2 !== 1)
      throw Error(path);
    records.push({
      manufacturer: silica ? 'Special' : maker.toUpperCase(),
      name,
      path,
      formula: 'RII' + m[1],
      coefficients,
      min,
      max,
    });
  }
  if (Object.values(names).some((n) => n !== 0) || digest.digest('hex') !== expected)
    throw Error('RII paths or content changed');
  await mkdir(dirname(output), { recursive: true });
  const data = JSON.stringify({ commit, records }) + '\n';
  // Pinned generated JSON is also checked when offline builds reuse it.
  if (jsonDigest && hash(data) !== jsonDigest) throw Error('Unexpected generated content');
  if (await valid()) return;
  const tmp = output + '.' + process.pid + '.tmp';
  await writeFile(tmp, data);
  await rename(tmp, output);
  console.log('Verified RII', commit, records.length, 'records', hash(data));
}
const jsonDigest = 'c23a97e6bb3d0a776b45ce4cd0a37d2ca49c10a336ed6200bc27f076198ebfae';
async function valid() {
  try {
    return hash(await readFile(output)) === jsonDigest;
  } catch {
    return false;
  }
}
if (process.argv.includes('--audit')) {
  const r = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 16e6 });
  if (r.status !== 0) throw Error('Cannot inspect tracked files');
  const bad = r.stdout
    .split('\0')
    .filter((f) =>
      /^(dist\/|data\/(?:rii\.generated|hikari_catalog)|scripts\/(?:sumitaGlassDB|add-manufacturer-field))|\.(agf|afg|xlsx?)$|refractiveindex\.info-database.*\.zip$|rii-.*\.zip$/i.test(
        f,
      ),
    );
  if (bad.length) throw Error('Unexpected bundled catalog or build output: ' + bad.slice(0, 8));
  for (const name of r.stdout
    .split('\0')
    .filter((f) => /^(Examples|public|sample|diagnostics)\/.+\.json$/i.test(f))) {
    if (
      /"((?:__coopt)?(?:sellmeier|schott|hikari)|priceIndexByManufacturer)"\s*:/i.test(
        await readFile(name, 'utf8'),
      )
    )
      throw Error('Review embedded optical data: ' + name);
  }
}
if (process.env.RII_ZIP || process.argv.includes('--refresh') || !(await valid())) await generate();
