import { coefficientCount } from '../../data/glass-model';
import { useLabel } from '../ui/components/SurfaceControls';
import { Formula, EquationPanel, useEquationView } from '../ui/components/EquationPanel';
import { dispersionEquation, readyToSubstitute, type DispersionInput } from './dispersion-equations';

export function DispersionEquation({ glass }: {glass: DispersionInput}) {
  const t = useLabel();
  const view = useEquationView();
  const count = coefficientCount(glass.formula);
  const ready = readyToSubstitute(glass);
  const order = count === 0 ? '' : count == null
    ? t('c₀ の後は係数と指数の組（1〜15組）', 'c₀ followed by 1–15 coefficient and exponent pairs.')
    : t('係数の順序', 'Coefficient order') + '　c₀ … c' + String.fromCharCode(0x2080 + count - 1);
  return <EquationPanel view={view} title={t('分散式', 'Dispersion equation')} units="λ · µm">
    <Formula lines={[dispersionEquation(glass, view.values)]} source={view.source} />
    {view.values && !ready
      ? <div className="sv-eq-note" aria-live="polite">{count === 0
          ? t('数値を代入するには nd と Vd を入力してください。', 'Enter nd and Vd to substitute values.')
          : t('代入には有効な係数が必要です。', 'Enter valid coefficients to substitute values.')}</div>
      : null}
    {order && (!view.values || !ready) && <div className="sv-eq-note">{order}</div>}
  </EquationPanel>;
}
