import {mapGradient,mapPixel,mapRamp,type MapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import { AnalysisRunButton } from './AnalysisRunButton';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, currentExecution } from '../shared/execution';
import { useEffect, useRef, useState } from 'react';
import { calculateImageSpaceDiffractionParams, getRefractiveIndex } from '../../raytracing/core/ray-paraxial';
import { mtfSpectrum } from '../../evaluation/pupil-transfer';
import { displayColour, onPaletteChange, readPalette } from '../shared/optical-palette';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText as t } from '../shared/ui-language';
import { getBestAnalysisWindow, getRowsFromWindow, safeCall } from './analysis-rows';
import { useSamplingDefault } from './AnalysisSamplingDefaults';
import { ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import {desktopKernels} from '../desktop/ipc/kernel-runtime';
import {illuminationSeries, type IlluminationRequest} from '../../analysis/illumination-series';
import './IlluminationPage.css';

type Curve = { step:number; radiusMm:number | null; percent:number[]; centreVsDesign:number };
type Result = Omit<IlluminationRequest, 'lines'> & {
  spectrum: {wavelength:number; weight:number}[];
  series: Curve[];
  apertureFallback: boolean;
  fNumber: number | null;
  aspect: number;
};
const names = ['Current aperture','1 stop down','2 stops down'];
const mm = (x:number) => Number(x.toFixed(4)).toString();
const pct = (x:number) => x.toFixed(1) + '%';
const ev = (x:number) => (x === 0 ? '−∞' : Math.log2(x/100).toFixed(2)) + ' EV';
function interpolate(values:number[], fraction:number) {
  const x = Math.min(1,Math.max(0,fraction))*(values.length-1);
  const i = Math.min(Math.floor(x),values.length-2);
  return values[i]+(x-i)*(values[i+1]-values[i]);
}

function inputs(height:string, points:number, samples:number, mode:string, ratio:string) {
  const editor = safeCall(() => window.parent !== window &&
    typeof (window.parent as any).getActiveConfiguration === 'function' ? window.parent : null, null);
  const {opticalSystemRows:all, objectRows, sourceRows} = getRowsFromWindow(editor ?? getBestAnalysisWindow());
  const type = (r:any) => String(r['object type'] || r.object || '').trim().toLowerCase();
  const image = all.findIndex(r => type(r) === 'image');
  if (image<2) throw Error('An image surface is required.');
  const rows = all.slice(0,image+1);
  const sensor = rows[image];
  // A radial curve cannot describe decenter, tilt or a non-circular pupil.
  if (rows.some(row => ['decenterX','decenterY','tiltX','tiltY'].some(key =>
    Math.abs(Number(row[key] ?? row.parameters?.[key] ?? 0))>1e-10))) {
    throw Error('Use centred refracting optics with circular apertures.');
  }
  const half = (r:any) => Math.min(...[Number(r.__cooptActualSemidia ?? r.semidia), Number(r.aperture)/2]
    .filter(v => v>0 && Number.isFinite(v)));
  const rectangular = /rect|square/i.test(sensor.apertureShape ?? '') && sensor.semiX>0 && sensor.semiY>0;
  const aspect = ratio === 'auto' ? (rectangular ? sensor.semiX/sensor.semiY : 1.5) : Number(ratio);
  const heightLimit = rectangular ? Math.min(sensor.semiX/aspect, sensor.semiY)*Math.hypot(aspect,1) : half(sensor);
  const fieldMax = Math.max(0,...objectRows.filter(r=>r.enabled!==false && /^imageheight$/i.test(r.position))
    .map(r=>Math.hypot(Number(r.xHeightAngle ?? r.xHeight ?? 0),Number(r.yHeightAngle ?? r.yHeight ?? 0))).filter(Number.isFinite));
  const corner = height.trim() ? Number(height) : fieldMax || heightLimit;
  if (!Number.isFinite(corner) || corner<=0) throw Error('Specify a positive corner height.');
  if (corner>heightLimit + 1e-6) throw Error('The frame exceeds the image aperture.');
  if (!Number.isInteger(points) || points<3 || points>101) throw Error('Field samples must be between 3 and 101.');
  const stops = rows.filter(r=>['stop','sto'].includes(type(r)));
  const radius = stops.length===1 ? half(stops[0]) : Infinity;
  const stopRadius = Number.isFinite(radius) ? radius : null;
  const source = sourceRows.filter(r=>r.enabled!==false);
  const primary = source.find(r=>r.primary===true || /primary/i.test(r.primary)) ?? source[0];
  let spectrum;
  try {
    spectrum = mtfSpectrum(source,mode==='all' ? 'all' : Number(primary?.wavelength));
  } catch { throw Error('Set a positive wavelength and weight.'); }
  // Nominal working F-number is only a label. Real pupil clipping is integrated in Rust.
  const f = stopRadius && calculateImageSpaceDiffractionParams(rows,Number(primary?.wavelength))?.fNumberWorking;
  const fNumber = Number.isFinite(f) && f>0 ? f : null;
  const heights = Array.from({length:points},(_,i)=>corner*i/(points-1));
  const lines = spectrum.map(line=>({...line, rows: JSON.stringify(rows.map(row=>({
    ...row, __cooptResolvedRindex:getRefractiveIndex(row,line.wavelength),
  })))}));
  return {request:{lines, heights, samples, stopRadius},
    info:{spectrum, samples, heights, stopRadius, aspect, fNumber, apertureFallback:!height.trim() && !fieldMax}};
}

function Screen({curve, aspect, select,ramp}:{ramp:MapRamp|null;curve:Curve; aspect:number; select:(f:number)=>void}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current!;
    const ctx=canvas.getContext('2d')!;
    const {width,height}=canvas;
    const image=ctx.createImageData(width,height);
    const diagonal=Math.hypot(width-1,height-1);
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const r=Math.hypot(2*x-width+1,2*y-height+1)/diagonal;
      const v=interpolate(curve.percent,r)/100;
      if(ramp){mapPixel(ramp.bytes,image.data,(y*width+x)*4,v);continue;}
      const grey=255*(v<=0.0031308 ? 12.92*v : 1.055*Math.pow(v,1/2.4)-0.055);
      const i=(y*width+x)*4;
      image.data[i]=image.data[i+1]=image.data[i+2]=grey;
      image.data[i+3]=255;
    }
    ctx.putImageData(image,0,0);
  },[curve,aspect,ramp]);
  return <canvas ref={ref} width={Math.round(720*Math.min(1,aspect))} height={Math.round(720/Math.max(1,aspect))}
    aria-label={t('Screen brightness')} role="img" onPointerMove={e=>{
      const r=e.currentTarget.getBoundingClientRect();
      select(Math.hypot(2*(e.clientX-r.left)-r.width,2*(e.clientY-r.top)-r.height)/Math.hypot(r.width,r.height));
    }} onPointerLeave={()=>select(1)}/>;
}

