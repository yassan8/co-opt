import { useEffect, useMemo, useRef, useState } from 'react';
import { getActiveAnalysisSetId, type Configuration } from '../../data/table-configuration';
import { primaryTraceRows, prescriptionValue } from '../../data/optical-subsystems';
import { interferogram, type ObservationGrid, type Interferogram } from '../../analysis/interferogram';
import { availablePaths, prepareBeam } from '../../analysis/interferogram-routes';
import type { DetectorRequest } from '../../analysis/interferogram-detector';
import { zernikeRequest } from '../analysis/zernike-request';
import { runNativeOpdMap } from '../desktop/ipc/client';
import { useLabel } from '../ui/components/SurfaceControls';
import { computationFailed, currentExecution, resetExecution } from '../shared/execution';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText } from '../shared/ui-language';
import { AnalysisRunButton } from './AnalysisRunButton';
import { InterferogramView } from './InterferogramView';

function fringeInputs(config: Configuration) {
  const sources = config.sourceSets?.find(s => s.id === getActiveAnalysisSetId('source',config))?.rows ?? config.source ?? [];
  const fields = config.fieldSets?.find(s => s.id === getActiveAnalysisSetId('field',config))?.rows ?? config.object ?? [];
  return {sources, fields};
}

const numeric=(v:string)=>v.trim() ? Number(v) : NaN;
type Removal='raw'|'pistonRemoved'|'pistonTiltRemoved'|'pistonTiltDefocusRemoved';

