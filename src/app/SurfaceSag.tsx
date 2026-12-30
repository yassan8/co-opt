import {mapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { displaySurfaceNumber, surfaceIdentity } from '../../data/optical-subsystems';
import { useSurfaceContext } from './SurfaceSession';
import { useLensTarget, selectLensTarget } from './configuration-lens-session';
import { faceType, typeLabel } from '../ui/components/SurfaceTypes';
import { useLabel } from '../ui/components/SurfaceControls';
import { saveSurfaceFile } from '../ui/components/SurfaceResults';
import { surfaceSagRequest } from '../analysis/surface-model.mjs';
import { surfaceCsv } from '../analysis/surface-csv.mjs';
import { runSurfaceWorker } from '../analysis/surface-worker-client.mjs';
import { executionReport, type Engine } from '../shared/execution';
import { ExecutionDetails } from './ExecutionPanel';
import { paintMap, section, type SagGrid, type ClearAperture } from './sag-plot';
import {ReliefSection} from './physical/ReliefPanel';
import type {OpticsTarget} from './physical/tools';
import './physical/physical.css';
import './surface-sag.css';

const divisions=[0,0.25,0.5,0.75,1];
function fmt(z:number|null,precision=10) {
  if(z==null)return '—';
  if(z===0)return '0';
  if(Math.abs(z)<1e-4||Math.abs(z)>=1e5)return z.toExponential(Math.min(precision-1,7)).replace(/\.?0+e/,'e');
  return String(+z.toPrecision(precision));
}

function pointLabel(z:number|null,t:ReturnType<typeof useLabel>,invalid:boolean) {
  return z!=null?fmt(z)+' mm':invalid?t('計算不能','Undefined'):t('開口外','Outside');
}

function HeightMap({grid:g,aperture}:{grid:SagGrid;aperture:ClearAperture}) {
  const t=useLabel();
  const {gridSize:n,xMm,yMm,minMm:lo,maxMm:hi}=g;
  const canvas=useRef<HTMLCanvasElement>(null);
  const [index,setIndex]=useState((n*n-1)/2);
  const name=useMapPalette();
  const ramp=useMemo(()=>mapRamp(name,lo<0&&hi>0?'signed':'intensity',lo,hi),[name,lo,hi]);
  useEffect(()=>{if(canvas.current)paintMap(canvas.current,g,aperture,ramp);},[g,aperture,ramp]);
  const i=index%n,j=Math.floor(index/n);
  const x=xMm[n-1],y=yMm[n-1];
  // Draw one millimetre equally long in both directions.
  const width=302*x/Math.max(x,y),height=302*y/Math.max(x,y);
  const left=201-width/2,top=170-height/2;
  const id=useId().replace(/:/g,'');
  const readout='X '+fmt(xMm[i],7)+'　Y '+fmt(yMm[j],7)+'　SAG '+pointLabel(g.sagMm[index],t,g.invalidIndices.includes(index));
  const clamp=(k:number)=>Math.max(0,Math.min(n-1,Math.round(k)));
  return <div className="sag-map">
    <svg viewBox="0 0 396 425" tabIndex={0} role="group" aria-label={t('SAG等高線図。矢印キーで格子点を選択','SAG contours. Use arrow keys to select a point')}
      onKeyDown={event=>{
        const offsets:Record<string,number[]>={ArrowRight:[1,0],ArrowLeft:[-1,0],ArrowUp:[0,1],ArrowDown:[0,-1]};
        const d=offsets[event.key];
        if(!d)return;
        event.preventDefault();
        setIndex(clamp(j+d[1])*n+clamp(i+d[0]));
      }}>
      <defs><linearGradient id={id}>{ramp.colors.map((v,k)=>k%5===0&&
        <stop key={k} offset={k/255} stopColor={hi===lo?ramp.colors[128]:v}/>)}</linearGradient></defs>
      <text x={left} y={top-6}>Y (mm)</text>
      <text x="201" y={top+height+33} textAnchor="middle">X (mm)</text>
      <rect className="sag-frame" x={left} y={top} width={width} height={height}/>
      <foreignObject x={left} y={top} width={width} height={height}>
        <canvas ref={canvas} width={960} height={960}/>
      </foreignObject>
      <g className="sag-origin">
        <path d={`M${left} 170h${width}M201 ${top}v${height}`}/>
      </g>
      {divisions.map(d=><g key={d}>
        {(width>=180||d===0||d===1)&&<text x={left+d*width} y={top+height+16} textAnchor="middle">{fmt((2*d-1)*x,4)}</text>}
        {(height>=100||d===0||d===1)&&<text x={left-7} y={top+(1-d)*height+4} textAnchor="end">{fmt((2*d-1)*y,4)}</text>}
      </g>)}
      <circle className="sag-point" cx={left+i*width/(n-1)} cy={top+height-j*height/(n-1)} r="3.2"/>
      <rect fill="transparent" x={left} y={top} width={width} height={height} style={{cursor:'crosshair'}}
        onPointerMove={inspect} onPointerDown={inspect}/>
      <text x="201" y="375" textAnchor="middle">SAG (mm)</text>
      <rect x="50" y="382" width="302" height="10" fill={`url(#${id})`}/>
      {hi===lo?<text x="201" y="409" textAnchor="middle">{fmt(lo,7)}</text>:
        Array.from({length:11},(_,l)=><g key={l}>
          <path className="sag-tick" d={`M${50+l*30.2} 392v${l%2?3:5}`}/>
          {l%2===0&&<text x={50+l*30.2} y="410" textAnchor="middle">{fmt(lo+(hi-lo)*l/10,4)}</text>}
        </g>)}
    </svg>
    <output aria-live="off">{readout}</output>
  </div>;

  function inspect(event:React.PointerEvent<SVGRectElement>){
    const r=event.currentTarget.getBoundingClientRect();
    const i=clamp((event.clientX-r.left)/r.width*(n-1));
    const j=clamp((r.bottom-event.clientY)/r.height*(n-1));
    setIndex(j*n+i);
  }
}

function Trace({grid:g,axis}:{grid:SagGrid;axis:'X'|'Y'}) {
  const t=useLabel();
  const points=section(g,axis);
  const [cursor,point]=useState<number>();
  const lo=g.minMm,hi=g.maxMm;
  const flat=hi===lo;
  const y=(z:number)=>flat?99:169-140*(z-lo)/(hi-lo);
  const x=(i:number)=>69+i*308/(points.length-1);
  let path='',pen=false;
  points.forEach(({z},i)=>{
    if(z!=null)path+=(pen?'L':'M')+x(i)+' '+y(z);
    pen=z!=null;
  });
  const title=axis==='X'?t('X断面  (Y = 0)','X section  (Y = 0)'):t('Y断面  (X = 0)','Y section  (X = 0)');
  const p=cursor!=null?points[cursor]:null;
  return <svg viewBox="0 0 402 212" role="img" className={'sag-trace sag-trace-'+axis} aria-label={title}
    onPointerLeave={()=>point(undefined)}>
    <text x="69" y="16" className="sag-trace-name">{title}</text>
    <text x="377" y="16" textAnchor="end">{p?fmt(p.at,6)+' / '+fmt(p.z,8):'SAG (mm)'}</text>
    <rect className="sag-frame" x="69" y="29" width="308" height="140"/>
    {divisions.map(d=>{
      const h=lo+d*(hi-lo);
      const i=d*(points.length-1);
      return <g key={d}>
        <path className="sag-grid" d={`M${x(i)} 29v140M69 ${169-140*d}h308`}/>
        {(!flat||d===0.5)&&<text x="60" y={173-140*d} textAnchor="end">{fmt(h,5)}</text>}
        <text x={x(i)} y="186" textAnchor="middle">{fmt(points[i].at,4)}</text>
      </g>;
    })}
    <text x="223" y="204" textAnchor="middle">{axis} (mm)</text>
    {lo<0&&hi>0&&<path className="sag-origin" d={'M69 '+y(0)+'h308'}/>}
    <path className="sag-profile" d={path}/>
    {points.map(({z},k)=>z!=null&&points[k-1]?.z==null&&points[k+1]?.z==null?
      <circle key={k} className="sag-point" cx={x(k)} cy={y(z)} r="2.5"/>:null)}
    {!path&&<text x="223" y="103" textAnchor="middle">{t('有効点なし','No valid points')}</text>}
    {cursor!=null&&p?.z!=null&&<circle className="sag-point" cx={x(cursor)} cy={y(p.z)} r="3"/>}
    <rect fill="transparent" x="69" y="29" width="308" height="140" style={{cursor:'crosshair'}}
      onPointerMove={event=>{
        const r=event.currentTarget.getBoundingClientRect();
        point(Math.round((event.clientX-r.left)/r.width*(points.length-1)));
      }}/>
  </svg>;
}

function Sections({grid:g}:{grid:SagGrid}) {
  const t=useLabel();
  const x=section(g,'X'), y=section(g,'Y');
  return <div className="sag-data">
    <table aria-label={t('SAG断面データ','SAG sections')}>
      <thead><tr><th>X (mm)</th><th>SAG (Y = 0) (mm)</th><th>Y (mm)</th><th>SAG (X = 0) (mm)</th></tr></thead>
      <tbody>{x.map((p,i)=><tr key={i}>{[p.at,p.z,y[i].at,y[i].z].map((v,k)=>
        <td key={k} title={v==null?undefined:String(v)}>{fmt(v,13)}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

type Reply={result:SagGrid;backend:Engine;webWorkersObserved?:number};
type Request=ReturnType<typeof surfaceSagRequest>;
function useSag(request:Request|null) {
  const [response,update]=useState<{request:Request;answer?:Reply;error?:string}>();
  useEffect(()=>{
    if(!request)return;
    const job=new AbortController();
    // Coalesce rapid surface edits, terminate the obsolete calculation and
    // never paint or export a result for a different prescription.
    const timer=setTimeout(async()=>{
      try{
        const answer=await runSurfaceWorker(request,job.signal) as Reply;
        if(!job.signal.aborted)update({request,answer});
      }catch(e){
        if(!job.signal.aborted)update({request,error:String(e)});
      }
    },80);
    return ()=>{clearTimeout(timer);job.abort();};
  },[request]);
  return response?.request===request?response:null;
}

export default function SurfaceSag({targetFace}:{targetFace?:OpticsTarget}={}) {
  const t=useLabel();
  const {context}=useSurfaceContext();
  const target=useLensTarget();
  const [size,resize]=useState(65);
  const [view,setView]=useState<'chart'|'table'|'relief'>('chart');
  const [saveError,setSaveError]=useState('');
  const {config,group}=context??{};
  const options=(group?.rows??[]).map((row,i)=>({row,i,id:surfaceIdentity(row)}))
    .filter(({row,i})=>i>0&&!/coord/i.test(String(row.surfType)));
  const selected=options.find(f=>f.id===target?.surfaceId&&group?.id===target.groupId);
  // Enter advances the LDE to the next row. Keep the initial face by default
  // so committing a radius edit does not silently change the measurement.
  const [follow,setFollow]=useState(false);
  const [fixed,setFixed]=useState(()=>options.find(o=>o.i===targetFace?.index)?.id??selected?.id??options[0]?.id);
  useEffect(()=>{
    const choice=options.find(o=>o.i===targetFace?.index);
    if(!choice)return;
    setFixed(choice.id);setFollow(false);
    setView(choice.row.physical?.diffraction?'relief':'chart');
  },[targetFace]);
  const face=(follow?selected:options.find(f=>f.id===fixed))??options[0];
  const {request,error}=useMemo(()=>{
    if(!face)return {request:null};
    try{return {request:surfaceSagRequest(face.row,face.i,size)};}
    catch(e){return {request:null,error:String(e)};}
  },[context,face?.i,size]);
  const reply=useSag(request);
  const data=reply?.answer;
  const g=data?.result;
  const message=error??reply?.error;
  const state=message?'failed':g?(g.invalidIndices.length?'partial':'completed'):request?'running':'idle';
  const report=executionReport('sagMap',state,data?[{
    stage:'Surface sag',engine:data.backend,webWorkersObserved:data.webWorkersObserved,
  }]:[]);
  const save=async()=>{
    if(!data||!config||!group||!face)return;
    setSaveError('');
    try{
      const text='\uFEFF'+[...surfaceCsv({result:data.result,conditions:{backend:data.backend},
        model:{configurationId:config.id}})].join('');
      await saveSurfaceFile('co-opt-S'+displaySurfaceNumber(group,face.i)+'-SAG-'+size+'.csv',text,'csv');
    }catch(e){setSaveError(String(e));}
  };
  return <div className="surface-sag">
    <div className="sag-toolbar">
      <label>{t('面','Surface')}
        <select value={face?.id??''} onChange={e=>{
          setFixed(e.target.value);
          if(follow&&group)selectLensTarget({groupId:group.id,surfaceId:e.target.value});
        }}>
          {group&&options.map(({row,i,id})=><option key={id} value={id}>
            S{displaySurfaceNumber(group,i)} · {typeLabel(faceType(row))}{row.comment?' · '+row.comment:''}
          </option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={follow} onChange={e=>{
        if(face)setFixed(face.id);
        setFollow(e.target.checked);
      }}/>{t('LDEに追従','Follow LDE')}</label>
      <label>{t('格子','Grid')}
        <select value={size} onChange={e=>resize(Number(e.target.value))}>
          {[33,65,129,257].map(s=><option key={s} value={s}>{s} × {s}</option>)}
        </select>
      </label>
      <div className="sag-mode">
        <button type="button" aria-pressed={view==='chart'} onClick={()=>setView('chart')}>{t('グラフ','Plots')}</button>
        <button type="button" aria-pressed={view==='table'} onClick={()=>setView('table')}>{t('断面データ','Sections')}</button>
        <button type="button" aria-pressed={view==='relief'} onClick={()=>setView('relief')}>{t('任意断面・段差','Section / relief')}</button>
      </div>
      <button type="button" disabled={!g||view==='relief'} onClick={save}>{t('全格子CSV','Grid CSV')}</button>
    </div>
    {view==='relief'&&group&&config&&face?<div className="po-workspace po-sag">
      <ReliefSection key={face.id} source={{config,rows:group.rows}} index={face.i}/>
    </div>:<>
    {face?.row.physical?.diffraction&&<p>{t('格子とCSVは基底面のSAGです。回折構造を含めるには「任意断面・段差」を選択してください。','The grid and CSV describe the base. Choose Section / relief to include diffraction steps.')}</p>}
    <ExecutionDetails report={report}/>
    {saveError&&<p role="alert">{saveError}</p>}
    {message?<p role="alert">{message}</p>:!face?
      <p>{t('逐次光学系の面を選択してください。','Select a sequential surface.')}</p>:null}
    {g&&<>
      <div className="sag-values">
        <span>{t('格子点の最小','Grid minimum')} <b>{fmt(g.minMm)} mm</b></span>
        <span>{t('最大','Maximum')} <b>{fmt(g.maxMm)} mm</b></span>
        <span>PV <b>{fmt(g.maxMm-g.minMm)} mm</b></span>
        <span>{t('有効点','Valid')} {g.validCount}</span>
      </div>
      {!!g.invalidIndices.length&&<p role="alert">{t('開口内で計算できない点','Undefined inside aperture')} {g.invalidIndices.length} · {g.firstIssue?.code} {g.firstIssue?.xyMm?.join(', ')} mm</p>}
      {view==='table'?<Sections grid={g}/>:<div className="sag-plots" key={g.surfaceId+'-'+size}>
        <HeightMap grid={g} aperture={request!.aperture}/>
        <div className="sag-traces"><Trace grid={g} axis="X"/><Trace grid={g} axis="Y"/></div>
      </div>}
    </>}
    </>}
  </div>;
}
