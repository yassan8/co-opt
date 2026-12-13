import {
  count,
  formulaLabels,
  glassKey,
  maxPersonal,
  validateGlass,
  type Formula,
  type Glass,
} from './glass-model.ts';

export type Preview = { row: number; name: string; glass?: Glass; error?: string };
export type ImportOptions = { maker: string; mapping?: string; sheet?: number };
export const fileLimit = 5 * 1024 * 1024;
function number(v: unknown) {
  const s = String(v ?? '')
    .trim()
    .replace(/[Dd]([+-]?\d+)$/, 'e$1');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) || !Number.isFinite(+s))
    throw Error('Invalid number / 数値が不正 ' + s.slice(0, 30));
  return +s;
}
function optional(v: unknown) {
  return String(v ?? '').trim() === '' ? undefined : number(v);
}
function attempt(row: number, name: string, build: () => Partial<Glass>): Preview {
  try {
    return { row, name, glass: validateGlass(build()) };
  } catch (e) {
    return { row, name, error: String(e).slice(0, 230) };
  }
}
export function markDuplicates(rows: Preview[], existing: Glass[]) {
  const seen = new Set(existing.map(glassKey));
  return rows.map((row) => {
    if (!row.glass) return row;
    const key = glassKey(row.glass);
    if (seen.has(key)) return { ...row, glass: undefined, error: 'Duplicate / 重複 ' + key };
    seen.add(key);
    return row;
  });
}
function decode(bytes: Uint8Array) {
  if ((bytes[0] === 255 && bytes[1] === 254) || bytes[1] === 0)
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if ((bytes[0] === 254 && bytes[1] === 255) || bytes[0] === 0)
    return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
function formulaOf(s: string): Formula {
  const value = s
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '');
  const aliases: Record<string, string> = {
    SCHOTT: '1',
    SELLMEIER1: '2',
    HERZBERGER: '3',
    SELLMEIER2: '4',
    CONRADY: '5',
    SELLMEIER3: '6',
    SELLMEIER4: '9',
    EXTENDED: '10',
    SELLMEIER5: '11',
    EXTENDED2: '12',
    EXTENDED3: '13',
  };
  const id = aliases[value] ?? value;
  const formula = (/^\d+$/.test(id) ? 'AGF' + Number(id) : id) as Formula;
  if (!Object.prototype.hasOwnProperty.call(formulaLabels, formula))
    throw Error('Unsupported / 未対応 ' + s.slice(0, 45));
  return formula;
}
function coefficients(formula: Formula, c: number[]) {
  if (!formula.startsWith('AGF')) return c;
  const required = count[Number(formula.slice(3))];
  return c.slice(required).every((x) => x === 0) ? c.slice(0, required) : c;
}
export function parseAgf(bytes: Uint8Array, manufacturer: string) {
  const groups: { row: number; nm: string[]; cd?: string[]; ld?: string[]; bad?: boolean }[] = [];
  const text = decode(bytes);
  if (text.includes('\0')) throw Error('Bad encoding / 文字コード不明');
  text.split(/\r\n?|\n/).forEach((line, i) => {
    const [key, ...args] = line.trim().split(/\s+/),
      id = key.toLowerCase();
    if (id === 'nm') {
      if (groups.length >= maxPersonal) throw Error('Too many records / 件数超過');
      groups.push({ row: i + 1, nm: args });
    } else if (id === 'cd' || id === 'ld') {
      const g = groups[groups.length - 1];
      if (!g) throw Error('Missing NM / NM行がありません');
      if (g[id]) g.bad = true;
      g[id] = args;
    }
  });
  if (!groups.length) throw Error('No NM records / NM行がありません');
  return groups.map(({ row, nm, cd, ld, bad }) =>
    attempt(row, nm[0] || '?', () => {
      if (bad || !ld || ld.length !== 2 || !cd?.length || nm.length < 5 || !/^\d+$/.test(nm[1]))
        throw Error('Check NM, CD, LD / 必須行を確認');
      const formula = formulaOf(nm[1]);
      return {
        name: nm[0],
        manufacturer,
        formula,
        nd: number(nm[3]),
        vd: number(nm[4]),
        coefficients: coefficients(formula, cd.map(number)),
        min: number(ld[0]),
        max: number(ld[1]),
      };
    }),
  );
}
const aliases: Record<string, string[]> = {
  name: [
    'name',
    'glass',
    'glassname',
    'glasstype',
    'code',
    'material',
    'glasscode',
    '品名',
    'ガラス名',
    '硝種',
    '硝種名',
    '品種',
    '材料名',
  ],
  manufacturer: ['manufacturer', 'maker', 'company', 'supplier', 'メーカー', '製造元'],
  nd: ['nd', 'n(d)', 'n_d', 'refractiveindex', '屈折率nd', '屈折率'],
  vd: ['vd', 'νd', 'v(d)', 'v_d', 'abbe', 'abbenumber', 'アッベ数', 'アッベ数νd'],
  min: ['min', 'λmin', 'lmin', 'wavelengthmin', 'minwavelength', '最短波長', '下限波長', '波長下限'],
  max: ['max', 'λmax', 'lmax', 'wavelengthmax', 'maxwavelength', '最長波長', '上限波長', '波長上限'],
  formula: ['formula', 'formulaid', 'dispersionformula', '分散式', '式番号'],
  coefficients: ['cd', 'coefficients', '分散係数', '係数'],
};
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._()[\]\/-]/gu, '');
function header(key: string) {
  const s = norm(key).replace(/(?:nm|μm|um)$/, '');
  return Object.keys(aliases).find((k) => aliases[k].some((a) => norm(a) === s)) ?? s;
}
export function sheetRows(matrix: string[][], opts: ImportOptions) {
  const custom = opts.mapping?.split(',').map((s) => s.trim()) ?? [];
  const h = matrix.findIndex((row) =>
    row?.some((x) => header(x) === 'name' || (custom[0] && x.trim() === custom[0])),
  );
  if (h < 0) throw Error('Name header missing / 硝種の見出しを指定してください');
  const labels = matrix[h];
  const keys = labels.map((text, i) => {
    const k = custom.indexOf(text.trim());
    if (k >= 0 && text.trim()) return Object.keys(aliases)[k] ?? '';
    return header(text);
  });
  for (const k of keys)
    if (k && (k in aliases || /^[abck]\d+$/.test(k)) && keys.indexOf(k) !== keys.lastIndexOf(k))
      throw Error('Duplicate column / 列が重複 ' + k);
  const rows: Preview[] = [];
  matrix.slice(h + 1).forEach((cells, r) => {
    if (!cells?.some((x) => x.trim())) return;
    const val = (k: string) => cells[keys.indexOf(k)]?.trim() ?? '';
    const name = val('name');
    const wave = (k: string) => number(val(k)) / (/nm$/i.test(norm(labels[keys.indexOf(k)] ?? '')) ? 1000 : 1);
    rows.push(
      attempt(h + 2 + r, name, () => {
        const series = (k: string) =>
          keys.filter((x) => new RegExp('^' + k + '[0-9]+$').test(x)).sort((a, b) => +a.slice(1) - +b.slice(1));
        const as = series('a'),
          bs = series('b'),
          ks = series('k'),
          cs = series('c');
        const b = ks.length ? ks : bs;
        const ab = as.length && bs.length && !cs.length && !as.includes('a0');
        const numer = ab ? as : b,
          denom = ab ? bs : cs;
        const pairs = numer.length && denom.length;
        const formula = formulaOf(val('formula') || (pairs ? '2' : as.length === 6 ? '1' : 'ND'));
        let c: number[] = [];
        if (val('coefficients'))
          c = val('coefficients')
            .split(/[\s,;]+/)
            .map(number);
        else if (pairs) {
          if (
            !['AGF2', 'AGF6', 'AGF11'].includes(formula) ||
            numer.length !== denom.length ||
            !numer.every((v, i) => +v.slice(1) === i + 1 && +denom[i].slice(1) === i + 1)
          )
            throw Error('Check paired columns / 係数ペアを確認');
          c = numer.flatMap((k, i) => [number(val(k)), number(val(denom[i]))]);
        } else if (as.length || cs.length) {
          const cols = as.length ? as : cs;
          if (!cols.every((v, i) => +v.slice(1) === +cols[0].slice(1) + i))
            throw Error('Missing coefficient / 係数列欠落');
          c = cols.map((k) => number(val(k)));
        } else if (bs.length || ks.length) throw Error('Missing C columns / C列欠落');
        return {
          name,
          manufacturer: val('manufacturer') || opts.maker,
          nd: optional(val('nd')),
          vd: optional(val('vd')),
          min: wave('min'),
          max: wave('max'),
          formula,
          coefficients: coefficients(formula, c),
        };
      }),
    );
  });
  if (!rows.length || rows.length > maxPersonal) throw Error('Expected 1–3000 rows / 行数を確認');
  return rows;
}
// Check ZIP directory before decompressing any OOXML. Disallow ZIP64, encryption and macros.
function inspectZip(b: Uint8Array) {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const u16 = (p: number) => view.getUint16(p, true),
    u32 = (p: number) => view.getUint32(p, true);
  let end = b.length - 22;
  while (end > 0 && u32(end) !== 0x06054b50) end--;
  if (end <= 0 || u16(end + 10) > 512 || u16(end + 4) || u16(end + 6))
    throw Error('Invalid or oversized workbook');
  let p = u32(end + 16),
    total = 0;
  for (let i = 0; i < u16(end + 10); i++) {
    const path = new TextDecoder().decode(b.subarray(p + 46, p + 46 + u16(p + 28)));
    total += u32(p + 24);
    if (
      u32(p) !== 0x02014b50 ||
      u16(p + 8) & 1 ||
      total > 24 * 1024 ** 2 ||
      /vbaproject|macrosheets|externallinks|embeddings|activex|\.\.\//i.test(path)
    )
      throw Error('Unsafe or oversized workbook / マクロ・外部参照・サイズを確認');
    p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32);
  }
  if (p !== end) throw Error('ZIP directory mismatch');
}
export async function parseFile(filename: string, b: Uint8Array, options: ImportOptions) {
  if (!b.length || b.length > fileLimit) throw Error('1 byte – 5 MiB');
  if (/\.(agf|afg)$/i.test(filename)) return parseAgf(b, options.maker);
  if (/\.xlsx$/i.test(filename) && b[0] === 80 && b[1] === 75) inspectZip(b);
  else if (!/\.xls$/i.test(filename) || ![208, 207, 17, 224, 161, 177, 26, 225].every((v, i) => b[i] === v))
    throw Error('Select an AGF, AFG, XLS or XLSX file');
  const XLSX = await import('xlsx');
  const book = XLSX.read(b, {
    type: 'array',
    bookVBA: true,
    cellFormula: true,
    cellHTML: false,
    cellText: false,
    cellStyles: false,
    sheetStubs: false,
    files: false,
  } as any);
  if (book.vbaraw || book.SheetNames.length > 32) throw Error('Macros / too many sheets');
  for (const sheet of Object.values(book.Sheets)) {
    if (sheet['!type'] && sheet['!type'] !== 'sheet') throw Error('Unsupported worksheet');
    for (const k in sheet)
      if (!k.startsWith('!')) {
        const cell = sheet[k];
        if (cell.f != null || cell.F != null || cell.l || cell.t === 'e' || String(cell.v ?? '').length > 2048)
          throw Error('Values only / 数式・リンク・エラーのない値だけの表を使用 ' + k);
      }
  }
  const sheet = book.Sheets[book.SheetNames[(options.sheet ?? 1) - 1]];
  if (!sheet?.['!ref']) throw Error('Check sheet number / シート番号を確認');
  const range = XLSX.utils.decode_range(sheet['!ref']);
  if (range.e.r > 3099 || range.e.c > 127) throw Error('Max 3100 × 128');
  const cells = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, raw: true, defval: '' });
  return sheetRows(
    cells.map((row) => row.map((v) => String(v ?? ''))),
    options,
  );
}
