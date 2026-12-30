import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {directFilmAvailable,launchFilm} from './cofilm';
import {type Data,useLabel} from '../../ui/components/SurfaceControls';
import {coatingGrid,exportFilmTransfer,readFilmTransfer,replaceStack,transferredStack,onLensSamples,type FilmTransfer} from '../../../data/coating-transfer';
import {Fields,Tick} from './Controls';
import {filmDefaults,fmt,percent,run,saveCsv,surfacePair,type PanelProps} from './model';

type Props=Pick<PanelProps,'source'|'index'|'change'|'wavelength'>;
type Stage={data:FilmTransfer;position:number;mirror:boolean;reverse:boolean};
type Match={stage:Stage;pair:Data;film:Data;reference:Data[];installed:Data[];worst:number};
const media=(n:number,k:number)=>fmt(n,7)+(k?' + '+fmt(k,5)+'i':'');

type ExportView={lines:Data[];mirror:boolean;reverse:boolean};
type OutputProps=Pick<PanelProps,'source'|'index'>;

function CoatingExport({source,index,close,receive}:OutputProps&{close:()=>void;receive:(data:FilmTransfer,reverse:boolean)=>void}){
  const t=useLabel();
  const [error,fail]=useState('');
  const [view,show]=useState<ExportView>();
  const [phase,status]=useState<'opening'|'editing'>();
  const link=useRef<()=>void>();
  const film=source.rows[index]?.physical?.film;
  const [overrides,update]=useState<Data>({});
  const {start,end,count,angle}={...filmDefaults,...source.config.physicalOptics.filmDesign,...overrides};
  const band={start,end,count,angle};
  const signature=JSON.stringify([source.config.id,index,film,band,source.rows.map(r=>[r.surfaceId,r.material,r.rindex,r.interaction,r.abbe,r.index])]);
  useLayoutEffect(()=>{
    status(undefined);
    return ()=>{link.current?.();link.current=undefined;};
  },[signature]);
  function connect(){
    if(!draft||!view||phase)return;
    fail('');status('opening');
    const {reverse}=view;
    try{
      link.current=launchFilm(index,draft,t('ja','en'),()=>status('editing'),data=>receive(data,reverse),
        message=>{status(undefined);fail(message||t('接続できませんでした。別タブの起動を許可するか、JSONで受け渡してください。','No connection. Allow a new tab or exchange JSON.'));},close);
    }catch(e){status(undefined);fail((e as Error).message);}
  }
  useEffect(()=>{
    const job=new AbortController();
    const {signal}=job;
    show(undefined);fail('');
    (async()=>{
      if(!(end>start&&count>=2))throw Error(t('開始波長より大きな終了波長と2点以上を指定してください。','Set an increasing wavelength range and at least two samples.'));
      const samples=coatingGrid(band,film);
      const mirror=surfacePair(source,index,samples[0].wavelengthNm).interaction==='reflect';
      const {result}=await run(source,{op:'filmSpectrum',surfaceIndex:index,samples},signal);
      signal.throwIfAborted();
      const lines:Data[]=result.samples;
      const first=lines[0];
      const constantIn=lines.every(r=>r.nIn===first.nIn);
      const constantOut=lines.every(r=>r.nOut===first.nOut);
      show({lines,mirror,reverse:!mirror&&constantOut&&(!constantIn||first.nOut<first.nIn)});
    })().catch(e=>{if(!signal.aborted)fail(e.message);});
    return ()=>job.abort();
  },[signature]);
  let draft:FilmTransfer|undefined,invalid='';
  if(view)try{draft=exportFilmTransfer(film,view.lines,view.mirror,view.reverse);}
  catch(e){invalid=(e as Error).message;}
  const a=draft?.samples[0],b=draft?.samples[draft.samples.length-1];
  function save(){
    if(!draft)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(draft,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;link.download='co-film-S'+index+(view?.reverse?'-reverse':'')+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),5000);if(!phase)close();
  }
  return <div role="group" className="po-transfer" aria-label={t('co-film へ書出','Export to co-film')}>
    <div className="po-tools"><strong>S{index} → co-film</strong>
      {!phase&&view&&!view.mirror&&<Tick label={t('裏面を外側から設計','Design rear face from outside')} on={view.reverse}
        set={reverse=>show({...view,reverse})}/>}</div>
    {!phase&&<details><summary>{t('基板の分散を渡す波長範囲と入射角','Substrate sampling and incidence')}</summary>
      <Fields values={band} update={patch=>update(prev=>({...prev,...patch}))} fields={[
        ['start',t('開始波長','Start wavelength'),'nm'],['end',t('終了波長','End wavelength'),'nm'],
        ['count',t('波長点数','Wavelength samples')],['angle',t('入射角','Incidence'),'°']]}/>
    </details>}
    {error||invalid?<p role="alert">{error||invalid}</p>:draft&&a&&b?<><p>
      {fmt(a.wavelengthNm)}–{fmt(b.wavelengthNm)} nm · {draft.samples.length} {t('点','points')} · {fmt(a.angleDeg)}° · n₀ = {fmt(a.nIn,7)}
      {' → '}{draft.film.layers.length} {t('層','layers')} → nₛ = {media(a.nOut,a.kOut)}{b.nOut!==a.nOut||b.kOut!==a.kOut?' … '+media(b.nOut,b.kOut):''}</p>
      <p>{t('選択面の膜と前後の媒質を渡します。膜の設計目標と探索範囲はco-filmで指定してください。','Send the stack and surrounding media. Set coating targets and search limits in co-film.')}</p>
      {view?.reverse&&<p>{t('積層順と前後の媒質を反転します。入射角は外側での角度です。','Reverses media and layers. The angle is measured outside.')}</p>}</>:t('計算中…','Calculating…')}
    {phase&&<p role="status">{phase==='opening'?t('co-filmに接続中…','Connecting to co-film…'):
      t('別タブで「co-opt に戻す」を押すと、この面との比較が表示されます。','Select Return to co-opt in the other tab to compare this surface.')}</p>}
    <div className="po-tools">
      {directFilmAvailable()&&<button className="po-action" disabled={!draft||!!phase} onClick={connect}>{t('co-filmを開く','Open co-film')}</button>}
      <button disabled={!draft} onClick={save}>{t('JSON保存','Save JSON')}</button>
      <button onClick={close}>{t('取消','Cancel')}</button></div>
  </div>;
}

