import {useEffect, useRef, useState} from 'react';
import type {ZernikeComparison} from '../../rust-wasm/ts/requirement-kernels';
import {mapGradient, mapPixel, type MapRamp} from '../shared/map-palette';
import {useLabel} from '../ui/components/SurfaceControls';
import {saveSurfaceFile} from '../ui/components/SurfaceResults';

const coord=(index:number,n:number)=>2*index/(n-1)-1;
const format=(x:number)=>x!==0 && Math.abs(x)<1e-4?x.toExponential(3):x.toFixed(6);
const uv=(x:number)=>Math.abs(x)<5e-5?'0.0000':x.toFixed(4);

function sample(data:ZernikeComparison,i:number) {
  const z=data.fitted[i];
  if(!Number.isFinite(z))return;
  const opd=data.grid[Math.floor(i/data.size)][i%data.size];
  if(opd==null || !Number.isFinite(opd)) return;
  return [opd,z,opd-z];
}

// Match the edge-inclusive grid used in the Rust fit. Array row zero is -Y,
// which goes at the bottom of the image. Blank cells stay transparent.
function WaveMap({data,mode,limit,ramp,hover,onPoint}:{
  data:ZernikeComparison;mode:number;limit:number;ramp:MapRamp;hover:number;onPoint:(i:number)=>void;
}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const n=data.size;
  useEffect(()=>{
    const ctx=ref.current?.getContext('2d');
    if(!ctx)return;
    const image=ctx.createImageData(n,n);
    for(let y=0;y<n;++y)for(let x=0;x<n;++x){
      const i=y*n+x, b=data.fitted[i];
      if(!Number.isFinite(b)) continue;
      const a=data.grid[y][x];
      if(a==null||!Number.isFinite(a)) continue;
      const value=mode===0?a:mode===1?b:a-b;
      mapPixel(ramp.bytes,image.data,4*((n-1-y)*n+x),limit?(1+value/limit)/2:.5);
    }
    ctx.putImageData(image,0,0);
  },[data,n,limit,ramp,mode]);
  return <div className="zf-pupil">
    <canvas width={n} height={n} ref={ref} onPointerMove={e=>{
      const r=e.currentTarget.getBoundingClientRect();
      const cell=(fraction:number)=>Math.min(n-1,Math.max(0,Math.floor(fraction*n)));
      onPoint((n-1-cell((e.clientY-r.top)/r.height))*n+cell((e.clientX-r.left)/r.width));
    }} onPointerLeave={e=>{if(e.pointerType==='mouse')onPoint(-1);}}/>
    {hover>=0&&<i style={{left:100*(hover%n+.5)/n+'%',top:100*(n-.5-Math.floor(hover/n))/n+'%'}}/>}
  </div>;
}

function csv(data:ZernikeComparison) {
  const {size:n,wave,field}=data;
  const rows=['field,wavelength_um,grid,ix,iy,pupil_x,pupil_y,opd_waves,fit_waves,residual_waves\r\n'];
  for(let j=0;j<n;++j){
    const line=[];
    for(let k=0;k<n;++k){
      const v=sample(data,j*n+k);
      if(v)line.push([field+1,wave,n,k,j,coord(k,n),coord(j,n),...v].join(',')+'\r\n');
    }
    rows.push(line.join(''));
  }
  return rows.join('');
}

export function ZernikeComparisonView({data,um,ramp}:{data:ZernikeComparison;um:boolean;ramp:MapRamp}){
  const t=useLabel();
  const [hover,setHover]=useState(-1);
  const [detail,setDetail]=useState(false);
  const [error,setError]=useState('');
  const scale=um?data.wave:1,unit=um?'µm':'λ';
  const full=Math.max(...data.stats.map(s=>s.peak));
  const names=[t('実波面','Traced OPD'),t('再構成波面','Reconstruction'),t('残差','Residual')];
  const current=sample(data,hover);
  const save=async()=>{
    setError('');
    try { await saveSurfaceFile('co-opt-zernike-wavefront.csv',csv(data),'csv'); }
    catch(e) {setError(e instanceof Error?e.message:String(e));}
  };
  return <div className="zf-compare">
    <div className="zf-legend">
      <span>{t('残差 ＝ 実波面 − 再構成波面','Residual = traced OPD − reconstruction')}</span>
      <label><input type="checkbox" checked={detail} onChange={e=>setDetail(e.target.checked)}/>
        {t('残差だけ自動スケール','Autoscale residual')}</label>
      <button type="button" onClick={save}>{t('波面CSV','Wavefront CSV')}</button>
    </div>
    {error&&<div role="alert">{error}</div>}
    <div className="zf-triad">
      {names.map((name,i)=>{
        const limit=detail && i===2?data.stats[2].peak:full;
        const {rms,pv}=data.stats[i];
        return <figure key={i} data-wave={['opd','fit','residual'][i]}>
          <figcaption>{name}</figcaption>
          <WaveMap data={data} mode={i} limit={limit} ramp={ramp} hover={hover} onPoint={setHover}/>
          <div className="zf-scale">
            <span style={{background:mapGradient(ramp)}}/>
            <span>±{+(limit*scale).toPrecision(4)} {unit}</span>
          </div>
          <dl>
            <dt>RMS</dt><dd data-waves={rms}>{format(rms*scale)}</dd>
            <dt>P-V</dt><dd data-waves={pv}>{format(pv*scale)}</dd>
          </dl>
          <output>{hover<0?'':current?format(current[i]*scale)+' '+unit:'—'}</output>
        </figure>;
      })}
    </div>
    <div className="zf-readout">
      {hover<0?<span>{t('波面を指すと同じ瞳位置の値を表示します。','Point to a sample to read all three values.')}</span>:
       <span>X = {uv(coord(hover%data.size,data.size))}　Y = {uv(coord(Math.floor(hover/data.size),data.size))}</span>}
      <span>{t('比較点','Compared')} {data.measured}　{t('入射瞳','Entrance pupil')} +X →　+Y ↑</span>
    </div>
    <p>{t('実波面は光線追跡によるOPDからピストンと傾きを除去。再構成には表の全係数を使用。空白は比較対象外です。',
            'The traced OPD has piston and tilt removed. Reconstruction includes all fitted coefficients. Blank samples are excluded.')}</p>
    {data.measured!==data.used&&<p>{t('比較にはフィットから除外された点も含みます。除外点数','Comparison includes points omitted from fitting. Omitted points')} {data.measured-data.used}</p>}
  </div>;
}
