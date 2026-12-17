import { coefficientCount, lines, polynomialPowers, validCoefficientCount, type Formula } from '../../data/glass-model';

export type DispersionInput = { formula: Formula; coefficients: number[]; nd: number; vd: number };

export function readyToSubstitute({formula, coefficients, nd, vd}: DispersionInput) {
  return formula === 'ND'
    ? nd > 1 && nd < 5 && vd > 0 && vd < 10000
    : validCoefficientCount(formula, coefficients) &&
      coefficients.every(v => Number.isFinite(v) && Math.abs(v) < 1e12);
}

function sellmeierOffset(formula: Formula) {
  return formula === 'RII1' || formula === 'RII2' || formula === 'AGF9' ? 1 : 0;
}

const digits = (n: number, alphabet: string) => String(n).split('').map(d => alphabet[+d]).join('');
const symbol = (i: number) => 'c' + digits(i, '₀₁₂₃₄₅₆₇₈₉');
function power(n: number) {
  return 'λ' + (n < 0 ? '⁻' : '') + digits(Math.abs(n), '⁰¹²³⁴⁵⁶⁷⁸⁹');
}

// Expand the summation indices in the same order as the saved coefficient list.
// Each label shows the part of the displayed formula containing this coefficient.
export function coefficientTerms(formula: Formula, length: number) {
  if (formula === 'ND') return [];
  const size = coefficientCount(formula) ?? Math.min(31, Math.max(3, 1 + 2 * Math.floor(length / 2)));
  return Array.from({length:size}, (_, i) => {
    const s = symbol(i);
    let term: string;
    let pair: number | undefined;
    let exponent: string | undefined;
    switch (formula) {
      case 'AGF1': case 'AGF10': case 'AGF12': case 'AGF13': {
        const p = polynomialPowers[formula][i];
        term = p === 0 ? s : s + power(p);
        break;
      }
      case 'AGF3':
        term = s + ['', 'L', 'L²', 'λ²', 'λ⁴', 'λ⁶'][i];
        break;
      case 'AGF4':
        term = ['1 + c₀', 'c₁λ²', 'λ² − c₂²', 'c₃', 'λ² − c₄²'][i];
        break;
      case 'AGF5':
        term = i ? s + ' / λ' : s;
        if (i === 2) exponent = '3.5';
        break;
      case 'AGF7': case 'AGF8':
        term = ['c₀', formula === 'AGF7' ? 'c₁' : 'c₁λ²', 'λ² − c₂', '−c₃λ²'][i];
        break;
      case 'RII3':
        if (i) pair = Math.ceil(i / 2);
        term = !i ? s : i % 2 ? s + 'λ' : 'λ';
        if (i) exponent = i % 2 ? symbol(i+1) : s;
        break;
      default: {
        const j = i - sellmeierOffset(formula);
        if (j < 0) term = formula === 'AGF9' ? s : '1 + ' + s;
        else {
          pair = 1 + Math.floor(j / 2);
          term = j % 2 ? 'λ² − ' + s + (formula === 'RII1' ? '²' : '') : s + 'λ²';
        }
      }
    }
    return {symbol:s, term, pair, exponent};
  });
}

// Only numbers and fixed mathematical notation enter the typesetter. Keep
// the shortest round-trip decimal and write the exponent explicitly in TeX.
function decimal(n: number) {
  return String(n).replace(/e\+?(-?\d+)$/, '\\times10^{$1}');
}
const w = '\\lambda';
const q = w + '^2';
const frac = (a: string, b: string) => '\\frac{' + a + '}{' + b + '}';
const squared = (s: string) => '(' + s + ')^2';
const aligned = (...rows: string[]) => '\\begin{aligned}' + rows.join('\\\\') + '\\end{aligned}';

