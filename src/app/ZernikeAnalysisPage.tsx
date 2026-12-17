import { PlaneInfo } from './ImageSpace';
import type { AfocalPlane } from '../shared/contracts/optics';
import {mapRamp,mapGradient,mapPixel,type MapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLabel } from '../ui/components/SurfaceControls';
import { diskTerms, basis, type Term } from '../analysis/zernike-terms';
import { zernikeRequest } from '../analysis/zernike-request';
import { ZernikeComparisonView } from './ZernikeComparisonView';
import { compareZernikeGrid,type ZernikeComparison as Fit } from '../../rust-wasm/ts/requirement-kernels';
import { runNativeOpdMap } from '../desktop/ipc/client';
import { lastKernelEngine } from '../desktop/ipc/kernel-runtime';
import { currentExecution, computationFailed } from '../shared/execution';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText } from '../shared/ui-language';
import { getBestAnalysisWindow, getRowsFromWindow } from './analysis-rows';
import { AnalysisRunButton } from './AnalysisRunButton';
import { AnalysisGridSamplingField, ANALYSIS_PUPIL_SAMPLING_OPTIONS, usePupilSampling } from './AnalysisGridSamplingField';
import { ExecutionPanel } from './ExecutionPanel';
import { useSurfaceContext } from './SurfaceSession';
import './zernike-analysis.css';

const precision = (c:number) => Math.abs(c) < .0000005 && c !== 0 ? c.toExponential(2) : c.toFixed(6);
const readRows = () => getRowsFromWindow(getBestAnalysisWindow());

function disk(term:Term, coefficient:number, extent:number, size:number,ramp:MapRamp) {
  const pixels = new Uint8ClampedArray(size*size*4);
  for (let j=0; j<size; ++j) for (let i=0; i<size; ++i) {
    const x=(2*i+1)/size-1, y=1-(2*j+1)/size, r=Math.hypot(x,y);
    if (r>1) continue;
    const value = extent ? coefficient*basis(term,r,Math.atan2(y,x))/extent : 0;
    mapPixel(ramp.bytes,pixels,(j*size+i)*4,(1+value)/2);
  }
  return new ImageData(pixels,size,size);
}

function ModeDisk({term,coefficient,extent,ramp}:{term:Term;coefficient:number;extent:number;ramp:MapRamp}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const node=ref.current;
    if(node) node.getContext('2d')?.putImageData(disk(term,coefficient,extent,node.width,ramp),0,0);
  },[term,coefficient,extent,ramp]);
  return <canvas ref={ref} width={104} height={104} aria-hidden="true"/>;
}

