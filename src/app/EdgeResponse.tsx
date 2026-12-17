import {useEffect, useState} from 'react';
import {getUiLanguage} from '../shared/ui-language';
import {runSurfaceWorker} from '../analysis/surface-worker-client.mjs';
import {saveSurfaceFile} from '../ui/components/SurfaceResults';
import {ISO_EDGE_TILT_DEG} from './iso12233-target';
import type {ImageSimulationImage} from './image-simulation-model';
import './EdgeResponse.css';

type Axis='X'|'Y';
type Edge={
  sfr:number[];
  sfr50:number|null;
  sfr10:number|null;
  nyquist:number;
  slope:number;
  fitErrorPx:number;
};
type Reading={axis:Axis;edge?:Edge;backend?:string;error?:string};
type Props={source:ImageSimulationImage;image:ImageSimulationImage|null;pitchX?:number;pitchY?:number};
const axes:Axis[]=['X','Y'];

// Two isolated positive half-axes of the central four-cycle star. X varies
// across the near-vertical edge. Y uses a transposed near-horizontal ROI.
function patch({width:w,height:h,rgba}:ImageSimulationImage, axis:Axis){
  const tilt=Math.tan(ISO_EDGE_TILT_DEG*Math.PI/180);
  const width=2*Math.floor(.034*w),height=2*Math.floor(.043*h);
  const offset=Math.round(.11*h);
  const left=Math.round(w/2+(axis==='X'?-1:1)*offset*tilt)-width/2;
  const top=Math.round(h/2)+offset-height/2;
  const rgb=new Array<number>(3*width*height);
  for(let y=0,i=0;y<height;y++)for(let x=0;x<width;x++){
    const p=4*(axis==='X'?(y+top)*w+x+left:(x+left)*w+y+top);
    rgb[i++]=rgba[p];rgb[i++]=rgba[p+1];rgb[i++]=rgba[p+2];
  }
  return {op:'edgeSfr',version:1,width,height,rgb};
}

function useEdges(image:ImageSimulationImage|null) {
  const [state,set]=useState<{image:ImageSimulationImage;values:Reading[]}>();
  useEffect(()=>{
    if(!image){set(undefined);return;}
    const c=new AbortController();
    void (async()=>{
      const values:Reading[]=[];
      for(const axis of axes){
        try{
          const {backend,result}=await runSurfaceWorker(patch(image,axis),c.signal) as {backend:string;result:Edge};
          values.push({axis,backend,edge:result});
        }catch(e){
          if(c.signal.aborted)return;
          values.push({axis,error:(e as Error).message});
        }
      }
      if(!c.signal.aborted)set({image,values});
    })();
    return ()=>c.abort();
  },[image]);
  return state?.image===image ? state?.values : undefined;
}

function csv(input:Reading[],output:Reading[],height:number,px?:number,py?:number){
  const rows=['frame,axis,cycles_per_pixel,lw_per_ph,lp_per_mm,e_sfr,sfr50_cpp,sfr10_cpp,sfr_nyquist,slope,edge_fit_rms_px'];
  for(const [frame,values] of [['source',input],['simulated',output]] as const)for(const {axis,edge} of values){
    if(!edge)continue;
    const {slope,sfr,sfr50,sfr10,nyquist,fitErrorPx}=edge;
    const scale=px&&py?1000*(axis==='X'?Math.hypot(1/px,slope/py):Math.hypot(slope/px,1/py))/Math.hypot(1,slope):null;
    sfr.forEach((v,k)=>{
      const f=.5*k/(sfr.length-1);
      rows.push([frame,axis,f,2*height*f,scale!=null?f*scale:'',v,sfr50,sfr10,nyquist,slope,fitErrorPx].join(','));
    });
  }
  return rows.join('\r\n')+'\r\n';
}

export function EdgeResponse({source,image,pitchX,pitchY}:Props){
  const original=useEdges(source),detector=useEdges(image);
  const current=image?detector:original;
  const ja=getUiLanguage()==='ja';
  const [problem,report]=useState('');
  const labels=ja?['原図','結像']:['Source','Image'];
  const unit=(v:number|null)=>v===null?'—':(2*v*source.height).toFixed(0);
  const frames=[original,detector];
  const engine=current?.find(v=>v.backend)?.backend;
  const save=async()=>{
    if(!original)return;
    try{
      report('');
      await saveSurfaceFile('co-opt-esfr.csv',csv(original,detector??[],source.height,pitchX,pitchY),'csv');
    }catch(e){report((e as Error).message);}
  };
  return <details className="esfr-panel">
    <summary>
      <strong>{ja?'中央の傾斜エッジ':'Central slanted edges'}</strong>
      <span>{labels[image?1:0]} · SFR50</span>
      <span>{current?current.map(v=>v.axis+' '+(v.edge?unit(v.edge.sfr50):'×')).join('  /  ')+' LW/PH':'…'}</span>
    </summary>
    <div className="esfr-data">
      <table><thead><tr>
        <th>{ja?'中央':'Centre'}</th><th>SFR50</th><th>SFR10</th><th>SFR @ 0.5 cy/px</th>
      </tr></thead><tbody>
        {frames.map((values,i)=>values?.map(({axis,edge,error})=><tr key={i+axis} data-frame={i?'image':'source'} data-axis={axis}>
          <th scope="row"><i className={'edge-'+axis} data-frame={i}/>{labels[i]} {axis}</th>
          {edge?<><td>{unit(edge.sfr50)}</td><td>{unit(edge.sfr10)}</td><td>{edge.nyquist.toFixed(3)}</td></>
            :<td colSpan={3} title={error}>{ja?'測定不可':'Unavailable'} · {error?.split(' / ')[0]}</td>}
        </tr>))}
      </tbody></table>
      <svg viewBox="0 0 316 134" role="img" aria-label="e-SFR">
        {[0,.5,1].map(v=><g key={v}>
          <path d={`M29 ${108-88*v} H298`} fill="none" stroke="currentColor" opacity=".2"/>
          <text x="23" y={112-88*v} textAnchor="end">{v}</text>
          <text x={29+269*v} y="126" textAnchor="middle">{v/2}</text>
        </g>)}
        <text x="29" y="12">SFR</text><text x="235" y="126">cy/px</text>
        {frames.map((values,i)=>values?.map(({axis,edge})=>edge&&<polyline key={i+axis} className={'edge-'+axis}
          fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray={i?'none':'5 4'}
          points={edge.sfr.map((v,k)=>(29+269*k/(edge.sfr.length-1))+','+(108-88*v)).join(' ')}/>))}
      </svg>
      <div>
        <button type="button" disabled={!original||!current?.some(v=>v.edge)} onClick={save}>e-SFR CSV</button>
        {engine&&<span>{engine==='native-rust'?'Native Rust':'Rust-WASM'}</span>}
        {problem&&<span role="alert">{problem}</span>}
      </div>
    </div>
    <p>{ja?'単位は画面高当たりの線幅数（LW/PH）。破線は原図の画素、実線は結像結果です。— はナイキストまでに閾値に達しなかったことを示します。設計比較用の値です。':
    'SFR50 and SFR10 in line widths per picture height (LW/PH). Dashed curves use the sampled source, solid curves use the simulated image. — means no crossing by Nyquist. For design comparison.'}</p>
  </details>;
}