// The indices are zero-based, in precisely the order used by indexAt.
export function dispersionEquation(input: DispersionInput, substitute: boolean): string {
  const { formula, coefficients: c, nd, vd } = input;
  const numeric = substitute && readyToSubstitute(input);
  const k = (i: number) => numeric ? decimal(c[i]) : 'c_{' + i + '}';
  const plus = (s: string) => /^[+-]/.test(s) ? s : '+' + s;
  const minus = (s: string) => s.startsWith('-') ? '+' + s.slice(1) : '-' + s;
  const n2 = 'n^2';
  const sum = (lhs: string, terms: string[], group = 3, definition?: string) => {
    const rows = [lhs + '&=' + terms[0]];
    for (let i = 1; i < terms.length; ++i) {
      if (i % (numeric ? 1 : group) === 0) rows.push('&{}');
      rows[rows.length - 1] += plus(terms[i]);
    }
    if (definition) rows.unshift(definition);
    return rows.length === 1 ? rows[0].replace('&=', '=') : aligned(...rows);
  };

  switch (formula) {
    case 'ND': {
      const d = numeric ? decimal(nd) : 'n_d';
      const line = (name: keyof typeof lines) => (numeric ? decimal(lines[name]) : w + '_' + name) + '^{-2}';
      return aligned('n&=' + d + '+' + frac(d + '-1', numeric ? decimal(vd) : 'V_d') + 'X',
        'X&=' + frac(w + '^{-2}-' + line('d'), line('F') + '-' + line('C')));
    }
    case 'RII1':
    case 'RII2':
    case 'AGF2':
    case 'AGF6':
    case 'AGF9':
    case 'AGF11': {
      const rii = formula === 'RII1' || formula === 'RII2';
      const offset = sellmeierOffset(formula);
      const base = rii ? '1' + plus(k(0)) : offset ? k(0) : '1';
      const count = (coefficientCount(formula)! - offset) / 2;
      if (!numeric) {
        const b = offset ? 'c_{2i-1}' : 'c_{2i-2}';
        const pole = offset ? 'c_{2i}' : 'c_{2i-1}';
        return n2 + '=' + base + '+\\sum_{i=1}^{' + count + '}' +
          frac(b + q, q + '-' + pole + (formula === 'RII1' ? '^{2}' : ''));
      }
      const terms = [base];
      for (let i = offset; i < c.length; i += 2) {
        const pole = formula === 'RII1' ? squared(k(i + 1)) : k(i + 1);
        terms.push((c[i] < 0 ? '-' : '') + frac(decimal(Math.abs(c[i])) + q, q + minus(pole)));
      }
      return sum(n2, terms);
    }
    case 'RII3': {
      if (!numeric) {
        const m = validCoefficientCount(formula, c) ? (c.length - 1) / 2 : 'm';
        return 'n^2=c_0+\\sum_{i=1}^{' + m + '}c_{2i-1}' + w + '^{c_{2i}}';
      }
      const terms = [k(0)];
      for (let i = 1; i < c.length; i += 2) terms.push(k(i) + w + '^{' + k(i + 1) + '}');
      return sum(n2, terms);
    }
    case 'AGF1':
    case 'AGF10':
    case 'AGF12':
    case 'AGF13':
      return sum(n2, polynomialPowers[formula].map((p, i) => k(i) + (p ? w + '^{' + p + '}' : '')));
    case 'AGF3': {
      const terms = [k(0), k(1) + 'L', k(2) + 'L^2', k(3) + q, k(4) + w + '^4', k(5) + w + '^6'];
      return sum('n', terms, 3, 'L&=' + frac('1', q + '-0.028'));
    }
    case 'AGF4':
      return sum(n2, ['1' + plus(k(0)), frac(k(1) + q, q + '-' + squared(k(2))),
        frac(k(3), q + '-' + squared(k(4)))], 2);
    case 'AGF5':
      return sum('n', [k(0), frac(k(1), w), frac(k(2), w + '^{3.5}')]);
    case 'AGF7':
    case 'AGF8':
      return sum(n2, [k(0), frac(k(1) + (formula === 'AGF8' ? q : ''), q + minus(k(2))), minus(k(3)) + q]);
  }
}
