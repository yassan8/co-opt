import { useEffect,useLayoutEffect,useRef,useState, type PointerEvent } from 'react';
import { type DiagramMetric, type DiagramResult, diagramMetrics, diagrams } from '../../../data/curve-operand-definitions';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { getUiLanguage,uiText as t } from '../../shared/ui-language';
import { lensProjectRevision } from '../../app/configuration-lens-session';
import './DiagramTarget.css';

const name=(key:DiagramMetric)=>getUiLanguage()==='ja'?diagrams[key].ja:diagrams[key].name;
const fmt=(n:number)=>Number.isFinite(n)?String(Number(n.toPrecision(6))):'—';
const round=(n:number)=>Number(n.toPrecision(4));
const number=(s:string)=>s.trim()?Number(s):NaN;
const normalized=(value:number)=>Math.min(1,Math.max(0,value));
type Props = { save:(row:Record<string,unknown>)=>void; close:()=>void };

function DiagramPlot({metric,points,at,target,value,pick}:{
  metric:DiagramMetric;points:[number,number][];at:number;target:number;value:number;
  pick:(coordinate:number,target:number)=>void;
}){
  const size=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(360);
  useLayoutEffect(()=>{
    const resize=new ResizeObserver(([e])=>setWidth(Math.max(240,e.contentRect.width)));
    resize.observe(size.current!);
    return ()=>resize.disconnect();
  },[]);
  const fan=diagrams[metric].driver==='fan', both=metric==='TA_M_AT';
  const start=both?-1:0;
  const span=Math.max(...points.map(([,y])=>Number.isFinite(y)?Math.abs(y):0),1e-6);
  const magnitude=10**Math.floor(Math.log10(span));
  const limit=Math.ceil(1.08*span/magnitude*2)*magnitude/2;
  const h=width<430?242:310;
  const left=fan?62:41,right=width-18,top=17,bottom=h-32;
  const pos=(coordinate:number,ordinate:number):[number,number]=>{
    const u=(coordinate-start)/(1-start),v=0.5+0.5*ordinate/limit;
    return [left+(right-left)*(fan?u:v),bottom-(bottom-top)*(fan?v:u)];
  };
  function select(e:PointerEvent<SVGSVGElement>){
    if(!e.isPrimary || (e.type==='pointermove'&&!e.currentTarget.hasPointerCapture(e.pointerId)))return;
    const rect=e.currentTarget.getBoundingClientRect();
    const x=normalized(((e.clientX-rect.left)*width/rect.width-left)/(right-left));
    const y=normalized((bottom-(e.clientY-rect.top)*h/rect.height)/(bottom-top));
    const ordinate=((fan?y:x)*2-1)*limit;
    pick(Math.round((start+(fan?x:y)*(1-start))*1000)/1000, Math.abs(ordinate)<limit*0.025?0:round(ordinate));
  }
  let pen=false;
  const d=points.map(([u,v])=>{
    if(!Number.isFinite(v)){pen=false;return '';}
    const cmd=pen?'L':'M'; pen=true;
    return cmd+pos(u,v).join(' ');
  }).join(' ');
  const [tx,ty]=pos(at,target),[cx,cy]=pos(at,value);
  const ticks=[0,0.25,0.5,0.75,1];
  const tick=(r:number,axis:boolean)=>axis?fmt(start+r*(1-start)):fmt((2*r-1)*limit);
  return <div ref={size} className="diagram-plot">
    <svg viewBox={'0 0 '+width+' '+h} role="img" aria-label={name(metric)}
      onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);select(e);}} onPointerMove={select}>
      {ticks.map(r=>{
        const x=left+r*(right-left),y=bottom-r*(bottom-top);
        return <g key={r}>
          <path d={'M'+x+' '+top+'V'+bottom+' M'+left+' '+y+'H'+right} className="diagram-grid"/>
          <text x={x} y={bottom+19} textAnchor={r===1?'end':r===0?'start':'middle'}>{tick(r,fan)}</text>
          <text x={left-6} y={y+4} textAnchor="end">{tick(r,!fan)}</text>
        </g>;
      })}
      <path className="diagram-zero" d={fan?'M'+left+' '+(top+bottom)/2+'H'+right:'M'+(left+right)/2+' '+top+'V'+bottom}/>
      <path d={d} stroke="var(--ui-link,#135cb5)" strokeWidth="2" fill="none"/>
      {Number.isFinite(value) && <circle cx={cx} cy={cy} r="4" fill="var(--ui-link,#135cb5)"/>}
      {Number.isFinite(tx)&&Number.isFinite(ty)&&tx>=left&&tx<=right&&ty>=top&&ty<=bottom &&
        <g stroke="var(--diagram-target)" strokeWidth="1.75" fill="none">
          <circle cx={tx} cy={ty} r="6"/>
          <path d={'M'+(tx-10)+' '+ty+'h20 M'+tx+' '+(ty-10)+'v20'}/>
        </g>}
    </svg>
  </div>;
}

