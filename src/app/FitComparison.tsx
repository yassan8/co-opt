import { formatRequirementScore } from '../../optimization/requirement-score';
import { uiText as t } from '../shared/ui-language';

type Fit = {
  round:number; iterations:number; score:number; feasible?:boolean; aborted?:boolean; failed?:string[];
  start?:{phase:'initial'|'selected'|'continued'; checked:number; usable:number};
};

export function FitComparison({rounds,winner}:{rounds:Fit[];winner:number}) {
  const multi=rounds.some(r=>r.start);
  return <details className="optimize-section" open>
    <summary>{t("Compare fits")}</summary>
    <div className="optimize-fits">
      <table>
        <thead><tr>
          <th>{t("Fit number")}</th>
          {multi && <th>{t("Starting point")}</th>}
          {multi && <th>{t("Usable / traced")}</th>}
          <th>{t("Fit score")}</th><th>{t("Fit limits")}</th>
        </tr></thead>
        <tbody>{rounds.map(r=><tr key={r.round} data-winner={r.round===winner}>
          <th scope="row">{r.round}{r.round===winner?' · '+t("Winning fit"):''}</th>
          {multi && <td title={r.start?.phase==='continued'
            ?t('No new start passed the checks. Continued from the best available design.'):undefined}>
            {t(r.start?.phase==='selected'?'New start':r.start?.phase==='continued'?'Continued fit':'Original design')}
          </td>}
          {multi && <td>{r.start && r.start.phase!=='initial'?r.start.usable+' / '+r.start.checked:'—'}</td>}
          <td>{formatRequirementScore(r.score)}</td>
          <td>{r.failed?.length ? t('Evaluation failed')+' · '+r.failed.join(', ') : r.aborted?t('Stopped'):r.feasible==null?'—':t(r.feasible?'Limits met':'Limits violated')}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}
