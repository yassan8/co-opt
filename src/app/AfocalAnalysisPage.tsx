import { useEffect, useRef, useState } from 'react';
import type { Configuration } from '../../data/table-configuration';
import { primaryTraceRows } from '../../data/optical-subsystems';
import { runAngularMtf, runAngularPsf } from '../desktop/ipc/client';
import { recordAnalysisResult } from '../shared/analysis-result';
import type { AngularInput, AngularMtfResult, AngularPsfResult } from '../shared/contracts/optics';
import { currentExecution, computationFailed } from '../shared/execution';
import { mapPixel, mapRamp } from '../shared/map-palette';
import { OpticsChart } from '../shared/optics-chart';
import { analysisChoice } from '../shared/ui-language';
import { useMapPalette } from '../shared/use-map-palette';
import { useLabel } from '../ui/components/SurfaceControls';
import { AnalysisGridSamplingField, ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import { AnalysisRunButton } from './AnalysisRunButton';
import { ExecutionPanel } from './ExecutionPanel';
import { PlaneInfo } from './ImageSpace';
import { buildObjectOptions, buildWavelengthEntries, buildWavelengthOptions, getPrimaryWavelength } from './psf-input';

export type AngularView = 'psf' | 'multi-field-psf' | 'mtf' | 'through-focus-mtf' | 'field-mtf';
type Output = { kind:'psf'; points:AngularPsfResult[] } | { kind:'mtf'; points:AngularMtfResult[] };
const grids = ANALYSIS_PUPIL_SAMPLING_OPTIONS.filter(n=>n<=512);
const fmt = (x:number) => Number(x.toPrecision(5));
const series = (n:number, a:number, b:number) => Array.from({length:n}, (_,i)=>a+(b-a)*i/(n-1));

function PsfTile({data,range,log}:{data:AngularPsfResult;range:number;log:boolean}) {
  const t=useLabel(), canvas=useRef<HTMLCanvasElement>(null), palette=useMapPalette();
  const {psf,pixelSizeMrad:step,centerIndex:center,afocalPlane}=data;
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');
    if(!ctx)return;
    const n=ctx.canvas.width;
    const image=ctx.createImageData(n,n);
    const ramp=mapRamp(palette,'intensity');
    let peak=0;
    for(const row of psf) for(const x of row) peak=Math.max(peak,x);
    if(peak<=0)return;
    // An odd canvas has a sample exactly on the primary chief. The y axis points up.
    const pixels=2*range/(step*(n-1));
    for(let j=0;j<n;j++) {
      const y=center+((n-1)/2-j)*pixels;
      const b=Math.floor(y), dy=y-b, lo=psf[b], hi=psf[b+1];
      for(let i=0;i<n;i++) {
        const x=center+(i-(n-1)/2)*pixels, a=Math.floor(x), dx=x-a;
        const v=((1-dy)*((lo?.[a]??0)*(1-dx)+(lo?.[a+1]??0)*dx)
          +dy*((hi?.[a]??0)*(1-dx)+(hi?.[a+1]??0)*dx))/peak;
        mapPixel(ramp.bytes,image.data,(j*n+i)*4,log?Math.max(0,1+Math.log10(Math.max(1e-5,v))/5):v);
      }
    }
    ctx.putImageData(image,0,0);
  },[psf,step,center,range,log,palette]);
  return <figure className="af-psf">
    <figcaption>{t('視野','Field')} {afocalPlane.objectIndex+1} · {fmt(step)} mrad/px</figcaption>
    <div className="af-box">
      <div className="af-y" aria-hidden="true"><span>{fmt(range)}</span><span>0</span><span>−{fmt(range)}</span></div>
      <canvas ref={canvas} width={401} height={401} aria-label={'PSF ±'+fmt(range)+' mrad'}/>
      <div className="af-x"><span>−{fmt(range)}</span><span>0 mrad</span><span>{fmt(range)}</span></div>
    </div>
  </figure>;
}

function PsfView({points}:{points:AngularPsfResult[]}) {
  const t=useLabel();
  const [log,setLog]=useState(true),[zoom,setZoom]=useState(2);
  const limit=Math.min(...points.map(p=>p.pixelSizeMrad*(p.centerIndex-1)));
  return <div className="af-psf-content">
    <div className="af-controls">
      <label>{t('表示倍率','Zoom')} <select value={zoom} onChange={e=>setZoom(+e.target.value)}>
        {[1,2,4,8,16].map(n=><option key={n} value={n}>{n}×</option>)}
      </select></label>
      <label><input type="checkbox" checked={log} onChange={e=>setLog(e.target.checked)}/>
        {t('対数表示','Log scale')} (10⁻⁵…1)</label>
      <span>{t('各視野のピークを1に正規化','Normalized to each field peak')}</span>
    </div>
    <div className="af-tiles">{points.map(p=><PsfTile key={p.afocalPlane.objectIndex} data={p} log={log} range={limit/zoom}/>)}</div>
  </div>;
}

