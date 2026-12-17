import {mapGradient,mapPixel,mapRamp,type MapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import { AnalysisRunButton } from './AnalysisRunButton';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed } from '../shared/execution';
import { useEffect, useRef, useState } from 'react';
import { uiText as t } from '../shared/ui-language';
import { recordAnalysisResult } from '../shared/analysis-result';
import { getBestAnalysisWindow, getRowsFromWindow, safeCall } from './analysis-rows';
import { runChromaticFocus, type FocusCut } from '../desktop/ipc/client';
import { AnalysisGridSamplingField, ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import './ChromaticFocusPage.css';

type Result = Awaited<ReturnType<typeof runChromaticFocus>>;

// Diagnostic colours, not a camera response. Add spectral intensities before
// tone mapping, using the same scale in both panels and at every focal plane.
function colour(wave: number) {
  const x = wave * 1000;
  const ramp = (a: number,b: number) => Math.max(0,Math.min(1,(x-a)/(b-a)));
  return [Math.max(ramp(515,610),0.44*ramp(455,400)),ramp(445,530)*ramp(640,560),ramp(540,490)];
}
const digits = (n: number) => String(Number(n.toFixed(4)));

function Cut({data,point,brightness,primary,ramp}: {ramp:MapRamp|null;data: Result; point: FocusCut; brightness: number; primary: boolean}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<string>('');
  const {width, height} = point.lines[0];
  const z = data.zUm / 1000;
  const y = data.yUm;
  const lines = [...point.lines].sort((a,b) => a.wavelengthUm-b.wavelengthUm);
  const title = t(primary ? 'Lateral Chromatic Aberration Map' : 'Axial Chromatic Aberration Map');
  const label = data.position === 'ImageHeight' ? 'Image height' : data.position === 'Angle' ? 'Field angle' : 'Object height';
  const unit = data.position === 'Angle' ? '°' : ' mm';
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(width,height);
    const channels=ramp?1:3;
    const mix = new Float64Array(width*height*channels);
    const weight = point.lines.reduce((sum,l) => sum+l.weight,0);
    for (const l of point.lines) {
      const rgb = (ramp?[1]:colour(l.wavelengthUm)).map(c => c*l.weight/weight);
      for (let i=0;i<l.intensity.length;i++) {
        for (let j=0;j<channels;j++) mix[channels*i+j] += l.intensity[i]*rgb[j];
      }
    }
    for (let i=0;i<width*height;i++) {
      if(ramp){mapPixel(ramp.bytes,image.data,4*i,Math.sqrt(Math.max(0,mix[i]*brightness)));continue;}
      for (let j=0;j<3;j++) image.data[4*i+j] = 255 * Math.sqrt(Math.max(0,mix[3*i+j]*brightness));
      image.data[4*i+3] = 255;
    }
    ctx.putImageData(image,0,0);
  },[point,brightness,width,height,ramp]);
  const steps = [0,0.25,0.5,0.75,1];
  return <article>
    <header><strong>{title}</strong><span>{primary
      ? t(label)+' '+Math.hypot(...point.field).toFixed(3)+unit+' · '+data.percent+'%'
      : t('On axis')}</span></header>
    <div className="ca-frame">
      <div className="ca-y">{t('Image position (µm)')}</div>
      <div className="ca-plot">
        <canvas ref={ref} width={width} height={height} aria-label={title} role="img"
          onPointerLeave={() => setCursor('')}
          onPointerMove={event => {
            const box = event.currentTarget.getBoundingClientRect();
            const a = (event.clientX-box.left)/box.width;
            const b = (event.clientY-box.top)/box.height;
            setCursor('Δz '+digits((2*a-1)*z)+' mm   ·   '+((1-2*b)*y).toFixed(1)+' µm');
          }}/>
        {steps.map(u => <span className="ca-ytick" key={u} style={{top: 100*u+'%'}}>{digits((1-2*u)*y)}</span>)}
        {steps.map(u => <span className="ca-xtick" key={u} style={{left: 100*u+'%'}}>{digits((2*u-1)*z)}</span>)}
        {cursor && <output>{cursor}</output>}
      </div>
      <div className="ca-x">{t('Focus Δz (mm)')}</div>
    </div>
    <table>
      <thead><tr><th>{t('Wavelength')}</th><th>{t('Peak Δz')} (µm)</th><th>{t('Peak position')} (µm)</th></tr></thead>
      <tbody>{lines.map((l,i) => <tr key={i}>
        <td><i style={{backgroundColor:'rgb('+colour(l.wavelengthUm).map(x=>Math.round(x*255)).join(',')+')'}}/>
          {(l.wavelengthUm*1000).toFixed(1)} nm {l.wavelengthUm===data.primary && '∗'}</td>
        <td>{digits(l.peak[0])}</td><td>{digits(l.peak[1])}</td></tr>)}</tbody>
    </table>
    {lines.some(line => Math.abs(line.peak[0]) >= data.zUm-1e-8 || Math.abs(line.peak[1]) >= data.yUm-1e-8) &&
      <div className="ca-limit" role="status" data-coopt-warning="">{t('Peak at limit')}</div>}
  </article>;
}