function Comparison({data}:{data:Result}) {
  const [active,setActive]=useState(0);
  const [position,setPosition]=useState(1);
  const [palette,setPalette]=useState(()=>readPalette('analysis'));
  useEffect(()=>onPaletteChange('analysis',()=>setPalette(readPalette('analysis'))),[]);
  const {series, heights, aspect}=data;
  const max=heights[heights.length-1];
  const name=useMapPalette();
  const [white,setWhite]=useState(name==='auto');
  useEffect(()=>setWhite(name==='auto'),[name]);
  const ramp=white?null:mapRamp(name,'intensity');
  const current=series[active];
  const limit=Math.ceil(Math.max(100,...series.flatMap(c=>c.percent))/25)*25;
  const colour=(i:number)=>displayColour(palette,i) ?? ['#175bcc','#c4580b','#00826b'][i];
  const x=(f:number)=>46+368*f, y=(p:number)=>204-184*p/limit;
  const here=interpolate(current.percent,position);
  const end=current.percent[current.percent.length-1];
  const setFraction=(f:number)=>setPosition(Math.max(0,Math.min(f,1)));
  return <>
    <nav aria-label={t('Stop radius')}>{series.map((c,i)=>
      <button type="button" key={i} aria-pressed={i===active} onClick={()=>setActive(i)}>
        <i style={{background:colour(i)}}/>{t(names[i])}{data.fNumber && '　F'+(data.fNumber*2**(i/2)).toFixed(2)}{c.radiusMm!==null && <small>{t('Stop radius')} {mm(c.radiusMm)} mm</small>}
      </button>)}</nav>
    <div className="ri-panels">
      <section>
        <header><strong>{t('Screen brightness')}</strong>
          <span>{t('Corner')} <b>{pct(end)}</b>　{ev(end)}</span></header>
        <div className="ri-screen"><Screen ramp={ramp} curve={current} aspect={aspect} select={setFraction}/></div>
        <div className="ri-note"><label><input type="checkbox" checked={white} onChange={e=>setWhite(e.currentTarget.checked)}/>{t('Uniform white field · sRGB preview')}</label>{ramp&&<>　0 <i className="map-bar" style={{background:mapGradient(ramp)}}/> 100%</>}　{+(2*max*aspect/Math.hypot(1,aspect)).toFixed(2)} × {+(2*max/Math.hypot(1,aspect)).toFixed(2)} mm</div>
      </section>
      <section>
        <header><strong>{t('Relative illumination (%)')}</strong>
          <output>{mm(position*max)} mm　<b>{pct(here)}</b></output></header>
        <svg viewBox="0 0 438 246" role="img" aria-label={t('Relative illumination (%)')}
          onPointerMove={e=>{
            const box=e.currentTarget.getBoundingClientRect();
            setFraction(((e.clientX-box.left)*438/box.width-46)/368);
          }} onPointerLeave={()=>setPosition(1)}>
          {[0,1,2,3,4].map(i=><g key={i}>
            <line x1={46} x2={414} y1={y(i*limit/4)} y2={y(i*limit/4)}/>
            <text x={38} y={y(i*limit/4)+4} textAnchor="end">{i*limit/4}</text>
            <line x1={x(i/4)} x2={x(i/4)} y1={20} y2={204}/>
            <text x={x(i/4)} y={222} textAnchor="middle">{+((max*i/4).toFixed(3))}</text>
          </g>)}
          <text x="230" y="242" textAnchor="middle">{t('Image height (mm)')}</text>
          {[...series].sort((a,b)=>Number(a===current)-Number(b===current)).map(c=>
            <polyline key={c.step} fill="none" stroke={colour(c.step)} strokeLinejoin="round"
              strokeWidth={c===current ? 3 : 1.6} strokeDasharray={c===current?'':'5 3'}
              points={c.percent.map((p,j)=>x(j/(heights.length-1))+','+y(p)).join(' ')}
              onClick={()=>setActive(c.step)}/>)}
          <line x1={x(position)} x2={x(position)} y1={20} y2={204} style={{stroke:'#778598',strokeDasharray:'3 3'}}/>
          <circle cx={x(position)} cy={y(here)} r="4.5" fill={colour(active)} stroke="white"/>
        </svg>
      </section>
    </div>
    <table>
      <thead><tr><th>{t('Stop radius')}</th><th>{t('Centre vs design')}</th>
        <th>{t('Image height')} 50%</th><th>{t('Image height')} 70%</th><th>{t('Corner')}</th><th>EV</th></tr></thead>
      <tbody>{series.map((c,i)=>{
        const edge=c.percent[c.percent.length-1];
        return <tr key={i} className={i===active?'ri-active':''} onClick={()=>setActive(i)}>
          <td><i style={{background:colour(i)}}/>{c.radiusMm===null?t(names[i]):mm(c.radiusMm)+' mm'}</td>
          <td>{pct(c.centreVsDesign*100)}</td><td>{pct(interpolate(c.percent,0.5))}</td>
          <td>{pct(interpolate(c.percent,0.7))}</td><td>{pct(edge)}</td><td>{ev(edge)}</td>
        </tr>;
      })}</tbody>
    </table>
    <footer>
      <div>{data.spectrum.map(l=>(l.wavelength*1000).toFixed(1)).join(' / ')} nm　·　{t('Geometric illumination · each centre = 100% · no coating or sensor response')}</div>
      {data.apertureFallback && <div>{t('No image height is defined. Using the image aperture.')}</div>}
      {series.length===1 && <div>{t('No finite circular stop. Showing the design aperture only.')}</div>}
      <div>Inspired by <a href="https://x.com/OptSalamander" target="_blank" rel="noopener noreferrer">@OptSalamander</a></div>
    </footer>
  </>;
}

