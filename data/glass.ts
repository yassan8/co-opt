// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

import { hikariGlassDB } from './hikari_catalog.ts';



export const miscellaneousDB = [
  {
    "name": "null",
    "nd": 1,
    "vd": 1e10,
    "manufacturer": "Special",
    "sellmeier": {
      "A1": 0,
      "A2": 0,
      "A3": 0,
      "B1": 0,
      "B2": 0,
      "B3": 0
    }
  },  
  {
    "name": "AIR",
    "nd": 1,
    "vd": 1,
    "manufacturer": "Special",
    "sellmeier": {
      "A1": 0,
      "A2": 0,
      "A3": 0,
      "B1": 0,
      "B2": 0,
      "B3": 0
    }
  },
  {
    "name": "MIRROR",
    "nd": -1,
    "vd": 1,
    "manufacturer": "Special",
    "sellmeier": {
      "A1": 0,
      "A2": 0,
      "A3": 0,
      "B1": 0,
      "B2": 0,
      "B3": 0
    }
  }
]

export const oharaGlassDB = [];

export const schottGlassDB = [];

/**
 * Calculate refractive index using Sellmeier equation
 * @param {Object} sellmeierCoeffs - Sellmeier coefficients {A1, A2, A3, B1, B2, B3}
 * @param {number} wavelength - Wavelength in micrometers (μm)
 * @returns {number} Calculated refractive index
 */
