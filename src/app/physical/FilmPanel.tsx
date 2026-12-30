import {FitControls} from './FitControls';
import {FilmMap} from './FilmMap';
import {FilmTransferPanel} from './FilmTransferPanel';
import {useEffect,useState,useRef} from 'react';
import {coatingRows,coatingHeader,parseCoatingCsv} from '../../../data/coating-csv';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Block,Choice,Fields,Metrics,Plot,colors} from './Controls';
import {fmt,percent,run,saveCsv,surfacePair,filmDefaults,type PanelProps} from './model';
import {ExecutionDetails} from '../ExecutionPanel';
import {executionReport} from '../../shared/execution';
import {replaceStack} from '../../../data/coating-transfer';
const palette:Record<string,string>={r:'R',t:'T',rs:'Rₛ',rp:'Rₚ',ts:'Tₛ',tp:'Tₚ',abs:'A',deltaTDeg:'Δt',deltaRDeg:'Δr'};
const columns=['wavelengthNm','angleDeg','r','t','rs','rp','ts','tp','absorptionS','absorptionP','deltaTDeg','deltaRDeg'];
const groups={reflection:['r','rs','rp'],transmission:['t','ts','tp'],rt:['r','t','abs'],s:['rs','ts'],p:['rp','tp'],polar:['rs','rp','ts','tp'],phase:['deltaTDeg','deltaRDeg']};
const blank={name:'',layers:[]};

function interval(band:Data){
  const angle=band.axis==='angle';
  const a=angle?band.minAngle:band.start,b=angle?band.maxAngle:band.end;
  const point=angle?band.angle:band.readNm;
  const cursor=point>=a&&point<=b?point:(a+b)/2;
  const sample=(v:number)=>angle?{angleDeg:v,wavelengthNm:band.readNm}:{angleDeg:band.angle,wavelengthNm:v};
  return {a,b,cursor,angle,sample};
}
function Spectrum({source,index,film,band,edit}:{source:PanelProps['source'];index:number;film:Data;band:Data;edit:(p:Data)=>void}){
  const t=useLabel(),[what,choose]=useState<keyof typeof groups>('reflection');
  const [output,show]=useState<Data>();
  const [error,fail]=useState('');
  const {a,b,cursor,angle,sample}=interval(band);
  const n=a===b?1:band.count,read=n===1?a:cursor;
  const position=Number.isInteger(n)&&n>1?Math.round((n-1)*(read-a)/(b-a)):0;
  const extra=Math.abs(read-(n===1?a:a+(b-a)*position/(n-1)))>1e-11;
  const key=JSON.stringify([source.rows.map(r=>[r.material,r.interaction,r.abbe,r.rindex,r.index,r.surfaceId]),index,film,
    a,b,n,band.axis,angle?band.readNm:band.angle,extra?read:null]);
  useEffect(()=>{
    const ctrl=new AbortController();
    fail('');
    const timer=setTimeout(async()=>{
      try {
        if(!(Number.isInteger(n)&&n>0&&n<=2049&&a<=b&&(angle?a>=0&&b<90:a>0)))
          throw Error(t('波長、入射角（0°以上90°未満）、点数（1～2049）を確認してください。','Check wavelength, incidence [0°,90°) and count (1–2049).'));
        const samples=Array.from({length:n},(_,i)=>sample(a+(b-a)*i/Math.max(1,n-1)));
        // Keep the CSV grid unchanged. Evaluate off-grid readings in Rust,
        // avoiding interpolation across narrow bands and phase wraps.
        if(extra)samples.push(sample(read));
        const answer=await run(source,{op:'filmSpectrum',surfaceIndex:index,film,samples},ctrl.signal);
        if(!ctrl.signal.aborted)show({key,...answer});
      } catch(e){if(!ctrl.signal.aborted)fail((e as Error).message);}
    },170);
    return ()=>{clearTimeout(timer);ctrl.abort();};
  },[key]);
  const result=output?.key===key?output:undefined;
  const rows:Data[]=result?.result.samples.slice(0,n)??[];
  const mid=result?.result.samples[extra?n:position];
  const energy=(v:number)=>percent(Math.abs(v)<2e-14?0:v);
  const degree=(v?:number)=>fmt(v!=null&&Math.abs(v)<2e-12?0:v);
  const phase=what==='phase';
  return <Block title={angle?t('入射角特性','Angular response'):t('分光特性','Spectrum')} tools={<div className="po-tools">
    <select aria-label={t('表示量','Plot')} value={what} onChange={e=>choose(e.target.value as keyof typeof groups)}>
      <option value="reflection">{t('反射率','Reflectance')}</option>
      <option value="transmission">{t('透過率','Transmittance')}</option>
      <option value="rt">R / T / A</option><option value="polar">s / p</option><option value="s">s</option><option value="p">p</option>
      <option value="phase">{t('位相差 p − s','Phase p − s')}</option>
    </select>
    <button disabled={!rows.length} onClick={()=>saveCsv('film-S'+index,[columns,...rows.map(row=>columns.map(c=>row[c]))])}>CSV</button>
  </div>}>
    {error?<p role="alert">{error}</p>:!mid?<p>{t('計算中…','Calculating…')}</p>:<>
      <Plot x={rows.map(r=>angle?r.angleDeg:r.wavelengthNm)} xTitle={angle?'θ (°)':'λ (nm)'} yTitle={phase?'Δ (°)':'%'} limits={phase?[-180,180]:undefined}
        markers={[read]} onRead={v=>edit(angle?{angle:v}:{readNm:v})}
        series={groups[what].map((k,i)=>({name:palette[k],color:colors[i],dashed:i===3,
          values:rows.map(r=>k==='abs'?50*(r.absorptionS+r.absorptionP):r[k]==null?null:r[k]*(phase?1:100))}))}/>
      <p className="po-probe" data-film-probe>{fmt(mid.wavelengthNm,9)} nm · {fmt(mid.angleDeg,8)}° · {t('グラフをクリックして読取','Click the graph for a reading')}</p>
      <Metrics rows={[[ 'R',energy(mid.r)],['T',energy(mid.t)],['A',energy((mid.absorptionS+mid.absorptionP)/2)],
        ['Rₛ',energy(mid.rs)],['Rₚ',energy(mid.rp)],['Δr (°)',degree(mid.deltaRDeg)],
        ['Tₛ',energy(mid.ts)],['Tₚ',energy(mid.tp)],['Δt (°)',degree(mid.deltaTDeg)]]}/>
      <ExecutionDetails report={executionReport('filmSpectrum','completed',[result!.step])}/>
    </>}
  </Block>;
}

