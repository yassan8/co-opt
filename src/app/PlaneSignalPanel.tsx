import {desktopKernels} from '../desktop/ipc/kernel-runtime';
import { AnalysisRunButton } from './AnalysisRunButton';
import { computationFailed, currentExecution, resetExecution } from '../shared/execution';
import { useEffect, useRef, useState } from 'react';
import { densityToLines, planeSignal, type PlaneSignalInput, type PlaneSignalResult } from '../../analysis/plane-wave-signal';
import { getActiveAnalysisSetId, type Configuration } from '../../data/table-configuration';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText as t } from '../shared/ui-language';
import './PlaneSignalPanel.css';

const columns = [
  ['group', 'Coherence group'], ['intensity', 'Relative intensity'], ['opdUm', 'OPD (µm)'],
  ['phaseDeg', 'Phase (°)'], ['angleX', 'X (°)'], ['angleY', 'Y (°)'],
] as const;
const path = (id: number) => ({ id, enabled: true, group: '1', intensity: '1', opdUm: '0',
  phaseDeg: '0', angleX: id === 2 ? '0.2' : '0', angleY: '0' });
const numeric = (value: string) => value.trim() === '' ? NaN : Number(value);
const format = (n: number) => Number(n.toPrecision(6)).toString();

function sourceData(config: Configuration) {
  const sets = config?.sourceSets ?? [];
  const rows = sets.find(set => set.id === getActiveAnalysisSetId('source', config))?.rows ?? sets[0]?.rows ?? [];
  const lines = rows.filter(row => row.enabled !== false && row.wavelength !== '' && row.wavelength != null)
    .map(row => ({ wavelengthNm: Number(row.wavelength) * 1000, weight: Number(row.weight === '' ? 1 : row.weight ?? 1) }));
  return { lines, density: config?.importedSourceSpectrum ?? [] };
}

function SignalImage({ result }: { result: PlaneSignalResult }) {
  const [cross, setCross] = useState(false);
  const [point, setPoint] = useState({ x: Math.floor(result.width/2), y: Math.floor(result.height/2) });
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height, minimum, maximum, mean, dc, image } = result;
  // Keep an exact dark fringe dark even if cancellation leaves a few ulps.
  // Preserve the raw values in the analysis result.
  const peak = cross ? Math.max(Math.abs(minimum - dc), Math.abs(maximum - dc)) : maximum;
  const limit = peak <= 64 * Number.EPSILON * dc ? 0 : peak;
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const rgba = ctx.createImageData(width, height);
    for (let i = 0; i < image.length; i++) {
      const value = limit ? (image[i] - (cross ? dc : 0)) / limit : 0;
      const j = 4*i;
      if (cross) {
        rgba.data[j] = 255 * (1 + Math.min(0, value));
        rgba.data[j+1] = 255 * (1 - Math.abs(value));
        rgba.data[j+2] = 255 * (1 - Math.max(0, value));
      } else rgba.data[j] = rgba.data[j+1] = rgba.data[j+2] = 255 * value;
      rgba.data[j+3] = 255;
    }
    ctx.putImageData(rgba, 0, 0);
  }, [result, cross, limit]);
  const offset = cross ? dc : 0;
  return <section className="plane-image">
    <div className="scan-bar">
      <select aria-label={t('Image quantity')} value={cross ? 'cross' : 'intensity'} onChange={e => setCross(e.target.value === 'cross')}>
        <option value="intensity">{t('Relative intensity')}</option>
        <option value="cross">{t('Interference term')}</option>
      </select>
      <span>{t('Min')} {format(minimum-offset)}</span>
      <span>{t('Mean')} {format(mean-offset)}</span>
      <span>{t('Max')} {format(maximum-offset)}</span>
      <output>X {point.x+1} · Y {point.y+1}　{format(image[point.y*width+point.x]-offset)}</output>
    </div>
    <canvas ref={canvas} width={width} height={height} aria-label={t('Plane wave image')}
      onPointerMove={event => {
        const r = event.currentTarget.getBoundingClientRect();
        setPoint({ x: Math.max(0,Math.min(width-1, Math.floor((event.clientX-r.left)*width/r.width))),
          y: Math.max(0,Math.min(height-1, Math.floor((event.clientY-r.top)*height/r.height))) });
      }} />
    <div className="plane-scale"><span>{cross ? format(-limit) : '0'}</span>
      <i className={cross ? 'signed' : ''} /><span>{format(limit)}</span></div>
  </section>;
}