export function calculateRefractiveIndex(sellmeierCoeffs, wavelength) {
  if (!sellmeierCoeffs || wavelength <= 0) {
    return 1.0;
  }
  
  const { A1, A2, A3, B1, B2, B3 } = sellmeierCoeffs;
  const lambdaSquared = wavelength * wavelength;
  
  try {
    const n2 = 1 + 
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
 * Calculate refractive index using Schott equation (used by CDGM)
 * Schott formula: n² = A0 + A1*λ² + A2*λ⁻² + A3*λ⁻⁴ + A4*λ⁻⁶ + A5*λ⁻⁸
 * @param {Object} schottCoeffs - Schott coefficients {A0, A1, A2, A3, A4, A5}
 * @param {number} wavelength - Wavelength in micrometers (μm)
 * @returns {number} Calculated refractive index
 */
export function calculateRefractiveIndexSchott(schottCoeffs: any, wavelength: number): number {
  if (!schottCoeffs || wavelength <= 0) {
    return 1.0;
  }
  
  const { A0, A1, A2, A3, A4, A5 } = schottCoeffs;
  const lambda2 = wavelength * wavelength;
  const lambdaMinus2 = 1 / lambda2;
  const lambdaMinus4 = lambdaMinus2 * lambdaMinus2;
  const lambdaMinus6 = lambdaMinus4 * lambdaMinus2;
  const lambdaMinus8 = lambdaMinus4 * lambdaMinus4;
  
  try {
    const n2 = A0 + A1 * lambda2 + A2 * lambdaMinus2 + A3 * lambdaMinus4 + A4 * lambdaMinus6 + A5 * lambdaMinus8;
    const n = Math.sqrt(n2);
    
    // Sanity check
    if (!isFinite(n) || n < 1.0 || n > 3.0) {
      console.warn(`⚠️ Calculated refractive index (Schott) ${n} seems invalid for wavelength ${wavelength}μm`);
      return 1.0;
    }
    
    return n;
  } catch (error) {
    console.warn(`⚠️ Error calculating refractive index (Schott): ${error.message}`);
    return 1.0;
  }
}

/**
 * Calculate refractive index using Sumita equation
 * Sumita formula: n² = A0 + A1*λ² + A2*λ⁻² + A3*λ⁻⁴ + A4*λ⁻⁶ + A5*λ⁻⁸
 * (Same as Schott formula, but stored separately for clarity)
 * @param {Object} sumitaCoeffs - Sumita coefficients {A0, A1, A2, A3, A4, A5}
 * @param {number} wavelength - Wavelength in micrometers (μm)
 * @returns {number} Calculated refractive index
 */
export function calculateRefractiveIndexSumita(sumitaCoeffs, wavelength) {
  if (!sumitaCoeffs || wavelength <= 0) {
    return 1.0;
  }
  
  const { A0, A1, A2, A3, A4, A5 } = sumitaCoeffs;
  const lambda2 = wavelength * wavelength;
  const lambdaMinus2 = 1 / lambda2;
  const lambdaMinus4 = lambdaMinus2 * lambdaMinus2;
  const lambdaMinus6 = lambdaMinus4 * lambdaMinus2;
  const lambdaMinus8 = lambdaMinus4 * lambdaMinus4;
  
  try {
    const n2 = A0 + A1 * lambda2 + A2 * lambdaMinus2 + A3 * lambdaMinus4 + A4 * lambdaMinus6 + A5 * lambdaMinus8;
    const n = Math.sqrt(n2);
    
    // Sanity check
    if (!isFinite(n) || n < 1.0 || n > 3.0) {
      console.warn(`⚠️ Calculated refractive index (Sumita) ${n} seems invalid for wavelength ${wavelength}μm`);
      return 1.0;
    }
    
    return n;
  } catch (error) {
    console.warn(`⚠️ Error calculating refractive index (Sumita): ${error.message}`);
    return 1.0;
  }
}

/**
 * Calculate refractive index for a glass at a given wavelength
 * Automatically detects the formula type (Sellmeier, Schott, or Sumita)
 * @param {Object} glassData - Glass data with coefficients
 * @param {number} wavelength - Wavelength in micrometers (μm)
 * @returns {number} Calculated refractive index
 */
export function calculateGlassRefractiveIndex(glassData: any, wavelength: number): number {
  if (!glassData || wavelength <= 0) {
    return 1.0;
  }
  
  if (glassData.sellmeier) {
    return calculateRefractiveIndex(glassData.sellmeier, wavelength);
  } else if (glassData.schott) {
    return calculateRefractiveIndexSchott(glassData.schott, wavelength);
  } else if (glassData.sumita) {
    return calculateRefractiveIndexSumita(glassData.sumita, wavelength);
  }
  
  // Fallback: return nd if available
  return glassData.nd || 1.0;
}

/**
 * Get glass data with coefficients from all databases
 * @param {string} glassName - Name of the glass material (or numeric string for direct refractive index)
 * @returns {Object|null} Glass data with coefficients or null if not found
 */
export function getGlassDataWithSellmeier(glassName) {
  if (!glassName) return null;
  
  // Check if glassName is a numeric value (e.g., "1.5", "1.517")
  const numericValue = parseFloat(glassName);
  if (!isNaN(numericValue) && numericValue > 0 && numericValue < 4) {
    // Create synthetic glass data with constant refractive index
    // n² = 1 + A1, so A1 = n² - 1
    const A1 = numericValue * numericValue - 1;
    return {
      name: glassName,
      nd: numericValue,
      vd: undefined, // No dispersion (Abbe number not applicable)
      sellmeier: {
        A1: A1,
        A2: 0,
        A3: 0,
        B1: 0,
        B2: 0,
        B3: 0
      }
    };
  }
  
  // Search in all databases
  const databases = getAllGlassDatabases();
  for (const db of databases) {
    const glassData = db.find(glass => glass.name === glassName);
    if (glassData) return glassData;
  }
  
  return null;
}

/**
 * Get all glass databases for searching
 * @returns {Array} Array of all glass databases
 */
// Parsed 235 glasses from HOYA_glass.agf
export const hoyaGlassDB = [];



// Sumita Optical Glass Database
export const sumitaGlassDB = [];


// CDGM (Chengdu Guangming) Optical Glass Database
export const cdgmGlassDB = [];


export function getAllGlassDatabases(): any[] {
  return [miscellaneousDB, oharaGlassDB, schottGlassDB, hoyaGlassDB, hikariGlassDB, sumitaGlassDB, cdgmGlassDB];
}


/**
 * Find similar glasses by nd/vd (Abbe) using a simple weighted distance.
 * Returns an array sorted by closest first.
 *
 * @param {number} targetNd
 * @param {number} targetVd
 * @param {number} [maxResults=20]
 * @returns {Array<{name:string, nd:number, vd:number, manufacturer:string, price:(number|null), ndDiff:number, vdDiff:number, totalDiff:number}>}
 */
export function findSimilarGlassesByNdVd(targetNd: number, targetVd: number, maxResults: number = 20): any[] {
  if (!Number.isFinite(targetNd) || !Number.isFinite(targetVd)) return [];
  if (targetNd <= 0 || targetNd >= 4) return [];
  if (targetVd <= 0) return [];

  const dbs = getAllGlassDatabases();
  /** @type {Array<{name:string, nd:number, vd:number, manufacturer:string, price:(number|null), ndDiff:number, vdDiff:number, totalDiff:number}>} */
  const out = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const glass of db) {
      if (!glass) continue;
      const nd = glass.nd;
      const vd = glass.vd;
      if (!Number.isFinite(nd) || !Number.isFinite(vd)) continue;
      // Match legacy UI behavior: nd is far more sensitive than vd.
      const ndDiff = nd - targetNd;
      const vdDiff = vd - targetVd;
      const totalDiff = Math.abs(ndDiff) * 10 + Math.abs(vdDiff);
      out.push({
        name: String(glass.name),
        nd,
        vd,
        manufacturer: glass.manufacturer || 'Unknown',
        price: Number.isFinite(glass.price) ? Number(glass.price) : null,
        ndDiff,
        vdDiff,
        totalDiff
      });
    }
  }

  out.sort((a, b) => a.totalDiff - b.totalDiff);
  const n = Number(maxResults);
  const limit = Number.isFinite(n) && n > 0 ? Math.floor(n) : 20;
  return out.slice(0, limit);
}

