import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import {
  builtins,
  findCatalogGlass as lookup,
  calculateGlassRefractiveIndex as n,
  catalogMaterialName,
  savePersonal,
  personalGlasses,
  parsePersonal,
  serializePersonal,
  glassStorageKey,
  glassRevision,
  syncGlassWorker,
  findSimilarGlassNames,
} from '../data/glass.ts';
import { glassKey, indexAt, validateGlass, normalized, lines, derive, type Glass } from '../data/glass-model.ts';
import { parseFile, markDuplicates, fileLimit, sheetRows } from '../data/glass-import.ts';
import {
  getRefractiveIndex as ri,
  enrichRowsWithResolvedRindex as enrich,
} from '../raytracing/core/ray-paraxial.ts';
import { substrateRefractiveIndex as substrate } from '../analysis/material-dispersion.ts';
import { coefficientTerms } from '../src/app/dispersion-equations.ts';
import { catalogIssues } from '../data/glass-issues.ts';
import { serializePrescriptionProject } from '../data/project-format.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, a + ' vs ' + b);
assert.equal(builtins.length, 1610);
assert.equal(new Set(builtins.map(glassKey)).size, 1610);
const names = new Map<string, number>();
for (const g of builtins) {
  const key = normalized(g.name);
  names.set(key, 1 + (names.get(key) ?? 0));
  const material = catalogMaterialName(g);
  assert.equal(coefficientTerms(g.formula, g.coefficients.length).length, g.coefficients.length);
  assert.equal(lookup(material), g);
  assert.equal(lookup(glassKey(g).toLowerCase()), g);
  for (const w of [g.min, lines.d, lines.F, lines.C, g.max]) {
    const expected = n(g, w);
    near(ri({ material, rindex: 1.2, abbe: 25 }, w), expected);
    near(substrate({ substrateMaterial: material }, w * 1000), expected);
    near(enrich([{ material, __cooptResolvedRindex: 1.2 }], w)[0].__cooptResolvedRindex, expected);
  }
  assert.throws(() => n(g, g.max + 0.001), /outside/);
  near(n(g, lines.d), g.nd);
  assert.ok(Number.isFinite(g.vd) && g.vd > 0);
  const copy = validateGlass({ ...g, name: 'Demo', manufacturer: 'User' });
  near(n(g, lines.F), n(copy, lines.F));
}
assert.equal([...names.values()].filter((x) => x > 1).length, 27);
for (const [maker, list] of Object.entries({
  CDGM: 'BAF4 F1 F3',
  SCHOTT: 'F2 F5 LF5 LLF1 SF1 SF10 SF11 SF14 SF15 SF2 SF4 SF5 SF6',
  HOYA: 'BAF10 BAF11 E-BAF8 E-F1 E-F2 E-F3 E-F5 E-F8 E-LAF7 LAF2 LAF3',
}))
  for (const k of list.split(' ')) assert.equal(lookup(k)?.manufacturer, maker, k);
assert.equal(lookup(' s-tih 6 '), lookup('OHARA/S-TIH6'));
assert.match(lookup('SILICA')!.path!, /Malitson/);
assert.equal(ri({ material: 'AIR' }), 1);
assert.equal(ri({ material: 'MIRROR' }), 1);
assert.equal(ri({ material: '1.55' }), 1.55);
assert.ok(ri({ material: '1.55', abbe: 50 }, 0.45) > ri({ material: '1.55', abbe: 50 }, 0.66));
assert.equal(ri({ material: '', rindex: 1.52 }), 1.52);
for (const material of ['NotHere', 'J-SFH4', 'J-LASFH16HS', 'S-NPH 7', 'S-TIH53WN']) {
  assert.throws(() => ri({ material, id: 12, rindex: 1.7, abbe: 35 }, 0.58), /S12/);
  assert.throws(() => substrate({ substrateMaterial: material }, 550));
}
assert.throws(() => ri({ material: 'N-BK7' }, 20), /outside/);
assert.throws(() => ri({ material: 'SF6G05' }, 0.43583));
for (const [name, face] of [
  ['attached-repro-3g', 'S12'],
  ['attached-repro-3g-v3', 'S7'],
  ['validation-import', 'S4'],
]) {
  const project = JSON.parse(readFileSync('public/' + name + '.json', 'utf8').replace(/^\uFEFF/, ''));
  assert.ok(catalogIssues(project).some((x) => x.includes(face)));
}
// Synthetic optical materials only. Formula IDs follow the OpticStudio AGF specification.
const test: Glass = {
  manufacturer: 'Lab',
  name: 'Test',
  min: 0.4,
  max: 0.8,
  nd: 1.52,
  vd: 53,
  formula: 'ND',
  coefficients: [],
};
const w = 0.5;
const f = (id: number, c: number[]) =>
  indexAt({ ...test, formula: ('AGF' + id) as Glass['formula'], coefficients: c }, w);