export default function IlluminationPage() {
  const [height,setHeight]=useState('');
  const [mode,setMode]=useState('all');
  const [ratio,setRatio]=useState('auto');
  const [samples,setSamples]=usePupilSampling(64);
  const [points,setPoints]=useSamplingDefault<string>('fields','21',String);
  const [progress,setProgress]=useState<number|null>(null);
  const [error,setError]=useState('');
  const [data,setData]=useState<Result|null>(null);
  const work=useRef<Worker|null>(null);
  const stop=useRef<()=>void>();
  const busy=progress!==null;
  useEffect(()=>()=>{stop.current?.();work.current?.terminate();},[]);
  useEffect(()=>{setData(null);setError('');},[height,mode,ratio,points,samples]);

  const run=async()=>{
    setData(null); setError(''); setProgress(0);
    try {
      const {request,info}=inputs(height,Number(points),samples,mode,ratio);
      let engine:'native-rust'|'rust-wasm'='rust-wasm';
      const series=await new Promise<Curve[]|null>((resolve,reject)=>{
        let cancelled=false;
        stop.current=()=>{cancelled=true;resolve(null);};
        if (desktopKernels()) {
          import('../desktop/ipc/native-kernels').then(({invokeHostJob}) =>
            illuminationSeries(request, (...args) => {
              if (cancelled) throw Error('Cancelled');
              return invokeHostJob('relative_illumination', ...args);
            }, progress => { if(!cancelled) setProgress(progress); })
          ).then(data => { engine='native-rust'; resolve(data); },reject);
          return;
        }
        const worker=new Worker(new URL('./illumination.worker.ts',import.meta.url),{type:'module'});
        work.current=worker;
        worker.onmessage=({data})=>{
          if(data.engine)engine=data.engine;
          if(data.error) reject(Error(data.error));
          else if(data.series) resolve(data.series);
          else setProgress(data.progress);
        };
        worker.onerror=()=>reject(Error('Illumination worker failed.'));
        worker.postMessage(request);
      });
      if (!series) { currentExecution()?.mark('cancelled'); return; }
      currentExecution()?.add({stage:'Relative Illumination', engine, webWorkersObserved:work.current ? 1 : 0});
      const result={...info,series};
      recordAnalysisResult('relative-illumination',result);
      setData(result);
    } catch(e) {
      computationFailed(e);
      setError(t(e instanceof Error ? e.message : String(e)));
    } finally {
      work.current?.terminate();
      work.current=null;
      stop.current=undefined;
      setProgress(null);
    }
  };

  return <div className="analysis-window-page ri-page" data-analysis-kind="relative-illumination">
    <div className="analysis-window-commandbar">
      <label className="analysis-window-field"><span>{t('Corner height (mm)')}</span>
        <input disabled={busy} type="number" min="0" step="any" value={height} placeholder={data ? mm(data.heights[data.heights.length-1]) : t('Auto')}
          onChange={e=>setHeight(e.target.value)}/></label>
      <label className="analysis-window-field"><span>{t('Frame ratio')}</span>
        <select disabled={busy} aria-label={t('Frame ratio')} value={ratio} onChange={e=>setRatio(e.target.value)}>
          <option value="auto">{t('Auto')}</option>
          <option value={1.5}>3∶2</option><option value={4/3}>4∶3</option>
          <option value={16/9}>16∶9</option><option value={1}>1∶1</option>
        </select></label>
      <label className="analysis-window-field"><span>{t('Wavelength')}</span>
        <select disabled={busy} aria-label={t('Wavelength')} value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="all">{t('Source weighted')}</option><option value="primary">{t('Reference wavelength')}</option>
        </select></label>
      <label className="analysis-window-field"><span>{t('Field samples')}</span>
        <input disabled={busy} type="number" min="3" max="101" value={points} onChange={e=>setPoints(e.target.value)}/></label>
      <label className="analysis-window-field"><span>{t('Integration divisions')}</span>
        <select disabled={busy} aria-label={t('Integration divisions')} value={samples} onChange={e=>setSamples(Number(e.target.value))}>
          {ANALYSIS_PUPIL_SAMPLING_OPTIONS.map(n=><option key={n}>{n}</option>)}
        </select></label>
      <AnalysisRunButton busy={busy} run={run} stop={() => stop.current?.()} />
    </div>
    <ExecutionPanel />
    <main>
      {error ? <div role="alert" className="analysis-window-error">{error}</div>
        : data ? <Comparison data={data}/> : <p role="status">
          {busy ? t('Calculating…')+' '+Math.round(100*progress)+'%' : t('Select Show to trace the light reaching the detector.')}
        </p>}
    </main>
  </div>;
}
