import { numericIndex } from './lens-medium.ts';
import upstream from './rii.generated.json' with { type: 'json' };
import {
  derive,
  glassKey,
  GlassError,
  indexAt,
  maxPersonal,
  normalized,
  validateGlass,
  type Glass,
} from './glass-model.ts';
export { GlassError, validateGlass, glassKey, type Glass } from './glass-model.ts';

export const catalogUrl = 'https://github.com/polyanskiy/refractiveindex.info-database/tree/' + upstream.commit;
export const glassStorageKey = 'coopt.glass.user.v1';
export const glassChange = 'coopt:glass-change';
export const builtins: Glass[] = upstream.records.map((row) => derive(row as Glass));
const marker = (name: string) =>
  ({
    name,
    manufacturer: 'Special',
    nd: 1,
    vd: 0,
    formula: 'ND',
    coefficients: [],
    min: 0,
    max: Infinity,
  }) as Glass;
export const miscellaneousDB = [
  ...builtins.filter((x) => x.manufacturer === 'Special'),
  marker('AIR'),
  marker('MIRROR'),
  marker('null'),
];
const company = (m: string) => builtins.filter((g) => g.manufacturer === m);
export const oharaGlassDB = company('OHARA'),
  schottGlassDB = company('SCHOTT'),
  hoyaGlassDB = company('HOYA'),
  hikariGlassDB = company('HIKARI'),
  sumitaGlassDB = company('SUMITA'),
  cdgmGlassDB = company('CDGM');
const catalogs = [
  miscellaneousDB,
  oharaGlassDB,
  schottGlassDB,
  hoyaGlassDB,
  hikariGlassDB,
  sumitaGlassDB,
  cdgmGlassDB,
];
const baseline = new Map<string, Glass>();
for (const list of catalogs)
  for (const g of list) {
    baseline.set(glassKey(g), g);
    const short = normalized(g.name);
    // F1, F3 and BaF4 already meant CDGM before historic Hikari entries were added.
    if (!baseline.has(short) || (g.manufacturer === 'CDGM' && ['F1', 'F3', 'BAF4'].includes(short)))
      baseline.set(short, g);
  }
baseline.set('VACUUM', baseline.get('AIR')!);
let byName = new Map(baseline),
  personal: Glass[] = [],
  revision = 0;
