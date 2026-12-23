import {useEffect, useState} from 'react';
import {useUiLanguage} from '../shared/ui-language';
import type {DiagnosticRow, RunReport} from '../../optimization/optimization-diagnostics';
import {useRunReport} from './optimization-debug';
import {optimizerMethodLabel} from './optimizer-methods';
import './optimization-debug.css';

type Label = (ja:string, en:string) => string;
const number = (n?:number, places=6) => n == null || !Number.isFinite(n) ? '—'
  : n !== 0 && (Math.abs(n) < 10 ** -places || Math.abs(n) >= 1e7)
    ? n.toExponential(3) : n.toFixed(places);
const seconds = (ms?:number) => ms == null ? '—' : number(ms/1000, 2);

function caption(report:RunReport, t:Label) {
  if (report.status === 'error') return t('エラー','Error');
  if (report.status === 'stopped') return t('停止','Stopped');
  if (report.reason === 'no-feasible-step') return t('制約未達','Limits unmet');
  if (report.reason === 'converged') return t('収束','Converged');
  if (report.reason === 'iteration-limit') return t('反復上限','Iteration limit');
  if (report.status === 'done') return t('完了','Done');
  if (report.phase.startsWith('jacobian')) return t('微分中','Differentiating');
  if (report.phase === 'evaluating') return t('評価中','Evaluating');
  return t('実行中','Running');
}

