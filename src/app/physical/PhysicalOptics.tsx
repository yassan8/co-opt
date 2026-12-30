import {lazy,useEffect,useMemo,useRef,useState} from 'react';
import {useSurfaceContext,applyPhysicalSettings} from '../SurfaceSession';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {ExecutionDetails} from '../ExecutionPanel';
import {executionReport,type ExecutionReport} from '../../shared/execution';
import {surfaceKey} from '../../analysis/surface-contract.mjs';
import {primaryWavelengthNm,supportsWaveImage} from '../../analysis/surface-model.mjs';
import {physicalChoices,physicalVariables} from '../../../data/physical-fit';
import {Choice} from './Controls';
import {uiText} from '../../shared/ui-language';
import {surfaceIdentity} from '../../../data/optical-subsystems';
import {useLensTarget} from '../configuration-lens-session';
import {makeDraft,withDraft,run,finite,percent,type PanelProps,type Draft,type Run} from './model';
import {CoatingPanel,FilmResponse} from './FilmPanel';
import {SensorPanel,SourcePanel} from './SourcePanel';
import {PlatePanel,PolarizationPanel} from './PolarizationPanel';
import {DiffractionSettings,OrderPanel} from './ReliefPanel';
import {DetectorPanel,FieldPanel} from './Results';
import {SetupPicker,deviceLabel} from './SetupPicker';
import {setups,switchSetup,mergeDraft,scope,savedOptions,validSetups} from './setups';
import {physicalEditors,physicalTool,openOptics,type OpticsTarget,type PhysicalKey,type PhysicalTool} from './tools';
import './physical.css';