export function InterferogramPanel({config, configs, two}:{config:Configuration;configs:Configuration[];two:boolean}) {
  const t=useLabel();
  const {paths,errors}=useMemo(()=>two ? availablePaths([config,...configs.filter(c=>c.id!==config.id)]) :
    {paths:[],errors:[]},[config,configs,two]);
  const [choice,setChoice]=useState([0,1]);
  const [end,setEnd]=useState([-1,-1]);
  const [a,b]=choice.map(i=>paths[i]);
  const {sources,fields}=fringeInputs(two && a ? a.config : config);
  const spectrum=sources.filter(s=>s.enabled!==false && Number(s.wavelength)>0);
  const primary=spectrum.find(s=>s.primary===true || /primary|^1$/i.test(s.primary))??spectrum[0];
  const [wave,setWave]=useState('');
  const wl=Number(spectrum.find(s=>String(s.wavelength)===wave)?.wavelength ?? primary?.wavelength);
  const [field,setField]=useState(0);
  const selected=fields[field]?.enabled!==false && fields[field] ? field : fields.findIndex(f=>f.enabled!==false);
  const [size,setSize]=useState(129);
  const [remove,setRemove]=useState<Removal>('pistonTiltRemoved');
  const [settings,setSettings]=useState({phase:'0',x:'0',y:'0',ratio:'1',multiplier:'1',width:'',height:''});
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<Interferogram|null>(null);
  const [error,setError]=useState('');
  const stop=useRef<(()=>void)|null>(null);
  const revision=useRef(0);
  const reset=()=>{revision.current++;resetExecution();setResult(null);setError('');};
  // Saving MDI geometry can also re-save the project with a fresh timestamp.
  // Keep the running worker and the result for identical optical inputs. Include
  // both *compiled* arms so an edit in an inactive configuration still counts.
  const opticalKey=useMemo(()=>JSON.stringify(two
    ? [a,b].map(path=>path && [
        path.key,path.route,path.config.systemData?.entrancePupilDiameterMm,
        path.config.scanAirIndex ?? path.config.interferometerPrescription?.airIndex,
      ])
    : [primaryTraceRows(config) ?? config.opticalSystem,config.systemData]),
    [two,a,b,config]);
  const illuminationKey=JSON.stringify([sources,fields]);
  useEffect(()=>{
    reset();
    return ()=>{revision.current++;stop.current?.();};
  },[opticalKey,illuminationKey]);
  const endOf=(i:number)=>{
    const last=paths[choice[i]].route.surfaces.length-1;
    return end[i]<1 || end[i]>last ? last : end[i];
  };
  const run=async()=>{
    if (busy) return;
    const owner=currentExecution(), id=revision.current;
    let worker: Worker|undefined;
    setBusy(true);setError('');setResult(null);
    try {
      if (!fields[selected] || !Number.isFinite(wl) || !(wl>0)) throw Error(t('視野と光源の波長を確認してください。','Check the field and source wavelength.'));
      const controls={wavelengthNm:wl*1000,phaseDeg:numeric(settings.phase),fringesX:numeric(settings.x),fringesY:numeric(settings.y),
        intensityRatio:numeric(settings.ratio), multiplier:two?1:numeric(settings.multiplier)};
      let grid:ObservationGrid;
      let info:Record<string,unknown>;
      if (two) {
        if (!a || !b || a.key===b.key) throw Error(t('異なる2光路を選択してください。','Choose two different paths.'));
        const f=fields[selected], angleX=Number(f.xHeightAngle??0), angleY=Number(f.yHeightAngle??0);
        if ((f.position??'Angle')!=='Angle' && (angleX || angleY))
          throw Error(t('2光路の軸外入射は角度視野で指定してください。','For off-axis two-path illumination, use an angular field.'));
        const req:DetectorRequest={size,angleX,angleY,wavelengthNm:controls.wavelengthNm,
          widthMm:settings.width?numeric(settings.width):undefined,heightMm:settings.height?numeric(settings.height):undefined,
          a:prepareBeam(a,controls.wavelengthNm,endOf(0)),b:prepareBeam(b,controls.wavelengthNm,endOf(1))};
        info={paths:[a.name,b.name],end:[endOf(0),endOf(1)],angleX,angleY};
        const samples=await new Promise<ObservationGrid|null>((resolve,reject)=>{
          const job=new Worker(new URL('./interferogram-worker.ts', import.meta.url),{type:'module'});
          worker=job;
          stop.current=()=>{job.terminate();resolve(null);};
          job.onerror=e=>reject(Error(e.message||'Detector worker failed.'));
          job.onmessage=({data})=>data.error ? reject(Error(data.error)) : resolve(data.grid);
          job.postMessage(req);
        });
        if (!samples) {owner?.mark('cancelled');return;}
        grid=samples;
        owner?.add({stage:'Two-path ray tracing',engine:'javascript',webWorkersObserved:1});
      } else {
        const rows=primaryTraceRows(config)??config.opticalSystem;
        if (!rows || rows.length<2) throw Error(t('単一波面には逐次光学系が必要です。分岐した光路は「2光路」で比較できます。','Select a sequential prescription for a single wavefront. For split paths, choose Two paths.'));
        const req=zernikeRequest(rows,sources,fields,selected,wl,size,config.systemData);
        const resp=await runNativeOpdMap({...req,opdDisplayMode:remove,opdWaveNormalization:'trace',pupilGridSampling:'edge-inclusive'});
        owner?.response('Wavefront (OPD)',resp);
        grid={waves:remove==='raw'?resp.rawOpdGrid:resp.displayOpdGrid,halfX:1,halfY:1,unit:'pupil'};
        info={removal:remove,referenceMode:resp.referenceMode,plane:resp.afocalPlane,referenceRadiusMm:resp.referenceSphereRadiusMm};
      }
      if (id!==revision.current) return;
      const data=interferogram(grid,controls);
      owner?.add({stage:'Fringe intensity',engine:'javascript'});
      setResult(data);
      recordAnalysisResult('coherent-interferometer',{model:two?'two-path':'single-wavefront',objectIndex:selected,...info,...data});
    } catch(e) {
      if (id===revision.current) {computationFailed(e,owner);setError(uiText(e instanceof Error?e.message:String(e)));}
    } finally {worker?.terminate();stop.current=null;setBusy(false);}
  };
  const edit=(key:keyof typeof settings,label:string,optional=false)=><label>{label}
    <input type="number" step="any" name={key} value={settings[key]} placeholder={optional?t('開口','Aperture'):''}
      onChange={e=>setSettings({...settings,[key]:e.target.value})}/></label>;
  const noPaths=two && paths.length<2;
  return <section className="ig-panel">
    <fieldset disabled={busy} onChange={reset}>
      {two && !noPaths && <div className="ig-paths">{choice.map((k,i)=>{
        const path=paths[k];
        return <div key={i}>
          <label>{t('光路','Path')} {i?'B':'A'}
            <select name={i?'pathB':'pathA'} value={k} onChange={e=>{
              setChoice(choice.map((v,j)=>i===j?+e.target.value:v));
              setEnd(end.map((v,j)=>i===j?-1:v));
            }}>{paths.map((p,j)=><option value={j} key={p.key}>{p.name}</option>)}</select>
          </label>
          <label>{t('観測面','Target')} {i?'B':'A'}
            <select name={i?'targetB':'targetA'} value={path ? endOf(i) : -1} onChange={e=>setEnd(end.map((v,j)=>i===j?+e.target.value:v))}>
              {path?.route.surfaces.map((s,j)=>j>0&&<option value={j} key={j}>{j===path.route.surfaces.length-1?t('最終面','Last')+' · ':''}{path.config.interferometerPrescription ? s.id : j} {s.label}</option>)}
            </select></label>
        </div>;
      })}</div>}
      {two && !noPaths && choice.map((k,i)=>{
        const path=paths[k];
        if(!path)return null;
        const last=endOf(i);
        const itinerary=path.route.surfaces.slice(0,last+1).map((surface,j)=>{
          const name=surface.label || 'S'+surface.id;
          if(j===0 || j===last)return name;
          return name+' '+(prescriptionValue(surface,'SUT').includes('M')?t('反射','R'):t('透過','T'));
        }).join(' → ');
        const label=t('光路','Path')+' '+(i?'B':'A');
        return itinerary.length>135
          ? <details className="ig-steps" key={i}><summary>{label} · {last+1}{t('面',' surfaces')}</summary>{itinerary}</details>
          : <div className="ig-steps" key={i}><b>{i?'B':'A'}</b> {itinerary}</div>;
      })}
      {noPaths && <p>{t('2つの構成、または共通の入射面と観測面を持つ2光路を用意してください。','Use two configurations or two arms sharing an entrance and observation plane.')}</p>}
      {errors.map((e,i)=><p key={i}>{e}</p>)}
      <div className="ig-fields">
        <label>{t('視野','Field')}<select name="field" value={selected} onChange={e=>setField(+e.target.value)}>
          {fields.map((f,i)=>f.enabled!==false&&<option key={i} value={i}>{i+1} {f.comment??''}</option>)}
        </select></label>
        <label>{t('波長','Wavelength')} (nm)<select name="wave" value={String(wl)} onChange={e=>setWave(e.target.value)}>
          {spectrum.map((s,i)=><option key={i} value={String(s.wavelength)}>{+(s.wavelength*1000).toFixed(6)}{primary===s?' *':''}</option>)}
        </select></label>
        <label>{t('サンプリング','Sampling')}<select name="size" value={size} onChange={e=>setSize(+e.target.value)}>
          {[33,65,129,257,513].map(n=><option key={n} value={n}>{n} × {n}</option>)}
        </select></label>
        {two?<>{edit('width',t('幅','Width')+' (mm)',true)}{edit('height',t('高さ','Height')+' (mm)',true)}</>:
          <label>{t('除去項','Remove')}<select value={remove} name="remove" onChange={e=>setRemove(e.target.value as Removal)}>
            <option value="raw">{t('なし','None')}</option>
            <option value="pistonRemoved">{t('ピストン','Piston')}</option>
            <option value="pistonTiltRemoved">{t('ピストン・傾き','Piston, tilt')}</option>
            <option value="pistonTiltDefocusRemoved">{t('ピストン・傾き・デフォーカス','Piston, tilt, defocus')}</option>
          </select></label>}
        {!noPaths && <AnalysisRunButton active busy={busy} run={run}/>}
      </div>
      {!noPaths && <div className="ig-fields">
        {edit('x',t('X方向の縞数','X fringes'))}{edit('y',t('Y方向の縞数','Y fringes'))}
        {edit('phase',t('初期位相','Phase')+' (°)')}{edit('ratio',two?t('強度比 B/A','Ratio B/A'):t('強度比 参照/測定','Ref/test ratio'))}
        {!two && edit('multiplier',t('OPD倍率','OPD factor'))}
      </div>}
    </fieldset>
    {busy && two && <button type="button" onClick={()=>stop.current?.()}>{t('停止','Stop')}</button>}
    {error && <div role="alert" className="analysis-window-error">{error}</div>}
    {!noPaths && <p className="ig-explain">{two?t('共通の平面波を入射し、同じ観測点での光路差 A − B を使用。幅と高さの空欄は共通開口。','Common plane-wave input. A − B at matching detector coordinates. Blank dimensions use the common aperture.'):
      config.systemData?.imageSpace==='afocal'?t('視野ごとの基準平面に対する波面収差を使用。','Wavefront relative to the reference plane for this field.'):
      t('入射瞳の各点で基準球に対する波面収差を使用。','Wavefront relative to the reference sphere across the entrance pupil.')}</p>}
    {result && <InterferogramView data={result}/>}
  </section>;
}