function StackImport({install}:{install:(layers:Data[])=>void}) {
  const t=useLabel(),input=useRef<HTMLInputElement>(null);
  const [candidate,preview]=useState<Data[]>();
  const [error,fail]=useState('');
  return <>
    <input type="file" accept=".csv,text/csv" ref={input} hidden aria-label={t('積層CSV','Layer CSV')}
      onChange={async e=>{
        const el=e.currentTarget,file=el.files?.[0];
        el.value='';
        if(!file)return;
        preview(undefined);fail('');
        try{
          if(file.size>8*1024*1024)throw Error('CSV ≤ 8 MiB');
          preview(parseCoatingCsv(await file.text()));
        }catch(e){fail((e as Error).message);}
      }}/>
    <button title={coatingHeader.join(',')} onClick={()=>input.current?.click()}>{t('CSV読込','Load CSV')}</button>
    {candidate&&<>
      <button onClick={()=>{install(candidate);preview(undefined);}}>
        {candidate.length}{t('層で置換',' layers · replace')}
      </button>
      <button onClick={()=>preview(undefined)}>{t('取消','Cancel')}</button>
    </>}
    {error&&<span role="alert">{error}</span>}
  </>;
}

// Layer authoring and target fitting belong to co-film. This editor assigns
// an ordered stack to one surface and never edits the stack in place.
export function CoatingPanel({source,index,change,changeFace,wavelength}:PanelProps){
  const t=useLabel(),rows=source.rows;
  const installed=rows[index].physical?.film;
  const film:Data=installed??blank,layers:Data[]=film.layers;
  let pair:Data={},message='';
  try{pair=surfacePair(source,index,wavelength);}catch(e){message=(e as Error).message;}
  const mirror=pair.interaction==='reflect';
  const [reference,setReference]=useState({n:1.52,k:0});
  const substrate=mirror?(film.backing??reference):undefined;
  const coupon=mirror&&!film.backing?{...source,rows:rows.map((r,i)=>i!==index?r:{
    ...r,physical:{...r.physical,film:{...film,backing:reference}}
  })}:source;
  const assign=(next:Data)=>change(d=>{d.effects[index]=replaceStack(d.effects[index],next);});
  const other=rows.flatMap((r,i)=>i!==index&&r.physical?.film?
    [[String(i),'S'+i+' · '+(r.physical.film.name||r.physical.film.layers.length)]]:[]);
  return <Block title={film.name||t(installed?'薄膜':'膜なし',installed?'Coating':'Uncoated')} tools={
    <button disabled={!installed} onClick={()=>changeFace({film:null})}>{t('膜を外す','Unassign')}</button>}>
    {message?<p role="alert">{message}</p>:<p>{fmt(wavelength)} nm · n₀ = {fmt(pair.nIn)} → {layers.length} {t('層','layers')} → nₛ = {substrate?.dispersion?.length?t('基板分散表','substrate table'):fmt(substrate?.n??pair.nOut)}</p>}
    {mirror&&!film.backing&&<>
      <p>{t('co-film用の基板を指定してください。膜の取込前は理想反射面です。','Specify a substrate for co-film. The unassigned mirror remains ideal.')}</p>
      <Fields values={reference} fields={[[ 'n','nₛ'],['k','kₛ']]} update={v=>setReference({...reference,...v})}/>
    </>}
    <div className="po-tools">
      <FilmTransferPanel source={coupon} index={index} wavelength={wavelength} change={change}/>
    </div>
    {other.length>0&&<div className="po-tools"><Choice label={t('他の面から複製','Copy from surface')} value=""
      items={[[ '',t('面を選択','Select')],...other]} set={v=>{
        if(!v)return;
        const next=structuredClone(rows[Number(v)].physical.film);
        if(!mirror)delete next.backing;
        else next.backing=structuredClone(substrate);
        assign(next);
      }}/>
      {layers.length>1&&<button onClick={()=>assign({...film,layers:[...layers].reverse()})}>{t('積層順を反転','Reverse stack')}</button>}
    </div>}
    {installed&&<>
      <div className="po-scroll po-stack"><table aria-label={t('膜の構成','Film stack')}>
        <thead><tr><th>#</th><th>{t('入射側から','From incidence')}</th><th>n</th><th>k</th><th>d (nm)</th><th>{t('Vの範囲','V range')} (nm)</th><th>V</th></tr></thead>
        <tbody>{layers.map((l,i)=><tr key={i}>
          <td>{i+1}</td><td>{l.name}</td>
          {l.dispersion?.length?<td colSpan={2}>{t('分散表','Table')} · {l.dispersion.length}</td>:<><td>{fmt(l.n)}</td><td>{fmt(l.k??0)}</td></>}
          <td>{fmt(l.thicknessNm,8)}</td><td>{l.variable?fmt(l.minNm??0)+' – '+fmt(l.maxNm??5000):'—'}</td><td>{l.variable?'V':''}</td>
        </tr>)}</tbody>
      </table></div>
      {layers.some(l=>l.variable)&&<FitControls face={rows[index].physical} kind="coating" changeFace={changeFace}/>}
    </>}
    <div className="po-tools">
      <StackImport install={stack=>assign({name:'CSV',layers:stack,...(mirror?{backing:substrate}:{})})}/>
      <button disabled={!layers.length} onClick={()=>saveCsv('coating-S'+index,coatingRows(layers))}>{t('CSV保存','Save CSV')}</button>
    </div>
  </Block>;
}