export function PlaneSignalPanel({ config, active }: { config: Configuration; active: boolean }) {
  const { lines, density } = sourceData(config);
  const [source, setSource] = useState(density.length ? 'spectrum' : lines.length ? 'table' : 'mono');
  const [mono,setMono] = useState('550');
  const [size,setSize] = useState([256, 256]);
  const [pitch,setPitch] = useState('5');
  const [beams,setBeams] = useState(() => [path(1),path(2)]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [result,setResult] = useState<PlaneSignalResult | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const signature = JSON.stringify([lines, density]);
  useEffect(() => { setResult(null); setError(''); return () => stop.current?.(); }, [signature]);
  useEffect(() => { if (!active) stop.current?.(); }, [active]);
  const reset = () => { resetExecution(); setResult(null); setError(''); };
  const run = async () => {
    if (busy) return;
    reset();
    setBusy(true);
    let worker: Worker | undefined;
    try {
      const input: PlaneSignalInput = {
        width: size[0], height: size[1], pitchUm: numeric(pitch),
        spectrum: source === 'mono' ? [{ wavelengthNm: numeric(mono), weight: 1 }] :
          source === 'table' ? lines : densityToLines(density),
        paths: beams.filter(b => b.enabled).map(b => ({ group:b.group, intensity:numeric(b.intensity),
          opdUm:numeric(b.opdUm), phaseDeg:numeric(b.phaseDeg), angleX:numeric(b.angleX), angleY:numeric(b.angleY) })),
      };
      let engine:'native-rust'|'rust-wasm'='rust-wasm';
      const next = await new Promise<PlaneSignalResult | null>((resolve, reject) => {
        stop.current = () => { worker?.terminate(); resolve(null); };
        if (desktopKernels()) {
          import('../desktop/ipc/native-kernels').then(({invokeHostJob}) =>
            planeSignal(input, (...args) => invokeHostJob('integrate_plane_waves', ...args))
          ).then(result => { engine='native-rust'; resolve(result); },reject);
          return;
        }
        const task = new Worker(new URL('./plane-wave-worker.ts', import.meta.url), {type:'module'});
        worker = task;
        task.onerror = e => reject(new Error(e.message));
        task.onmessage = ({data}) => {
          if(data.engine)engine=data.engine;
          if(data.error)reject(new Error(data.error));else resolve(data.result);
        };
        task.postMessage(input);
      });
      if (!next) { currentExecution()?.mark('cancelled'); return; }
      currentExecution()?.add({stage:'Signal integration', engine, webWorkersObserved:worker ? 1 : 0});
      setResult(next);
      recordAnalysisResult('coherent-signal', { model:'plane-waves', input, ...next, image: Array.from(next.image) });
    } catch (e) {
      computationFailed(e);
      setError(t(e instanceof Error ? e.message : String(e)));
    } finally {
      worker?.terminate();
      stop.current = null;
      setBusy(false);
    }
  };
  const update = (i: number, patch: Partial<ReturnType<typeof path>>) => setBeams(beams.map((b,j)=>i===j?{...b,...patch}:b));
  const samples = source === 'spectrum' ? density : lines;
  const bounds = samples.map(s=>s.wavelengthNm);
  return <section className="plane-signal" hidden={!active}>
    <fieldset disabled={busy} onChange={reset}>
      <div className="scan-bar">
        <label>{t('Source')} <select value={source} onChange={e=>setSource(e.target.value)}>
          <option value="table" disabled={!lines.length}>{t('Design wavelengths')}</option>
          <option value="spectrum" disabled={!density.length}>{t('Imported spectrum')}</option>
          <option value="mono">{t('Monochromatic')}</option>
        </select></label>
        {source === 'mono' ? <label>λ <input type="number" step="any" min="0" value={mono} onChange={e=>setMono(e.target.value)} /> nm</label> :
          bounds.length > 0 && <span>{format(bounds.reduce((a,b)=>Math.min(a,b)))}–{format(bounds.reduce((a,b)=>Math.max(a,b)))} nm · {bounds.length}</span>}
        <label>{t('Detector')} <select value={size.join('x')} onChange={e=>setSize(e.target.value.split('x').map(Number))}>
          {['128x1','256x1','512x1','128x128','256x256','512x256','512x512','1024x1024'].map(s=><option key={s} value={s}>{s.replace('x',' × ')}</option>)}
        </select></label>
        <label>{t('Pixel pitch')} <input type="number" min="0" step="any" value={pitch} onChange={e=>setPitch(e.target.value)} /> µm</label>
        <AnalysisRunButton active={active} busy={busy} run={run} />
      </div>
      <div className="plane-paths"><table><thead><tr><th>{t('On')}</th><th>{t('Optical paths')}</th>
        {columns.map(([key,title])=><th key={key}>{t(title)}</th>)}<th /></tr></thead>
        <tbody>{beams.map((b,i)=><tr key={b.id}>
          <td><input aria-label={t('On')+' '+b.id} type="checkbox" checked={b.enabled} onChange={e=>update(i,{enabled:e.target.checked})}/></td>
          <th scope="row">{b.id}</th>
          {columns.map(([key,title])=><td key={key}><input aria-label={t(title)+' '+b.id}
            type={key==='group'?'text':'number'} step={key==='group'?undefined:'any'} value={b[key]} disabled={!b.enabled}
            onChange={e=>update(i,{[key]:e.target.value})}/></td>)}
          <td><button type="button" disabled={beams.length===1} aria-label={t('Remove')+' '+b.id}
            onClick={()=>{reset();setBeams(beams.filter(row=>row!==b));}}>×</button></td>
        </tr>)}</tbody></table></div>
      <div className="scan-bar"><button type="button" onClick={()=>{
        reset(); const id=beams[beams.length-1].id+1;setBeams([...beams,{...path(id),angleX:'0'}]);
      }}>{t('Add path')}</button><span>{t('Manual inputs at detector · paths in the same group interfere.')}</span></div>
    </fieldset>
    {busy && <button type="button" onClick={()=>stop.current?.()}>{t('Stop')}</button>}
    {error && <div role="alert" className="analysis-window-error">{error}</div>}
    {result && <SignalImage result={result} />}
  </section>;
}
