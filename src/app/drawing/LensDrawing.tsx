import {useEffect, useMemo, useState} from 'react';
import {useSurfaceContext} from '../SurfaceSession';
import {useLabel} from '../../ui/components/SurfaceControls';
import {executionReport} from '../../shared/execution';
import {ExecutionDetails} from '../ExecutionPanel';
import {lensChoices, faceSpan, dia, makeDrawing, defaultOptions, value, type Options, type Lens, type Drawing, type SurfaceSpec} from './model';
import {buildSheets, type Sheet} from './sheet';
import './drawing.css';

function Preview({sheet, zoom}:{sheet:Sheet; zoom:number}) {
  return <svg role="img" aria-label={sheet.name} viewBox="0 0 297 210" width="297mm" height="210mm"
    style={{width:zoom?zoom+'%':'100%'}} xmlns="http://www.w3.org/2000/svg">
    <g stroke="black" fill="none">{sheet.lines.map(({points,stroke,dash,solid},i)=>
      <polyline key={i} points={points.map(p=>p.join(',')).join(' ')} strokeWidth={stroke}
        strokeDasharray={dash?.join(' ')} fill={solid?'black':'none'}/>)}</g>
    <g fill="black" fontFamily="DrawingBIZ, 'BIZ UDGothic', monospace">{sheet.labels.map((l,i)=>
      <text key={i} transform={`translate(${l.x},${l.y}) rotate(${l.vertical?-90:0})`} y={.34*l.size}
        fontSize={l.size} textAnchor={l.align}>{l.text}</text>)}</g>
  </svg>;
}