near(f(1, [2, 0.1, 0.01, 0, 0, 0]) ** 2, 2 + 0.1 * 0.25 + 0.01 / 0.25);
near(f(2, [1, 0.01, 0, 0, 0, 0]) ** 2, 1 + 0.25 / 0.24);
near(f(3, [1.5, 0.01, 0, 0, 0, 0]), 1.5 + 0.01 / (0.25 - 0.028));
near(f(4, [0.7, 0.4, 0.1, 0.02, 0.2]) ** 2, 1.7 + (0.4 * 0.25) / 0.24 + 0.02 / 0.21);
near(f(5, [1.5, 0.01, 0.003]), 1.5 + 0.01 / 0.5 + 0.003 / 0.5 ** 3.5);
near(f(6, [1, 0.05, 0, 0, 0, 0, 0, 0]) ** 2, 1 + 0.25 / 0.2);
near(f(7, [2, 0.02, 0.01, 0.01]) ** 2, 2 + 0.02 / 0.24 - 0.0025);
near(f(8, [2, 0.02, 0.01, 0.01]) ** 2, 2 + 0.005 / 0.24 - 0.0025);
near(f(9, [2, 0.2, 0.01, 0.3, 0.03]) ** 2, 2 + 0.05 / 0.24 + 0.075 / 0.22);
near(f(10, [2, 0, 0, 0, 0, 0, 0, 0.0001]) ** 2, 2 + 0.0001 / 0.5 ** 12);
near(f(11, [0, 0, 0, 0, 0, 0, 0, 0, 1, 0.01]) ** 2, 1 + 0.25 / 0.24);
near(f(12, [2, 0, 0, 0, 0, 0, 1, 1]) ** 2, 2 + 0.5 ** 4 + 0.5 ** 6);
near(f(13, [2, 0, 1, 0, 0, 0, 0, 0, 0.0001]) ** 2, 2 + 0.5 ** 4 + 0.0001 / 0.5 ** 12);
// The table follows the terms of the selected equation, including signed
// powers, variable-length pairs and wavelength versus wavelength-squared poles.
const labels = (formula: Glass['formula'], size = 0) =>
  coefficientTerms(formula,size).map(row => row.term+(row.exponent ? '^'+row.exponent : ''));
assert.deepEqual(labels('RII1').slice(0,3), ['1 + c₀','c₁λ²','λ² − c₂²']);
assert.equal(labels('RII2')[2], 'λ² − c₂');
assert.deepEqual(labels('RII3',4), ['c₀','c₁λ^c₂','λ^c₂','c₃λ^c₄','λ^c₄']);
assert.equal(labels('RII3',31).at(-1), 'λ^c₃₀');
assert.equal(labels('AGF1')[5], 'c₅λ⁻⁸');
assert.equal(labels('AGF2')[1], 'λ² − c₁');
assert.equal(labels('AGF3')[2], 'c₂L²');
assert.deepEqual(labels('AGF4'), ['1 + c₀','c₁λ²','λ² − c₂²','c₃','λ² − c₄²']);
assert.equal(labels('AGF5')[2], 'c₂ / λ^3.5');
assert.equal(labels('AGF6')[7], 'λ² − c₇');
assert.deepEqual(labels('AGF7'), ['c₀','c₁','λ² − c₂','−c₃λ²']);
assert.equal(labels('AGF8')[1], 'c₁λ²');
assert.equal(labels('AGF9')[0], 'c₀');
assert.equal(labels('AGF10')[7], 'c₇λ⁻¹²');
assert.equal(labels('AGF11')[9], 'λ² − c₉');
assert.equal(labels('AGF12')[7], 'c₇λ⁶');
assert.equal(labels('AGF13')[2], 'c₂λ⁴');
const sample = derive({ ...test, formula: 'AGF2', coefficients: [1, 0.01, 0.1, 0.02, 0.01, 20] });
const agf = 'NM Demo 2 000 ' + sample.nd + ' ' + sample.vd + '\r\nCD 1 .01 .1 .02 .01 20 0 0 0 0\r\nLD .4 .8\n';
const opts = { maker: 'Lab' };
for (const b of [
  Buffer.from(agf),
  Buffer.from('\ufeff' + agf, 'utf16le'),
  Buffer.from(agf, 'utf16le').swap16(),
  Buffer.from('CC \x96 \n' + agf, 'latin1'),
]) {
  for (const ext of ['.agf', '.AFG']) {
    const preview = await parseFile('demo' + ext, b, opts);
    assert.equal(preview.length, 1);
    assert.equal(preview[0].error, undefined);
    near(indexAt(preview[0].glass!, w), indexAt(sample, w));
    assert.match(markDuplicates([...preview, ...preview], builtins)[1].error!, /Duplicate/);
  }
}
for (const text of [
  agf.replace('.4 .8', '.8 .4'),
  agf.replace('.01 .1', 'bad .1'),
  agf.replace('.01 .1', '.25 .1'),
  agf.replace(' 2 ', ' 99 '),
  agf.replace('Demo', '<img>'),
  agf.replace('LD', 'XX'),
])
  assert.ok((await parseFile('demo.agf', Buffer.from(text), opts))[0].error, text);