export function DiagramTarget({close,save}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [config]=useState(getActiveConfiguration);
  const [metric,setMetric]=useState<DiagramMetric>('SA_AT');
  const [wave,setWave]=useState('PRIMARY');
  const [field,setField]=useState(String(Math.max(1,config.object?.length||0)));
  const [coordinate,setCoordinate]=useState('0.5');
  const [target,setTarget]=useState('0');
  const [op,setOp]=useState('=');
  const [tol,setTol]=useState('0');
  const [error,setError]=useState('');
  const [curve,setCurve]=useState<DiagramResult>();
  const [revision,setRevision]=useState(lensProjectRevision);
  const {driver,unit}=diagrams[metric];
  const fan=driver==='fan';
  const param1=wave==='PRIMARY'?'':wave,param2=fan?field:'';
  const configId=String(config.id);
  const axis=driver==='field'?t('Normalized field'):t('Normalized pupil');
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    let current=true;
    setError('');setCurve(undefined);
    const editor=window.meritFunctionEditor;
    const at=lensProjectRevision();
    void (async()=>{
      try{
        const diagram=await editor.requirementDiagram({operand:metric,param1,param2,param3:0.5,configId});
        if(!diagram.points?.some((p:[number,number])=>Number.isFinite(p[1])))throw Error('No finite rays');
        if(current){setCurve(diagram);setRevision(at);}
      }catch{
        if(current)setError(t('Could not trace this curve. Check the lens, wavelength and field.'));
      }
    })();
    return ()=>{current=false;};
  },[metric,param1,param2,configId]);
  const at=number(coordinate);
  const current=curve && Number.isFinite(at)?curve.at(at):NaN;
  const valid=curve && Number.isFinite(current) && Number.isFinite(number(target)) && number(tol)>=0 && Number.isFinite(number(tol));
  const commit=()=>{
    if(!valid)return;
    if(revision!==lensProjectRevision()||String(getActiveConfiguration().id)!==configId){
      setError(t('The configuration changed. Reopen the diagram.'));return;
    }
    save({configId,operand:metric,op,enabled:true,weight:1,sqpRole:op==='='?'objective':'constraint',
      fieldScope:fan?field:'DEFAULT',wavelengthScope:wave,param1:'',param2,param3:coordinate,
      target:number(target),tol:number(tol),current:null,status:'Pending'});
  };
  return <dialog className="diagram-target" ref={dialog} aria-label={t('Target on diagram')} onCancel={close}>
    <form onSubmit={e=>{e.preventDefault();commit();}}>
      <header><strong>{t('Target on diagram')}</strong><button type="button" aria-label={t('Close')} onClick={close}>×</button></header>
      <div className="diagram-controls">
        <label className="diagram-name">{t('Aberration')}<select value={metric} onChange={e=>{
          const key=e.target.value as DiagramMetric;
          if(key===metric)return;
          setMetric(key);setCurve(undefined);setTarget('0');setCoordinate('0.5');setTol('0');
        }}>{diagramMetrics.map(key=><option key={key} value={key}>{name(key)}</option>)}</select></label>
        <label>{t('Wavelength')}<select value={wave} onChange={e=>{if(wave!==e.target.value){setWave(e.target.value);setCurve(undefined);}}}>
          <option value="PRIMARY">{t('Primary wavelength')}</option>
          {(config.source??[]).map((r,i)=><option key={i} value={String(i+1)}>{i+1} · {fmt(Number(r.wavelength)*1000)} nm</option>)}
        </select></label>
        {fan&&<label>{t('Field')}<select value={field} onChange={e=>{if(field!==e.target.value){setField(e.target.value);setCurve(undefined);}}}>
          {(config.object??[]).map((r,i)=><option key={i} value={String(i+1)}>{i+1} · {r.yHeightAngle??r.yHeight??r.y} {String(r.position).toLowerCase()==='angle'?'°':'mm'}</option>)}
        </select></label>}
      </div>
      <p className="diagram-coords">{fan?axis:name(metric)+' ('+unit+')'} →　{fan?name(metric)+' ('+unit+')':axis} ↑</p>
      {curve?<DiagramPlot metric={metric} points={curve.points} at={at} target={number(target)} value={current}
        pick={(x,y)=>{setCoordinate(String(x));setTarget(String(y));}}/>:
        <div role="status" className="diagram-placeholder">{error||t('Calculating…')}</div>}
      <output><span>{t('Current')}　{fmt(current)} {unit}</span><span>{t('Target')}　{fmt(number(target))} {unit}</span></output>
      <div className="diagram-values">
        <label>{axis}<input value={coordinate} onChange={e=>setCoordinate(e.target.value)}/></label>
        <label>{t('Comparison')}<select value={op} onChange={e=>setOp(e.target.value)}><option>=</option><option value="<=">≤</option><option value=">=">≥</option></select></label>
        <label>{t('Target')} ({unit})<input value={target} onChange={e=>setTarget(e.target.value)}/></label>
        <label>{t('Tolerance')} ({unit})<input value={tol} onChange={e=>setTol(e.target.value)}/></label>
      </div>
      <p role="status">{curve && error?error : curve && !Number.isFinite(current)?t('Missing ray at this coordinate. Choose a point on the trace.'):
        metric==='COMA_AT'?t('Even component of the meridional fan, including higher orders.') :
        driver==='field'?t('1 is the maximum field. Select a target or enter the values.') : t('Select a point on the diagram or enter the values.')}</p>
      <footer><button type="button" onClick={close}>{t('Cancel')}</button>
        <button type="submit" disabled={!valid || !!error}>{t('Add requirement')}</button></footer>
    </form>
  </dialog>;
}
