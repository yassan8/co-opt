import {useState,useRef,useEffect,useMemo,type ReactNode} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {run,finite,fmt,saveCsv,type Run,type SurfaceData} from '../physical/model';
import {initial,complete,summaryRows,example,type Housing} from './model';
import {physicalSpectrum} from '../../analysis/surface-model.mjs';
import Editor from './Editor';
import Results from './Results';
import '../physical/physical.css';
import './light.css';

type Props={
  source:SurfaceData;revision:string;led?:boolean;auto?:boolean;actions?:ReactNode|((study:LightStudy)=>ReactNode);
  solve?:typeof run;
  save:(h:Housing)=>void;embedded?:boolean;
};
const eq=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export default function Workspace(props:Props){
  const status=useMemo(()=>{
    try{initial(props.source,props.led);return '';}catch(e){return (e as Error).message;}
  },[props.revision]);
  return status?<p role="alert">{status}</p>:<Study {...props}/>;
}
export function useLightStudy({source,revision,auto=false,led=false,save,embedded=false,solve=run}:Omit<Props,'actions'>){
  const t=useLabel(),{config}=source,a=config.physicalOptics??{};
  const loaded=useMemo(()=>initial(source,led),[revision]);
  // Exporting confirms this geometry without reloading the model, resetting
  // undo history or discarding a higher-density verification result.
  const [exported,markExported]=useState<Housing>();
  const start=exported??loaded;
  const [edit,change]=useState<{base:Housing;value:Housing}>();
  const h=edit?.value??start;
  const hasSaved=!!a.coLight||!!exported;
  const dirty=!hasSaved||!eq(start,h),conflict=edit&&!eq(edit.base,start)&&dirty;
  const [last,show]=useState<{reply:Run;revision:string;geometry:Housing}>();
  const result=last&&last.revision===revision&&eq(last.geometry,h)?last.reply:undefined;
  const job=useRef<AbortController>();
  const [busy,wait]=useState(false);
  const [density,setDensity]=useState(0);
  const maxSamples=useMemo(()=>{
    try{return Math.floor(4194304/physicalSpectrum(config,a).length);}
    catch{return 0;}
  },[revision]);
  const [error,fail]=useState('');
  const [note,say]=useState('');
  const stop=()=>{job.current?.abort();wait(false);};
  const [undoStack,setUndo]=useState<Housing[]>([]);
  const [redoStack,setRedo]=useState<Housing[]>([]);
  const buffer=useRef<Element>();
  const changeDraft=(next:Housing)=>{
    stop();change({base:edit?.base??start,value:next});fail('');say('');
  };
  const update=(next:Housing)=>{
    if(!embedded&&!eq(h,next)){
      // A number in a focused cell may temporarily be blank or just a sign.
      // Keep one undo item for the whole field edit.
      const active=document.activeElement;
      const cell=active instanceof HTMLInputElement&&active.inputMode==='decimal'?active:null;
      if(!cell||buffer.current!==cell){
        setUndo(v=>[...v.slice(-79),h]);
        buffer.current=cell;
        cell?.addEventListener('blur',()=>{if(buffer.current===cell)buffer.current=null;},{once:true});
      }
      setRedo([]);
    }
    changeDraft(next);
  };
  const undo=(reverse=false)=>{
    const items=reverse?redoStack:undoStack;
    if(!items.length||busy)return;
    const next=items[items.length-1];
    (reverse?setRedo:setUndo)(items.slice(0,-1));
    (reverse?setUndo:setRedo)(v=>[...v,h]);
    buffer.current=null;
    changeDraft(next);
    void trace(next);
  };
  async function trace(geometry:Housing,scan?:Data,samples=density){
    job.current?.abort();
    const token=new AbortController();
    job.current=token;
    wait(true);fail('');say('');show(undefined);
    try{
      finite([geometry,scan]);
      const reply=await solve(source,{op:'lightTrace',coLight:geometry,...(scan?{baffleScan:scan}:{}),
        ...(samples&&a.emitter?.mode==='illumination'?{emitter:{samples}}:{})},token.signal);
      token.signal.throwIfAborted();
      if(!reply.result.cases?.length)throw Error(t('計算エンジンを更新してください。','Update the calculation engine.'));
      show({reply,revision,geometry});
    }catch(e){if(!token.signal.aborted)fail((e as Error).message);}
    finally{if(job.current===token)wait(false);}
  }
  useEffect(()=>{
    wait(false);fail('');say('');
    if(auto)void trace(h);
    return ()=>job.current?.abort();
  },[revision]);
  const saveNow=()=>{
    try {
      if(!result||conflict)return;
      save(complete(result.result.coLight));
      if(!embedded)markExported(h);
      change(undefined);
      say(t(embedded?'設計へ適用しました。':'JSONを書き出しました。',embedded?'Applied to design.':'Exported JSON.'));
    }catch(e){fail((e as Error).message);}
  };
  const replace=(zMm:number,radiusMm:number)=>{
    const value={...h,baffles:[{zMm,radiusMm,reflectance:0,diffuseFraction:0}]};
    update(value);void trace(value);
  };
  const s=a.sensor??{},e=a.emitter??{};
  const data=result?.result;
  const densityControl=e.mode==='illumination'&&<label className="cl-density">{t('光線数 / 波長','Rays / λ')}
        <select aria-label={t('検証時の光線数','Verification rays')} value={density} disabled={busy}
          title={t('検証時のみ変更します。光源の保存値は維持します。','Override for verification only. Keeps saved emitter samples.')}
          onChange={ev=>{const n=Number(ev.target.value);setDensity(n);void trace(h,undefined,n);}}>
          <option value={0}>{t('設計値','Design')} ({(e.samples??4096).toLocaleString('en-US')})</option>
          {[32768,131072,524288,1048576].filter(n=>n!==e.samples&&n<=maxSamples).map(n=>
            <option key={n} value={n}>{n.toLocaleString('en-US')}</option>)}
        </select></label>;
  const reset=()=>{
    if(!embedded)update(start);
    change(undefined);fail('');say('');void trace(start);
  };
  const demo=(mode:'straight'|'tapered')=>{const next=example(mode);update(next);void trace(next);};
  const compare=()=>busy?stop():void trace(h);
  const history={canUndo:!!undoStack.length&&!busy,canRedo:!!redoStack.length&&!busy,
    onUndo:()=>undo(),onRedo:()=>undo(true)};
  const exportTable=()=>{if(data)saveCsv('co-light-comparison',summaryRows(data));};
  const canSave=!!result&&!busy&&!conflict&&!config.metadata?.locked&&(!embedded||dirty);
  return {h,update,result,data,dirty,edit,hasSaved,conflict,busy,error,note,density,densityControl,
    sensor:s,emitter:e,history,compare,trace,replace,reset,demo,canSave,saveNow,exportTable};
}
export type LightStudy=ReturnType<typeof useLightStudy>;

