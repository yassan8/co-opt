import { coefficientCount } from '../../data/glass-model';
import { useLabel } from '../ui/components/SurfaceControls';
import { Formula, EquationPanel, useEquationView } from '../ui/components/EquationPanel';
import { coefficientTerms, dispersionEquation, readyToSubstitute, type DispersionInput } from './dispersion-equations';

function CoefficientTable({glass}: {glass: DispersionInput}) {
  const t = useLabel();
  const rows = glass.formula === 'ND'
    ? [
      {symbol:'nd', term:t('d線屈折率','Index at d'), value:glass.nd || undefined, pair:undefined, exponent:undefined},
      {symbol:'Vd', term:t('アッベ数','Abbe number'), value:glass.vd || undefined, pair:undefined, exponent:undefined},
    ]
    : coefficientTerms(glass.formula, glass.coefficients.length)
        .map((entry,i) => ({...entry, value:glass.coefficients[i]}));
  const extra = glass.coefficients.length - rows.length;
  return <div className="gc-coefficients">
    <table aria-label={t('分散式の係数','Dispersion coefficients')}>
      <thead><tr>
        <th scope="col">{t('記号','Symbol')}</th>
        <th scope="col">{t('式の中の位置','In equation')}</th>
        <th scope="col">{t('値','Value')}</th>
      </tr></thead>
      <tbody>{rows.map(({symbol,term,value,pair,exponent}) => {
        const invalid = value !== undefined && !Number.isFinite(value);
        return <tr key={symbol}>
          <th scope="row">{glass.formula === 'ND' ? <>{symbol[0]}<sub>d</sub></> : symbol}</th>
          <td>{pair && <small>i={pair} </small>}{term}{exponent && <sup>{exponent}</sup>}</td>
          <td className={invalid ? 'gc-error' : undefined}>{invalid
            ? t('入力エラー','Invalid') : value ?? '—'}</td>
        </tr>;
      })}</tbody>
    </table>
    {extra>0 && <div role="alert">{t('係数が多すぎます。余分な個数','Extra coefficients')} {extra}</div>}
  </div>;
}

export function DispersionEquation({ glass }: {glass: DispersionInput}) {
  const t = useLabel();
  const view = useEquationView();
  const count = coefficientCount(glass.formula);
  const ready = readyToSubstitute(glass);
  return <>
    <EquationPanel view={view} title={t('分散式', 'Dispersion equation')} units="λ · µm">
      <Formula lines={[dispersionEquation(glass, view.values)]} source={view.source} />
      {view.values && !ready
        ? <div className="sv-eq-note" aria-live="polite">{count === 0
            ? t('数値を代入するには nd と Vd を入力してください。', 'Enter nd and Vd to substitute values.')
            : t('代入には有効な係数が必要です。', 'Enter valid coefficients to substitute values.')}</div>
        : null}
      {count == null && <div className="sv-eq-note">{t('c₀ の後は係数と指数の組（1〜15組）',
        'c₀ followed by 1–15 coefficient and exponent pairs.')}</div>}
    </EquationPanel>
    <CoefficientTable glass={glass} />
  </>;
}
