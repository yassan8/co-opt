import { assetsFor, platforms } from './assets.mjs';

export const repository = 'https://github.com/yassan8/co-opt';
export const releases = repository + '/releases';
export const latestApi = 'https://api.github.com/repos/yassan8/co-opt/releases/latest';
export const checksumsFile = 'SHA256SUMS.txt';

export function releaseFiles(version) {
  return platforms.flatMap(os => Object.values(assetsFor(version, os)));
}

// Only create links for complete, published sets belonging to this repository.
// Release text, external URLs and user-provided HTML are never rendered.
export function parseRelease(release) {
  if (release?.draft !== false || release.prerelease !== false ||
      typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v') ||
      !Array.isArray(release.assets)) throw new Error('Unexpected release');
  const tag = release.tag_name;
  const version = tag.slice(1);
  const files = new Map();
  for (const name of [...releaseFiles(version), checksumsFile]) {
    const url = releases + '/download/' + tag + '/' + name;
    const rows = release.assets.filter(row => row?.name === name);
    const file = rows[0];
    if (rows.length !== 1 || file.state !== 'uploaded' || file.browser_download_url !== url ||
        !Number.isSafeInteger(file.size) || file.size <= 0 ||
        typeof file.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(file.digest)) {
      throw new Error('Missing or invalid release asset: ' + name);
    }
    files.set(name, { url, name, bytes: file.size, digest: file.digest.slice(7) });
  }
  return { version, tag, href: releases + '/tag/' + tag, files };
}
