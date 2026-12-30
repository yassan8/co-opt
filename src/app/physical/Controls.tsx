import {useState,useRef,useEffect,useSyncExternalStore,type ReactNode} from 'react';
import {NumberBox,useLabel,type Data} from '../../ui/components/SurfaceControls';
import {mapRamp,mapPixel,mapGradient,onMapChange,readMapPalette} from '../../shared/map-palette';
import {fmt,numericRows} from './model';

export function Fields({values,update,fields}:{values:Data;update:(patch:Data)=>void;fields:[string,string,string?][]}){
  return <div className="po-fields">{fields.map(([k,label,unit])=>
    <label key={k}><span>{label}{unit&&<small> ({unit})</small>}</span>
      <NumberBox label={label} value={values[k]} optional={values[k]==null} set={x=>update({[k]:x})}/></label>
  )}</div>;
}

export function Choice({label,value,items,set,disabled=false}:{disabled?:boolean;label:string;value:string|number;items:(string[]|readonly [string,string])[];set:(v:string)=>void}) {
  return <label className="po-choice"><span>{label}</span>
    <select disabled={disabled} aria-label={label} value={value} onChange={e=>set(e.target.value)}>{items.map(([key,text])=>
      <option key={key} value={key}>{text}</option>)}</select></label>;
}

export function Tick({label,on,set}:{label:string;on:boolean;set:(x:boolean)=>void}){
  return <label className="po-tick"><input type="checkbox" checked={on} onChange={e=>set(e.target.checked)}/>{label}</label>;
}

export function Metrics({rows}:{rows:[ReactNode,ReactNode][]}){
  return <dl className="po-values">{rows.map(([title,value],i)=><div key={i}><dt>{title}</dt><dd>{value}</dd></div>)}</dl>;
}

export function Block({title,tools,children}:{title:ReactNode;tools?:ReactNode;children:ReactNode}){
  return <section className="po-block"><header><h3>{title}</h3>{tools}</header>{children}</section>;
}
export function Matrix({label,columns,rows,set,max}:{label:string;columns:number;rows:number[][];set:(rows:number[][])=>void;max?:number}) {
  const t=useLabel();
  const [text,edit]=useState(''),[error,fail]=useState('');
  const raw=rows.map(r=>r.join(', ')).join('\n');
  useEffect(()=>{edit(raw);fail('');},[raw]);
  const load=()=>{
    try{set(numericRows(text,columns,max));fail('');}
    catch(e){fail((e as Error).message);}
  };
  return <details className="po-paste">
    <summary>{label} · {rows.length}</summary>
    <textarea rows={4} aria-label={label} value={text} onChange={e=>edit(e.target.value)} spellCheck={false}/>
    <div className="po-tools"><button onClick={load}>{t('表を反映','Use table')}</button>
      <button onClick={()=>{edit('');fail('');set([]);}}>{t('表を解除','Clear table')}</button>
      {error&&<span role="alert">{error}</span>}
      {!error&&text!==raw&&<span>{t('未反映','Pending')}</span>}
    </div>
  </details>;
}