function Timings({r,t}:{r:RunReport;t:Label}) {
  const c = r.counters;
  // The first progress report can arrive before the solver binds its counters.
  if (!c) return <p>{t('この計算経路からは時間内訳を受信していません。反復履歴をご覧ください。',
    'Timing details are unavailable on this route. See the iteration history.')}</p>;
  const gpuAimed = (c.cubeclAimedRays || 0) + (c.oxideAimedRays || 0);
  const gpuTraced = (c.cubeclTracedRays || 0) + (c.oxideTracedRays || 0) + (c.cubeclOpdRays || 0) + (c.oxideOpdRays || 0);
  const gpuDiff = (c.cubeclDifferentiatedRays || 0) + (c.oxideDifferentiatedRays || 0);
  const stages:[string,number,number][] = [
    [t('評価','Evaluations'), c.evaluations, c.evaluationMs],
    [t('自動微分の試行','AD attempts'), c.kktAdJacobianCalls + c.kktAdFallbacks, c.kktAdJacobianMs],
    [t('ヤコビ行列・差分','Jacobian by differences'),
      c.kktFiniteDiffJacobianCalls + c.lmJacobianCalls, c.kktFiniteDiffJacobianMs + c.lmJacobianMs],
    [t('スポット一括計算','Spot batches'), c.spotBatchTimings, c.spotRequirementBatchMs],
    [t('入射条件の準備','Prepare spot rays'), c.nativeSpotTimed, c.nativeSpotPrepareMs],
    [t('照準・追跡・微分','Trace and differentiate'), c.nativeSpotTimed, c.nativeSpotKernelMs],
    [t('転送・応答待ち','Transfer and wait'), c.nativeSpotTimed, c.nativeSpotWaitMs],
    [t('主光線の事前検査','Chief-ray prechecks'), c.kktChiefChecks, c.kktChiefCheckMs],
    [t('MTF 一括計算','MTF batches'), c.kktMtfBatchCalls, c.kktMtfBatchMs],
    [t('横収差 一括計算','Transverse batches'), c.kktTaBatchPrefetchCalls, c.kktTaBatchPrefetchMs],
    [t('自動開口の追跡','Clear aperture tracing'), c.autoApertureChecks, c.autoApertureMs],
    [t('ガラス候補の評価','Glass trials'), c.glassCandidateTrials, c.glassEvaluationMs],
    [t('ガラス変更時の制約補正','Glass constraint corrections'), c.glassProjectionCalls, c.glassProjectionMs],
    [t('進捗通知','Progress reporting'), c.onProgressCalls, c.onProgressMs],
    [t('画面更新待ち','Frame waits'), c.nextFrameCalls, c.nextFrameMs],
  ];
  const total=r.elapsedMs;
  return <>
    <table className="od-timing">
      <thead><tr><th>{t('処理','Operation')}</th><th>{t('回数','Calls')}</th>
        <th>{t('累計 (s)','Total (s)')}</th><th>{t('平均 (ms)','Mean (ms)')}</th><th>{t('経過時間比','Elapsed %')}</th></tr></thead>
      <tbody>{stages.filter(([,n,ms])=>n>0 || ms>0).map(([name,n,ms])=>{
        const percent=total>0 ? 100*ms/total : 0;
        return <tr key={name}><th>{name}</th><td>{n}</td><td>{seconds(ms)}</td>
          <td>{n ? number(ms/n,1) : '—'}</td>
          <td><span className="od-bar"><i style={{width:Math.min(100,percent)+'%'}} /></span>{number(percent,1)}%</td>
        </tr>;
      })}</tbody>
    </table>
    <div className="od-note">{t('一部の時間は重複します。各処理の合計は経過時間と一致しません。',
      'Timings overlap. The percentages do not add up to 100%.')}</div>
    <dl className="od-stats">
      <dt>{t('差分列','FD columns')}</dt><dd>{c.kktFiniteDiffColumnsEffective+c.lmColumns}</dd>
      <dt>{t('微分の再利用','Reused derivatives')}</dt><dd>{c.kktJacobianReuseCalls+c.kktAdRetryReuses}</dd>
      <dt>{t('差分へ切替','AD fallbacks')}</dt><dd>{c.kktAdFallbacks}</dd>
      <dt>{t('ステップ縮小','Backtracks')}</dt><dd>{c.kktLineSearchBacktracks}</dd>
      {c.kktApertureBacktracks>0 && <>
        <dt>{t('自動開口 再試行／採択','Aperture retries/accepted')}</dt>
        <dd>{c.kktApertureBacktracks} / {c.kktApertureRecovered}</dd>
      </>}
      {c.nativeSpotSerialCalls>0 && <>
        <dt>{t('スポット計算 Rayon／直列','Spot batches Rayon/serial')}</dt>
        <dd>{c.nativeSpotRayonCalls} / {c.nativeSpotSerialCalls}</dd>
      </>}
      {c.glassCandidateTrials>0 && <>
        <dt>{t('ガラス候補 試行／採択','Glass trials/changes')}</dt>
        <dd>{c.glassCandidateTrials} / {c.glassAcceptedChanges}</dd>
        {c.glassRankedSurfaces>0 && <>
          <dt>{t('学習で選択／候補','Learned shortlist / candidates')}</dt>
          <dd>{c.glassRankedSelected} / {c.glassRankedCandidates}</dd>
        </>}
        {(c.glassMatchedExtras>0 || c.glassBoundaryExtras>0 || c.glassReserveTrials>0) && <>
          <dt>{t('追加検査（同屈折率／形状・屈折率差／棄却後）','Extra checks (matched index / geometry or sign / reserve)')}</dt>
          <dd>{c.glassMatchedExtras} / {c.glassBoundaryExtras} / {c.glassReserveTrials}</dd>
        </>}
        {c.glassRankingFallbacks>0 && <>
          <dt>{t('全候補に戻った面','Unranked surfaces')}</dt><dd>{c.glassRankingFallbacks}</dd>
        </>}
        {c.glassApertureRetries>0 && <>
          <dt>{t('自動開口後の次点再検査／採択','Aperture retries / accepted')}</dt>
          <dd>{c.glassApertureRetries} / {c.glassApertureRecoveries}</dd>
        </>}
        {c.kktGlassEvaluations>0 && <>
          <dt>{t('制約で除外（うち近軸）','Limit skips (paraxial)')}</dt>
          <dd>{c.kktGlassLimitRejections} ({c.glassPowerRejections})</dd>
          <dt>{t('横収差で除外／全評価','Fan skips/full checks')}</dt>
          <dd>{c.glassFanRejections} / {c.glassFullEvaluations}</dd>
        </>}
        {c.glassUntraceableSeeds>0 && <>
          <dt>{t('交換時の初期値棄却／半径補正で回復','Seed failures/recovered by radius changes')}</dt>
          <dd>{c.glassUntraceableSeeds} / {c.glassSeedRecoveries}</dd>
        </>}
        {c.glassInvalidEdgeSeeds>0 && <>
          <dt>{t('コバを計算できない初期値','Seeds with an undefined rim')}</dt>
          <dd>{c.glassInvalidEdgeSeeds.toLocaleString()}</dd>
        </>}
        {c.untraceableGlassTrials>0 && <>
          <dt>{t('追跡不可のガラス候補','Untraceable glasses')}</dt>
          <dd>{c.untraceableGlassTrials}</dd>
        </>}
      </>}
      {c.rustTrialPoints>0 && <><dt>{t('制約の一括計算 点数／回数','Constraint points/batches')}</dt>
        <dd>{c.rustTrialPoints.toLocaleString()} / {c.rustTrialBatches.toLocaleString()}</dd></>}
      {(c.rustTrialRestores>0 || c.rustRestoreFallbacks>0) && <>
        <dt>{t('制約補正 一括／個別再試行','Corrections batched/retried')}</dt>
        <dd>{(c.rustTrialRestores??0).toLocaleString()} / {(c.rustRestoreFallbacks??0).toLocaleString()}</dd>
      </>}
      {c.kktCollapsedPupils>0 && <><dt>{t('絞り径の数値限界で棄却','Collapsed pupils rejected')}</dt>
        <dd>{c.kktCollapsedPupils.toLocaleString()}</dd></>}
      {gpuAimed>0 && <><dt>{t('GPU照準の採用本数','GPU launches used')}</dt>
        <dd>{gpuAimed.toLocaleString()}</dd></>}
      {gpuTraced>0 && <><dt>{t('GPU追跡の採用本数','GPU traces used')}</dt>
        <dd>{gpuTraced.toLocaleString()}</dd></>}
      {gpuDiff>0 && <><dt>{t('GPUで微分した光線数','Rays differentiated on GPU')}</dt>
        <dd>{gpuDiff.toLocaleString()}</dd></>}
      {c.rustSqpRecoveryDirections>0 && <><dt>{t('再探索 採択／試行','Recovery accepted/tried')}</dt>
        <dd>{c.rustSqpRecoveryAccepts} / {c.rustSqpRecoveryDirections}</dd></>}
      {c.rustGlobalProposals>0 && <><dt>{t('開始点 有効／追跡／生成','Starts usable/traced/proposed')}</dt>
        <dd>{c.globalUsableStarts} / {c.globalTraces} / {c.rustGlobalProposals}</dd></>}
      {c.rustBoundedAlCalls>0 && <><dt>{t('AL部分問題','AL subproblems')}</dt><dd>{c.rustBoundedAlCalls}</dd></>}
      {c.rustEscapeEvaluations>0 && <><dt>{t('エスケープ関数 評価／微分','Escape function values/gradients')}</dt>
        <dd>{c.rustEscapeEvaluations} / {c.rustEscapeGradients}</dd></>}
      {c.kktStrictSpotReuses>0 && <><dt>{t('スポット再追跡の省略','Spot retraces saved')}</dt><dd>{c.kktStrictSpotReuses}</dd></>}
      <dt>{t('追跡不能','Untraceable trials')}</dt><dd>{c.kktUntraceableTrials+c.untraceableProbes+c.untraceableGlassTrials}</dd>
      <dt>{t('評価の再利用','Cached evaluations')}</dt><dd>{c.kktEvalCacheHits+c.kktEvalCacheApproxHits+c.cdBaselineReuses}</dd>
    </dl>
    {c.kktRepeatedChiefBlocks>0 && <div className="od-note">{t('主光線の再確認で早期に棄却','Early rejections by chief ray')}　{c.kktRepeatedChiefBlocks}</div>}
    {c.kktMixedJacobianCalls>0 && <div className="od-note">{t('自動微分と差分の併用','Mixed Jacobians')}　{c.kktMixedJacobianCalls}</div>}
  </>;
}