const LightWorkspace=lazy(()=>import('../light/Embedded'));
type Props={tool:PhysicalTool;target?:OpticsTarget};
type PanelPropsInternal=Omit<Props,'tool'>&{tool:Exclude<PhysicalTool,{key:'co-light'}>};
const panels={
  emitter:SourcePanel,sensor:SensorPanel,coating:CoatingPanel,plate:PlatePanel,relief:DiffractionSettings,
  detector:DetectorPanel,polarization:PolarizationPanel,'film-spectrum':FilmResponse,orders:OrderPanel,propagation:FieldPanel
};
const links:Record<keyof typeof panels,PhysicalKey[]>={
  emitter:['detector'],sensor:['detector'],coating:['film-spectrum'],plate:['polarization'],relief:['orders'],
  detector:['emitter','sensor'],polarization:['plate'],'film-spectrum':['coating'],orders:['relief'],propagation:['emitter','sensor']
};
export default function PhysicalOptics(props:Props){
  const {context}=useSurfaceContext();
  const t=useLabel();
  if(!context)return <p>{t('逐次光学系を開いてください。','Open a sequential optical system.')}</p>;
  const settings=context.config.physicalOptics;
  if(!props.tool.face&&(!validSetups(settings,'emitter')||!validSetups(settings,'sensor')))
    return <p role="alert">{t('保存した光源またはセンサーの一覧が不正です。設計JSONの emitterSetups と sensorSetups を確認してください。','Invalid saved sources or sensors. Check emitterSetups and sensorSetups in the design JSON.')}</p>;
  const key=JSON.stringify([props.tool.key,context.config.id,context.epoch]);
  if(props.tool.key==='co-light'){
    const {config,group,revision}=context;
    return <LightWorkspace key={key} config={config} rows={group.rows} revision={revision} title={uiText(props.tool.title)}/>;
  }
  return <WindowContents key={key} {...context} {...props} tool={props.tool}/>;
}
function WindowContents({config,group,revision,tool,target}:PanelPropsInternal&{config:Data;group:Data;revision:string}){
  const t=useLabel(),rows:Data[]=group.rows,mode=tool.key,Panel=panels[mode];
  const editor=physicalEditors.some(item=>item.key===mode);
  const lens=useLensTarget();
  const faces=rows.flatMap((r,i)=>i>0&&i<rows.length-1&&!/coord/i.test(String(r.surfType))?[i]:[]);
  const active=faces.find(i=>lens?.groupId===group.id&&lens?.surfaceId===surfaceIdentity(rows[i]));
  const [selection,select]=useState(target?.index??active??faces[0]);
  const index=faces.includes(selection)?selection:faces[0]??1;
  const original=useMemo(()=>makeDraft(config,rows),[revision]);
  const signature=useMemo(()=>JSON.stringify([tool.face?[index,rows.map(surfaceKey)]:null,scope(mode,original,index)]),[mode,original,index]);
  const [editing,setEditing]=useState<{signature:string;draft:Draft}>();
  const [review,setReview]=useState<{base:Draft;emitter?:number;sensor?:number}>();
  const draft=useMemo(()=>{
    const merged=editing?mergeDraft(mode,original,editing.draft,index):original;
    if(review?.base!==original)return merged;
    // Inspect a different pair in an analysis without switching the design,
    // invalidating other windows or rewriting saved optimization conditions.
    const settings={...merged.settings};
    for(const side of ['emitter','sensor'] as const){
      const entry=review[side];
      if(entry!=null)switchSetup(settings,side,entry);
    }
    return {...merged,settings};
  },[mode,original,editing,index,review]);
  const stale=editor&&!!editing&&editing.signature!==signature;
  const [error,fail]=useState(''),[message,say]=useState('');
  const [busy,running]=useState('');
  const [receipt,setReceipt]=useState<ExecutionReport>();
  const [result,display]=useState<{request:Draft;data:Data;elapsed:number}>();
  const job=useRef<AbortController>();
  const source=useMemo(()=>withDraft(config,rows,draft),[revision,draft]);
  const request=draft;
  const current=result?.request===request?result:undefined;
  const trace=current?.data;
  const a=draft.settings,emitter=a.emitter;
  useEffect(()=>{
    if(!target?.index||target.index===index)return;
    if(editing&&editor){
      fail(t('現在の面の変更を適用するか、読込値に戻してから面を選択してください。','Apply or revert this surface before selecting another.'));
      return;
    }
    select(target.index);
  },[target]);
  useEffect(()=>{
    setReceipt(undefined);fail('');running('');
    return ()=>{job.current?.abort();};
  },[revision,index]);
  const change=(fn:(d:Draft)=>void)=>{
    const next=structuredClone(draft);
    fn(next);
    setEditing({signature:editing?.signature??signature,draft:next});
    display(undefined);setReceipt(undefined);say('');fail('');
  };
  const changeFace=(patch:Data)=>change(d=>{
    const next={...d.effects[index],...patch};
    for(const k of Object.keys(next))if(next[k]==null)delete next[k];
    if(next.fit){
      const allowed=physicalChoices(next).map(([id])=>id);
      next.fit=next.fit.filter((k:string)=>allowed.includes(k));
      if(!next.fit.length)delete next.fit;
    }
    d.effects[index]=Object.keys(next).length?next:null;
  });
  const wavelength=Number(a.spectralMode==='single'?a.wavelengthNm:primaryWavelengthNm(config))||550;
  async function launch(label:string,compute:(signal:AbortSignal)=>Promise<Run|Run[]>){
    job.current?.abort();
    const cnt=new AbortController();
    job.current=cnt;
    running(label);fail('');say('');setReceipt(executionReport('physicalTrace','running',[]));
    try{
      finite(draft);
      const reply=await compute(cnt.signal);
      if(!cnt.signal.aborted)setReceipt(executionReport('physicalTrace','completed',[reply].flat().map(r=>r.step)));
    }catch(e){
      if(!cnt.signal.aborted){
        fail((e as Error).message);setReceipt(executionReport('physicalTrace','failed',[]));
      }
    }finally{
      if(job.current===cnt){job.current=undefined;running('');}
    }
  }
  const traceNow=()=>launch(t('追跡中','Tracing'),async signal=>{
    const conditions:Data={op:'physicalTrace',waveMap:null};
    if(mode==='propagation'){
      if(!supportsWaveImage(emitter))throw Error(t('光源の配光を確認してください。','Check the source distribution.'));
      const {offsetMm=0,...options}=a.waveMap;
      conditions.waveMap=options;
      conditions.sensor={defocusMm:a.sensor.defocusMm+offsetMm};
    }
    const r=await run(source,conditions,signal);
    signal.throwIfAborted();
    display({request,data:r.result,elapsed:r.ms});
    return r;
  });
  const apply=()=>launch(t('設定を確認中','Checking settings'),async signal=>{
    if(!editor||stale||config.metadata?.locked)throw Error(t('編集できません。','Cannot edit this design.'));
    for(const face of draft.effects)if(face?.fit?.length){
      if(face.fit.includes('coating')&&!face.film?.layers?.some((l:Data)=>l.variable))
        throw Error(t('同時最適化する膜の層に V を指定してください。','Mark one or more film layers V for the simultaneous fit.'));
      Array.from(physicalVariables(face)); // check active variable domains before committing
    }
    // Check the source / receiver on the real prescription. Never run the
    // wave calculation during validation, even on legacy includeWave files.
    async function validate(sample:Draft){
      const r=await run(withDraft(config,rows,sample),{op:'physicalTrace',waveMap:null,summaryOnly:true,validateOnly:true},signal);
      if(!r.result.validated)throw Error(t('古い計算モジュールです。再読み込みしてください。','Reload the current calculation module.'));
      return r;
    }
    const r=await validate(draft);
    if(mode==='emitter'||mode==='sensor'){
      const {entries,active}=setups(draft.settings,mode);
      for(const [i,item] of entries.entries()){
        if(i===active)continue;
        const settings=structuredClone(draft.settings);
        switchSetup(settings,mode,i);
        try{await validate({...draft,settings});}
        catch(e){throw Error((item.name||'#'+(i+1))+' · '+(e as Error).message);}
      }
    }
    signal.throwIfAborted();
    applyPhysicalSettings(config.id,revision,savedOptions(mode,config,draft),draft.effects,uiText(tool.title)+(tool.face?' · S'+index:''));
    setEditing(undefined);say(t('設計に反映しました。','Applied to design.'));
    return r;
  });
  const abort=()=>{
    job.current?.abort();job.current=undefined;running('');setReceipt(executionReport('physicalTrace','cancelled',[]));
  };
  const reset=()=>{abort();setEditing(undefined);say('');fail('');setReceipt(undefined);};
  const props:PanelProps={source,index,change,changeFace,wavelength,trace,launch,busy:!!busy,alert:fail,traceNow};
  const layers=faces.map(i=>{
    const r=rows[i],f=draft.effects[i],title=[f?.film?.name||r.comment||r.material,f?.plate?'P':'',f?.diffraction?'m='+f.diffraction.order:''].filter(Boolean).join(' · ');
    return [String(i),'S'+i+(title?' · '+title:'')];
  });
  const locked=editor&&!!config.metadata?.locked;
  if(tool.face&&!faces.length)return <p>{t('物体面と像面の間に光学面がありません。','No optical surface between object and image.')}</p>;
  const side=mode==='sensor'||mode==='emitter'?mode:undefined;
  return <section className="po-workspace" data-optics={mode} aria-label={uiText(tool.title)}>
    <div className="po-head">
      {tool.face?<Choice disabled={!!busy||(editor&&!!editing)} label={t('面','Face')} items={layers} value={index}
        set={s=>{select(+s);say('');}}/>:
        editor?<span>{config.name}</span>:
          (['emitter','sensor'] as const).map(side=>{
            const fallback=side==='emitter'?t('光源','Source'):t('センサー','Sensor');
            const {entries,active}=setups(original.settings,side);
            return entries.length===1?<span key={side}>{deviceLabel(a,side,fallback)}</span>:
              <Choice key={side} label={fallback} items={entries.map((item,i)=>[String(i),(item.name||fallback+' '+(i+1))+(active===i?' *':'')])}
                disabled={!!busy} value={setups(a,side).active} set={s=>{
                  setReview(old=>({...old?.base===original?old:{base:original},[side]:+s}));
                  fail('');setReceipt(undefined);
                }}/>;
          })}
      <div className="po-tools po-link">
        {links[mode].map(key=><button key={key} disabled={!!busy||editor&&!!editing} onClick={()=>openOptics(key,tool.face?index:undefined)}>{uiText(physicalTool(key)!.title)}</button>)}
        {mode==='relief'&&<button disabled={!!editing} onClick={()=>openOptics('sag',index)}>{uiText('Surface sag')}</button>}
      </div>
      {editor&&editing&&<span className="po-modified">{t('未適用','Draft')}</span>}
      {busy?<button onClick={abort}>{t('停止','Stop')}</button>:editor?<>
        {editing&&<button onClick={reset}>{t('読込値に戻す','Revert')}</button>}
        <button className="po-primary" onClick={apply} disabled={!editing||stale||locked}>{t('設計に適用','Apply to design')}</button>
      </>:mode==='detector'&&!!trace?<button className="po-primary" onClick={traceNow}>{t('再計算','Recalculate')}</button>:null}
    </div>
    {stale&&<p role="alert">{t('編集中の項目が変更されました。読込値に戻して内容を確認してください。','This setting changed. Revert to review the latest value.')}</p>}
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {receipt&&!editor&&<ExecutionDetails report={receipt}/>}
    <div className="po-body">
      <fieldset disabled={!!busy||stale||locked} className={editor||tool.face?'po-single':''}>
        {side&&<SetupPicker side={side} {...props}/>}
        {!stale&&<Panel key={tool.face?surfaceKey(rows[index],index):mode} {...props}/>}
      </fieldset>
    </div>
    <footer>{busy||<><span>{config.name}{tool.face?' · S'+index:''} · {a.spectralMode==='source'?t('全波長','Full spectrum'):Number(wavelength.toFixed(4))+' nm'}</span>
      {trace&&<><span>{t('受光効率','Collection')} {percent(trace.efficiency)}</span><span>{t('光線数','Rays')} {trace.detected} / {trace.launched}</span>
        <span>{current!.elapsed.toFixed(0)} ms</span></>}
      {review?.base===original&&<span>{t('この解析のみ（* 設計の選択）','This analysis only (* design selection)')}</span>}
      {config.metadata?.locked&&<span>{t('読取専用','Read only')}</span>}</>}</footer>
  </section>;
}