export const glassRevision = () => revision;
export const personalGlasses = () => personal.slice();
export const isBuiltIn = (manufacturer: string, name: string) => baseline.has(glassKey({ manufacturer, name }));
export function getAllGlassDatabases() {
  return [...catalogs, personal];
}
export function findCatalogGlass(name: string) {
  return byName.get(normalized(String(name)));
}
export function catalogMaterialName(g: { name?: unknown; manufacturer?: unknown }) {
  const name = String(g.name),
    maker = String(g.manufacturer);
  return !findCatalogGlass(maker + '/' + name)?.personal && findCatalogGlass(name)?.manufacturer === maker
    ? name
    : maker + '/' + name;
}
export function checkPersonal(entries: Partial<Glass>[]) {
  if (!Array.isArray(entries) || entries.length > maxPersonal)
    throw new GlassError('Maximum / 上限 ' + maxPersonal);
  const seen = new Set<string>();
  return entries.map((row) => {
    const g = validateGlass(row),
      key = glassKey(g);
    if (baseline.has(key) || seen.has(key)) throw new GlassError('Duplicate / 重複 ' + key);
    seen.add(key);
    return g;
  });
}
export function serializePersonal(entries = personal) {
  return JSON.stringify({ format: glassStorageKey, glasses: entries });
}
export function parsePersonal(s: string) {
  const a = JSON.parse(s);
  if (a?.format !== glassStorageKey) throw new GlassError('Unknown backup / バックアップ形式が違います');
  return checkPersonal(a.glasses);
}
let storageWarning = '';
export function catalogWarning() {
  return storageWarning;
}
function install(list: Glass[]) {
  const next = new Map(baseline),
    ambiguous = new Set<string>();
  for (const g of list) {
    next.set(glassKey(g), g);
    const short = normalized(g.name);
    if (baseline.has(short)) continue;
    if (next.has(short)) next.delete(short);
    else if (!ambiguous.has(short)) next.set(short, g);
    if (!next.has(short)) ambiguous.add(short);
  }
  byName = next;
  personal = list;
  revision++;
}
export function savePersonal(entries: Partial<Glass>[]) {
  if (storageWarning) throw new GlassError('Storage error / 保存データを確認してください。 ' + storageWarning);
  const next = checkPersonal(entries);
  const serialized = serializePersonal(next);
  if (serialized.length > 2000000) throw new GlassError('2 MB storage limit / 保存上限超過');
  localStorage.setItem(glassStorageKey, serialized);
  storageWarning = '';
  install(next);
  window.dispatchEvent(new Event(glassChange));
}
if (
  typeof document !== 'undefined' &&
  typeof window !== 'undefined' &&
  typeof window.addEventListener === 'function'
) {
  const reload = () => {
    try {
      const saved = localStorage.getItem(glassStorageKey);
      install(saved ? parsePersonal(saved) : []);
      storageWarning = '';
    } catch (e) {
      storageWarning = String(e);
    }
  };
  reload();
  window.addEventListener('storage', (e) => {
    if (e.key === glassStorageKey || e.key === null) {
      reload();
      window.dispatchEvent(new Event(glassChange));
    }
  });
}
// Worker messages stay on the device. Send a private snapshot once per revision.
const workerVersions = new WeakMap<Worker, number>();
export function syncGlassWorker(worker: Worker) {
  if (workerVersions.get(worker) === revision) return;
  worker.postMessage({ cooptPrivateCatalog: serializePersonal() });
  workerVersions.set(worker, revision);
}
if (
  typeof document === 'undefined' &&
  typeof self !== 'undefined' &&
  typeof self.addEventListener === 'function'
) {
  self.addEventListener(
    'message',
    ((e: MessageEvent) => {
      if (typeof e.data?.cooptPrivateCatalog !== 'string') return;
      e.stopImmediatePropagation();
      install(parsePersonal(e.data.cooptPrivateCatalog));
    }) as EventListener,
    true,
  );
}
export function getGlassDataWithSellmeier(name: unknown): Glass | null {
  const text = String(name ?? '').trim(),
    known = findCatalogGlass(text);
  if (known) return known;
  const n = Number(text);
  if (n > 0 && n < 4) return { ...marker(text), nd: n, manufacturer: 'Numeric' };
  return null;
}
export function calculateGlassRefractiveIndex(g: Glass, w: number) {
  if (!g) throw new GlassError('Missing glass / 未登録のガラス');
  if (!g.vd && g.formula === 'ND') return g.nd;
  return indexAt(g, Number(w));
}
export function materialError(name: unknown, surface?: unknown): never {
  throw new GlassError(
    (surface == null ? '' : 'S' + surface + ' · ') + String(name) + ' · unknown material / 未登録のガラス',
  );
}

export function calculateRefractiveIndex(sellmeierCoeffs, wavelength) {
  if (!sellmeierCoeffs || wavelength <= 0) {
    return 1.0;
  }

  const { A1, A2, A3, B1, B2, B3 } = sellmeierCoeffs;
  const lambdaSquared = wavelength * wavelength;

  try {
    const n2 =
      1 +
      (A1 * lambdaSquared) / (lambdaSquared - B1) +
      (A2 * lambdaSquared) / (lambdaSquared - B2) +
      (A3 * lambdaSquared) / (lambdaSquared - B3);

    const n = Math.sqrt(n2);

    // Sanity check
    if (!isFinite(n) || n < 1.0 || n > 3.0) {
      console.warn(`⚠️ Calculated refractive index ${n} seems invalid for wavelength ${wavelength}μm`);
      return 1.0;
    }

    return n;
  } catch (error) {
    console.warn(`⚠️ Error calculating refractive index: ${error.message}`);
    return 1.0;
  }
}

/**
 * Calculate refractive index from nd / Vd using the Herzberger dispersion formula.
 * This matches the fallback described in classic optical-design literature for
 * cases where only principal index and Abbe number are available.
 *
 * n(λ) = 1 + (nd - 1) * { 1 + B(λ) + A(λ) / Vd }
 *
 * λ is expressed in micrometers.
 */
export function calculateRefractiveIndexHerzberger(nd, vd, wavelength) {
  const ndValue = Number(nd);
  const vdValue = Number(vd);
  const lambda = Number(wavelength);
  if (!Number.isFinite(ndValue) || ndValue <= 0 || !Number.isFinite(lambda) || lambda <= 0) {
    return Number.isFinite(ndValue) && ndValue > 0 ? ndValue : 1.0;
  }
  if (!Number.isFinite(vdValue) || Math.abs(vdValue) <= 1e-12) {
    return ndValue;
  }

  const lambda2 = lambda * lambda;
  const denom = lambda2 - 0.035;
  if (!Number.isFinite(denom) || Math.abs(denom) <= 1e-12) {
    return ndValue;
  }

  const denom2 = denom * denom;
  const a = -1.294878 + 0.088927 * lambda2 + 0.37349 / denom + 0.005799 / denom2;
  const b = 0.00125 - 0.007068 * lambda2 + 0.001071 / denom - 0.000218 / denom2;

  const n = 1 + (ndValue - 1) * (1 + b + a / vdValue);
  if (!Number.isFinite(n) || n < 1.0 || n > 3.0) {
    return ndValue;
  }
  return n;
}