function History({r,t}:{r:RunReport;t:Label}) {
  const labels:Record<DiagnosticRow['decision'],string> = {
    start:t('開始','Start'), accept:t('採択','Accept'), reject:t('棄却','Reject'), restart:t('再開','Restart'),
    finish:t('完了','Finish'), stop:t('停止','Stop'), error:t('エラー','Error'),
  };
  const global = r.info.method.startsWith('global');
  return <>
    <table className="od-history">
      <thead><tr><th>{t('反復','Step')}</th><th>{t('判定','Decision')}</th>
        <th>{t('経過 (s)','Time (s)')}</th><th>{t('評価回数','Calls')}</th>
        <th>{t('確定値','Retained')}</th><th>{t('改善量','Decrease')}</th>
        <th title={t('ステップ倍率','Step scale')}>α</th><th title={t('減衰係数','Damping')}>λ</th>
        <th title={t('実際の改善と予測の比','Actual / predicted reduction')}>ρ</th>
        <th>{t('最大違反','Max violation')}</th></tr></thead>
      <tbody>{r.rows.map((row,i)=>
        <tr key={r.omitted+i} data-decision={row.decision}>
          <td>{global ? row.round+' / ' : ''}{row.step}</td><th>{labels[row.decision]}</th>
          <td>{seconds(row.elapsedMs)}</td><td>{row.evaluations??'—'}</td>
          <td>{number(row.score)}</td><td>{number(row.improvement)}</td>
          <td>{number(row.alpha,3)}</td><td>{number(row.damping,3)}</td><td>{number(row.rho,3)}</td>
          <td>{number(row.violation,4)}</td>
        </tr>
      ).reverse()}</tbody>
    </table>
    <div className="od-note">{t('新しい順。棄却時の値は直前の確定値です。α はステップ倍率、λ は減衰係数、ρ は改善量と予測の比です。',
      'Newest first. Rejections retain the previous score. α is the step scale, λ the damping and ρ the actual-to-predicted reduction ratio.')}</div>
  </>;
}