type Line={name:string;color:string;values:(number|null)[];dashed?:boolean};
export const colors=['#1976d2','#dc6736','#17967c','#965cc9','#9a8739','#bb4174'];
export function Plot({x,series,xTitle,yTitle,limits,markers=[],height=232,onRead}:{
  x:number[];series:Line[];xTitle:string;yTitle:string;limits?:[number,number];markers?:number[];height?:number;onRead?:(v:number)=>void
}){
  const [at,pick]=useState<number>();
  const plot=useRef<SVGSVGElement>(null);
  const L=75,R=575,T=29,B=height-32;
  const min=x[0],max=x[x.length-1];
  let low=Infinity,high=-Infinity;
  for(const s of series)for(const v of s.values)if(v!=null&&Number.isFinite(v)){low=Math.min(low,v);high=Math.max(high,v);}
  if(!Number.isFinite(low)||!x.length)return <p>—</p>;
  if(limits)[low,high]=limits;
  if(high<=low){const w=Math.abs(low)*.04||1;high+=w;low-=w;}
  const X=(u:number)=>min===max?(L+R)/2:L+(R-L)*(u-min)/(max-min);
  const Y=(v:number)=>B-(B-T)*(v-low)/(high-low);
  const curr=at!=null&&at<x.length?at:undefined;
  const path=(s:Line)=>{
    let line='',connected=false;
    for(let i=0;i<x.length;i++){
      const v=s.values[i];
      if(v==null||!Number.isFinite(v)){connected=false;continue;}
      line+=(connected?'L':'M')+X(x[i]).toFixed(3)+' '+Y(v).toFixed(3);
      connected=true;
    }
    return line;
  };
  const nearest=(e:{clientX:number;clientY:number})=>{
    const m=plot.current?.getScreenCTM();if(!m)return;
    const pos=new DOMPoint(e.clientX,e.clientY).matrixTransform(m.inverse()).x;
    if(pos<L||pos>R)return;
    let a=0,b=x.length-1;
    while(b-a>1){const j=(a+b)>>1;if(X(x[j])<pos)a=j;else b=j;}
    return Math.abs(X(x[a])-pos)<Math.abs(X(x[b])-pos)?a:b;
  };
  return <figure className="po-plot">
    <svg ref={plot} role="img" aria-label={yTitle+' / '+xTitle} viewBox={'0 0 602 '+height}
      onPointerLeave={()=>pick(undefined)} onPointerMove={e=>pick(nearest(e))}
      onClick={e=>{if(e.currentTarget.closest('fieldset:disabled'))return;const i=nearest(e);if(i!=null)onRead?.(x[i]);}}>
      <text x={L} y="16">{yTitle}</text><text x={R} y="16" textAnchor="end">{xTitle}</text>
      {[0,1,2,3,4].map(k=><g key={k}>
        <line className="po-gridline" x1={L} x2={R} y1={T+(B-T)*k/4} y2={T+(B-T)*k/4}/>
        <text x={L-7} y={T+(B-T)*k/4+4} textAnchor="end">{fmt(high-(high-low)*k/4,4)}</text>
        {(max>min||k===2)&&<>
        <line className="po-gridline" y1={T} y2={B} x1={L+(R-L)*k/4} x2={L+(R-L)*k/4}/>
        <text y={B+19} x={L+(R-L)*k/4} textAnchor="middle">{fmt(min+(max-min)*k/4,4)}</text></>}
      </g>)}
      {markers.filter(v=>v>min&&v<max).map((m,i)=><line key={i} x1={X(m)} x2={X(m)} y1={T} y2={B} stroke="currentColor" opacity=".5" strokeDasharray="3 4"/>)}
      {series.map(s=>x.length===1?<circle key={s.name} cx={X(x[0])} cy={Y(s.values[0]??0)} r="3" fill={s.color}/>:
        <path key={s.name} d={path(s)} stroke={s.color} vectorEffect="non-scaling-stroke" strokeDasharray={s.dashed?'5 4':undefined} strokeWidth="1.45" fill="none"/>)}
      {curr!=null&&<line stroke="currentColor" strokeWidth=".8" y1={T} y2={B} x1={X(x[curr])} x2={X(x[curr])}/>}
    </svg>
    <figcaption>{curr!=null&&<span>{fmt(x[curr])}</span>}{series.map(s=><span key={s.name}><b style={{borderColor:s.color,borderStyle:s.dashed?'dashed':'solid'}}/>
      {s.name}{curr!=null?' '+fmt(s.values[curr]??undefined):''}</span>)}</figcaption>
  </figure>;
}
export function Raster({width,height,nx,ny,values,label,units,signed=false,roi=1,log=false,nodes=false,scaleMax}:{
  width:number;height:number;nx:number;ny:number;values:number[];label:string;units:string;
  signed?:boolean;roi?:number;log?:boolean;nodes?:boolean;scaleMax?:number
}){
  const t=useLabel();
  const ref=useRef<HTMLCanvasElement>(null);
  const [at,pick]=useState<number>();
  const name=useSyncExternalStore(onMapChange,readMapPalette);
  const ramp=mapRamp(name,signed?'signed':'intensity');
  const max=(scaleMax??values.reduce((p,x)=>Math.max(p,Math.abs(x)),0))||1;
  useEffect(()=>{
    const ctx=ref.current?.getContext('2d');if(!ctx)return;
    const pixels=ctx.createImageData(nx,ny);
    values.forEach((v,i)=>{
      const u=signed?(v/max+1)*.5:log?Math.log1p(9999*v/max)/Math.log(1e4):v/max;
      mapPixel(ramp.bytes,pixels.data,4*i,u);
    });
    ctx.putImageData(pixels,0,0);
  },[values,nx,ny,max,signed,log,ramp]);
  const dx=width/(nx-(nodes?1:0)),dy=height/(ny-(nodes?1:0));
  const active=at!=null&&at<values.length?at:null;
  return <figure className="po-raster">
    <div style={{width:'min(100%, '+Math.min(1000,330*width/height)+'px)',aspectRatio:width+' / '+height}}>
      <canvas ref={ref} width={nx} height={ny} aria-label={label} role="img"
        onPointerLeave={()=>pick(undefined)}
        onPointerMove={e=>{const r=e.currentTarget.getBoundingClientRect();
          const x=Math.floor(nx*(e.clientX-r.left)/r.width),y=Math.floor(ny*(e.clientY-r.top)/r.height);
          pick(x>=0&&y>=0&&x<nx&&y<ny?y*nx+x:undefined);}}/>
      {roi<1&&<i style={{inset:((1-roi)*50)+'%'}}/>}
    </div>
    <div className="po-ramp"><span>{signed?fmt(-max,4):0}</span><b style={{background:mapGradient(ramp)}}/><span>{fmt(scaleMax??max,4)}</span></div>
    <figcaption>{active==null?fmt(width)+' × '+fmt(height)+' '+units+' · '+label+(log?' · log':''):
      'X '+fmt(dx*(active%nx-(nx-1)/2))+'   Y '+fmt(dy*((ny-1)/2-Math.floor(active/nx)))+' '+units+' · '+label+' '+fmt(values[active])}
      {roi<1&&' · '+t('枠内が集計範囲','Frame marks the ROI')}</figcaption>
  </figure>;
}