function MtfChart({type,points,config}:{type:AngularView;points:AngularMtfResult[];config:Configuration}) {
  const chart=useRef<HTMLDivElement>(null), t=useLabel();
  const field=type==='field-mtf', throughFocus=type==='through-focus-mtf';
  const rows=points.map(p=>config.object[p.afocalPlane.objectIndex]);
  const angular=field&&rows.every(r=>String(r?.position).toLowerCase()==='angle');
  const axis=angular&&rows.every(r=>Number(r.xHeightAngle||0)===0)?'yHeightAngle':
    angular&&rows.every(r=>Number(r.yHeightAngle||0)===0)?'xHeightAngle':undefined;
  const xLabel=field?(axis?(axis==='yHeightAngle'?'Y':'X')+t(' 画角 (°)',' Field (°)'):t('視野番号','Field number')):throughFocus?t('収束度 (D)','Vergence (D)'):t('空間周波数 (cycles/mrad)','Spatial frequency (cycles/mrad)');
  const label=points[0].method==='diffraction'?t('回折MTF','Diffraction MTF'):t('幾何MTF','Geometric MTF');
  useEffect(()=>{
    const node=chart.current;
    if(!node || !OpticsChart)return;
    const single=!throughFocus&&!field;
    const f=points[0].frequenciesCyclesPerMrad;
    const x=single?f:points.map(p=>field?(axis?Number(config.object[p.afocalPlane.objectIndex][axis]||0):p.afocalPlane.objectIndex+1):p.defocusDiopters);
    const curves=(single?[0]:f).flatMap((freq,i)=>
      (['tangential','sagittal'] as const).map((axis,k)=>({
        x,y:single?points[0][axis]:points.map(p=>p[axis][i]),
        type:'scatter',mode:field?'lines+markers':'lines',
        name:(k?'S':'T')+(single?'':' '+freq+' cycles/mrad'),
        line:{color:['#2268c9','#cf6222','#059673','#874bc4','#dd3b64','#188897'][single?k:i],width:2,dash:k?'dash':'solid'},
      })));
    void OpticsChart.render(node,curves,{title:label,xaxis:{title:xLabel},yaxis:{title:'MTF',range:[0,1.04]},
      margin:{l:58,r:20,t:38,b:46},showlegend:true});
    return ()=>OpticsChart.purge(node);
  },[points,field,throughFocus,xLabel,label,config,axis]);
  return <div className="analysis-window-chart af-chart" aria-label={label+' · '+xLabel} ref={chart}/>;
}