async function download(r:RunReport, type:'csv'|'json') {
  const fields:(keyof DiagnosticRow)[] = ['round','step','decision','elapsedMs','evaluations','score',
    'improvement','feasible','violation','alpha','damping','rho'];
  const {saveSurfaceFile} = await import('../ui/components/SurfaceResults');
  const text = type === 'csv'
    ? '\uFEFF'+[fields.join(','), ...r.rows.map(row=>fields.map(k=>row[k]??'').join(','))].join('\r\n')+'\r\n'
    : JSON.stringify(r, null, 2);
  await saveSurfaceFile('optimization-'+new Date(r.at).toISOString().replace(/[:.]/g,'-')+'.'+type, text, type);
}

export function OptimizerDiagnosticsPane() {
  const ja = useUiLanguage()==='ja';
  const t:Label = (jp,en) => ja ? jp : en;
  const report = useRunReport();
  // A large evaluation can take seconds between solver events. Advance
  // the clock in this pane only. Never extrapolate a score or a decision.
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (report?.status !== 'running') return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [report?.id, report?.status]);
  const r = report?.status === 'running'
    ? {...report, elapsedMs: Math.max(report.elapsedMs, now - report.at)}
    : report;
  const [history, setHistory] = useState(false);
  const [error, setError] = useState('');
  if (!r) return <div className="optimizer-diagnostics">
    <p>{t('「最適化」で実行すると、計算時間と評価履歴がここに表示されます。',
      'Start an optimization to see timings and the score history here.')}</p>
  </div>;
  const c = r.counters, info = r.info;
  const reasons:Record<string,string> = {
    'no-feasible-step':t('制約を満たす候補なし','No feasible step'),
    'window-closed':t('ウインドウを閉じました','Window closed'),
    'user-stop':t('手動停止','Stopped by user'),
    'iterationLimit':t('反復上限','Iteration limit'),
    'iteration-limit':t('反復上限','Iteration limit'),
    'converged':t('収束','Converged'),
    'objectiveTolerance':t('評価値が許容値以下','Objective tolerance reached'),
  };
  const save = (type:'csv'|'json') => {
    setError('');
    void download(r,type).catch(e=>setError(String(e?.message??e)));
  };
  return <div className="optimizer-diagnostics" data-status={r.status}>
    <header>
      <strong>{optimizerMethodLabel(info.method)}</strong>
      {info.grid && <span>{info.grid} × {info.spokes??info.grid}</span>}
      <span>{caption(r,t)}</span>
      <time title={new Date(r.at).toLocaleString()}>{new Date(r.at).toLocaleTimeString()}</time>
      <button type="button" onClick={()=>save('csv')} title={t('反復履歴を保存','Save iteration history')}>CSV</button>
      <button type="button" onClick={()=>save('json')} title={t('計測結果を保存','Save diagnostic report')}>JSON</button>
    </header>
    <dl className="od-stats">
      <dt>{t('経過','Elapsed')}</dt><dd>{seconds(r.elapsedMs)} s</dd>
      <dt>{t('反復','Step')}</dt><dd>{r.iteration} / {info.limit}</dd>
      <dt>{t('採択 / 棄却','Accept / reject')}</dt><dd>{r.accepted} / {r.rejected}</dd>
      <dt>{t('評価回数','Evaluations')}</dt><dd>{c?.evaluations??'—'}</dd>
      <dt>{t('評価 / 秒','Calls / s')}</dt><dd>{number(c && r.elapsedMs>0 ? c.evaluations*1000/r.elapsedMs : undefined,2)}</dd>
      <dt>{t('変数 / 条件','Vars / terms')}</dt><dd>{info.variables??'—'} / {info.requirements??'—'}</dd>
      <dt>{t('開始点','Start')}</dt><dd>{number(r.initial)}</dd>
      <dt>{t('確定値','Retained')}</dt><dd data-retained="">{number(r.score)}</dd>
      <dt>{t('最良値','Best')}</dt><dd>{number(r.best)}</dd>
    </dl>
    <div className="od-tabs">
      <button type="button" aria-pressed={!history} onClick={()=>setHistory(false)}>{t('時間内訳','Timings')}</button>
      <button type="button" aria-pressed={history} onClick={()=>setHistory(true)}>{t('反復履歴','History')}</button>
      {r.omitted>0 && <span>{t('直近500件','Latest 500 rows')}</span>}
      {r.engine && <span>{r.engine}</span>}
    </div>
    <div className="od-scroll" key={history?'history':'timings'}>
      {history ? <History r={r} t={t}/> : <Timings r={r} t={t}/>}
    </div>
    {(r.reason || error) && <div className="od-summary" role="status">
      {error || (r.reason && (reasons[r.reason] ?? r.reason))}
    </div>}
  </div>;
}