export default function ChromaticFocusPage() {
  const [grid,setGrid] = usePupilSampling(32);
  const [percent,setPercent] = useState('70');
  const [range,setRange] = useState('0.2');
  const [position,setPosition] = useState('60');
  const [brightness,setBrightness] = useState(6);
  const name=useMapPalette();
  const [showWaves,setWaves]=useState(name==='auto');
  useEffect(()=>setWaves(name==='auto'),[name]);
  const ramp=showWaves?null:mapRamp(name,'intensity');
  const [data,setData] = useState<Result | null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const run = async () => {
    setBusy(true); setError(''); setData(null);
    try {
      // A newly opened analysis frame can still be loading its own tables.
      // Prefer the editor that owns the active design, including unsaved edits.
      const editor = safeCall(() => window.parent !== window &&
        typeof (window.parent as any).getActiveConfiguration === 'function' ? window.parent : null, null);
      const {opticalSystemRows,sourceRows,objectRows}=getRowsFromWindow(editor ?? getBestAnalysisWindow());
      const next=await runChromaticFocus(opticalSystemRows,sourceRows,objectRows,Number(grid),
        Number(percent),Number(range)*1000,Number(position));
      setData(next);
      recordAnalysisResult('chromatic-focus',next);
    } catch(e) {
      computationFailed(e);
      const message = e instanceof Error ? e.message : String(e);
      const [reason] = message.split(':');
      setError(t(reason) + message.slice(reason.length));
    } finally { setBusy(false); }
  };
  const field = (label: string, value: string, set: (s:string)=>void, step: number, max?:number) =>
    <label className="analysis-window-field"><span>{t(label)}</span>
      <input type="number" min="0" max={max} step={step} value={value}
        onChange={event=>{set(event.target.value);setData(null);}}/>
    </label>;
  return <div className="analysis-window-page ca-page" data-analysis-kind="chromatic-focus">
    <fieldset className="analysis-window-commandbar" disabled={busy}>
      {field('Field (%)',percent,setPercent,5,100)}
      {field('Focus ± (mm)',range,setRange,0.05)}
      {field('Position ± (µm)',position,setPosition,10)}
      <AnalysisGridSamplingField value={grid} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS}
        onValueChange={v=>{setGrid(Number(v));setData(null);}}/>
      <AnalysisRunButton busy={busy} run={run} />
    </fieldset>
    <ExecutionPanel />
    {error && <div className="analysis-window-error" role="alert">{error}</div>}
    <main>
      {data ? <>
        <div className="ca-info">
          <label><input type="checkbox" checked={showWaves} onChange={e=>setWaves(e.currentTarget.checked)}/>{t('Wavelength colours')}</label>
          <span>{ramp?<>{t('Relative intensity')} <i className="map-bar" style={{background:mapGradient(ramp)}}/></>:t('Relative intensity · false colour')}　∗ {(data.primary*1000).toFixed(1)} nm　·　{t('Reference chief tilt removed')}</span>
          <label>{t('Brightness')}<input type="range" min="1" max="50" step="1"
            value={brightness} onChange={e=>setBrightness(Number(e.target.value))}/></label>
        </div>
        <div className="ca-panels">
          {data.points.length === 1 && <article><header><strong>{t('Lateral Chromatic Aberration Map')}</strong></header>
            <p className="ca-empty">{t('Set a nonzero field for lateral colour.')}</p></article>}
          {data.points.map((p,i)=>
            <Cut ramp={ramp} key={i} data={data} point={p} brightness={brightness} primary={data.points.length===2 && i===0}/>)}
        </div>
      </> : !error && <div className="ca-empty" role="status">{busy?t('Calculating…'):t('Select Show to compare off-axis and on-axis focus.')}</div>}
    </main>
    <footer className="ca-credit">
      <span>Inspired by <a href="https://x.com/OptSalamander" target="_blank" rel="noopener noreferrer">@OptSalamander</a></span>
    </footer>
  </div>;
}
