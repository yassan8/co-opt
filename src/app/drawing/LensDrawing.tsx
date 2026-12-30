import {useEffect, useMemo, useRef, useState} from 'react';
import type {Configuration} from '../../../data/table-configuration';
import type {DrawingEdit,SheetFields,SurfaceSpec} from '../../../data/lens-drawings';
import {changeLensDrawing,useSurfaceContext} from '../SurfaceSession';
import {useLabel} from '../../ui/components/SurfaceControls';
import {executionReport} from '../../shared/execution';
import {ExecutionDetails} from '../ExecutionPanel';
import {lensChoices, faceSpan, dia, makeDrawing, drawingOptions, value, type Lens, type Drawing} from './model';
import {buildSheets, type Sheet} from './sheet';
import type {DxfMode,DxfLayout,DxfOptions} from './dxf';
import './drawing.css';

function Preview({sheet, zoom}:{sheet:Sheet; zoom:number}) {
  return <svg role="img" aria-label={sheet.name} viewBox="0 0 297 210" width="297mm" height="210mm"
    style={{width:zoom<0?undefined:(zoom||100)+'%'}} xmlns="http://www.w3.org/2000/svg">
    <g stroke="black" fill="none">{sheet.lines.map(({points,stroke,dash,solid},i)=>
      <polyline key={i} points={points.map(p=>p.join(',')).join(' ')} strokeWidth={stroke}
        strokeDasharray={dash?.join(' ')} fill={solid?'black':'none'}/>)}</g>
    <g fill="black" fontFamily="DrawingBIZ, 'BIZ UDGothic', monospace">{sheet.labels.map((l,i)=>
      <text key={i} transform={`translate(${l.x},${l.y}) rotate(${l.vertical?-90:0})`} y={.34*l.size}
        fontSize={l.size} textAnchor={l.align}>{l.text}</text>)}</g>
  </svg>;
}

function SheetNavigation({label,index,count,turn}:{label:string;index:number;count:number;turn:(page:number)=>void}) {
  const t=useLabel();
  const previous=t('前のページ','Previous page'), next=t('次のページ','Next page');
  return <div className="ld-pages" role="group" aria-label={t('プレビューのページ','Preview page')}>
    <button type="button" aria-label={previous} title={previous} disabled={index===0} onClick={()=>turn(index-1)}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 3 5.5 8l5 5"/></svg>
    </button>
    <span className="ld-page-count">{index+1} / {count}</span>
    <button type="button" aria-label={next} title={next} disabled={index===count-1} onClick={()=>turn(index+1)}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m5.5 3 5 5-5 5"/></svg>
    </button>
    <span className="ld-page-name" aria-live="polite" title={label}>{label}</span>
  </div>;
}

function DxfMenu({disabled,preparing,rotational,count,page,onExport,detail,caption}:{
  disabled:boolean;preparing:boolean;rotational:boolean;count:number;page:number;detail:boolean;caption:string;
  onExport:(mode:DxfMode,options:DxfOptions)=>void;
}) {
  const t=useLabel();
  const [open,toggle]=useState(false);
  const [layout,setLayout]=useState<DxfLayout>('separate');
  const [lettering,setLettering]=useState<DxfOptions['lettering']>('curves');
  const root=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if (!open) return;
    const close=(e:Event)=>{if (!root.current?.contains(e.target as Node)) toggle(false);};
    document.addEventListener('pointerdown',close,true);
    document.addEventListener('focusin',close,true);
    return ()=>{
      document.removeEventListener('pointerdown',close,true);
      document.removeEventListener('focusin',close,true);
    };
  },[open]);
  useEffect(()=>{if(disabled)toggle(false);},[disabled]);
  const choice=(mode:DxfMode,text:string,blocked=false)=>
    <button type="button" disabled={blocked||disabled} onClick={()=>{
      toggle(false);trigger.current?.focus();onExport(mode,{layout,page,lettering});
    }}>{text}</button>;
  return <div className="ld-cad" ref={root} onKeyDown={e=>{
    if(open&&e.key==='Escape'){e.stopPropagation();toggle(false);trigger.current?.focus();}
  }}>
    <button type="button" className="ld-dxf" ref={trigger} disabled={disabled}
      aria-expanded={open} onClick={e=>{
        // WebKit can leave focus outside the group after a pointer click.
        e.currentTarget.focus({preventScroll:true});
        toggle(v=>!v);
      }}>{preparing?t('作成中…','Preparing…'):t('DXF出力','Export DXF')}<span aria-hidden="true">▾</span></button>
    {open&&<div className="ld-cad-choices" role="group" aria-label={t('DXFの内容','DXF content')}>
      <span>{t('実寸・mm','Full size · mm')}</span>
      {count>1&&<label>{t('出力範囲','Sheets')}
        <select value={layout} onChange={e=>setLayout(e.target.value as DxfLayout)}>
          <option value="separate">{t('全'+count+'枚を個別に保存（ZIP）','All '+count+' sheets separately (ZIP)')}</option>
          <option value="current">{t('表示中のみ','Current sheet')+'　'+caption}</option>
          <option value="combined">{t('全'+count+'枚を横に配置（1ファイル）','All '+count+' side by side (one file)')}</option>
        </select>
      </label>}
      <label>{t('図面の文字','Lettering')}
        <select value={lettering} onChange={e=>setLettering(e.target.value as DxfOptions['lettering'])}>
          <option value="curves">{t('輪郭線（FreeCAD向け）','Outlines for FreeCAD')}</option>
          <option value="text">{t('編集可能な文字（TEXT）','Editable text (TEXT)')}</option>
        </select>
      </label>
      {choice('drawing',t('図面（寸法・表付き）','Drawing with dimensions and tables'))}
      {choice('outline',t('断面輪郭のみ','Profile only'),detail&&layout==='current')}
      {choice('half',t('回転用の半断面','Half profile for revolve'),!rotational||(detail&&layout==='current'))}
      {detail&&layout==='current'&&<small>{t('付表には断面がありません。','Data sheets have no profile.')}</small>}
      {!rotational&&<small>{t('半断面は回転対称面のみ','Half profiles require rotational symmetry.')}</small>}
    </div>}
  </div>;
}