export function findSimilarGlassesByNdVd(targetNd, targetVd, maxResults = 20) {
  if (!Number.isFinite(targetNd) || !Number.isFinite(targetVd)) return [];
  if (targetNd <= 0 || targetNd >= 4) return [];
  if (targetVd <= 0) return [];

  const n = Number(maxResults);
  const limit = Number.isFinite(n) && n > 0 ? Math.floor(n) : 20;
  return rankGlasses(targetNd,targetVd).slice(0,limit).map(({glass, ...match})=>match);
}

export type GlassReference = {nd: number; vd?: number; glass?: Glass};

export function glassReference(material: string, abbe?: number): GlassReference | undefined {
  const glass = findCatalogGlass(material);
  const nd = glass?.nd ?? numericIndex(material);
  if (!(nd > 1 && Number.isFinite(nd))) return;
  const vd = glass?.vd ?? abbe;
  return {nd, vd: vd > 0 && Number.isFinite(vd) ? vd : undefined, glass};
}

// Rank the same catalog used by the optimizer. Filters and paging are applied
// afterwards, so narrowing a search never changes the relative distances.
export function nearbyGlasses(reference: GlassReference): Glass[] {
  return rankGlasses(reference.nd, reference.vd)
    .filter(({glass, nd, vd}) => glass !== reference.glass && nd > 1 && vd > 0)
    .map(({glass}) => glass);
}

function rankGlasses(targetNd: number, targetVd?: number) {
  const dbs = getAllGlassDatabases();
  let minNd = Infinity;
  let maxNd = -Infinity;
  let minVd = Infinity;
  let maxVd = -Infinity;

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const glass of db) {
      if (!glass) continue;
      const nd = glass.nd;
      const vd = glass.vd;
      if (!Number.isFinite(nd) || !Number.isFinite(vd)) continue;
      if (nd < minNd) minNd = nd;
      if (nd > maxNd) maxNd = nd;
      if (vd < minVd) minVd = vd;
      if (vd > maxVd) maxVd = vd;
    }
  }

  const ndRange = Number.isFinite(maxNd - minNd) && maxNd > minNd ? maxNd - minNd : 1;
  const vdRange = Number.isFinite(maxVd - minVd) && maxVd > minVd ? maxVd - minVd : 1;

  const out: Array<{glass:Glass; name:string; nd:number; vd:number; manufacturer:string;
    ndDiff:number; vdDiff:number; totalDiff:number}> = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const glass of db) {
      if (!glass) continue;

      const nd = Number(glass.nd);
      const vd = Number(glass.vd);
      if (!Number.isFinite(nd) || !Number.isFinite(vd)) continue;
      const ndDiff = nd - targetNd;
      const vdDiff = targetVd === undefined ? 0 : vd - targetVd;
      const normalizedNdDiff = Math.abs(ndDiff) / ndRange;
      const normalizedVdDiff = Math.abs(vdDiff) / vdRange;
      const totalDiff = normalizedNdDiff + normalizedVdDiff;
      out.push({
        glass, name: catalogMaterialName(glass),
        nd,
        vd,
        manufacturer: glass.manufacturer || 'Unknown',
        ndDiff,
        vdDiff,
        totalDiff,
      });
    }
  }

  out.sort((a, b) => {
    const scoreDiff = a.totalDiff - b.totalDiff;
    if (scoreDiff !== 0) return scoreDiff;

    const ndAbsDiff = Math.abs(a.ndDiff) - Math.abs(b.ndDiff);
    if (ndAbsDiff !== 0) return ndAbsDiff;

    const vdAbsDiff = Math.abs(a.vdDiff) - Math.abs(b.vdDiff);
    if (vdAbsDiff !== 0) return vdAbsDiff;

    return a.name.localeCompare(b.name);
  });
  return out;
}