export default function AfocalAnalysisPage({type,config}:{type:AngularView;config:Configuration}) {
  const t=useLabel();
  const psf=type==='psf'||type==='multi-field-psf', multi=type==='multi-field-psf'||type==='field-mtf';
  const focus=type==='through-focus-mtf';
  const location=config.systemData.afocalReferencePlane??'exit-pupil';
  const [wave,setWave]=useState('all'), [field,setField]=useState(0);
  const [method,setMethod]=useState<'diffraction'|'geometric'>('diffraction');
  const [requested,setGrid]=usePupilSampling(64), grid=Math.min(512,requested);
  const [freq,setFreq]=useState(multi?'1, 2, 4':focus?'1':'10'), [range,setRange]=useState('0.5');
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [progress,setProgress]=useState(0);
  const [result,setResult]=useState<Output>();
  const active=useRef<AbortController|null>(null);
  const wavelengths=buildWavelengthOptions(null,config.source);
  const fields=buildObjectOptions(config.object).filter(o=>config.object[+o.value]?.enabled!==false);
  const selected=fields.some(o=>+o.value===field)?field:Number(fields[0]?.value);
  useEffect(()=>()=>active.current?.abort(),[]);
  useEffect(()=>{setResult(undefined);setError('');},[wave,selected,method,grid,freq,range]);
  async function run() {
    const owner=currentExecution();
    const task=new AbortController();
    active.current=task;
    setBusy(true); setProgress(0); setResult(undefined); setError('');
    try {
      if(!fields.length)throw Error(t('使用する視野を指定してください。','Enable at least one field.'));
      const rows=config.source.filter(row=>row.enabled!==false);
      const weighted=rows.filter(row=>row.weight==null||row.weight===''||Number(row.weight)>0);
      if(wave==='all'&&(!weighted.length||rows.some(row=>Number(row.weight)<0)))
        throw Error(t('波長ごとの重みを確認してください。','Check the wavelength weights.'));
      const spectrum=buildWavelengthEntries(wave,weighted,getPrimaryWavelength(null,config.source));
      const opticalSystemRows=primaryTraceRows(config)??config.opticalSystem;
      const pupil=Number(config.systemData.entrancePupilDiameterMm)/2;
      const values=freq.trim().split(/[,、，\s]+/).map(Number);
      if(!psf&&(values.length>(multi||focus?6:1)||!values.every(f=>f>0&&Number.isFinite(f))))
        throw Error(t('空間周波数には正の数を入力してください。','Enter positive spatial frequencies.'));
      if(focus&&!(+range>0&&Number.isFinite(+range)))
        throw Error(t('焦点の範囲には正の数を入力してください。','Use a positive vergence range.'));
      const frequenciesCyclesPerMrad=type==='mtf'?series(101,0,values[0]):values;
      const steps=focus?series(11,-Number(range),Number(range)):[0];
      const indices=multi?fields.map(o=>+o.value):[selected];
      const images:AngularPsfResult[]=[], curves:AngularMtfResult[]=[];
      for(const objectIndex of indices)for(const defocusDiopters of steps) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(task.signal.aborted)return;
        const input:AngularInput={opticalSystemRows,objectRows:config.object,sourceRows:config.source,objectIndex,
          pupilRadiusMm:pupil>0?pupil:undefined,afocalReferencePlane:location,gridSize:grid,defocusDiopters,
          wavelengths:spectrum.map(w=>w.wavelength),weights:spectrum.map(w=>w.weight)};
        const point=psf?await runAngularPsf(input):await runAngularMtf({...input,method,frequenciesCyclesPerMrad});
        if(task.signal.aborted)return;
        owner?.response('Angular '+point.kind.toUpperCase(),point);
        if(point.kind==='psf') images.push(point); else curves.push(point);
        setProgress((curves.length+images.length)/(steps.length*indices.length));
      }
      const output:Output=psf?{kind:'psf',points:images}:{kind:'mtf',points:curves};
      setResult(output);
      recordAnalysisResult(type,{imageSpace:'afocal',spectrum,grid,backend:output.points[0].backend,
        points:psf?images.map(({psf:_,...point})=>point):curves});
    } catch(e) {
      if(!task.signal.aborted){
        computationFailed(e,owner);
        setError(e instanceof Error?e.message:String(e));
      }
    } finally {
      if(active.current===task){active.current=null;setBusy(false);}
    }
  }
  const points=result?.points;
  return <div className="analysis-window-page af-view" data-analysis-kind={type} data-coopt-inputs-ready="true">
    <div className="analysis-window-commandbar">
      <fieldset disabled={busy}>
        <label className="analysis-window-field"><span>{t('波長','Wavelength')}</span>
          <select value={wave} onChange={e=>setWave(e.target.value)}>
            {wavelengths.map(w=><option key={w.value} value={w.value}>{analysisChoice(w.label)}</option>)}
          </select></label>
        {!multi&&<label className="analysis-window-field"><span>{t('視野','Field')}</span>
          <select value={selected} onChange={e=>setField(+e.target.value)}>
            {fields.map(o=><option key={o.value} value={o.value}>{analysisChoice(o.label)}</option>)}
          </select></label>}
        {!psf&&<>
          <label className="analysis-window-field"><span>{t('方式','Method')}</span>
            <select value={method} onChange={e=>setMethod(e.target.value==='geometric'?'geometric':'diffraction')}>
              <option value="diffraction">{t('回折','Diffraction')}</option>
              <option value="geometric">{t('幾何光学','Geometric')}</option>
            </select></label>
          <label className="analysis-window-field">
            <span>{type==='mtf'?t('上限','Max'):t('周波数','Frequencies')} (cycles/mrad)</span>
            <input type="text" value={freq} onChange={e=>setFreq(e.target.value)}/>
          </label>
          {focus&&<label className="analysis-window-field"><span>{t('収束度','Vergence')} ± (D)</span>
            <input type="number" min="0" step="any" value={range} onChange={e=>setRange(e.target.value)}/></label>}
        </>}
        <AnalysisGridSamplingField value={grid} options={grids} onValueChange={v=>setGrid(+v)}/>
      </fieldset>
      <AnalysisRunButton busy={busy} run={run} stop={()=>active.current?.abort()}/>
    </div>
    <ExecutionPanel/>
    <PlaneInfo location={location} planes={points?.slice(0,focus?1:undefined).map(p=>p.afocalPlane)}/>
    {busy&&<progress max={1} value={progress}/>}
    {points?.some(p=>p.undersampled)&&<div className="af-warn" role="status">{t(
      '隣接点の位相差が半波長を超えています。瞳サンプリングを増やして収束を確認してください。',
      'The phase step exceeds half a wave. Increase the pupil sampling and check convergence.')}</div>}
    {error?<div role="alert" className="analysis-window-error">{error}</div>:result?.kind==='psf'?<PsfView points={result.points}/>:
      result?.kind==='mtf'?<MtfChart type={type} points={result.points} config={config}/>:!busy&&
      <div className="af-empty">{psf?t('基準主光線を原点とする角度分布 (mrad)','Angular intensity relative to the primary chief (mrad)'):
        t('角度空間周波数 (cycles/mrad)','Angular spatial frequency (cycles/mrad)')}</div>}
  </div>;
}
