import {useEffect, useRef, useState, type ReactNode} from 'react';
import {OptimizerPanel} from '../../app/OptimizerPanel';
import {beginDiagnostics} from '../../app/optimization-debug';
import {OptimizerCommandEndpoint} from '../../app/optimizer-command-endpoint';
import {applySurfaceDraft} from '../../app/SurfaceSession';
import {uiText} from '../../shared/ui-language';
import {beginExecution, computationFailed} from '../../shared/execution';
import {defaultEditorState, previewDocument, takeCandidate} from '../../analysis/surface-edit.mjs';
import {runSavedSurface} from '../../analysis/surface-v1.mjs';
import {runSurfaceWorker} from '../../analysis/surface-worker-client.mjs';
import {display, useLabel, type Data} from './SurfaceControls';
import {saveOutput} from './SurfaceResults';
import './SurfaceEditor.css';

type Props={config:Data;group:Data;methodField:(disabled:boolean)=>ReactNode};
type Step={iterations:number;accepted:number;cost:number;best:number};
const empty:Step={iterations:0,accepted:0,cost:NaN,best:NaN};

// Keep the saved SQP trial separate. Only an explicitly applied, verified
// result is allowed to change the workspace and create an undo entry.
export default function ShapeOptimizer({config,group,methodField}:Props) {
  const t=useLabel();
  const [initial]=useState(()=>structuredClone(group));
  const [draft]=useState(()=>defaultEditorState(config,initial));
  const settings=draft.settings, rule=settings.pupilRule;
  const job=useRef<AbortController|null>(null);
  const [limit,setLimit]=useState<number>(settings.optimization.iterations);
  const [step,progress]=useState<Step>(empty);
  const [elapsed,time]=useState(0),[status,setStatus]=useState('idle');
  const [issue,fail]=useState(''),[data,show]=useState<Data|null>(null);
  const busy=status==='running',locked=!!config.metadata?.locked;
  const stateLabel=status==='running'?t('実行中','Running'):status==='done'?t('完了','Done'):
    status==='stopped'?t('停止しました','Stopped'):status==='error'?t('エラー','Error'):t('準備完了','Ready');
  const label=uiText('KKT-SQP (coefficient trial)');
  useEffect(()=>()=>{job.current?.abort();job.current=null;},[]);
  const clear=()=>{progress(empty);time(0);show(null);fail('');setStatus('idle');};
  const run=async()=>{
    if(job.current||locked)return;
    const started=performance.now();
    const ctrl=job.current=new AbortController();
    clear();
    setStatus('running');
    const owner=beginExecution('optimize');
    const diagnostics=beginDiagnostics(window.parent!==window?window.parent:window.opener||window,
      crypto.randomUUID(), {method:'shape-sqp',limit,grid:rule.rings,spokes,autoDiff:true});
    try{
      const model=previewDocument(config,draft);
      const answer=await runSavedSurface(model,{op:'optimize',optimization:{...settings.optimization,iterations:limit}},
        {},ctrl.signal,(input:Data,signal:AbortSignal)=>runSurfaceWorker(input,signal,(s:Step)=>{
          if(!signal.aborted&&job.current===ctrl){
            progress(s);
            diagnostics?.shapeStep(s);
          }
        }));
      ctrl.signal.throwIfAborted();
      const r=answer.result;
      owner.response('KKT-SQP',{...answer.conditions,webWorkersObserved:answer.conditions.backend==='rust-wasm'?1:0});
      progress({iterations:r.iterations,accepted:r.accepted,cost:r.cost,
        best:Math.min(r.initialCost,...r.history.map(h=>h.cost))});
      show(answer);
      diagnostics?.completeShape(r,answer.conditions.backend);
      setStatus('done');
    }catch(e){
      computationFailed(e,owner);
      diagnostics?.finish(ctrl.signal.aborted?'stopped':'error',undefined,
        {reason:ctrl.signal.aborted?'user-stop':String(e.message??e)});
      if(job.current!==ctrl)return;
      setStatus(ctrl.signal.aborted?'stopped':'error');
      if(!ctrl.signal.aborted)fail(String(e.message??e));
    }finally{
      owner.finish();
      if(job.current===ctrl){time(performance.now()-started);job.current=null;}
    }
  };
  const apply=()=>{
    try{
      const change=structuredClone(draft);
      change.settings.optimization.iterations=limit;
      takeCandidate(change,data);
      applySurfaceDraft(config,initial,change,false,label);
    }catch(e){fail(String(e.message??e));}
  };
  const stop=()=>job.current?.abort();
  const out=data?.result;
  const checked=out?.decision==='verifiedCandidate'&&out.accepted>0&&out.feasible;
  const stopLabel=out?.stopReason==='stepTolerance'?t('更新幅が許容値以下','Step tolerance reached'):
    out?.stopReason==='objectiveTolerance'?t('評価値が許容値以下','Objective tolerance reached'):
    out?.stopReason==='iterationLimit'?t('反復上限に到達','Iteration limit reached'):
    out?.stopReason==='noImprovement'?t('改善が停止','No further improvement'):'';
  const throughputChanged=out?.convergence?.tests?.some((test:Data)=>
    test.metrics?.some((m:Data)=>m.id==='throughput'&&m.within===false));
  const hint=throughputChanged&&rule.boundary!=='transmitted'
    ? t('瞳の分割で通過率が変わります。設定 → 瞳のガウス求積で「通過瞳の境界を考慮」を選んで再試算してください。',
      'Throughput varies with sampling. Select Integrate transmitted pupil in Settings → Pupil quadrature and run again.')
    : t('瞳積分の収束を確認できません。設定 → 瞳のガウス求積で分割数を増やして再試算してください。',
      'Pupil integration has not converged. Increase the sampling in Settings → Pupil quadrature and run again.');
  const spokes=rule.spokes??4*(rule.rings+1);
  // Use the actual saved sampling settings. A custom incident bundle can
  // override fieldNumber and a spectrum can override the primary wavelength.
  const field=settings.fields
    ? t(`${settings.fields.length} 視野`,`${settings.fields.length} fields`)
    : settings.field&&!settings.editor?.centerFromStop
      ? t('指定光束','Custom field') : t('視野 ','Field ')+settings.fieldNumber;
  const lines=settings.spectrum;
  const wavelength=lines?.length>1
    ? t(`${lines.length} 波長`,`${lines.length} wavelengths`)
    : display(lines?.[0]?.wavelengthNm??settings.wavelengthNm)+' nm';
  return <>
    <OptimizerCommandEndpoint handle={request=>{
      if(request.action==='stop')stop();
      if(request.action==='run')throw Error(t('面係数のみの試行は「実行」を押してください。OPT は標準の計算法で使えます。',
        'Use Run for a coefficient-only trial. Choose a standard method for OPT.'));
      return label+' · '+stateLabel+' · '+step.iterations+'/'+limit;
    }}/>
    <OptimizerPanel method="shape-sqp" grid={rule.rings} spokes={spokes} running={busy} stopping={false}
      state={status} status={stateLabel} elapsed={elapsed} score={step.cost} best={step.best} issue={issue}
      percent={status==='done'?100:Math.min(99,100*step.iterations/limit)}
      completed={step.iterations} limit={limit} accepted={step.accepted} rejected={step.iterations-step.accepted}
      onRun={()=>void run()} onStop={stop} readOnly={locked}
      settings={<section className="analysis-window-commandbar optimize-progress-settings-grid" aria-label={label}>
        {methodField(busy)}
        <label className="analysis-window-field optimize-progress-field">
          <span>{t('最大反復回数','Max iterations')}</span>
          <input type="number" min={1} max={100} data-coopt-optimize-iterations="" value={limit} disabled={busy||locked}
            onChange={e=>{setLimit(Math.min(100,Math.max(1,Math.floor(Number(e.target.value))||1)));clear();}}/>
        </label>
        <div className="analysis-window-field optimize-progress-field">
          <span>{t('ガウス求積','Quadrature')}</span><b>{rule.rings} × {spokes}</b>
        </div>
      </section>}>
      <section className="sv-study" data-surface-view="optimization">
        <p id="coefficient-trial-note">{uiText('Test only V coefficients from the extended editor. The design changes when you select Apply candidate.')}</p>
        <p>{t('評価には［評価・制約］→［面係数の試算条件］だけを使います。',
          'Only targets in Requirements → Coefficient trial settings are used.')}</p>
        <p data-trial-sampling="">{config.name} · {field} · {wavelength} · {t('変数','Variables')} {settings.optimization.variables.length} · {t('前進モードAD','Forward AD')}</p>
        {locked&&<p>{t('読取専用','Read only')}</p>}
        {data&&<>
          {data.result.initialProjection?.map((p:Data)=><p key={p.id}>{p.id} · {t('試算開始時に範囲内へ補正','Adjusted to bounds for this trial')} {p.from} → {p.to}</p>)}
          <p>{t('評価値','Score')}　{display(out.initialCost)} → {display(out.cost)}
            {out.result?.spotRmsUm!=null&&<>　{t('スポット RMS','Spot RMS')} {display(out.result.spotRmsUm)} µm</>}</p>
          <p role="status">{stopLabel&&<>{stopLabel}　</>}
            {checked?t('瞳積分の安定性と試算の制約を確認済み','Pupil stability and trial constraints checked'):out.accepted===0?t('改善する候補がありません。','No improving candidate.'):
              !out.feasible?t('制約を満たしていないため適用を保留します。','Application held because constraints are unmet.'):
                t('瞳積分の確認待ち','Pupil integration not yet verified')}</p>
          {out.feasible&&out.convergence?.status==='hold'&&<p>{hint}</p>}
          <div className="window-commandbar">
            <button type="button" onClick={()=>saveOutput(data,'json').catch(e=>fail(String(e)))}>JSON</button>
            <button type="button" onClick={()=>saveOutput(data,'csv').catch(e=>fail(String(e)))}>CSV</button>
            <button type="button" onClick={clear}>{t('破棄','Discard')}</button>
            {checked&&<button type="button" className="window-primary-action" disabled={locked} onClick={apply}>{t('候補を適用','Apply candidate')}</button>}
          </div>
        </>}
      </section>
    </OptimizerPanel>
  </>;
}