/**
 * Find glasses by nd value only (useful when vd is unknown, e.g., numeric refractive index input)
 * 
 * @param {number} targetNd - Target refractive index
 * @param {number} [maxResults=20] - Maximum number of results
 * @returns {Array<{name:string, nd:number, vd:number, manufacturer:string, price:(number|null), ndDiff:number}>}
 */
export function findGlassesByNd(targetNd: number, maxResults: number = 20): any[] {
  if (!Number.isFinite(targetNd)) return [];
  if (targetNd <= 0 || targetNd >= 4) return [];

  const dbs = getAllGlassDatabases();
  const out = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const glass of db) {
      if (!glass) continue;
      const nd = glass.nd;
      const vd = glass.vd;
      if (!Number.isFinite(nd) || !Number.isFinite(vd)) continue;
      
      const ndDiff = Math.abs(nd - targetNd);
      out.push({
        name: String(glass.name),
        nd,
        vd,
        manufacturer: glass.manufacturer || 'Unknown',
        price: Number.isFinite(glass.price) ? Number(glass.price) : null,
        ndDiff
      });
    }
  }

  out.sort((a, b) => a.ndDiff - b.ndDiff);
  const n = Number(maxResults);
  const limit = Number.isFinite(n) && n > 0 ? Math.floor(n) : 20;
  return out.slice(0, limit);
}

function __normalizeGlassNameForSearch(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9]/g, '');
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
 * @returns {Array<{name:string, score:number, manufacturer:string, price:(number|null)}>} 
 */
export function findSimilarGlassNames(query: string, maxResults: number = 20): any[] {
  const q = String(query ?? '').trim();
  if (q === '') return [];

  const qn = __normalizeGlassNameForSearch(q);
  if (qn === '') return [];

  const dbs = getAllGlassDatabases();
  /** @type {Array<{name:string, score:number, manufacturer:string, price:(number|null), nd:number, vd:number}>} */
  const out = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const g of db) {
      if (!g || typeof g.name !== 'string') continue;
      const name = g.name;
      const nn = __normalizeGlassNameForSearch(name);
      if (nn === '') continue;

      // Strong signal: substring match (normalized)
      let score;
      if (nn.includes(qn) || qn.includes(nn)) score = 0;
      else score = __levenshteinDistance(qn, nn, 24);

      out.push({
        name,
        score,
        manufacturer: g.manufacturer || 'Unknown',
        price: Number.isFinite(g.price) ? Number(g.price) : null,
        nd: g.nd,
        vd: g.vd,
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
export function getPrimaryWavelength(): number {
  const DEBUG = !!(typeof globalThis !== 'undefined' && (globalThis.__PSF_DEBUG || globalThis.__OPD_DEBUG));
  if (DEBUG) console.log('🔍 getPrimaryWavelength called from glass.js');
  try {
    // グローバルのtableSourceオブジェクトを使用
    if (typeof window !== 'undefined' && w.tableSource && typeof w.tableSource.getData === 'function') {
      const sourceData = w.tableSource.getData();
      if (DEBUG) console.log('📊 Source data (glass.js):', sourceData);
      
      // Primary Wavelengthに設定されているエントリを探す
      const primaryEntry = sourceData.find(row => row.primary === "Primary Wavelength");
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
      if (DEBUG) console.warn('⚠️ w.tableSource not available in glass.js');
    }
  } catch (error) {
    if (DEBUG) console.warn('❌ Error getting primary wavelength (glass.js):', error);
  }
  
  // エラーの場合もデフォルト値
  return 0.5876;
}

// グローバルに公開（テスト用）
if (typeof window !== 'undefined') {
  w.getPrimaryWavelength = getPrimaryWavelength;
  w.calculateRefractiveIndex = calculateRefractiveIndex;
  w.getGlassDataWithSellmeier = getGlassDataWithSellmeier;
  w.getAllGlassDatabases = getAllGlassDatabases;
  w.findSimilarGlassesByNdVd = findSimilarGlassesByNdVd;
  w.findGlassesByNd = findGlassesByNd;
  w.findSimilarGlassNames = findSimilarGlassNames;
}
