import assert from 'node:assert/strict';
import {
  calculateGlassRefractiveIndex,
  catalogMaterialName,
  findCatalogGlass,
  getAllGlassDatabases,
} from '../data/glass.ts';
import { getRefractiveIndex } from '../raytracing/core/ray-paraxial.ts';
import { substrateRefractiveIndex } from '../analysis/material-dispersion.ts';

const linesUm = [0.6562725, 0.5875618, 0.4861327, 0.4358343]; // C, d, F, g
function near(actual: number, expected: number, tolerance: number, label: string) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: got ${actual}, expected ${expected} ± ${tolerance}`);
}

// HOYA 2026-12-01 optical glass catalog. Published line indices have five decimal places.
const fcd100 = findCatalogGlass('FCD100');
assert.ok(fcd100);
const indices = linesUm.map(w => calculateGlassRefractiveIndex(fcd100, w));
const published = [1.43559, 1.43700, 1.44019, 1.44264];
indices.forEach((index, i) => near(index, published[i], 5e-6, 'FCD100 ' + linesUm[i]));
const [c, d, f, g] = indices;
near((d - 1) / (f - c), 95.10, 0.005, 'FCD100 Vd');
near((g - f) / (f - c), 0.5336, 0.00005, 'FCD100 Pg,F');
assert.equal(findCatalogGlass('MC-TAF115').nd, 1.77047);

// CDGM datasheets specify distinct curves even when nominal d-line indices agree.
for (const [name, reference] of [
  ['H-ZF52', [1.836496, 1.846660, 1.872093, 1.894189]],
  ['H-LaF4', [1.743235, 1.749500, 1.764656, 1.777278]],
] as const) {
  linesUm.forEach((w, i) => near(calculateGlassRefractiveIndex(findCatalogGlass(name), w), reference[i], 1e-6, name));
}
assert.equal(findCatalogGlass('F2').manufacturer, 'SCHOTT');
assert.notEqual(findCatalogGlass('F2'), findCatalogGlass('CDGM/F2'));

// Check the formula and both runtime resolvers for every physical catalog entry.
// Catalog constants are rounded and some manufacturers' fits deviate from nominal values.
let checked = 0;
for (const database of getAllGlassDatabases()) {
  for (const glass of database) {
    if (['AIR', 'MIRROR', 'null'].includes(glass.name)) continue;
    const material = catalogMaterialName(glass);
    assert.equal(findCatalogGlass(material), glass, material);
    const ns = linesUm.map(w => {
      const index = calculateGlassRefractiveIndex(glass, w);
      near(getRefractiveIndex({ material, rindex: 1 }, w), index, 1e-12, material + ' surface');
      near(substrateRefractiveIndex({ substrateMaterial: material }, w * 1000), index, 1e-12, material + ' substrate');
      return index;
    });
    assert.ok(ns.every((n, i) => n > 1 && (i === 0 || n > ns[i - 1])), material + ' line ordering');
    near(ns[1], glass.nd, 5e-5, material + ' nd');
    near((ns[1] - 1) / (ns[2] - ns[0]), glass.vd, 0.25, material + ' Vd');
    checked++;
  }
}
assert.ok(checked > 1000);
console.log(`Checked ${checked} catalog entries at four wavelengths.`);