function Editor({lens,config}:{lens:Lens;config:Configuration}) {
  const t=useLabel(), language=t('ja','en');
  const o=useMemo(()=>drawingOptions(lens,config.lensDrawings),[lens,config.lensDrawings]);
  const locked=!!config.metadata?.locked;
  const [page,turn]=useState(0),[zoom,zoomTo]=useState(-1),[face,selectFace]=useState(0);
  const [saving,save]=useState<'pdf'|'dxf'|null>(null),[fileError,warn]=useState('');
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
  const count=sheets.length;
  const hasDefinitions=r?.data?.faces.some(f=>f.definitions?.length);
  const unsupported=r?.data?.faces.filter(f=>f.kind&&!f.definitions?.length).map(f=>'S'+f.s);
  const idx=Math.max(0,Math.min(page,count-1));
  const report=executionReport('sagMap',error?'failed':r?.data?'completed':'running',r?.data?[{
    stage:'Surface sag',engine:r.data.backend,webWorkersObserved:r.data.workers,
  }]:[]);
  const assembled=lens.materials.length>1;
  const caption=sheets[idx]?.detail?sheets[idx].name:idx
    ? 'P'+idx+'　'+lens.materials[idx-1]+'　S'+lens.numbers[idx-1]+'–S'+lens.numbers[idx]
    : (assembled?t('組立図','Assembly'):t('単体図','Element'))+'　'+faceSpan(lens);
  function change(edit:DrawingEdit) {
    try {
      changeLensDrawing(config.id,lens.surfaceIds,edit,t('レンズ図面の編集','Edit lens drawing'));
      warn('');
    } catch(e) {warn((e as Error).message);}
  }
  const entry=(key:keyof Omit<SheetFields,'parts'|'equations'>,caption:string,placeholder='',maxLength=40)=>
    <label>{caption}<input disabled={locked} value={o[key]} placeholder={placeholder} maxLength={maxLength}
      onChange={e=>change({sheet:{[key]:e.target.value}})}/></label>;
  const field=(key:keyof SurfaceSpec,caption:string)=>
    <label>{caption}<input disabled={locked} value={o.faces[face][key]} maxLength={24}
      onChange={e=>change({face,fields:{[key]:e.target.value}})}/></label>;
  const write=async(mode:'pdf'|DxfMode,options?:DxfOptions)=>{
    if(!r?.data||!sheets.length||saving)return;
    save(mode==='pdf'?'pdf':'dxf');warn('');
    try{
      if(mode==='pdf')await (await import('./pdf')).savePdf(sheets,o.no);
      else await (await import('./dxf')).saveDxf(r.data,sheets,o.no,mode,options);
    }
    catch(e){warn((e as Error).message);}
    finally{save(null);}
  };
  return <>
    <div className="ld-toolbar">
      {assembled&&<label><input type="checkbox" checked={o.parts} disabled={locked} onChange={e=>{change({sheet:{parts:e.target.checked}});turn(0);}}/>
        {t('単体図も出力','Include part sheets')}</label>}
      {count>1&&<SheetNavigation label={caption} index={idx} count={count} turn={turn}/>}
      <select aria-label={t('表示倍率','Zoom')} value={zoom} onChange={e=>zoomTo(Number(e.target.value))}>
        <option value={-1}>{t('用紙全体','Fit page')}</option>
        {[0,125,150,200,300].map(v=><option value={v} key={v}>{v?v+'%':t('幅に合わせる','Fit width')}</option>)}
      </select>
      <div className="ld-output">
        <DxfMenu count={sheets.length} page={idx} caption={caption} detail={!!sheets[idx]?.detail} disabled={!!saving||!sheets.length} preparing={saving==='dxf'}
          rotational={!!r?.data?.faces.every(f=>f.rotational)} onExport={write}/>
        <button className="ld-pdf" type="button" disabled={!!saving||!sheets.length} onClick={()=>write('pdf')}>
          {saving==='pdf'?t('作成中…','Preparing…'):t('PDF出力','Export PDF')}</button>
      </div>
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
          <input disabled={locked} title={g} value={o.thickness[i]} maxLength={12} placeholder="±"
            onChange={e=>change({element:i,thicknessTolerance:e.target.value})}/></label>)}
        {assembled&&entry('cement',t('接合剤','Cement'))}
        {(!assembled||o.parts)&&<details>
          <summary>{t('材料仕様','Material specs')}{assembled?t('（単体図共通）',' (all parts)'):''}</summary>
          {entry('materialQuality',t('材料等級','Grade'))}{entry('stress',t('0/ 複屈折','0/ Stress'))}
          {entry('inclusions',t('1/ 泡・異物','1/ Bubbles'))}{entry('striae',t('2/ 不均一性','2/ Striae'))}
        </details>}
        {entry('remark',t('注記','Note'))}
        {hasDefinitions&&<div className="ld-asphere">
          <label><input type="checkbox" checked={o.equations} disabled={locked} onChange={e=>{
            change({sheet:{equations:e.target.checked}});turn(0);
          }}/>{t('非球面式・変位表を付ける','Include equations and sag tables')}</label>
          {o.equations&&r?.data?.faces.map(f=>{
            const i=sheets.findIndex(s=>s.detail?.split('-')[0]==='S'+f.s);
            return i>=0&&<button key={f.s} type="button" aria-pressed={idx===i} onClick={()=>turn(i)}>
              S{f.s}{t('の式',' equation')} · p.{i+1}</button>;
          })}
        </div>}
        {!!unsupported?.length&&<p role="status">{unsupported.join(', ')} {t('は断面のみ。式は別途処方を参照してください。','Profile only. See prescription for equation.')}</p>}
        <details open>
          <summary>{t('面の仕様','Surface data')}</summary>
          <label>{t('対象面','Surface')}<select value={face} onChange={e=>selectFace(Number(e.target.value))}>
            {lens.numbers.map((s,i)=><option key={i} value={i}>S{s}{i>0&&i<lens.materials.length?t(' 接合',' Cemented'):''}</option>)}
          </select></label>
          {field('radiusTolerance',t('半径公差','Radius tol.'))}{field('bevel',t('保護面取り','Bevel'))}
          {field('coating',t('コート','Coating'))}{field('form',t('3/ 面形状','3/ Form'))}
          {field('centre',t('4/ 偏心','4/ Centring'))}{field('defects',t('5/ 表面欠陥','5/ Defects'))}
        </details>
        <p>{t('寸法はmm。空欄は未指定です。公差に正の数だけを入力すると±を付けます。入力値は設計JSONに保存されます。断面と非球面式は設計に連動します。',
          'In mm. Blank fields are unspecified. Unsigned tolerances are symmetric. Entries are saved in the design JSON. Profiles and equations follow the prescription.')}</p>
      </div>
      <div key={idx} className="ld-scroll">
        {(fileError||error)&&<p role="alert">{fileError||error}</p>}
        {sheets[idx]&&<div className={zoom<0?'ld-fit':''}><Preview sheet={sheets[idx]} zoom={zoom}/></div>}
        {!r&&<p role="status">{t('断面を計算中…','Computing profiles…')}</p>}
      </div>
    </div>
  </>;
}

export default function LensDrawing() {
  const {context}=useSurfaceContext(true,true);
  const t=useLabel(),[id,choose]=useState('');
  const choices=useMemo(()=>context?lensChoices(context.group):[],[context?.group]);
  const lens=choices.find(c=>c.id===id)??choices[0];
  if(!context||!lens)return <p>{t('LDEにレンズを入力してください。','Enter a lens in the LDE.')}</p>;
  return <div className="ld-container"><div className="lens-print-pane">
    <label className="ld-choice">{t('出図対象','Lens')}
      <select value={lens.id} onChange={e=>choose(e.target.value)}>
        {choices.map(c=><option value={c.id} key={c.id}>
          {faceSpan(c)}　{c.materials.length>1?t(c.materials.length+'枚接合','Assembly'):t('単体','Single')}　{c.materials.join(' / ')}
        </option>)}
      </select>
    </label>
    <Editor key={JSON.stringify([context.config.id,lens.id])} lens={lens} config={context.config}/>
  </div></div>;
}