const header = ['硝種名', 'メーカー', 'nd', 'νd', 'Min (nm)', 'Max (nm)'];
const values = ['Demo', 'Lab', '1.5', '52', '400', '800'];
const custom = sheetRows(
  [
    ['Species', 'Brand', 'index', 'abbe', 'lo', 'hi'],
    ['A', 'B', '1.6', '48', '.4', '.8'],
  ],
  { ...opts, mapping: 'Species,Brand,index,abbe,lo,hi' },
);
assert.equal(custom[0].glass?.manufacturer, 'B');
const sell = sheetRows(
  [
    ['name', 'min', 'max', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'],
    ['Synth', '.4', '.8', '1', '.1', '.01', '.01', '.02', '20'],
  ],
  opts,
);
near(indexAt(sell[0].glass!, w), n(sample, w));
for (const bookType of ['xlsx', 'xls'] as const) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([header, values, ['Bad', 'Lab', 'NaN', '52', '400', '800']]);
  XLSX.utils.book_append_sheet(wb, ws, 'Synthetic');
  const read = () => parseFile('demo.' + bookType, XLSX.write(wb, { type: 'buffer', bookType }), opts);
  const preview = await read();
  assert.equal(preview[0].glass?.min, 0.4);
  assert.ok(preview[1].error);
  if (bookType === 'xlsx') {
    ws.C2 = { t: 'n', v: 1.5, f: '1+0.5' };
    await assert.rejects(read, /Values only/);
  }
}
await assert.rejects(() => parseFile('doc.xls', Buffer.from('<table/>'), opts));
await assert.rejects(() => parseFile('doc.xlsx', new Uint8Array(fileLimit + 1), opts));
assert.throws(() => validateGlass({ ...test, name: '=CMD' }));
assert.throws(() => validateGlass({ ...test, vd: 0 }));
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: { setItem: (k: string, v: string) => storage.set(k, v) },
});
Object.defineProperty(globalThis, 'window', { value: new EventTarget() });
const worker = {
  messages: [] as any[],
  postMessage(value: any) {
    this.messages.push(value);
  },
};
const sync = () => syncGlassWorker(worker as any);
const version = glassRevision();
savePersonal([sample]);
sync();
sync();
assert.equal(worker.messages.length, 1);
assert.equal(glassRevision(), version + 1);
const backup = storage.get(glassStorageKey)!;
assert.deepEqual(parsePersonal(backup), personalGlasses());
assert.equal(
  findSimilarGlassNames('Test').some((g) => g.name === 'Lab/Test'),
  true,
);
near(ri({ material: 'Lab/Test' }, w), n(sample, w));
assert.throws(() => savePersonal([sample, sample]));
assert.equal(serializePersonal(), backup);
savePersonal([test]);
sync();
assert.equal(worker.messages.length, 2);
near(ri({ material: 'Lab/Test' }, lines.d), test.nd);
savePersonal([test, { ...test, manufacturer: 'Other' }]);
assert.equal(lookup('Test'), undefined);
assert.equal(lookup('Other/Test')?.nd, test.nd);
savePersonal([]);
assert.equal(lookup('Test'), undefined);
savePersonal(parsePersonal(backup));
near(ri({ material: 'Test' }, w), n(sample, w));
const project = {
  configurations: {
    activeConfigId: 1,
    configurations: [
      {
        id: 1,
        opticalSubsystems: [{ id: 'sequential', source: 'rows', rows: [{ id: 1, material: 'Lab/Test' }] }],
      },
    ],
  },
};
const cache = { A1: 1, A2: 2 };
const rows = [
  { material: 'Demo', sellmeier: cache, __cooptSellmeier: cache, __cooptResolvedRindex: 1.6 },
  { material: '', schott: cache },
];
const exported = serializePrescriptionProject({ opticalSystem: rows, configurations: { configurations: [] } });
assert.deepEqual(exported.opticalSystem, [{ material: 'Demo' }, { material: '', schott: cache }]);
assert.equal(rows[0].sellmeier, cache);
const json = JSON.stringify(serializePrescriptionProject(project));
assert.ok(!/coefficients|cooptPrivateCatalog|cooptResolvedRindex/.test(json));
assert.throws(() => parsePersonal('{"format":"bad","glasses":[]}'));
console.log(
  'OK: 1609 + silica, 27 collisions, wavelengths, unknowns, formulas 1–13, AGF/AFG, XLS/XLSX, backup, workers, design privacy',
);
