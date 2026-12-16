// Vacuum wavelength in µm. RII and Zemax AGF use different formula numbers.
export const formulaLabels = {
  ND: 'nd / Vd · Cauchy',
  RII1: 'RII 1 · Sellmeier',
  RII2: 'RII 2 · Sellmeier',
  RII3: 'RII 3 · Polynomial',
  AGF1: '1 · Schott',
  AGF2: '2 · Sellmeier 1',
  AGF3: '3 · Herzberger',
  AGF4: '4 · Sellmeier 2',
  AGF5: '5 · Conrady',
  AGF6: '6 · Sellmeier 3',
  AGF7: '7 · Handbook 1',
  AGF8: '8 · Handbook 2',
  AGF9: '9 · Sellmeier 4',
  AGF10: '10 · Extended',
  AGF11: '11 · Sellmeier 5',
  AGF12: '12 · Extended 2',
  AGF13: '13 · Extended 3',
} as const;
export type Formula = keyof typeof formulaLabels;
export type Glass = {
  name: string;
  manufacturer: string;
  formula: Formula;
  coefficients: number[];
  min: number;
  max: number;
  nd: number;
  vd: number;
  path?: string;
  personal?: boolean;
};
export const count = [0, 6, 6, 6, 5, 3, 8, 4, 4, 5, 8, 10, 8, 9];
// Share the coefficient order with the glass editor and the import validator.
export const polynomialPowers = {
  AGF1: [0, 2, -2, -4, -6, -8],
  AGF10: [0, 2, -2, -4, -6, -8, -10, -12],
  AGF12: [0, 2, -2, -4, -6, -8, 4, 6],
  AGF13: [0, 2, 4, -2, -4, -6, -8, -10, -12],
} as const;
export function coefficientCount(formula: Formula): number | undefined {
  if (formula === 'ND') return 0;
  if (formula === 'RII3') return undefined; // a constant and a variable number of coefficient/exponent pairs
  return formula.startsWith('RII') ? 7 : count[+formula.slice(3)];
}
export function validCoefficientCount(formula: Formula, c: number[]) {
  return formula === 'RII3'
    ? c.length >= 3 && c.length <= 31 && c.length % 2 === 1 &&
      c.every((v, i) => i === 0 || i % 2 === 1 || Math.abs(v) <= 40)
    : c.length === coefficientCount(formula);
}
export const lines = { d: 0.5875618, F: 0.4861327, C: 0.6562725 };
export function normalized(value: string) {
  return value.toUpperCase().replace(/\s+/gu, '');
}
export function glassKey(g: Pick<Glass, 'name' | 'manufacturer'>) {
  return normalized(g.manufacturer + '/' + g.name);
}
export class GlassError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'GlassError';
  }
}
export function indexAt(g: Glass, w: number): number {
  if (!Number.isFinite(w) || w <= 0 || w < g.min - 1e-14 || w > g.max + 1e-14)
    throw new GlassError(
      g.manufacturer + '/' + g.name + ' · λ ' + w + ' µm outside / 範囲外 [' + g.min + ', ' + g.max + '] µm',
    );
  const c = g.coefficients,
    q = w * w;
  function sell(base: number, start: number, square = false) {
    let sum = base;
    for (let i = start; i < c.length; i += 2) sum += (c[i] * q) / (q - (square ? c[i + 1] ** 2 : c[i + 1]));
    return Math.sqrt(sum);
  }
  function polynomial(powers: readonly number[]) {
    return Math.sqrt(c.reduce((v, k, i) => v + k * w ** powers[i], 0));
  }
  let n: number;
  switch (g.formula) {
    case 'ND':
      n = g.nd + (((g.nd - 1) / g.vd) * (1 / q - 1 / lines.d ** 2)) / (1 / lines.F ** 2 - 1 / lines.C ** 2);
      break;
    case 'RII1':
    case 'RII2':
      n = sell(1 + c[0], 1, g.formula === 'RII1');
      break;
    case 'RII3': {
      let result = c[0];
      for (let i = 1; i < c.length; i += 2) result += c[i] * w ** c[i + 1];
      n = Math.sqrt(result);
      break;
    }
    case 'AGF1':
    case 'AGF10':
    case 'AGF12':
    case 'AGF13':
      n = polynomial(polynomialPowers[g.formula]);
      break;
    case 'AGF2':
    case 'AGF6':
    case 'AGF11':
      n = sell(1, 0);
      break;
    case 'AGF3': {
      const L = 1 / (q - 0.028);
      n = c[0] + c[1] * L + c[2] * L * L + c[3] * q + c[4] * q * q + c[5] * q * q * q;
      break;
    }
    case 'AGF4':
      n = Math.sqrt(1 + c[0] + (c[1] * q) / (q - c[2] ** 2) + c[3] / (q - c[4] ** 2));
      break;
    case 'AGF5':
      n = c[0] + c[1] / w + c[2] / w ** 3.5;
      break;
    case 'AGF7':
    case 'AGF8':
      n = Math.sqrt(c[0] + (c[1] * (g.formula === 'AGF7' ? 1 : q)) / (q - c[2]) - c[3] * q);
      break;
    case 'AGF9':
      n = sell(c[0], 1);
      break;
    default:
      throw new GlassError('Unsupported formula / 未対応の式');
  }
  if (!Number.isFinite(n) || n < 1 || n > 5)
    throw new GlassError(g.name + ' · invalid n / 屈折率異常 @ ' + w + ' µm');
  return n;
}
export function derive(g: Glass) {
  const nd = indexAt(g, lines.d);
  return { ...g, nd, vd: (nd - 1) / (indexAt(g, lines.F) - indexAt(g, lines.C)) };
}
export const maxPersonal = 3000;
export function validateGlass(raw: Partial<Glass>): Glass {
  if (
    !raw ||
    typeof raw.name !== 'string' ||
    typeof raw.manufacturer !== 'string' ||
    typeof raw.formula !== 'string'
  )
    throw new GlassError('Malformed record / レコード形式エラー');
  const name = String(raw.name ?? '').trim(),
    manufacturer = String(raw.manufacturer ?? '').trim();
  // These identifiers are also consumed by older HTML tables and the command console.
  const safe = /^[\p{L}][\p{L}\p{N} ()._+*%-]{0,63}$/u;
  if (
    !safe.test(name) ||
    !safe.test(manufacturer) ||
    /^(AIR|MIRROR|VACUUM|NULL|EMPTY|STOP|STO|APERTURESTOP|SPECIAL|SILICA|INF|NAN|CONSTRUCTOR|PROTOTYPE)$/.test(
      normalized(name),
    ) ||
    normalized(manufacturer) === 'SPECIAL'
  )
    throw new GlassError('Name / manufacturer · 名称とメーカーは文字で始めてください');
  const { formula, min, max, nd, vd, coefficients: c } = raw;
  if (!formula || !Object.prototype.hasOwnProperty.call(formulaLabels, formula))
    throw new GlassError('Unsupported formula / 分散式が未対応です');
  if (!(typeof min === 'number' && typeof max === 'number' && min > 0 && max > min && max <= 1000))
    throw new GlassError('Invalid range / 波長域が不正です (µm)');
  if (!Array.isArray(c) || !c.every((v) => Number.isFinite(v) && Math.abs(v) < 1e12))
    throw new GlassError('Invalid coefficients / 係数が不正です');
  if (!validCoefficientCount(formula, c))
    throw new GlassError(
      'Coefficient count / 係数の数 ' + c.length + ' (expected ' + (coefficientCount(formula) ?? '1 + 2k') + ')',
    );
  const okNd = (x: any) => typeof x === 'number' && x > 1 && x < 5,
    okVd = (x: any) => typeof x === 'number' && x > 0 && x < 10000;
  if ((nd != null && !okNd(nd)) || (vd != null && !okVd(vd))) throw new GlassError('Invalid nd / Vd');
  let g: Glass = {
    name,
    manufacturer,
    formula,
    min,
    max,
    nd: nd!,
    vd: vd!,
    coefficients: c.slice(),
    personal: true,
  };
  if (formula !== 'ND' && min <= lines.F && max >= lines.C) {
    const fit = derive(g);
    if (
      (nd != null && Math.abs(nd - fit.nd) > 0.002) ||
      (vd != null && Math.abs(vd - fit.vd) > Math.max(0.5, vd * 0.025))
    )
      throw new GlassError('nd/Vd mismatch / 係数とnd・Vdが不一致');
    g = fit;
  }
  if (!okNd(g.nd) || !okVd(g.vd)) throw new GlassError('nd and Vd required / nd・Vdを入力してください');
  const poles: number[] = [];
  if (['RII1', 'RII2', 'AGF2', 'AGF4', 'AGF6', 'AGF9', 'AGF11'].includes(formula)) {
    for (let i = ['AGF2', 'AGF6', 'AGF11'].includes(formula) ? 1 : 2; i < c.length; i += 2)
      poles.push(['AGF4', 'RII1'].includes(formula) ? c[i] ** 2 : c[i]);
  } else if (formula === 'AGF3') poles.push(0.028);
  else if (formula === 'AGF7' || formula === 'AGF8') poles.push(c[2]);
  if (poles.some((v) => v >= min * min && v <= max * max))
    throw new GlassError('Pole inside range / 波長域内に極があります');
  for (let i = 0; i <= 64; i++) indexAt(g, min + ((max - min) * i) / 64);
  return g;
}