export function FilmTransferPanel({source,index,change,wavelength}:Props){
  const t=useLabel();
  const [outgoing,exportPanel]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  const serial=useRef(0);
  const [stage,set]=useState<Stage>();
  const [report,show]=useState<Match>();
  const [error,fail]=useState('');
  const cancel=()=>{serial.current++;set(undefined);show(undefined);fail('');};
  const face=source.rows[index];
  const film=face.physical?.film;
  const key=JSON.stringify([source.config.id,index,film,source.rows.map(r=>[r.surfaceId,r.configurationSurfaceId,r.material,r.interaction,r.rindex,r.abbe,r.index])]);
  useEffect(()=>{
    if(!stage)return;
    const job=new AbortController();
    const {signal}=job;
    show(undefined);fail('');
    (async()=>{
      const {data,mirror,reverse}=stage;
      const film=transferredStack(data,mirror,reverse);
      const op='filmSpectrum',surfaceIndex=index;
      // Each exported reference sample supplies its own media. Deliberately
      // drop those media when asking Rust about the receiving lens surface.
      const reference=(await run(source,{...data,surfaceIndex},signal)).result.samples;
      signal.throwIfAborted();
      const installed=(await run(source,{op,surfaceIndex,film,samples:onLensSamples(data)},signal)).result.samples;
      signal.throwIfAborted();
      const diff=(k:number)=>Math.abs(reference[k].r-installed[k].r);
      const worst=reference.reduce((best:number,_:Data,i:number)=>diff(i)>diff(best)?i:best,0);
      show({stage,film,reference,installed,worst,pair:surfacePair(source,index,data.samples[stage.position].wavelengthNm)});
    })().catch(e=>{if(!signal.aborted)fail(e.message);});
    return ()=>job.abort();
  },[stage,index,key]);
  function stageFilm(data:FilmTransfer,orientation?:boolean){
    const distance=(i:number)=>Math.abs(data.samples[i].wavelengthNm-wavelength);
    const position=data.samples.reduce((k,_,i)=>distance(i)<distance(k)?i:k,0);
    const line=data.samples[position];
    const pair=surfacePair(source,index,line.wavelengthNm);
    const mirror=pair.interaction==='reflect';
    const reverse=!mirror&&(orientation??((pair.nOut-pair.nIn)*(line.nOut-line.nIn)<0));
    exportPanel(false);set({data,position,mirror,reverse});
  }
  useLayoutEffect(()=>{
    // A comparison belongs to a particular installed coating and substrate.
    // Do not offer Apply if that surface changes during a file read or return.
    cancel();exportPanel(false);
    return ()=>{serial.current++;};
  },[key]);
  async function open(input:File){
    cancel();exportPanel(false);
    const id=serial.current;
    try{
      if(input.size>32*1024*1024)throw Error('co-film JSON ≤ 32 MiB');
      const text=(await input.text()).replace(/^\uFEFF/,'');
      if(id!==serial.current)return;
      stageFilm(readFilmTransfer(JSON.parse(text)));
    }catch(e){if(id===serial.current)fail(e instanceof SyntaxError?t('有効なJSONを選択してください。','Select valid JSON.'):(e as Error).message);}
  }
  const match=report?.stage===stage?report:undefined;
  const ref=stage?.data.samples[stage.position];
  const pair=match?.pair;
  const sample=match?.reference[match.stage.position],installed=match?.installed[match.stage.position];
  const worst=match?.worst??0;
  const use=()=>{
    if(!stage||!match||!ref)return;
    change(d=>{d.effects[index]=replaceStack(d.effects[index],match.film);});
    cancel();
  };
  function download(){
    if(!match)return;
    const columns=['r','rs','rp','t','ts','tp','deltaRDeg','deltaTDeg'];
    saveCsv('co-film-S'+index,[['wavelength_nm','angle_deg',...columns.flatMap(k=>['reference_'+k,'S'+index+'_'+k])],
      ...match.reference.map((r,i)=>[r.wavelengthNm,r.angleDeg,...columns.flatMap(k=>[r[k],match.installed[i][k]])])]);
  }
  return <>
    <input type="file" hidden accept=".json,application/json" aria-label="co-film JSON" ref={file}
      onChange={e=>{const item=e.currentTarget.files?.[0];e.currentTarget.value='';if(item)void open(item);}}/>
    <button onClick={()=>file.current?.click()} title={t('co-filmで書き出したco-opt用のJSONを比較','Compare a co-opt JSON exported from co-film')}>
      {t('JSON読込','Load JSON')}</button>
    <button onClick={()=>{cancel();exportPanel(true);}} title={t('選択面の膜を送るか、JSONに保存','Send or save the selected coating')}>
      {t('co-filmで設計・JSON書出','Design in co-film / Export JSON')}</button>
    {outgoing&&<CoatingExport source={source} index={index} close={()=>exportPanel(false)} receive={stageFilm}/>}
    {stage&&ref&&<div className="po-transfer" role="group" aria-label={t('取込前の比較','Compare before import')}>
      <div className="po-tools"><strong>{stage.data.film.name||'co-film'} · {stage.data.film.layers.length} {t('層','layers')}</strong>
        {!stage.mirror&&<Tick label={t('裏面用に積層を反転','Reverse for back face')} on={stage.reverse}
          set={reverse=>set({...stage,reverse})}/>}</div>
      <p>{stage.mirror?t('反射面の基板には出力された n, k を使います。','Use the exported substrate for this reflector.'):
        t('透過面のガラスはそのままです。入射順を確認してください。','Lens glass is unchanged. Check the incident order.')}
        {' '}{stage.data.film.layers.length?(stage.reverse?[...stage.data.film.layers].reverse():stage.data.film.layers)
          .slice(0,6).map(l=>l.name||fmt(l.n)).join(' → ')+(stage.data.film.layers.length>6?' …':''):t('裸面','Bare interface')}</p>
      {match&&sample&&installed&&pair?<><div className="po-scroll"><table>
        <thead><tr><th>{fmt(ref.wavelengthNm)} nm · {fmt(ref.angleDeg)}°</th><th>n₀</th><th>nₛ</th><th>R</th><th>T</th></tr></thead>
        <tbody><tr><td>co-film</td><td>{fmt(ref.nIn,7)}</td><td>{media(ref.nOut,ref.kOut)}</td><td>{percent(sample.r)}</td><td>{percent(sample.t)}</td></tr>
          <tr><td>S{index}</td><td>{fmt(pair.nIn,7)}</td><td>{stage.mirror?media(ref.nOut,ref.kOut):fmt(pair.nOut,7)}</td>
          <td>{percent(installed.r)}</td><td>{percent(installed.t)}</td></tr></tbody>
      </table></div>
      <p data-coating-compare={match.reference.length}>{match.reference.length} {t('点で比較','samples')} · max |ΔR| = {fmt(100*Math.abs(match.reference[worst].r-match.installed[worst].r),5)} {t('ポイント','pp')} · {fmt(match.reference[worst].wavelengthNm,7)} nm · {fmt(match.reference[worst].angleDeg)}°</p>
      <div className="po-tools">
        <button onClick={use}>{'S'+index+t(film?' の膜を置換':' に取り込む',film?' · Replace coating':' · Import')}</button>
        <button onClick={download}>{t('比較CSV','Comparison CSV')}</button>
        <button onClick={cancel}>{t('取消','Cancel')}</button>
      </div></>:<div className="po-tools">{!error&&t('比較中…','Comparing…')}<button onClick={cancel}>{t('取消','Cancel')}</button></div>}
    </div>}
    {error&&<span role="alert">{error}</span>}
  </>;
}