export function FilmResponse({source,index,wavelength}:PanelProps) {
  const t=useLabel(),rows=source.rows;
  const installed=rows[index].physical?.film;
  const film:Data=installed??blank;
  const [overrides,set]=useState<Data>({});
  const band:Data={...filmDefaults,readNm:wavelength,...source.config.physicalOptics.filmDesign,...overrides};
  const sweep=interval(band);
  const bandEdit=(patch:Data)=>set(old=>({...old,...patch}));
  let pair:Data={},message='';
  try{pair=surfacePair(source,index,wavelength);}catch(e){message=(e as Error).message;}
  const mirror=pair.interaction==='reflect';
  if(message)return <p role="alert">{message}</p>;
  return <div>
  <Block title={t('波長と入射角','Wavelength and angle')} tools={
    <Choice label={t('横軸','Abscissa')} value={band.axis} items={[[ 'wavelength',t('波長','Wavelength')],['angle',t('入射角','Incidence')],['map',t('波長 × 入射角','Wavelength × angle')]]} set={axis=>bandEdit({axis})}/>}>
    {band.axis==='map'?<>
      <Fields values={band} update={bandEdit} fields={[
        ['start',t('波長の下限','Min λ'),'nm'],['end',t('波長の上限','Max λ'),'nm'],['count',t('波長点数','Wavelengths')],
        ['minAngle',t('角度の下限','Min θ'),'°'],['maxAngle',t('角度の上限','Max θ'),'°'],['angleCount',t('角度点数','Angles')],
        ['readNm',t('読取波長','Read wavelength'),'nm'],['angle',t('入射角','Incidence'),'°']]}/>
      <Choice label={t('計算','Engine')} value={band.mapEngine} set={mapEngine=>bandEdit({mapEngine})}
        items={[[ 'auto',t('自動','Auto')],['cpu','CPU · FP64'],['gpu',t('GPU 優先','Prefer GPU')]]}/>
    </>:<Fields values={band} update={bandEdit} fields={[
      sweep.angle?['minAngle',t('開始','Start'),'°']:['start',t('開始','Start'),'nm'],
      sweep.angle?['maxAngle',t('終了','End'),'°']:['end',t('終了','End'),'nm'],
      ['count',t('点数','Points')],['readNm',t('読取波長','Read wavelength'),'nm'],['angle',t('入射角','Incidence'),'°']]}/>}
  </Block>
  {mirror&&!installed?<p>{t('未コートの鏡面は完全反射です。膜を設定すると基板を含めて計算します。','A bare mirror is ideal. Adding a stack enables substrate reflection.')}</p>:
    band.axis==='map'?<FilmMap source={source} index={index} film={film} band={band} edit={bandEdit}/>:
    <Spectrum source={source} index={index} film={film} band={band} edit={bandEdit}/>}
  </div>;
}