function __normalizeGlassNameForSearch(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function __levenshteinDistance(a, b, maxDistance = 32) {
  const s = String(a ?? '');
  const t = String(b ?? '');
  if (s === t) return 0;
  const n = s.length;
  const m = t.length;
  if (n === 0) return m;
  if (m === 0) return n;

  // Quick bound check
  if (Math.abs(n - m) > maxDistance) return maxDistance + 1;

  /** @type {number[]} */
  let prev = new Array(m + 1);
  /** @type {number[]} */
  let cur = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;

  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    const sc = s.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = sc === t.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      const v = Math.min(del, ins, sub);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[m];
}

/**
 * Suggest glass names by fuzzy-ish name similarity (for unknown material names).
 *
 * @param {string} query
 * @param {number} [maxResults=20]
 * @returns {Array<{name:string, score:number, manufacturer:string}>}
 */
export function findSimilarGlassNames(query, maxResults = 20) {
  const q = String(query ?? '').trim();
  if (q === '') return [];

  const qn = __normalizeGlassNameForSearch(q);
  if (qn === '') return [];

  const dbs = getAllGlassDatabases();
  /** @type {Array<{name:string, score:number, manufacturer:string, nd:number, vd:number}>} */
  const out = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const g of db) {
      const glass = g;
      if (!glass || typeof glass.name !== 'string') continue;
      const name = catalogMaterialName(glass);
      const nn = __normalizeGlassNameForSearch(name);
      if (nn === '') continue;

      // Strong signal: substring match (normalized)
      let score;
      if (nn.includes(qn) || qn.includes(nn)) score = 0;
      else score = __levenshteinDistance(qn, nn, 24);

      out.push({
        name,
        score,
        manufacturer: glass.manufacturer || 'Unknown',
        nd: glass.nd,
        vd: glass.vd,
      });
    }
  }

  out.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  const n = Number(maxResults);
  const limit = Number.isFinite(n) && n > 0 ? Math.floor(n) : 20;
  return out.slice(0, limit);
}

/**
 * Get primary wavelength from Source table
 * @returns {number} Primary wavelength in micrometers (μm)
 */
export function getPrimaryWavelength() {
  const DEBUG = !!(typeof globalThis !== 'undefined' && (globalThis.__PSF_DEBUG || globalThis.__OPD_DEBUG));
  if (DEBUG) console.log('🔍 getPrimaryWavelength called from glass.js');
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.getPrimaryWavelength === 'function' &&
      window.getPrimaryWavelength !== getPrimaryWavelength
    ) {
      const delegatedValue = Number(window.getPrimaryWavelength());
      if (Number.isFinite(delegatedValue) && delegatedValue > 0) {
        if (DEBUG) console.log(`✅ Delegated primary wavelength (glass.js): ${delegatedValue} μm`);
        return delegatedValue;
      }
    }

    // グローバルのtableSourceオブジェクトを使用
    if (typeof window !== 'undefined' && window.tableSource && typeof window.tableSource.getData === 'function') {
      const sourceData = window.tableSource.getData();
      if (DEBUG) console.log('📊 Source data (glass.js):', sourceData);

      // Primary Wavelengthに設定されている最新のエントリを使う
      const primaryEntries = sourceData.filter((row) => row.primary === 'Primary Wavelength');
      const primaryEntry = primaryEntries.length > 0 ? primaryEntries[primaryEntries.length - 1] : null;
      if (DEBUG) console.log('🎯 Primary entry found (glass.js):', primaryEntry);

      if (primaryEntry && primaryEntry.wavelength) {
        const wavelength = parseFloat(primaryEntry.wavelength);
        if (!isNaN(wavelength)) {
          if (DEBUG) console.log(`✅ Primary wavelength found (glass.js): ${wavelength} μm`);
          return wavelength;
        }
      }

      // 見つからない場合はデフォルト値（d線）
      if (DEBUG) console.log('⚠️ Primary wavelength not found (glass.js), using default: 0.5876 μm');
      return 0.5876;
    } else {
      if (DEBUG) console.warn('⚠️ window.tableSource not available in glass.js');
    }
  } catch (error) {
    if (DEBUG) console.warn('❌ Error getting primary wavelength (glass.js):', error);
  }

  // エラーの場合もデフォルト値
  return 0.5876;
}

// グローバルに公開（テスト用）
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (typeof window['getPrimaryWavelength'] !== 'function') {
    window['getPrimaryWavelength'] = getPrimaryWavelength;
  }
  window['calculateRefractiveIndex'] = calculateRefractiveIndex;
  window['getGlassDataWithSellmeier'] = getGlassDataWithSellmeier;
  window['getAllGlassDatabases'] = getAllGlassDatabases;
  window['findSimilarGlassesByNdVd'] = findSimilarGlassesByNdVd;
  window['findSimilarGlassNames'] = findSimilarGlassNames;
}
