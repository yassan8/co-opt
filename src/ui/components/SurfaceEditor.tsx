import {useEffect,useRef,useState} from 'react';
import {canControl,cellControl,setCellControl} from '../../../data/lens-cell-controls';
import {applySurfaceDraft,type SurfaceView} from '../../app/SurfaceSession';
import {SurfaceEquation} from './SurfaceEquation';
import {SurfaceShape} from './SurfaceShape';
import {PupilPanel} from './SurfacePupil';
import {centerEntrance} from '../../analysis/surface-entrance.mjs';
import {AnalysisGradient,CoefficientTargets,SurveyPanel,currentCheck} from './SurfaceChecks';
import {SurfaceResults} from './SurfaceResults';
import {useLabel,type Controls,type SurfaceDraft,type Data} from './SurfaceControls';
import {defaultEditorState,localGradient,previewDocument,rowShape,setShape} from '../../analysis/surface-edit.mjs';
import {surfaceKey,newShape} from '../../analysis/surface-contract.mjs';
import {serialize} from '../../analysis/surface-kernel.mjs';
import {runSavedSurface} from '../../analysis/surface-v1.mjs';
import {runSurfaceWorker} from '../../analysis/surface-worker-client.mjs';
import {zoneSources} from '../../analysis/zone-sources';
import './SurfaceEditor.css';

type Props={config:Data;group:Data;start:number;view:SurfaceView};