function Editor({lens}:{lens:Lens}) {
  const t=useLabel(), language=t('ja','en');
  const [o,set]=useState(()=>defaultOptions(lens));
  const [page,turn]=useState(0),[zoom,zoomTo]=useState(0),[face,selectFace]=useState(0);
  const [saving,save]=useState(false),[fileError,warn]=useState('');
  const [reply,update]=useState<{data?:Drawing;error?:string;key:object}>();
  const key=useMemo(()=>({lens,od:o.od}),[lens,o.od,language]);
  const r=reply?.key===key?reply:null;
  useEffect(()=>{
    const job=new AbortController();
    const timer=setTimeout(async()=>{
      try{
        const data=await makeDrawing(lens,o.od,job.signal,t);
        if(!job.signal.aborted)update({key,data});
      }catch(e){if(!job.signal.aborted)update({key,error:(e as Error).message});}
    },120);
    return ()=>{clearTimeout(timer);job.abort();};
  },[key]);
  const {sheets,error}=useMemo(()=>{
    if(!r?.data)return {sheets:[] as Sheet[],error:r?.error};
    try{return {sheets:buildSheets(r.data,o,t),error:''};}
    catch(e){return {sheets:[] as Sheet[],error:(e as Error).message};}
  },[r,o,language]);
  const idx=Math.max(0,Math.min(page,sheets.length-1));
  const report=executionReport('sagMap',error?'failed':r?.data?'completed':'running',r?.data?[{
    stage:'Surface sag',engine:r.data.backend,webWorkersObserved:r.data.workers,
  }]:[]);
  const assembled=lens.materials.length>1;
  function change(values:Partial<Options>){set({...o,...values});warn('');}
  const entry=(key:keyof Omit<Options,'parts'|'faces'|'thickness'>,caption:string,placeholder='',maxLength=40)=>
    <label>{caption}<input value={o[key]} placeholder={placeholder} maxLength={maxLength}
      onChange={e=>change({[key]:e.target.value})}/></label>;
  const field=(key:keyof SurfaceSpec,caption:string)=>
    <label>{caption}<input value={o.faces[face][key]} maxLength={24} onChange={e=>change({
      faces:o.faces.map((f,i)=>face===i?{...f,[key]:e.target.value}:f)
    })}/></label>;
  const write=async()=>{
    save(true);warn('');
    try{await (await import('./pdf')).savePdf(sheets,o.no);}
    catch(e){warn((e as Error).message);}
    finally{save(false);}
  };
  return <>
    <div className="ld-toolbar">
      {assembled&&<label><input type="checkbox" checked={o.parts} onChange={e=>{change({parts:e.target.checked});turn(0);}}/>
        {t('単体図も出力','Include part sheets')}</label>}
      {sheets.length>1&&<select aria-label={t('プレビューのページ','Preview page')} value={idx} onChange={e=>turn(Number(e.target.value))}>
        {sheets.map((s,i)=><option key={i} value={i}>{i+1} / {sheets.length}　{i?'P'+i+'　':''}{s.name}</option>)}
      </select>}
      <select aria-label={t('表示倍率','Zoom')} value={zoom} onChange={e=>zoomTo(Number(e.target.value))}>
        {[0,125,150,200,300].map(v=><option value={v} key={v}>{v?v+'%':t('幅に合わせる','Fit width')}</option>)}
      </select>
      <button className="ld-pdf" type="button" disabled={saving||!sheets.length} onClick={write}>
        {saving?t('作成中…','Preparing…'):t('PDF出力','Export PDF')}</button>
    </div>
    <ExecutionDetails report={report}/>
    <div className="ld-body">
      <div className="ld-fields">
        {entry('no',t('図番','Drawing no.'),'',25)}
        {entry('title',t('図名','Title'),t('自動','Automatic'))}
        {entry('revision',t('改訂','Revision'),'',8)}
        {entry('od',t('外径 (mm)','OD (mm)'),Number.isFinite(dia(lens))?value(dia(lens))+' '+t('仮','ref.'):'',14)}
        {entry('odTol',t('外径公差','OD tol.'),'±',14)}
        {lens.materials.map((g,i)=><label key={i}>{`P${i+1} `+t('厚さ公差','thick. tol.')}
          <input title={g} value={o.thickness[i]} maxLength={12} placeholder="±"
            onChange={e=>change({thickness:o.thickness.map((v,k)=>k===i?e.target.value:v)})}/></label>)}
        {assembled&&entry('cement',t('接合剤','Cement'))}
        {(!assembled||o.parts)&&<details>
          <summary>{t('材料仕様','Material specs')}{assembled?t('（単体図共通）',' (all parts)'):''}</summary>
          {entry('materialQuality',t('材料等級','Grade'))}{entry('stress',t('0/ 複屈折','0/ Stress'))}
          {entry('inclusions',t('1/ 泡・異物','1/ Bubbles'))}{entry('striae',t('2/ 不均一性','2/ Striae'))}
        </details>}
        {entry('remark',t('注記','Note'))}
        <details open>
          <summary>{t('面の仕様','Surface data')}</summary>
          <label>{t('対象面','Surface')}<select value={face} onChange={e=>selectFace(Number(e.target.value))}>
            {lens.numbers.map((s,i)=><option key={i} value={i}>S{s}{i>0&&i<lens.materials.length?t(' 接合',' Cemented'):''}</option>)}
          </select></label>
          {field('radius',t('半径公差','Radius tol.'))}{field('bevel',t('保護面取り','Bevel'))}
          {field('coating',t('コート','Coating'))}{field('form',t('3/ 面形状','3/ Form'))}
          {field('centre',t('4/ 偏心','4/ Centring'))}{field('defects',t('5/ 表面欠陥','5/ Defects'))}
        </details>
        <p>{t('寸法はmm。空欄は未指定です。公差に正の数だけを入力すると±を付けます。入力値はこの図面だけに使います。',
          'In mm. Blank fields are unspecified. Unsigned tolerances are symmetric. Entries apply only to this drawing.')}</p>
      </div>
      <div className="ld-scroll">
        {(fileError||error)&&<p role="alert">{fileError||error}</p>}
        {sheets[idx]&&<Preview sheet={sheets[idx]} zoom={zoom}/>}
        {!r&&<p role="status">{t('断面を計算中…','Computing profiles…')}</p>}
      </div>
    </div>
  </>;
}

export default function LensDrawing() {
  const {context}=useSurfaceContext();
  const t=useLabel(),[id,choose]=useState('');
  const choices=useMemo(()=>context?lensChoices(context.group):[],[context]);
  const lens=choices.find(c=>c.id===id)??choices[0];
  if(!lens)return <p>{t('LDEにレンズを入力してください。','Enter a lens in the LDE.')}</p>;
  return <div className="lens-print-pane">
    <label className="ld-choice">{t('出図対象','Lens')}
      <select value={lens.id} onChange={e=>choose(e.target.value)}>
        {choices.map(c=><option value={c.id} key={c.id}>
          {faceSpan(c)}　{c.materials.length>1?t(c.materials.length+'枚接合','Assembly'):t('単体','Single')}　{c.materials.join(' / ')}
        </option>)}
      </select>
    </label>
    <Editor key={JSON.stringify([context.config.id,lens.id,lens.rows])} lens={lens}/>
  </div>;
}
