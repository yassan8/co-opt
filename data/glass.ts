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
  const a = -1.294878
    + 0.088927 * lambda2
    + 0.37349 / denom
    + 0.005799 / denom2;
  const b = 0.00125
    - 0.007068 * lambda2
    + 0.001071 / denom
    - 0.000218 / denom2;

  const n = 1 + (ndValue - 1) * (1 + b + (a / vdValue));
  if (!Number.isFinite(n) || n < 1.0 || n > 3.0) {
    return ndValue;
  }
  return n;
}

/**
 * Calculate refractive index using the HIKARI catalog dispersion equation.
 *
 * n(lambda)^2 = A0 + A1*lambda^2 + A2*lambda^4 + A3*lambda^-2
 *             + A4*lambda^-4 + A5*lambda^-6 + A6*lambda^-8
 *             + A7*lambda^-10 + A8*lambda^-12
 *
 * HIKARI catalog wavelengths are expressed in micrometers.
 */
export function calculateRefractiveIndexHikari(dispersionCoeffs, wavelength) {
  const lambda = Number(wavelength);
  if (!dispersionCoeffs || !Number.isFinite(lambda) || lambda <= 0) {
    return 1.0;
  }

  const coefficients = [
    dispersionCoeffs.A0,
    dispersionCoeffs.A1,
    dispersionCoeffs.A2,
    dispersionCoeffs.A3,
    dispersionCoeffs.A4,
    dispersionCoeffs.A5,
    dispersionCoeffs.A6,
    dispersionCoeffs.A7,
    dispersionCoeffs.A8,
  ].map(Number);
  if (coefficients.some((coefficient) => !Number.isFinite(coefficient))) {
    return 1.0;
  }

  const lambda2 = lambda * lambda;
  const nSquared = coefficients[0]
    + coefficients[1] * lambda2
    + coefficients[2] * lambda2 * lambda2
    + coefficients[3] / lambda2
    + coefficients[4] / (lambda2 * lambda2)
    + coefficients[5] / (lambda2 * lambda2 * lambda2)
    + coefficients[6] / (lambda2 ** 4)
    + coefficients[7] / (lambda2 ** 5)
    + coefficients[8] / (lambda2 ** 6);

  const n = Math.sqrt(nSquared);
  return Number.isFinite(n) && n >= 1.0 && n <= 3.0 ? n : 1.0;
}

/**
 * Calculate refractive index using Schott equation (used by HOYA and CDGM)
 * Schott formula: n² = A0 + A1*λ² + A2*λ⁻² + A3*λ⁻⁴ + A4*λ⁻⁶ + A5*λ⁻⁸
 * @param {Object} schottCoeffs - Schott coefficients {A0, A1, A2, A3, A4, A5}
 * @param {number} wavelength - Wavelength in micrometers (μm)
 * @returns {number} Calculated refractive index
 */