function Study(props:Props){
  const t=useLabel(),{actions,embedded,source:{config}}=props;
  const study=useLightStudy(props);
  const {h,update,result,data,dirty,edit,hasSaved,conflict,busy,error,note,density,densityControl,
    sensor:s,emitter:e,compare,trace,replace,reset,demo,canSave,saveNow,exportTable}=study;
  return <div className="po-workspace cl-work" data-optics="co-light" role="region" aria-label={t('co-light・迷光解析','co-light · Stray light')}>
    <div className="cl-command cl-tools">
      {typeof actions==='function'?actions(study):actions}
      {densityControl}
      <button className="po-primary" onClick={compare}>{busy?t('停止','Stop'):t('比較を実行','Compare')}</button>
      <button onClick={saveNow} disabled={!canSave}>
        {embedded?t('設計に適用','Apply to design'):t('設計JSONを保存','Save design JSON')}</button>
      <button onClick={exportTable} disabled={!result}>
        {t('比較CSV','Comparison CSV')}</button>
      {!!density&&e.mode==='illumination'&&<span>{t('光線数の変更は検証のみ','Ray count for review only')}</span>}
      {dirty&&<span className="cl-unsaved">{!edit&&!hasSaved?t('初期例・未適用','Example settings'):t('変更中','Edited')}</span>}
    </div>
    <div className="cl-summary">
      <strong>{config.name??'Config '+config.id}</strong>
      <span>{t('光源','Source')} {fmt(e.powerMw??1)} mW</span>
      {data&&<><span>{data.cases[0].spectrum.map((v:Data)=>fmt(v.wavelengthNm)).join(' / ')} nm</span>
        <span>{t('光線','Rays')} {data.launched.toLocaleString('en-US')}</span>
        <span>{t('受光面','Sensor')} {fmt(data.cases[0].sensor.widthMm)} × {fmt(data.cases[0].sensor.heightMm)} mm · Z {fmt(data.sensorZMm)} mm</span></>}
    </div>
    {conflict&&<p role="alert">{t('設計で鏡筒が変更されました。読込値に戻してください。','The saved barrel changed. Revert to load the current settings.')}</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="cl-body">
      <Editor housing={h} update={update} disabled={busy} reset={reset}
        scan={settings=>void trace(h,settings)} demo={demo}/>
      <div className="cl-output">
        {data?<Results report={data} roi={s.roi??1} apply={replace}/>:
          <div className="cl-empty" role="status">
            {busy?<><progress/>{t('光線を追跡中…','Tracing rays…')}</>:<>
              <strong>{t('鏡筒と遮光板の比較','Barrel and baffle comparison')}</strong>
              <p>{t('寸法と反射率を確認し、［比較を実行］で追跡します。','Check the dimensions and reflectance, then choose Compare.')}</p>
              {embedded&&<p>{t('光源と受光面は開いている光学系の設定を使用します。','The active design provides the source and the sensor.')}</p>}</>}
          </div>}
      </div>
    </div>
    <div className="cl-status cl-tools" role="status">
      {result&&<><span>{result.step.engine==='native-rust'?'Native Rust':'Rust-WASM'} · CPU
        {result.step.rayonWorkersObserved>0?' · Rayon × '+result.step.rayonWorkersObserved:''}
        {result.step.webWorkersObserved>0?' · Worker × '+result.step.webWorkersObserved:''}</span>
        <span>{fmt(result.ms,4)} ms</span>
        <span>{t('最大収支誤差','Max imbalance')} {fmt(Math.max(...data.cases.map((r:Data)=>Math.abs(r.balanceErrorMw))),3)} mW</span></>}
      <span className="cl-end">{note||t('機構反射のみ · レンズ内ゴースト除外','Housing reflections only · no lens ghosts')}</span>
    </div>
  </div>;
}
