import {mapPixel,mapGradient,mapRamp,type MapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import {checkAnalysisRows} from '../../raytracing/core/versioned-trace.ts';
import {newShape} from '../analysis/surface-contract.mjs';
import {desktopKernels} from '../desktop/ipc/kernel-runtime';
import { AnalysisRunButton } from './AnalysisRunButton';
import {UseSensorSize} from './physical/UseSensorSize';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, currentExecution } from '../shared/execution';
import {syncGlassWorker} from '../../data/glass.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getRefractiveIndex } from '../../raytracing/core/ray-paraxial';
import { mtfSpectrum } from '../../evaluation/pupil-transfer';
import { recordAnalysisResult, trackAnalysisRun } from '../shared/analysis-result';
import { uiText as t } from '../shared/ui-language';
import { getRowsFromWindow } from './analysis-rows';
import { designKey, ghostHost, ghostStokes, matchesDesign, setGhostPath, showGhostLayout, type GhostRay } from './ghost-selection';
import { AnalysisGridSamplingField, ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import './GhostPage.css';

type Spot = {hits:number; power:number; x:number; y:number; rms:number};
type Sequence = number[];
type Report = {detected:number; passes:number; total:number; direct:Spot; paths:[Sequence,Spot][]; rays:GhostRay[]; map:Float32Array};
type Settings = {sampling:string; seed:string; reflections:string; x:string; y:string; coating:string; detector:string; width:string; height:string; spectrum:string};
type Snapshot = ReturnType<typeof prepare>;
const usesSeed=(sampling:string)=>sampling==='random' || sampling==='scrambledSobol';
const defaults: Settings = {sampling:'spiral',seed:'42',reflections:'2',x:'0',y:'10',coating:'',detector:'0',width:'',height:'',spectrum:'all'};
const ppm = (power:number) => power>0 && power<1e-8 ? (power*1e6).toExponential(2) : (power*1e6).toFixed(2);
const pct = (power:number) => power>0&&power<1e-5 ? Number((power*1e6).toPrecision(4))+' ppm' : (power*100).toFixed(3)+'%';

function prepare(s:Settings, grid:number) {
  const model=getRowsFromWindow(ghostHost());
  const design=designKey(model);
  const {opticalSystemRows, sourceRows, objectRows}=model;
  const detectorIndex=opticalSystemRows.findIndex(r=>/^image$/i.test(r['object type'] || r.object));
  if (detectorIndex<2) throw Error('An image surface is required.');
  const rows=opticalSystemRows.slice(0,detectorIndex+1);
  if (!/inf|∞/i.test(String(rows[0].thickness))) throw Error('Ghost analysis supports a distant point source only.');
  if (rows.some(row=>['decenterX','decenterY','tiltX','tiltY'].some(key=>
      Math.abs(Number(row[key] ?? row.parameters?.[key] ?? 0))>1e-10) ||
      row.physical?.diffraction || /grating|diffract/i.test(row.surfType) || (/freeform/i.test(row.surfType) && !newShape(row)))) {
    throw Error('Ghost tracing requires a centred, sequential refracting lens.');
  }
  checkAnalysisRows(rows);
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
  const seed=usesSeed(s.sampling) ? Number(s.seed) : undefined;
  if (seed!==undefined && (!s.seed.trim() || !Number.isInteger(seed) || seed<0 || seed>4294967295))
    throw Error('Enter a seed from 0 to 4294967295 (integer).');
  // Blank R uses actual reciprocal layers. An explicit percentage is
  // the historical, uniform unpolarized model for an A/B comparison.
  const input=ghostStokes();
  const useLayers=rows.some(r=>r.physical?.film||r.physical?.plate);
  const stokes=reflectance==null && (useLayers||input?.slice(1).some(x=>x!==0))
    ? input??[1,0,0,0] : undefined;
  const conditions={angles,reflectance,detector,sizeMm,pixels,grid,reflections:Number(s.reflections),sampling:s.sampling,seed,stokes};
  return {design,request:{...conditions,lines},info:{...conditions,spectrum,detectorIndex}};
}

// Linear, per-pixel means are converted to dB only at display time.
function draw(canvas:HTMLCanvasElement, flux:Float32Array, range:number,ramp:MapRamp) {
  const w=canvas.width, h=canvas.height, ctx=canvas.getContext('2d')!;
  const image=ctx.createImageData(w,h);
  let peak=0;
  for (const v of flux) peak=Math.max(peak,v);
  for (let i=0;i<flux.length;i++) {
    const level=flux[i]>0 ? 1+10*Math.log10(flux[i]/peak)/range : 0;
    mapPixel(ramp.bytes,image.data,4*i,level);
  }
  ctx.putImageData(image,0,0);
}

function MapPanel({info,report,label,pending}:{pending?:boolean;info:Snapshot['info'];report:Report;label:string}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [range,setRange]=useState(36);
  const ramp=mapRamp(useMapPalette(),'intensity');
  const [mark,setMark]=useState(true);
  const [cursor,setCursor]=useState('');
  const [w,h]=info.pixels, [sx,sy]=info.sizeMm;
  const direct=report.direct;
  useEffect(()=>{draw(canvas.current!,report.map,range,ramp);setCursor('');},[report,range,ramp]);
  return <section className="ghost-plot">
    <header><b>{t('Ghost irradiance')}</b><span>{!pending && label+'　·　'}{t('Pass count')} <b data-ghost-passes={pending?0:report.passes}>{pending?0:report.passes}</b></span></header>
    <div className="ghost-frame" style={{width:Math.min(100,85*sx/sy)+'%',visibility:pending?'hidden':'visible'}}>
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
    <output>{pending ? t('Calculating…') : cursor || sx.toFixed(2)+' × '+sy.toFixed(2)+' mm　·　'+ppm(report.total)+' ppm'}</output>
    <div className="ghost-scale"><span>−{range} dB</span><i style={{background:mapGradient(ramp)}}/><span>{t('Peak')} 0 dB</span></div>
    <div className="ghost-options"><label><input type="checkbox" checked={mark}
      onChange={e=>setMark(e.target.checked)}/>{t('Show direct centroid')}</label>
      <label>{t('Map range (dB)')}<input type="range" min="10" max="80" step="2" value={range}
          onChange={e=>setRange(Number(e.target.value))}/></label></div>
  </section>;
}

type Result = {pending?:boolean; snapshot:Snapshot; all:Report; selected?:{pair:Sequence; report:Report}};
function Results({result,select,busy,showLayout}:{result:Result;select:(p:Sequence|null)=>void;busy:boolean;showLayout:()=>void}) {
  const {snapshot:{info},all,selected}=result;
  const surface=(i:number)=>i===info.detectorIndex?t('Sensor'):'S'+i;
  const pairName=(path:Sequence)=>path.map(surface).join(' → ');
  const [page,setPage]=useState(0);
  const [limit,setLimit]=useState(1000);
  const listed=all.paths.slice(0,limit);
  const subset=listed.length<all.detected;
  const share=listed.reduce((sum,[,spot])=>sum+spot.power,0)/all.total;
  const changeLimit=(value:number)=>{
    setLimit(value);
    setPage(0);
    if(selected && !all.paths.slice(0,value).some(([seq])=>seq===selected.pair)) select(null);
  };
  const size=100;
  const pages=Math.ceil(listed.length/size);
  const detail=selected?.report.paths[0]?.[1];
  return <>
    <div className="ghost-stats">
      <span>{t('Direct beam')}<b>{pct(all.direct.power)}</b></span>
      <span>{t('Ghost power')}<b>{ppm(all.total)} ppm</b></span>
      <span>{t('Ghost / direct')}<b>{all.direct.power?pct(all.total/all.direct.power):'—'}</b></span>
      <span>{t('Detected paths')}<b data-ghost-detected={all.detected}>{all.detected.toLocaleString()}</b></span>
      <span>{t('All paths')} · {t('Pass count')}<b>{all.passes}</b></span>
    </div>
    <div className="ghost-panels">
      <div className="ghost-map-column">
        <MapPanel info={info} pending={result.pending} report={selected?.report ?? all} label={selected?pairName(selected.pair):t('All paths')}/>
        {!result.pending && selected && detail && <div className="ghost-selection-detail">
          <span>{t('RMS radius (mm)')} <b>{detail.rms.toFixed(3)}</b></span>
          <span>{t('Ray hits')} <b>{detail.hits.toLocaleString()}</b></span>
        </div>}
      </div>
      <section className="ghost-list">
        <header><b>{t('Reflecting surfaces')}</b>
          {selected && selected.report.passes!==all.passes && <span>{t('All paths')} ×{all.passes}</span>}
          <button type="button" className="ghost-layout-open" disabled={busy || !selected?.report.rays.length} onClick={showLayout}>{t('View in optical layout')}</button>
          <button type="button" disabled={busy || !selected} onClick={()=>select(null)}>{t('All paths')}</button></header>
        {all.detected>100 && <div className="ghost-ranking">
          <label>{t('Top paths by power')}
            <select value={limit} disabled={busy} onChange={e=>changeLimit(Number(e.target.value))}>
              {[100,500,1000].map(n=><option key={n} value={n}>{n.toLocaleString()}</option>)}
            </select>
          </label>
          <span>{t('Share of ghost power')} <b>{pct(share)}</b></span>
        </div>}
        {listed.length ? <div className="ghost-scroll" key={page+'-'+limit}><table>
          <thead><tr><th>{t('Reflecting surfaces')}</th><th>{t('Power (ppm)')}</th>
            <th>X (mm)</th><th>Y (mm)</th><th>{t('RMS radius (mm)')}</th><th>{t('Ray hits')}</th></tr></thead>
          <tbody>{listed.slice(page*size,(page+1)*size).map(([pair,original])=>{
            const updated=pair===selected?.pair && !result.pending && selected.report.passes!==all.passes;
            const spot=updated && detail ? detail : original;
            return <tr key={pair.join('-')} className={pair===selected?.pair?'selected':''}
                onClick={()=>!busy && select(pair)}>
              <td><button type="button" disabled={busy} aria-pressed={pair===selected?.pair}>{pairName(pair)}</button>{updated && <small> ×{selected.report.passes}</small>}</td>
              <td>{ppm(spot.power)}</td><td>{spot.x.toFixed(3)}</td><td>{spot.y.toFixed(3)}</td>
              <td>{spot.rms.toFixed(3)}</td><td>{spot.hits}</td>
            </tr>;
          })}</tbody></table></div> : <p>{t('No ghost rays reached the frame.')}</p>}
        {pages>1 && <div className="ghost-pages">
          <button type="button" disabled={page===0} aria-label={t('Previous paths')} onClick={()=>setPage(page-1)}>‹</button>
          {page*size+1}–{Math.min(listed.length,(page+1)*size)} / {listed.length.toLocaleString()}
          <button type="button" disabled={page===pages-1} aria-label={t('Next paths')} onClick={()=>setPage(page+1)}>›</button>
        </div>}
      </section>
    </div>
    <footer>
      {subset && <div className="ghost-scope">{t('Full-frame map and total power include unlisted paths.')}</div>}
      {!all.direct.hits && <b>{t('Direct beam missed the detector.')}</b>}
      <div>{t('Infinite point source')}　·　{info.spectrum.map(l=>(l.wavelength*1000).toFixed(1)).join(' / ')} nm　·　{t('Reflection count')} {info.reflections}　·　{t('Relative to the incident power at the first surface. Select a row to isolate a path.')}</div>
      <div data-ghost-coating={info.stokes?'layered':info.reflectance!=null?'override':'bare'}>
        {info.stokes?t('Lens coatings and polarization (both directions)')+' · I,Q,U,V = '+info.stokes.join(', '):
          info.reflectance!=null?t('Uniform R, coatings and polarization bypassed')+' · '+(info.reflectance*100)+'%':t('Uncoated Fresnel reflection')}
        　{t('The display is scaled to the peak of each map.')}
      </div>
    </footer>
  </>;
}

export default function GhostPage() {
  const [settings,setSettings]=useState(defaults);
  const [grid,setGrid]=usePupilSampling(128);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<Result|null>(null);
  const [average,setAverage]=useState(false);
  const [target,setTarget]=useState(4);
  const stop=useRef<(keep?:boolean)=>void>();
  const [progress,setProgress]=useState({done:0,total:0,estimated:false,completed:0,pass:1,passes:1});
  const active=useRef<string>();
  const clearPath=()=>{
    if (active.current && ghostHost().__cooptGhostPath?.design===active.current) setGhostPath();
    active.current=undefined;
  };
  const publish=(snapshot:Snapshot,pair:Sequence,report:Report)=>{
    if(!matchesDesign(snapshot.design)) {invalidate();return false;}
    active.current=snapshot.design;
    setGhostPath({surfaces:pair,detector:snapshot.info.detectorIndex,rays:report.rays,design:snapshot.design});
    return true;
  };
  const invalidate=()=>{
    clearPath();
    stop.current?.();
    setResult(null);
    setError(t('The lens or source changed. Run ghost analysis again.'));
  };
  useEffect(()=>{
    const close=()=>{stop.current?.();clearPath();};
    window.addEventListener('pagehide',close);
    return ()=>{window.removeEventListener('pagehide',close);close();};
  },[]);
  useEffect(()=>{
    if(!result) return;
    const host=ghostHost();
    const check=()=>{if(!matchesDesign(result.snapshot.design)) invalidate();};
    host.addEventListener('coopt:system-configurations-updated',check);
    host.addEventListener('coopt:loaded-file-updated',check);
    return ()=>{
      host.removeEventListener('coopt:system-configurations-updated',check);
      host.removeEventListener('coopt:loaded-file-updated',check);
    };
  },[result]);
  // A workflow can start a trace as soon as it sees the button. Reset the
  // old inputs in the same commit, before a new trace can own stop.current.
  useLayoutEffect(()=>{
    stop.current?.();
    clearPath();
    setResult(null);
    setError('');
  },[settings,grid]);
  const calculate=async(pair:Sequence|null,passes:number)=>{
    if (busy) return;
    setError(''); setBusy(true);
    setProgress({done:0,total:0,estimated:false,completed:0,pass:1,passes});
    if (!pair) {clearPath();setResult(null);}
    else if(result) setResult({...result,pending:true});
    let worker:Worker|undefined;
    try {
      const snapshot=pair && result ? result.snapshot : prepare(settings,grid);
      let stopped=false;
      let complete:Report|null=null;
      const preview=(report:Report)=>{
        if(pair && result) setResult({...result,selected:{pair,report}});
        else setResult({snapshot,all:report});
      };
      let engine:'native-rust'|'rust-wasm'='rust-wasm';
      const report=await new Promise<Report|null>((resolve,reject)=>{
        // Only an explicit stop can commit the last fully integrated frame.
        // Edits, closing the window and changing configuration cancel it.
        stop.current=keep=>{
          stopped=true;
          if(keep && !complete && pair) setResult(result);
          resolve(keep?complete:null);
        };
        const receive=(data:any)=>{
          if (stopped) return;
          if(data.engine)engine=data.engine;
          if(data.progress) setProgress(data.progress);
          else if(data.error) reject(Error(data.error));
          else if(data.final) resolve(data.report);
          else {
            complete=data.report;
            preview(data.report);
          }
        };
        const input={...snapshot.request,pair,passes};
        if (desktopKernels()) {
          import('./host-ghost').then(({runHostGhost}) => runHostGhost(input, event=>{
            if (event.report) engine='native-rust';
            receive(event);
          },()=>stopped)).catch(reject);
          return;
        }
        const job=new Worker(new URL('./ghost.worker.ts',import.meta.url),{type:'module'});
        worker=job;
        job.onerror=()=>reject(Error('Unable to start ghost tracing.'));
        job.onmessage=({data})=>receive(data);
        syncGlassWorker(job);
        job.postMessage(input);
      });
      if (!report) { currentExecution()?.mark('cancelled'); return; }
      currentExecution()?.add({stage:'Ghost tracing', engine, webWorkersObserved:worker ? 1 : 0});
      if(!matchesDesign(snapshot.design)) {invalidate();return;}
      if (pair && result) {
        if(report.rays.length) publish(snapshot,pair,report);
        else clearPath();
      } else {
        const {direct,total,paths}=report;
        const listedPower=paths.reduce((sum,[,spot])=>sum+spot.power,0);
        recordAnalysisResult('ghost',{...snapshot.info,passes:report.passes,direct,total,
          detected:report.detected,listed:paths.length,truncated:report.detected>paths.length,
          unlistedPower:report.detected>paths.length?Math.max(0,total-listedPower):0,
          paths:paths.map(([surfaces,spot])=>({surfaces,...spot}))});
      }
      preview(report);
    } catch(e) {
      computationFailed(e);
      setResult(pair ? result : null);
      setError(t(e instanceof Error ? e.message : String(e)));
    }
    finally {worker?.terminate();stop.current=undefined;setBusy(false);}
  };
  const field=(name:keyof Settings,label:string,placeholder='',min=-89.999,max?:number)=>
    <label className="analysis-window-field" data-field={name}
      title={name==='coating'?t('Leave R blank for surface coatings and polarization. A number replaces these with uniform reflectance.'):undefined}>
      <span>{t(label)}</span>
      <input aria-label={t(label)} type="number" value={settings[name]} min={min} max={max} step={name==='seed'?1:'any'}
        placeholder={placeholder} onChange={e=>setSettings({...settings,[name]:e.target.value})}/>
    </label>;
  const fraction=progress.total ? progress.done/progress.total : 0;
  const ratio=progress.passes ? (progress.completed+(progress.pass-progress.completed)*fraction)/progress.passes : fraction;
  return <div className="analysis-window-page ghost-page" data-analysis-kind="ghost">
    <div className="analysis-window-commandbar">
      <fieldset disabled={busy} className="ghost-light">
        {field('x','Source X (°)','',-89.999,89.999)}{field('y','Source Y (°)','',-89.999,89.999)}
        {field('coating','Lens R (%)',t('Auto'),0,100)}{field('detector','Sensor R (%)','',0,100)}
        <label className="analysis-window-field"><span>{t('Wavelength')}</span>
          <select value={settings.spectrum} onChange={e=>setSettings({...settings,spectrum:e.target.value})}>
            <option value="all">{t('Source weighted')}</option><option value="primary">{t('Reference wavelength')}</option>
          </select>
        </label>
        {field('width','Frame width (mm)',t('Auto'),0)}{field('height','Frame height (mm)',t('Auto'),0)}
        <UseSensorSize copy={size=>setSettings({...settings,...size})}/>
      </fieldset>
      <fieldset disabled={busy}>
        <label className="analysis-window-field"><span>{t('Reflection count')}</span>
          <select value={settings.reflections} onChange={e=>setSettings({...settings,reflections:e.target.value})}>
            {[2,4,6].map(n=><option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="analysis-window-field"><span>{t('Sampling method')}</span>
          <select value={settings.sampling} onChange={e=>setSettings({...settings,sampling:e.target.value})}>
            <option value="spiral">{t('Golden-angle spiral')}</option>
            <option value="random">{t('Random')}</option>
            <option value="sobol">Sobol</option>
            <option value="scrambledSobol">{t('Scrambled Sobol')}</option>
          </select>
        </label>
        {usesSeed(settings.sampling) && field('seed','Seed','',0,4294967295)}
        <AnalysisGridSamplingField value={grid} options={[4,8,16,...ANALYSIS_PUPIL_SAMPLING_OPTIONS]} onValueChange={v=>setGrid(Number(v))}/>
        <div className="analysis-window-field ghost-averaging">
          <label><input type="checkbox" checked={average} onChange={e=>setAverage(e.target.checked)}/>{t('Accumulate and average')}</label>
          <select aria-label={t('Pass count')} disabled={!average} value={average?target:1}
            onChange={e=>setTarget(Number(e.target.value))}>
            {[1,4,16,64].map(n=><option key={n} value={n}>{n}</option>)}
            <option value="0">{t('Continuous')}</option>
          </select>
        </div>
      </fieldset>
      <AnalysisRunButton busy={busy} run={() => calculate(result?.selected?.pair ?? null, average ? target : 1)}
        label={result?.selected ? t('Show selected path') : undefined} stop={() => stop.current?.(true)} />
    </div>
    <ExecutionPanel />
    {busy && <div className="ghost-progress">
      <span>{t('Pass count')} {progress.pass>progress.completed+1 ? (progress.completed+1)+'–' : ''}{progress.pass} / {progress.passes || '∞'}</span>
      <progress aria-label={t('Ghost tracing progress')} value={ratio} max={1}/>
      <span>{(100*ratio).toFixed(1)}%　{progress.estimated ? t('Estimated progress across path groups') :
        t('Incident rays')+' '+progress.done.toLocaleString()+' / '+progress.total.toLocaleString()}</span>
    </div>}
    <main>
      {grid<32 && <div className="ghost-preview-note">{t('Preview sampling may miss paths and change their ranking. Increase pupil sampling to verify.')}</div>}
      {error && <div role="alert" className="analysis-window-error">{error}</div>}
      {result ? <Results result={result} busy={busy}
        showLayout={()=>{
          const selected=result.selected;
          if(selected && publish(result.snapshot,selected.pair,selected.report)) showGhostLayout();
        }}
        select={pair=>{
          if(pair) trackAnalysisRun(() => calculate(pair,result.all.passes));
          else {clearPath();setResult({...result,selected:undefined});}
        }}/> : !busy && !error && <p role="status">
          {t('Select Show to trace a distant point source through the active lens.')}
          <br/>{t('Select the sensor reflectance to include sensor returns.')}
        </p>}
    </main>
  </div>;
}
