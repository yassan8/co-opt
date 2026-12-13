import { useEffect, useRef, useState } from 'react';
import { getRefractiveIndex } from '../../raytracing/core/ray-paraxial';
import { mtfSpectrum } from '../../evaluation/pupil-transfer';
import { recordAnalysisResult, trackAnalysisRun } from '../shared/analysis-result';
import { uiText as t } from '../shared/ui-language';
import { getBestAnalysisWindow, getRowsFromWindow, safeCall } from './analysis-rows';
import { AnalysisGridSamplingField, ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import './GhostPage.css';

type Spot = {hits:number; power:number; x:number; y:number; rms:number};
type Pair = [number, number];
type Report = {total:number; direct:Spot; paths:[Pair,Spot][]; map:Float32Array};
type Settings = {x:string; y:string; coating:string; detector:string; width:string; height:string; spectrum:string};
type Snapshot = ReturnType<typeof prepare>;
const defaults: Settings = {x:'0',y:'10',coating:'',detector:'0',width:'',height:'',spectrum:'all'};
const ppm = (power:number) => power>0 && power<1e-8 ? (power*1e6).toExponential(2) : (power*1e6).toFixed(2);
const pct = (power:number) => (power*100).toFixed(3)+'%';

function prepare(s:Settings, grid:number) {
  const editor = safeCall(() => window.parent !== window &&
    typeof (window.parent as any).getActiveConfiguration === 'function' ? window.parent : null, null);
  const {opticalSystemRows, sourceRows, objectRows}=getRowsFromWindow(editor ?? getBestAnalysisWindow());
  const detectorIndex=opticalSystemRows.findIndex(r=>/^image$/i.test(r['object type'] || r.object));
  if (detectorIndex<2) throw Error('An image surface is required.');
  const rows=opticalSystemRows.slice(0,detectorIndex+1);
  if (!/inf|∞/i.test(String(rows[0].thickness))) throw Error('Ghost analysis supports a distant point source only.');
  if (rows.some(row=>['decenterX','decenterY','tiltX','tiltY'].some(key=>
      Math.abs(Number(row[key] ?? row.parameters?.[key] ?? 0))>1e-10) ||
      /grating|diffract|freeform/i.test(row.surfType))) {
    throw Error('Ghost tracing requires a centred, sequential refracting lens.');
  }
  const sensor=rows[detectorIndex];
  const rect=/rect|square/i.test(sensor.apertureShape ?? '') && sensor.semiX>0 && sensor.semiY>0;
  const radius=Number(sensor.__cooptActualSemidia ?? sensor.semidia);
  const field=Math.max(0,...objectRows.filter(r=>r.enabled!==false && /^imageheight$/i.test(r.position))
    .map(r=>Math.hypot(Number(r.xHeightAngle ?? 0),Number(r.yHeightAngle ?? 0))).filter(Number.isFinite));
  const halfDiagonal=field || radius;
  const width=Number(s.width || (rect ? 2*sensor.semiX : 6*halfDiagonal/Math.sqrt(13)));
  const height=Number(s.height || (rect ? 2*sensor.semiY : 4*halfDiagonal/Math.sqrt(13)));
  if (![width,height].every(v=>Number.isFinite(v) && v>0)) throw Error('The first lens aperture and detector size must be defined.');
  if (rect ? (width>2*sensor.semiX+1e-6 || height>2*sensor.semiY+1e-6)
      : radius>0 && Math.hypot(width,height)>2*radius+1e-3) throw Error('The frame exceeds the image aperture.');
  const source=sourceRows.filter(r=>r.enabled!==false);
  const primary=source.find(r=>r.primary===true || /primary/i.test(r.primary)) ?? source[0];
  let spectrum;
  try { spectrum=mtfSpectrum(source,s.spectrum==='all' ? 'all' : Number(primary?.wavelength)); }
  catch { throw Error('Set a positive wavelength and weight.'); }
  const lines=spectrum.map(line=>({...line,rows:rows.map(row=>({
    ...row,__cooptResolvedRindex:getRefractiveIndex(row,line.wavelength),
  }))}));
  const angles=[Number(s.x),Number(s.y)];
  const reflectance=s.coating.trim()==='' ? null : Number(s.coating)/100;
  const detector=Number(s.detector)/100;
  if (!s.x || !s.y || !s.detector || angles.some(a=>!Number.isFinite(a) || Math.abs(a)>=90) ||
    [detector,reflectance??0].some(r=>!Number.isFinite(r) || r<0 || r>1)) throw Error('Invalid ghost settings.');
  const sizeMm=[width,height];
  const pixels=sizeMm.map(side=>Math.max(1,Math.round(480*side/Math.max(width,height))));
  const conditions={angles,reflectance,detector,sizeMm,pixels,grid};
  return {request:{...conditions,lines},info:{...conditions,spectrum,detectorIndex}};
}

// A small separable tent filter is used only for display. Measurements and
// exported pixel energies always come from the original unsmoothed histogram.
function draw(canvas:HTMLCanvasElement, flux:Float32Array, range:number, smooth:boolean) {
  const w=canvas.width, h=canvas.height, ctx=canvas.getContext('2d')!;
  const tmp=new Float32Array(flux.length), blur=flux.slice();
  const image=ctx.createImageData(w,h);
  let peak=0;
  if(smooth) for(let pass=0;pass<6;pass++){
    for (let i=0;i<flux.length;i++) {
      tmp[i]=((i%w ? blur[i-1] : 0)+2*blur[i]+(i%w===w-1 ? 0 : blur[i+1]))/4;
    }
    for (let i=0;i<flux.length;i++) blur[i]=((tmp[i-w]||0)+2*tmp[i]+(tmp[i+w]||0))/4;
  }
  for (const v of blur) peak=Math.max(peak,v);
  const stops=[[7,15,34],[23,60,123],[7,164,183],[247,193,69],[255,253,225]];
  for (let i=0;i<flux.length;i++) {
    const level=blur[i]>0 ? Math.max(0,1+10*Math.log10(blur[i]/peak)/range)*4 : 0;
    const j=Math.min(3,Math.floor(level)), f=level-j;
    for (let k=0;k<3;k++) image.data[4*i+k]=stops[j][k]*(1-f)+stops[j+1][k]*f;
    image.data[4*i+3]=255;
  }
  ctx.putImageData(image,0,0);
}

function MapPanel({info,report,label}:{info:Snapshot['info'];report:Report;label:string}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [range,setRange]=useState(36);
  const [mark,setMark]=useState(true);
  const [smooth,setSmooth]=useState(true);
  const [cursor,setCursor]=useState('');
  const [w,h]=info.pixels, [sx,sy]=info.sizeMm;
  const direct=report.direct;
  useEffect(()=>{draw(canvas.current!,report.map,range,smooth);},[report,range,smooth]);
  return <section className="ghost-plot">
    <header><b>{t('Ghost irradiance')}</b><span>{label}</span></header>
    <div className="ghost-frame" style={{width:Math.min(100,85*sx/sy)+'%'}}>
      <canvas width={w} height={h} ref={canvas} role="img" aria-label={t('Ghost irradiance')}
        onPointerLeave={()=>setCursor('')} onPointerMove={e=>{
          const box=e.currentTarget.getBoundingClientRect();
          const u=(e.clientX-box.left)/box.width,v=(e.clientY-box.top)/box.height;
          const value=report.map[Math.min(h-1,Math.floor(v*h))*w+Math.min(w-1,Math.floor(u*w))]??0;
          setCursor('X '+((u-0.5)*sx).toFixed(2)+'　Y '+((0.5-v)*sy).toFixed(2)+' mm　'+ppm(value)+' ppm');
        }}/>
      {mark && direct.hits>0 && <span className="ghost-cross" style={{
        left:100*(0.5+direct.x/sx)+'%',top:100*(0.5-direct.y/sy)+'%'}}>+</span>}
    </div>
    <output>{cursor || sx.toFixed(2)+' × '+sy.toFixed(2)+' mm　·　'+ppm(report.total)+' ppm'}</output>
    <div className="ghost-scale"><span>−{range} dB</span><i/><span>{t('Peak')} 0 dB</span></div>
    <div className="ghost-options"><label><input type="checkbox" checked={mark}
      onChange={e=>setMark(e.target.checked)}/>{t('Show direct centroid')}</label>
      <label><input type="checkbox" checked={smooth} onChange={e=>setSmooth(e.target.checked)}/>{t('Smooth preview')}</label>
      <label>{t('Map range (dB)')}<input type="range" min="10" max="80" step="2" value={range}
          onChange={e=>setRange(Number(e.target.value))}/></label></div>
  </section>;
}

type Result = {snapshot:Snapshot; all:Report; selected?:{pair:Pair; report:Report}};
function Results({result,select,busy}:{result:Result;select:(p:Pair|null)=>void;busy:boolean}) {
  const {snapshot:{info},all,selected}=result;
  const surface=(i:number)=>i===info.detectorIndex?t('Sensor'):'S'+i;
  const pairName=([i,j]:Pair)=>surface(i)+' → '+surface(j);
  return <>
    <div className="ghost-stats">
      <span>{t('Direct beam')}<b>{pct(all.direct.power)}</b></span>
      <span>{t('Ghost power')}<b>{ppm(all.total)} ppm</b></span>
      <span>{t('Ghost / direct')}<b>{all.direct.power?pct(all.total/all.direct.power):'—'}</b></span>
      <span>{t('Detected paths')}<b>{all.paths.length}</b></span>
    </div>
    <div className="ghost-panels">
      <MapPanel info={info} report={selected?.report ?? all} label={selected?pairName(selected.pair):t('All paths')}/>
      <section className="ghost-list">
        <header><b>{t('Reflecting surfaces')}</b>
          <button type="button" disabled={busy || !selected} onClick={()=>select(null)}>{t('All paths')}</button></header>
        {all.paths.length ? <div className="ghost-scroll"><table>
          <thead><tr><th>{t('Reflecting surfaces')}</th><th>{t('Power (ppm)')}</th>
            <th>X (mm)</th><th>Y (mm)</th><th>{t('RMS radius (mm)')}</th><th>{t('Ray hits')}</th></tr></thead>
          <tbody>{all.paths.map(([pair,spot])=>
            <tr key={pair.join('-')} className={pair===selected?.pair?'selected':''}
                onClick={()=>!busy && select(pair)}>
              <td><button type="button" disabled={busy} aria-pressed={pair===selected?.pair}>{pairName(pair)}</button></td>
              <td>{ppm(spot.power)}</td><td>{spot.x.toFixed(3)}</td><td>{spot.y.toFixed(3)}</td>
              <td>{spot.rms.toFixed(3)}</td><td>{spot.hits}</td>
            </tr>)}</tbody></table></div> : <p>{t('No double reflections reached the frame.')}</p>}
      </section>
    </div>
    <footer>
      {!all.direct.hits && <b>{t('Direct beam missed the detector.')}</b>}
      <div>{t('Infinite point source')}　·　{info.spectrum.map(l=>(l.wavelength*1000).toFixed(1)).join(' / ')} nm　·　{t('Double reflections')}　·　{t('Relative to the incident power at the first surface. Select a row to isolate a path.')}</div>
      <div>{t('Blank lens R uses uncoated Fresnel reflection. A value sets all refracting interfaces.')}　{t('The display is scaled to the peak of each map.')}</div>
    </footer>
  </>;
}

export default function GhostPage() {
  const [settings,setSettings]=useState(defaults);
  const [grid,setGrid]=usePupilSampling(128);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<Result|null>(null);
  const stop=useRef<()=>void>();
  useEffect(()=>()=>stop.current?.(),[]);
  useEffect(()=>{setResult(null);setError('');},[settings,grid]);
  const calculate=async(pair:Pair|null)=>{
    if (busy) return;
    setError(''); setBusy(true);
    if (!pair) setResult(null);
    let worker:Worker|undefined;
    try {
      const snapshot=pair && result ? result.snapshot : prepare(settings,grid);
      const job=new Worker(new URL('./ghost.worker.ts',import.meta.url),{type:'module'});
      worker=job;
      const report=await new Promise<Report|null>((resolve,reject)=>{
        stop.current=()=>resolve(null);
        job.onerror=()=>reject(Error('Unable to start ghost tracing.'));
        job.onmessage=({data})=>data.error ? reject(Error(data.error)) : resolve(data.report);
        job.postMessage({...snapshot.request,pair});
      });
      if (!report) return;
      if (pair && result) {
        setResult({...result,selected:{pair,report}});
      } else {
        const {direct,total,paths}=report;
        recordAnalysisResult('ghost',{...snapshot.info,direct,total,paths:paths.map(([surfaces,spot])=>({surfaces,...spot}))});
        setResult({snapshot,all:report});
      }
    } catch(e) {setError(t(e instanceof Error ? e.message : String(e)));}
    finally {worker?.terminate();stop.current=undefined;setBusy(false);}
  };
  const field=(name:keyof Settings,label:string,placeholder='',min=-89.999,max?:number)=>
    <label className="analysis-window-field"><span>{t(label)}</span>
      <input aria-label={t(label)} type="number" value={settings[name]} min={min} max={max} step="any"
        placeholder={placeholder} onChange={e=>setSettings({...settings,[name]:e.target.value})}/>
    </label>;
  return <div className="analysis-window-page ghost-page" data-analysis-kind="ghost">
    <div className="analysis-window-commandbar">
      <fieldset disabled={busy}>
        {field('x','Source X (°)','',-89.999,89.999)}{field('y','Source Y (°)','',-89.999,89.999)}
        {field('coating','Lens R (%)',t('Fresnel'),0,100)}{field('detector','Sensor R (%)','',0,100)}
        <label className="analysis-window-field"><span>{t('Wavelength')}</span>
          <select value={settings.spectrum} onChange={e=>setSettings({...settings,spectrum:e.target.value})}>
            <option value="all">{t('Source weighted')}</option><option value="primary">{t('Reference wavelength')}</option>
          </select>
        </label>
        <AnalysisGridSamplingField value={grid} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS} onValueChange={v=>setGrid(Number(v))}/>
        {field('width','Frame width (mm)',t('Auto'),0)}{field('height','Frame height (mm)',t('Auto'),0)}
      </fieldset>
      <button type="button" disabled={busy} className="analysis-window-primary-action" data-coopt-action="calculate"
        onClick={()=>trackAnalysisRun(calculate(null))}>{t(busy?'Calculating…':'Show')}</button>
      {busy && <button type="button" onClick={()=>stop.current?.()}>{t('Stop')}</button>}
    </div>
    <main>
      {error && <div role="alert" className="analysis-window-error">{error}</div>}
      {result ? <Results result={result} busy={busy} select={pair=>pair ? trackAnalysisRun(calculate(pair))
        : setResult({...result,selected:undefined})}/> : !error && <p role="status">
          {t(busy?'Calculating…':'Select Show to trace a distant point source through the active lens.')}
          {!busy && <><br/>{t('Select the sensor reflectance to include sensor returns.')}</>}
        </p>}
    </main>
  </div>;
}
