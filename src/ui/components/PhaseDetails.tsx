import {useEffect,useState} from 'react';
import type {PhaseRow,Spectrum} from '../../../analysis/phase-difference';
import {loadSystemConfigurations} from '../../../data/table-configuration';
import {useLabel} from './SurfaceControls';
import {saveSurfaceFile} from './SurfaceResults';
import './phase-details.css';

function Graph({s}:{s:Spectrum}){
  const a=s.values;
  const lo=Math.min(...a.map(p=>p.phase)),hi=Math.max(...a.map(p=>p.phase));
  const x=(p:number)=>250*(p-a[0].nm)/(a[a.length-1].nm-a[0].nm);
  const y=(p:number)=>hi===lo?50:2+96*(hi-p)/(hi-lo);
  return <div className="phase-plot">
    <div className="phase-ticks"><span>{hi.toFixed(4)}</span><span>{lo.toFixed(4)}</span></div>
    <svg viewBox="0 0 250 100" preserveAspectRatio="none" role="img" aria-label="Phase (cycles) / nm">
      <polyline fill="none" stroke="var(--ui-link,#1061be)" strokeWidth="1.65" vectorEffect="non-scaling-stroke"
        points={a.map(p=>x(p.nm)+','+y(p.phase)).join(' ')}/>
    </svg>
    <div className="phase-axis"><span>{a[0].nm}</span><span>nm</span><span>{a[a.length-1].nm}</span></div>
  </div>;
}

export function PhaseDetails({row}:{row:PhaseRow & {configId?:string}}) {
  const t=useLabel();
  const [data,show]=useState<Spectrum>();
  const [error,notify]=useState('');
  const signature=JSON.stringify([row.operand,row.configId,row.param1,row.param2,row.param3,row.param4,row.param5]);
  useEffect(()=>{
    let revision=0;
    const update=async()=>{
      const serial=++revision;
      show(undefined);notify('');
      try{
        const [{connectedComponent},{calculatePhase},{preloadRustRayTracingWasm},{resolvePickups}]=await Promise.all([
          import('../../../analysis/connected-requirements'),import('../../../analysis/phase-difference'),
          import('../../../rust-wasm/ts/raytracing/rust-raytracing-wasm'),import('../../../data/lens-cell-controls')]);
        const kernel=await preloadRustRayTracingWasm();
        if(serial!==revision)return;
        const sys=loadSystemConfigurations();
        const source=sys.configurations.find(c=>String(c.id)===String(row.configId||sys.activeConfigId));
        if(!source)throw Error('Select a configuration.');
        const component=connectedComponent(source,String(row.param1??'').trim());
        component.opticalSubsystems=structuredClone(component.opticalSubsystems);
        resolvePickups(component);
        show(calculatePhase(component,row,kernel));
      }catch(e){if(serial===revision)notify((e as Error).message);}
    };
    const events=['coopt:system-configurations-updated','coopt:project-replaced'];
    let timer=setTimeout(update,120);
    const refresh=()=>{revision++;show(undefined);clearTimeout(timer);timer=setTimeout(update,120);};
    events.forEach(k=>window.addEventListener(k,refresh));
    return ()=>{revision++;clearTimeout(timer);events.forEach(k=>window.removeEventListener(k,refresh));};
  },[signature]);
  if(!data)return <div className="phase-details" role="status">{error||t('計算中…','Calculating…')}</div>;
  const single=row.operand==='PHASE_DIFF';
  const save=async()=>{
    try{
      const {phaseCsv}=await import('../../../analysis/phase-difference');
      await saveSurfaceFile('co-opt-'+row.operand+'.csv',phaseCsv(data),'csv');
    }catch(e){notify((e as Error).message);}
  };
  return <div className="phase-details">
    <div className="phase-head"><output>{data.value.toFixed(6)} {t('周期','cycles')}</output>
      <button type="button" onClick={save}>{t('位相差CSV','Phase CSV')}</button></div>
    <div>{data.measurement} − {data.reference}</div>
    <div>{data.backend==='native-rust'?'Native Rust':'Rust-WASM'} · {t('検出面','Detector')} ({data.detector.join(', ')}) mm</div>
    {single?data.values.map((p,i)=><div key={i}>{p.nm} nm　{p.phase.toFixed(6)}<br/>
      {t('伝搬','Path')} {p.propagation.toFixed(6)}　{t('格子','Grating')} {p.grating.toFixed(6)}</div>)
      :<><Graph s={data}/><div>{row.operand==='PHASE_PV'?t('全波長の最大値 − 最小値','All wavelengths, maximum − minimum'):
        data.sourceWeighted?t('分光強度で重み付け','Spectrum weighted'):t('等分光強度','Uniform spectral density')}</div></>}
    {error&&<div role="alert">{error}</div>}
  </div>;
}