export default function SurfaceEditor({config,group,start:index,view}:Props) {
  const t=useLabel();
  const shapeView=view==='shape', pupil=view==='pupil', targets=view==='targets';
  const trace=view==='spot'||view==='opd';
  const title=shapeView?t('面形状','Surface shape'):pupil?t('瞳のガウス求積','Pupil quadrature'):
    targets?t('面係数の評価条件','Surface coefficient targets'):view==='opd'?t('波面 RMS','Wavefront RMS'):t('スポットダイアグラム','Spot diagram');
  const [initial]=useState(()=>structuredClone(group));
  const [draft,setDraft]=useState(()=>defaultEditorState(config,initial));
  const [dirty,mark]=useState(false);
  const [power,previewPower]=useState<Data>();
  const results=useRef<HTMLDivElement>(null);
  const [busy,working]=useState(false),[error,fail]=useState('');
  const [data,show]=useState<Data>(null);
  const job=useRef<AbortController>(null);
  useEffect(()=>()=>{job.current?.abort();},[]);
  const rows=draft.group.rows,row=rows[index],id=surfaceKey(row,index);
  const settings=draft.settings;
  const radius=Number(row.semidia)>0&&Number.isFinite(Number(row.semidia))?Number(row.semidia):10;
  let shape:Data,shapeError='';
  try {if(shapeView)shape=rowShape(row,index);}
  catch(e){shapeError=String(e.message??e);}
  const invalidScale=shapeView && shape?.deformations?.some(d=>d.kind==='xy' &&
    !(Number.isFinite(d.Lx)&&d.Lx>0&&Number.isFinite(d.Ly)&&d.Ly>0));
  const invalidZones=shapeView && shape?.base?.kind==='multiZone' &&
    !shape.base.zones.every((z:Data,j:number,all:Data[])=>Number.isFinite(z.innerMm)&&
      (j?z.innerMm>all[j-1].innerMm:z.innerMm===0)&&z.innerMm<radius);
  const update=(fn:(d:SurfaceDraft)=>void)=>{
    if (job.current) return;
    try {
      const d=structuredClone(draft);
      fn(d);
      show(null);
      fail('');
      previewPower(undefined);
      setDraft(d);
      mark(true);
    } catch(e) {fail(String(e.message??e));}
  };
  const aperture=shape?.base?.kind==='multiZone'?cellControl(row,'semidia'):undefined;
  const ctx:Controls={id,index,shape,radius,settings,update,
    apertureV:shape?.base?.kind==='multiZone'?{
      active:aperture?.mode==='V',locked:aperture?.mode==='S'||!canControl(row,'semidia'),
      toggle:on=>update(d=>{
        const original=initial.rows[index]?.lensCellControls?.semidia;
        setCellControl(d.group,d.group.rows[index],'semidia',on?(original?.mode==='V'?original:{mode:'V'}):undefined);
      }),
    }:undefined,
    sources:zoneSources(config),previewPower:power,
    setPower:conditions=>void run('zonePower',conditions),edit:fn=>update(d=>{
    const r=d.group.rows[index];
    const s=rowShape(r,index);
    fn(s);
    setShape(r,s);
  })};
  const revert=()=>{
    job.current?.abort();
    previewPower(undefined);setDraft(defaultEditorState(config,initial));mark(false);show(null);fail('');
  };
  const apply=(legacy=false)=>{
    applySurfaceDraft(config,initial,draft,legacy,title);
    mark(false);
  };
  const reset=()=>{
    if (job.current || !window.confirm(t('この構成の瞳・評価・最適化の専用設定を解除しますか？',
      'Clear quadrature, evaluation and shape optimization settings for this configuration?')))return;
    try{apply(true);}catch(e){fail(String(e.message??e));}
  };
  const run=async(op:string,options?:Data)=>{
    if (job.current) return;
    const ctrl=job.current=new AbortController();
    try {
      working(true);fail('');
      if(op==='centerEntrance'){
        const next=await centerEntrance(config,rows,settings,runSurfaceWorker,ctrl.signal);
        ctrl.signal.throwIfAborted();
        setDraft({...draft,settings:next});
        show(null);mark(true);
        return;
      }
      const model=previewDocument(config,trace?undefined:draft);
      const exec=(conditions:Data)=>runSavedSurface(model,conditions,{},ctrl.signal,runSurfaceWorker);
      if(op==='zonePower' && options){
        previewPower(undefined);
        const {result,conditions}=await exec({op,surfaceId:id,...options});
        ctrl.signal.throwIfAborted();
        const d=structuredClone(draft);
        const r=d.group.rows[index];
        const next=rowShape(r,index);
        const z=next.base.zones.find((item:Data)=>result.variableId===id+'.base.zone.'+item.id+'.c');
        if(!z||!Number.isFinite(result.curvature))throw Error('Invalid zone adjustment');
        const variable=settings.optimization.variables.find((k:Data)=>k.id===result.variableId);
        if((variable?.lower!=null&&result.curvature<variable.lower)||(variable?.upper!=null&&result.curvature>variable.upper))
          throw Error(t('目標値に必要な曲率がVの範囲外です。','The requested curvature exceeds the variable bounds.'));
        z.c=result.curvature;
        setShape(r,next);
        setDraft(d);show(null);mark(true);
        previewPower({...result,wavelengthNm:options.wavelengthNm,backend:conditions.backend});
        return;
      }
      if (op==='apply') {
        // Validate without modifying the current prescription or active scenario.
        const minimum=settings.optimization.minimumThroughput;
        if(!(minimum>=0&&minimum<=1))throw new Error(t('瞳の通過率は 0〜100% で指定してください。','Enter pupil throughput between 0 and 100%.'));
        serialize(settings);
        const result=await exec({op:'inspectSystem'});
        const ids=new Set(result.result.parameters.filter(v=>!v.fixed).map(v=>v.id));
        for(const v of settings.optimization.variables) {
          if(!ids.has(v.id))throw new Error(t('未定義または固定の変数 ','Unknown or fixed variable ')+v.id);
          if((v.lower!=null&&v.upper!=null&&v.lower>=v.upper)||v.scale<=0)throw new Error(t('範囲または尺度が不正です ','Invalid bounds or scale ')+v.id);
        }
        ctrl.signal.throwIfAborted();
        apply();
        return;
      }
      let q:Data={op};
      if (op==='survey') {
        const {kind,...options}=currentCheck(ctx,rows) as Data;
        const ids=kind==='thickness'?[options.frontId,options.backId]:[id];
        q={op:kind,...options,gradient:localGradient(settings,ids)};
      } else if(op==='compileShape') q.surfaceId=id;
      else if(op==='traceWithJacobian'||op==='checkConvergence') {
        q.returnRays=true;
        if(view==='opd')q.samplingTarget='opd-rms';
        // The spot and pupil plots need every intercept, not a JSON copy
        // of every surface crossing in a dense prescription.
        const r=settings.pupilRule;
        const samples=r.rings*(r.spokes??4*(r.rings+1));
        if (!settings.rayDetail && (r.boundary==='transmitted'||samples*rows.length>16384))q.rayDetail='intercepts';
      }
      const output=await exec(q);
      ctrl.signal.throwIfAborted();
      show(output);
      requestAnimationFrame(()=>results.current?.scrollIntoView({block:'nearest'}));
    } catch(e) {
      if (!ctrl.signal.aborted)fail(String(e.message??e));
    } finally {
      job.current=null;
      working(false);
    }
  };
  const locked=!!config.metadata?.locked;
  const rule=settings.pupilRule;
  const canRestore=pupil && initial.surfaceV1 && !config.surfaceV1 && !locked && !rows.some(newShape);
  return <section className="sv-editor" data-surface-view={view} aria-label={title}>
    <div className="sv-line sv-context">
      <strong>{shapeView?'S'+index:pupil||targets?t('構成','Configuration'):title}</strong>
      {shapeView?<span>{row.comment}</span>:<span>{config.name}</span>}
      {!pupil&&!shapeView&&<span>{rule.rings} × {rule.spokes??4*(rule.rings+1)} · {rule.domain==='stop'?t('絞り','Stop'):t('入射瞳','Entrance')}
        {rule.boundary==='transmitted'&&' · '+t('通過瞳','Transmitted pupil')}
        {' · '}{t('視野','Field')} {settings.fieldNumber} · {settings.wavelengthNm!=null?Number(settings.wavelengthNm.toPrecision(9))+' nm':t('保存波長','Saved wavelengths')}</span>}
      {locked&&<strong>{t('読取専用','Read only')}</strong>}
      {dirty&&<span role="status">{t('未適用','Not applied')}</span>}
    </div>
    <div className="sv-main">
      {shapeError?<p role="alert">{shapeError}</p>:<>
        {shapeView&&<SurfaceEquation shape={shape}/>}
        <fieldset disabled={busy||locked}>
          {pupil&&<>
            <p>{t('この構成のスポット、波面RMS、面形状の最適化に使用します。FFTの格子は変更しません。',
              'Sets spot, wavefront RMS and shape optimization for this configuration. FFT grids are unchanged.')}</p>
            <PupilPanel ctx={ctx} config={config} rows={rows} center={()=>run('centerEntrance')}/>
            <AnalysisGradient ctx={ctx}/>
          </>}
          {shapeView&&<>
            <SurfaceShape ctx={ctx} row={row}/>
            <details className="sv-section"><summary>{t('形状評価（設計値）','Geometry (nominal)')}</summary>
              <SurveyPanel ctx={ctx} rows={rows}/>
              <button type="button" onClick={()=>run('survey')}>{t('形状を評価','Evaluate geometry')}</button>
            </details>
          </>}
          {targets&&<CoefficientTargets ctx={ctx}/>}
        </fieldset>
        {canRestore&&<button type="button" disabled={busy} onClick={reset}>{t('従来の瞳設定に戻す','Restore legacy sampling')}</button>}
        {trace&&<div className="sv-line">
          <span>{t('設定 → 瞳のガウス求積で計算条件を変更できます。','Change conditions in Settings → Pupil quadrature.')}</span>
          {view==='opd'&&!settings.wavefront&&!settings.spectrum&&<strong>{t('波面基準を指定してください。','Choose a wavefront reference.')}</strong>}
        </div>}
        {data&&<div ref={results} className="sv-output"><SurfaceResults data={data} opd={view==='opd'} fail={fail}/></div>}
      </>}
    </div>
    {invalidScale?<div role="alert" className="sv-error">
      {t('Lx と Ly は正の正規化長です。変形をゼロにするには係数 A を 0 にします。',
        'Lx and Ly must be positive. Set A to zero to remove the XY departure.')}</div>:
      error&&<div className="sv-error" role="alert">{error}</div>}
    <footer className="sv-line">
      {busy?<><span role="status">{t('計算中…','Running…')}</span><button type="button" onClick={()=>job.current?.abort()}>{t('停止','Stop')}</button></>:<>
        {shapeView&&<button type="button" disabled={!!invalidScale||!!invalidZones} onClick={()=>run('compileShape')}>{t('面を確認','Inspect shape')}</button>}
        {trace&&<button type="button" className="sv-primary" onClick={()=>run('traceWithJacobian')}>{t('表示','Display')}</button>}
        {trace&&<button type="button" onClick={()=>run('checkConvergence')}>{t('収束確認','Convergence')}</button>}
      </>}
      {!trace&&<>
        <div className="sv-space"/>
        <button type="button" disabled={!dirty||busy} onClick={revert}>{t('変更を破棄','Discard changes')}</button>
        <button type="button" className="sv-primary" disabled={busy||locked||!!shapeError||!!invalidScale||!!invalidZones||(!dirty&&!pupil)} onClick={()=>run('apply')}>{t('適用','Apply')}</button>
      </>}
    </footer>
  </section>;
}
