import { useEffect, useState, useRef } from 'react';
import { coordinate, fringeCsv, type Interferogram } from '../../analysis/interferogram';
import { mapRamp, mapGradient, mapPixel } from '../shared/map-palette';
import { useMapPalette } from '../shared/use-map-palette';
import { useLabel } from '../ui/components/SurfaceControls';

const download = (name:string, url:string) => {
  const a=document.createElement('a');
  a.href=url; a.download=name; a.click();
};
const fmt = (v:number|null) => v == null ? '—' : String(+v.toFixed(6));

export function InterferogramView({data}:{data:Interferogram}) {
  const t=useLabel(), palette=useMapPalette();
  const [phase,setPhase]=useState(false);
  const {halfX,halfY,unit,waves,intensity,stepWaves,valid,minWaves,maxWaves,visibility}=data;
  const n=waves.length;
  const [index,setIndex]=useState([n>>1,n>>1]);
  const [i,j]=index;
  const ramp=mapRamp(palette==='auto' && !phase ? 'gray' : palette, phase?'signed':'intensity',minWaves,maxWaves);
  const low=phase?minWaves:0, high=phase?maxWaves:1;
  const grid=phase?waves:intensity;
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');
    if (!ctx) return;
    const pixels=ctx.createImageData(n,n);
    grid.forEach((row,y)=>row.forEach((value,x)=>{
      if (value!=null) mapPixel(ramp.bytes,pixels.data,4*((n-1-y)*n+x),high===low ? .5 : (value-low)/(high-low));
    }));
    ctx.putImageData(pixels,0,0);
  },[grid,n,ramp,low,high]);
  const csv=()=>{
    const url=URL.createObjectURL(new Blob([fringeCsv(data)],{type:'text/csv;charset=utf-8'}));
    download('interferogram.csv',url);
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  };
  const png=()=>{
    const image=canvas.current;
    if (!image) return;
    const copy=document.createElement('canvas');
    const scale=Math.max(1,Math.ceil(1000/n));
    copy.width=Math.round(n*scale*Math.min(1,halfX/halfY));
    copy.height=Math.round(n*scale*Math.min(1,halfY/halfX));
    const ctx=copy.getContext('2d')!;
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(image,0,0,copy.width,copy.height);
    download(phase?'opd.png':'interferogram.png',copy.toDataURL());
  };
  const label=unit==='mm'?'mm':t('規格化瞳','Normalized pupil');
  const cursor=(v:number)=>Math.max(0,Math.min(n-1,Math.floor(v*n)));
  return <div className="ig-view">
    <div className="scan-bar">
      <select aria-label={t('表示量','Quantity')} value={phase?'opd':'fringe'} onChange={e=>setPhase(e.target.value==='opd')}>
        <option value="fringe">{t('干渉縞','Interferogram')}</option><option value="opd">{t('光路差','OPD')} (λ)</option>
      </select>
      <span>{fmt(low)}</span><i className="ig-scale" style={{background:mapGradient(ramp)}}/><span>{fmt(high)}</span>
      <button type="button" onClick={png}>{t('PNG保存','Save PNG')}</button>
      <button type="button" onClick={csv}>{t('CSV保存','Save CSV')}</button>
    </div>
    {!phase && stepWaves>=.5 && <p role="status" className="ig-warning">{t('隣接点の位相差が0.5波長以上です。サンプリングを増やしてください。','Phase changes by at least half a wave per step. Increase sampling.')}</p>}
    <div className="ig-plot" style={{width:"min(100%, calc(48px + "+Math.min(650,halfX/halfY*530)+"px), calc(48px + "+Math.min(95,halfX/halfY*53)+"vh))"}}>
      <span>Y ±{fmt(halfY)} {label}</span>
      <canvas width={n} height={n} ref={canvas} aria-label={phase?'OPD':'Interferogram'}
        style={{aspectRatio:String(halfX/halfY),width:'min(100%, '+Math.min(650,halfX/halfY*530)+'px, '+Math.min(95,halfX/halfY*53)+'vh)'}}
        onPointerMove={e=>{
          const r=e.currentTarget.getBoundingClientRect();
          setIndex([cursor((e.clientX-r.x)/r.width),n-1-cursor((e.clientY-r.y)/r.height)]);
        }}/>
      <span>X ±{fmt(halfX)} {label}</span>
    </div>
    <output> X {fmt(coordinate(i,n,halfX))}　Y {fmt(coordinate(j,n,halfY))}　 OPD {fmt(waves[j][i])} λ　 I {fmt(intensity[j][i])}</output>
    <p>{t('有効点','Valid points')} {valid.toLocaleString()} / {(n*n).toLocaleString()}　PV {fmt(maxWaves-minWaves)} λ　{t('可視度','Visibility')} {fmt(visibility)}</p>
  </div>;
}