export function calculateRefractiveIndexSchott(schottCoeffs, wavelength) {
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
export function calculateGlassRefractiveIndex(glassData, wavelength) {
  if (!glassData || wavelength <= 0) {
    return 1.0;
  }

  if (glassData.dispersion) {
    return calculateRefractiveIndexHikari(glassData.dispersion, wavelength);
  } else if (glassData.sellmeier) {
    return calculateRefractiveIndex(glassData.sellmeier, wavelength);
  } else if (glassData.schott) {
    return calculateRefractiveIndexSchott(glassData.schott, wavelength);
  } else if (glassData.sumita) {
    return calculateRefractiveIndexSumita(glassData.sumita, wavelength);
  }
  
  // Fallback: return nd if available
  return glassData.nd || 1.0;
}

let catalogByName: Map<string, any> | undefined;

export function findCatalogGlass(name: string) {
  if (!catalogByName) {
    catalogByName = new Map();
    for (const database of getAllGlassDatabases()) {
      for (const glass of database) {
        const key = glass.name.trim().toUpperCase();
        catalogByName.set(String(glass.manufacturer).toUpperCase() + "/" + key, glass);
        if (!catalogByName.has(key)) catalogByName.set(key, glass);
      }
    }
  }
  return catalogByName.get(name.trim().toUpperCase());
}

// Preserve the historic short name for the default glass. Keep the manufacturer
// when a different catalog uses the same name (for example CDGM/F2).
export function catalogMaterialName(glass: { name?: unknown; manufacturer?: unknown }) {
  const name = String(glass.name);
  return findCatalogGlass(name)?.manufacturer === glass.manufacturer ? name : String(glass.manufacturer) + "/" + name;
}

/**
 * Get glass data with coefficients from all databases
 * @param {string} glassName - Name of the glass material (or numeric string for direct refractive index)
 * @returns {Object|null} Glass data with coefficients or null if not found
 */
export function getGlassDataWithSellmeier(glassName) {
  if (!glassName) return null;
  const normalizedGlassName = String(glassName).trim();
  const glass = findCatalogGlass(normalizedGlassName);
  if (glass) return glass;
  
  // Check if glassName is a numeric value (e.g., "1.5", "1.517")
  const numericValue = parseFloat(normalizedGlassName);
  if (!isNaN(numericValue) && numericValue > 0 && numericValue < 4) {
    let closestNumericMatch = null;
    let closestNumericDelta = Infinity;

    for (const db of getAllGlassDatabases()) {
      for (const glassData of db) {
        const nd = Number(glassData?.nd);
        if (!Number.isFinite(nd)) continue;
        const delta = Math.abs(nd - numericValue);
        if (delta < closestNumericDelta) {
          closestNumericMatch = glassData;
          closestNumericDelta = delta;
        }
      }
    }

    if (closestNumericMatch && closestNumericDelta <= 5e-5) {
      return closestNumericMatch;
    }

    // Create synthetic glass data with constant refractive index
    // n² = 1 + A1, so A1 = n² - 1
    const A1 = numericValue * numericValue - 1;
    return {
      name: normalizedGlassName,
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
  
  return null;
}

/**
 * Get all glass databases for searching
 * @returns {Array} Array of all glass databases
 */
// HOYA AGF formula 1 (Schott polynomial), coefficients A0…A5 in catalog order, λ in µm.
// Reference data: https://www.hoya-opticalworld.com/english/datadownload/index.html
export const hoyaGlassDB = [];



// Sumita Optical Glass Database
export const sumitaGlassDB = [];


// CDGM (Chengdu Guangming): match the dispersion formula ID in CDGM-ZEMAX202609.AGF.
// D-LaF82L is absent from that edition and retains its existing six-term polynomial.
export const cdgmGlassDB = [];


export function getAllGlassDatabases() {
  return [miscellaneousDB, oharaGlassDB, schottGlassDB, hoyaGlassDB, hikariGlassDB, sumitaGlassDB, cdgmGlassDB];
}


/**
 * Find similar glasses by nd/vd (Abbe) using normalized equal-weight distance.
 * Returns an array sorted by closest first.
 *
 * @param {number} targetNd
 * @param {number} targetVd
 * @param {number} [maxResults=20]
 * @returns {Array<{name:string, nd:number, vd:number, manufacturer:string, price:(number|null), ndDiff:number, vdDiff:number, totalDiff:number}>}
 */
export function findSimilarGlassesByNdVd(targetNd, targetVd, maxResults = 20) {
  if (!Number.isFinite(targetNd) || !Number.isFinite(targetVd)) return [];
  if (targetNd <= 0 || targetNd >= 4) return [];
  if (targetVd <= 0) return [];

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

  const ndRange = Number.isFinite(maxNd - minNd) && maxNd > minNd ? (maxNd - minNd) : 1;
  const vdRange = Number.isFinite(maxVd - minVd) && maxVd > minVd ? (maxVd - minVd) : 1;

  /** @type {Array<{name:string, nd:number, vd:number, manufacturer:string, price:(number|null), ndDiff:number, vdDiff:number, totalDiff:number}>} */
  const out = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const glass of db) {
      if (!glass) continue;
      const pricedGlass = glass as GlassRecordWithPrice;
      const nd = Number(pricedGlass.nd);
      const vd = Number(pricedGlass.vd);
      if (!Number.isFinite(nd) || !Number.isFinite(vd)) continue;
      const ndDiff = nd - targetNd;
      const vdDiff = vd - targetVd;
      const normalizedNdDiff = Math.abs(ndDiff) / ndRange;
      const normalizedVdDiff = Math.abs(vdDiff) / vdRange;
      const totalDiff = normalizedNdDiff + normalizedVdDiff;
      out.push({
        name: catalogMaterialName(pricedGlass),
        nd,
        vd,
        manufacturer: pricedGlass.manufacturer || 'Unknown',
        price: Number.isFinite(pricedGlass.price) ? Number(pricedGlass.price) : null,
        ndDiff,
        vdDiff,
        totalDiff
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
export function findSimilarGlassNames(query, maxResults = 20) {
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
      const glass = g as GlassRecordWithPrice;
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
        price: Number.isFinite(glass.price) ? Number(glass.price) : null,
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
    if (typeof window !== 'undefined'
      && typeof window.getPrimaryWavelength === 'function'
      && window.getPrimaryWavelength !== getPrimaryWavelength) {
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
      const primaryEntries = sourceData.filter(row => row.primary === "Primary Wavelength");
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
if (typeof window !== 'undefined') {
  if (typeof window['getPrimaryWavelength'] !== 'function') {
    window['getPrimaryWavelength'] = getPrimaryWavelength;
  }
  window['calculateRefractiveIndex'] = calculateRefractiveIndex;
  window['getGlassDataWithSellmeier'] = getGlassDataWithSellmeier;
  window['getAllGlassDatabases'] = getAllGlassDatabases;
  window['findSimilarGlassesByNdVd'] = findSimilarGlassesByNdVd;
  window['findSimilarGlassNames'] = findSimilarGlassNames;
}