function Results({fit,um}:{fit:Fit;um:boolean}) {
  const t=useLabel();
  const ramp=mapRamp(useMapPalette(),'signed');
  const [active,setActive]=useState(4);
  const [individual,setIndividual]=useState(false);
  const [plot,setPlot]=useState(false);
  const [compare,setCompare]=useState(false);
  const table=useRef<HTMLDivElement>(null);
  const terms=useMemo(()=>diskTerms.slice(0,fit.coefficients.length),[fit]);
  const order=terms[terms.length-1].n;
  const byIndex=useMemo(()=>[...terms].sort((a,b)=>a.noll-b.noll),[terms]);
  const selected=byIndex[active-1] || byIndex[0];
  const unit=um?'µm':'λ', scale=um?fit.wave:1;
  const value=(term:Term)=>fit.coefficients[term.osa]*scale;
  // |R_n^m| <= 1 on the unit disk, so the shared bound includes the rim.
  const limit=(term:Term)=>term.norm*Math.abs(value(term));
  const extent=Math.max(...terms.map(limit));
  const description=(term:Term)=>'N'+term.noll+'  '+(term.name?uiText(term.name)+'  ':'')+precision(value(term))+' '+unit+'  ·  '+term.polynomial;
  useEffect(()=>{
    if(!plot&&!compare) table.current?.querySelector('tr[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[plot,active,compare]);
  return <section className="zf-results" data-pane={compare?'comparison':plot?'pyramid':'list'}>
    <div className="zf-summary">
      <span>{t('係数RMS（ピストン・傾き除外）','Coefficient RMS without piston or tilt')} <b>{precision(fit.rms*scale)} {unit}</b></span>
      <span>{t('フィット点','Fit samples')} {fit.used}</span>
      <span>{t('最高次数','Max. order')} n = {order}</span>
      <div className="zf-tabs">
        <button className="zf-wide" type="button" aria-pressed={!compare} onClick={()=>setCompare(false)}>{t('係数・ピラミッド','Terms & pyramid')}</button>
        <button className="zf-narrow" type="button" aria-pressed={!plot&&!compare} onClick={()=>{setPlot(false);setCompare(false);}}>{t('係数','Table')}</button>
        <button className="zf-narrow" type="button" aria-pressed={plot&&!compare} onClick={()=>{setPlot(true);setCompare(false);}}>{t('ピラミッド','Pyramid')}</button>
        <button type="button" aria-pressed={compare} onClick={()=>setCompare(true)}>{t('波面比較','Wavefront comparison')}</button>
      </div>
    </div>
    {compare?<ZernikeComparisonView data={fit} um={um} ramp={ramp}/>:<>
    <div className="zf-detail">
      <b>N{selected.noll}</b><span>{selected.name?uiText(selected.name):''} {precision(value(selected))} {unit}</span>
      <span className="zf-formula">{selected.polynomial}</span>
    </div>
    <div className="zf-columns">
      <div ref={table} className="zf-scroll">
        <table>
          <thead><tr><th>Noll</th><th>n</th><th>m</th><th>{t('係数','Coefficient')} ({unit})</th><th>{t('多項式','Polynomial')} Z(ρ, θ)</th></tr></thead>
          <tbody>{byIndex.map(term=><tr key={term.noll} aria-selected={term===selected}
            data-noll={term.noll} title={description(term)} onClick={()=>setActive(term.noll)}>
            <td><button type="button" aria-label={description(term)}>N{term.noll}</button></td>
            <td>{term.n}</td><td>{term.m}</td>
            <td data-waves={fit.coefficients[term.osa]}>{precision(value(term))}</td>
            <td className="zf-formula">{term.polynomial}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="zf-map">
        <div className="zf-legend">
          <strong>{t('各項の寄与','Contributions')} C · Z</strong>
          <label><input type="checkbox" checked={individual} onChange={e=>setIndividual(e.target.checked)}/>{t('項ごとに配色','Scale per term')}</label>
          <span>{individual?'−':'−'+extent.toPrecision(3)} <i style={{background:mapGradient(ramp)}}/> {individual?'+':'+'+extent.toPrecision(3)+' '+unit}</span>
        </div>
        <div className="zf-grid">
          {Array.from({length:order+1},(_,n)=><div className="zf-level" key={n}>
            <span>n={n}</span>
            {terms.filter(term=>term.n===n).map(term=>
              <button key={term.noll} type="button" data-noll={term.noll} aria-pressed={term===selected}
                title={description(term)} aria-label={description(term)} onClick={()=>setActive(term.noll)}>
                <ModeDisk ramp={ramp} term={term} coefficient={value(term)} extent={individual?limit(term):extent}/>
                <span>N{term.noll}</span>
              </button>)}
          </div>)}
        </div>
      </div>
    </div>
    <div className="zf-note">{t('入射瞳の単位円で正規化。θ は +X から反時計回り。左から右へ m が増加。','Unit RMS over the entrance disk. θ runs counterclockwise from +X. m increases to the right.')}</div>
    </>}
  </section>;
}

export default function ZernikeAnalysisPage(){
  const t=useLabel();
  const {context}=useSurfaceContext();
  const system=context?.config.systemData;
  const afocal=system?.imageSpace==='afocal'?system.afocalReferencePlane ?? 'exit-pupil':undefined;
  const [planes,setPlanes]=useState<AfocalPlane[]>([]);
  const [grid,setGrid]=usePupilSampling(32);
  const [object,setObject]=useState(0);
  const [wave,setWave]=useState('');
  const [um,setUm]=useState(false);
  const [busy,setBusy]=useState(false);
  const [fit,setFit]=useState<Fit>();
  const [error,setError]=useState('');
  const [rows,setRows]=useState(readRows);
  const revision=useRef(0);
  useEffect(()=>{
    const refresh=()=>setRows(readRows());
    refresh();
    window.addEventListener('coopt:main-ready',refresh);
    return ()=>window.removeEventListener('coopt:main-ready',refresh);
  },[context?.revision]);
  const spectrum=rows.sourceRows.filter(s=>Number(s?.wavelength)>0);
  const primary=spectrum.find(s=>s.primary===true || /primary|^1$/i.test(s.primary))??spectrum[0];
  const wl=Number(spectrum.find(s=>String(s.wavelength)===wave)?.wavelength??primary?.wavelength);
  const field=object<rows.objectRows.length?object:0;
  useEffect(()=>{
    revision.current++;setFit(undefined);setPlanes([]);setError('');
  },[context?.revision,grid,field,wl]);
  const run=async()=>{
    const owner=currentExecution(), id=revision.current;
    setBusy(true);setFit(undefined);setError('');
    try{
      const data=readRows();
      if(!data.objectRows[field] || !data.sourceRows.some(row=>Number(row.wavelength)===wl) || data.opticalSystemRows.length<2)
        throw new Error(t('光学系・視野・波長を確認してください。','Check the prescription, field and wavelength.'));
      const req=zernikeRequest(data.opticalSystemRows,data.sourceRows,data.objectRows,field,wl,grid,system);
      const resp=await runNativeOpdMap(req);
      if(id!==revision.current) return;
      owner?.response('Wavefront (OPD)',resp);
      const result=compareZernikeGrid(resp.displayOpdGrid,resp.gridSize,wl,field);
      if(!result)
        throw new Error(t('有効な波面点が不足しています。瞳サンプリングや開口を確認してください。','Not enough independent wavefront points. Check sampling and apertures.'));
      owner?.add({stage:'Zernike fitting',engine:lastKernelEngine()});
      const {coefficients,stats}=result;
      setFit(result);
      setPlanes(resp.afocalPlane?[resp.afocalPlane]:[]);
      recordAnalysisResult('zernike',{afocalPlane:resp.afocalPlane,objectIndex:field,wavelengthUm:wl,gridSize:resp.gridSize,
        pupilSamplingMode:'entrance',opdDisplayMode:'pistonTiltRemoved',samples:result.used,coefficientRmsWaves:result.rms,
        comparedSamples:result.measured,opdRmsWaves:stats[0].rms,fitRmsWaves:stats[1].rms,
        residualRmsWaves:stats[2].rms,residualPvWaves:stats[2].pv,
        terms:coefficients.map((waves,i)=>{const {noll,n,m,polynomial}=diskTerms[i];return {noll,n,m,polynomial,waves,um:waves*wl};})});
    }catch(e){
      computationFailed(e,owner);
      if(id===revision.current)setError(e instanceof Error?e.message:String(e));
    }finally{setBusy(false);}
  };
  return <div className="analysis-window-page zf" data-analysis-kind="zernike">
    <div className="analysis-window-commandbar">
      <label className="analysis-window-field"><span>{t('視野','Field')}</span>
        <select value={field} onChange={e=>setObject(+e.target.value)}>
          {rows.objectRows.map((r,i)=><option key={i} value={i}>{i+1} {r?.comment||''}</option>)}
        </select></label>
      <label className="analysis-window-field"><span>{t('波長','Wavelength')} (nm)</span>
        <select value={Number.isFinite(wl)?String(wl):''} onChange={e=>setWave(e.target.value)}>
          {spectrum.map((s,i)=><option key={i} value={String(Number(s.wavelength))}>{+(s.wavelength*1000).toFixed(5)}{s===primary?' *':''}</option>)}
        </select></label>
      <AnalysisGridSamplingField value={grid} onValueChange={v=>setGrid(+v)} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS}/>
      <label className="analysis-window-field"><span>{t('単位','Unit')}</span>
        <select value={um?'um':'waves'} onChange={e=>setUm(e.target.value==='um')}><option value="waves">λ</option><option value="um">µm</option></select></label>
      <AnalysisRunButton busy={busy} run={run}/>
    </div>
    <ExecutionPanel/>
    {afocal&&<PlaneInfo location={afocal} planes={planes}/>}
    {error?<div role="alert" className="analysis-window-error">{error}</div>:fit?<Results fit={fit} um={um}/>:
      <div className="zf-placeholder">{busy?uiText('Calculating…'):t('入射瞳のOPDからピストンと傾きを除去し、最大8次までフィットします。','Fit the entrance-pupil OPD through order 8 after removing piston and tilt.')}</div>}
  </div>;
}
