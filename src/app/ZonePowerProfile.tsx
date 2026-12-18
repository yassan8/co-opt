import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { zoneSources } from '../analysis/zone-sources';
import { surfaceCsv } from '../analysis/surface-csv.mjs';
import { saveSurfaceFile } from '../ui/components/SurfaceResults';
import { useSurfaceContext } from './SurfaceSession';
import { getBestAnalysisWindow, getRowsFromWindow } from './analysis-rows';
import { resolveSurfaceRequest } from '../analysis/surface-model.mjs';
import { runSurfaceWorker } from '../analysis/surface-worker-client.mjs';
import { useUiLanguage } from '../shared/ui-language';
import type { Data } from '../ui/components/SurfaceControls';
import { currentExecution } from '../shared/execution';
import { OpticsChart } from '../shared/optics-chart';
import { wavelengthColor } from '../shared/spectral-color';
import { recordAnalysisResult } from '../shared/analysis-result';

type Profile = {
  wavelengthNm:number; surfaceIndex:number; outerMm:number; joinsMm:number[];
  paraxialDptr:number; validSamples:number; points:{radiusMm:number; powerDptr:number|null}[];
};
type Label = (ja:string,en:string)=>string;

function drawProfile(element:HTMLElement, profiles:Profile[], whole:boolean, delta:boolean, t:Label) {
  const {surfaceIndex,joinsMm,outerMm}=profiles[0];
  let min=Infinity,max=-Infinity;
  const traces=profiles.map(({wavelengthNm,points})=>{
    const x:(number|null)[]=[],y:(number|null)[]=[];
    let last=-1;
    for(const {radiusMm,powerDptr} of points) {
      // A C0 edge has two slopes. A clipped ray is also a gap, never zero power.
      if(last>=0 && joinsMm.some(j=>last<j && j<=radiusMm)) {x.push(null);y.push(null);}
      x.push(powerDptr); y.push(radiusMm);
      last=radiusMm;
      if(powerDptr!=null){min=Math.min(min,powerDptr);max=Math.max(max,powerDptr);}
    }
    return {name:+wavelengthNm.toFixed(4)+' nm',mode:'lines+markers',x,y,connectgaps:false,
      line:{color:wavelengthColor(wavelengthNm/1000),width:1.8},marker:{size:2.4}};
  });
  const title=whole?t('後頂点屈折力','Back vertex power'):t('面の屈折力','Surface power');
  const pad=Math.max(0.005,(max-min)*.05);
  return OpticsChart!.render(element,traces,{
    showlegend:true,margin:{l:78,b:66,r:30,t:25},
    xaxis:{title:title+(delta?t(' − 近軸値',' − paraxial power'):'')+' (Dptr)',range:[min-pad,max+pad]},
    yaxis:{title:'S'+surfaceIndex+t(' 上の半径 (mm)',' radius (mm)'),range:[0,outerMm]},
    shapes:joinsMm.map(y=>({type:'line',xref:'paper',x0:0,x1:1,y0:y,y1:y,
      line:{color:'#78869b',width:1,dash:'dash'}})),
  });
}

export function useZonePower(enabled:boolean, chart:RefObject<HTMLDivElement|null>, busy:boolean, rays:number) {
  const lang=useUiLanguage();
  const t=useCallback((ja:string,en:string)=>lang==='ja'?ja:en,[lang]);
  const {context}=useSurfaceContext(enabled);
  const [quantity,setQuantity]=useState('longitudinal');
  const [mode,setMode]=useState('surface');
  const [index,select]=useState(0);
  const [profiles,setProfiles]=useState<Profile[]>([]);
  const [backend,rememberBackend]=useState('');
  const [saveError,setSaveError]=useState('');
  const pending=useRef<AbortController|undefined>(undefined);
  const active=enabled&&quantity!=='longitudinal';
  const rows:Data[]=context?.group.rows??[];
  const faces=rows.slice(1,-1);
  const firstZone=faces.findIndex(row=>row.shape?.base?.kind==='multiZone');
  const surfaceIndex=faces[index-1]?index:Math.max(1,firstZone+1);
  const whole=mode!=='surface';
  const gaps=profiles.reduce((a,r)=>a+r.points.length-r.validSamples,0);

  useEffect(()=>{
    if(!active)return;
    const host=chart.current;
    if(host){OpticsChart?.purge(host);host.replaceChildren();}
    setProfiles([]); setSaveError('');
    return ()=>{
      pending.current?.abort();
      if(host) OpticsChart?.purge(host);
    };
  },[active,chart,mode,quantity,surfaceIndex,context?.revision,rays]);

  const run=useCallback(async(element:HTMLDivElement,progress:(p:number)=>void)=>{
    setProfiles([]); setSaveError('');
    const job=new AbortController();
    pending.current?.abort();
    pending.current=job;
    const {sourceRows,opticalSystemRows}=getRowsFromWindow(getBestAnalysisWindow());
    const rows=context?.group.rows??opticalSystemRows;
    const config=context?.config as Data;
    const source:Data[]=zoneSources(config,sourceRows);
    const waves=Array.from(new Set(source.filter(s=>s.enabled!==false).map(s=>Number(s.wavelength)*1000).filter(n=>isFinite(n)&&n>0)));
    if(!waves.length)throw Error(t('有効な波長がありません。','No active wavelength.'));
    const profiles:Profile[]=[];
    const profileSamples=Math.min(2049,Math.max(3,Math.round(Number(rays)||100)));
    for(const wavelengthNm of waves) {
      const request=await resolveSurfaceRequest({config,rows},{
        op:'zonePower',surfaceIndex,powerMode:mode,powerReference:quantity,wavelengthNm,profileSamples,
      });
      const reply=await runSurfaceWorker(request,job.signal) as {result:Profile;backend:string};
      job.signal.throwIfAborted();
      currentExecution()?.response('Zone power',reply);
      profiles.push(reply.result);
      rememberBackend(reply.backend);
      progress(Math.round(95*profiles.length/waves.length));
    }
    await drawProfile(element,profiles,mode!=='surface',quantity==='paraxial',t);
    job.signal.throwIfAborted();
    setProfiles(profiles);
    recordAnalysisResult('spherical-aberration',{powerMode:mode,powerReference:quantity,surfaceIndex,profileSamples,profiles});
  },[context,mode,quantity,rays,surfaceIndex,t]);

  const save=async()=>{
    setSaveError('');
    try {
      const csv=profiles.map((result,i)=>{
        const lines=[...surfaceCsv({result,conditions:{backend},model:{configurationId:context?.config.id}})];
        return lines.slice(i?1:0).join('');
      }).join('');
      await saveSurfaceFile('co-opt-S'+surfaceIndex+'-'+mode+'-'+quantity+'-Dptr.csv','﻿'+csv,'csv');
    }catch(e){setSaveError(String(e));}
  };
  const controls=<>
    <label className="analysis-window-field"><span>{t('表示量','Quantity')}</span>
      <select id="spherical-quantity" disabled={busy} value={quantity} onChange={event=>setQuantity(event.target.value)}>
        <option value="longitudinal">{t('縦収差 (mm)','Longitudinal (mm)')}</option>
        <option value="absolute">{t('屈折力 (Dptr)','Power (Dptr)')}</option>
        <option value="paraxial">{t('近軸差 (Dptr)','Relative to axis (Dptr)')}</option>
      </select></label>
    {active&&<>
      <label className="analysis-window-field"><span>{t('対象','Power')}</span>
        <select id="power-mode" disabled={busy} value={mode} onChange={event=>setMode(event.target.value)}>
          <option value="surface">{t('面単体','Surface only')}</option>
          <option value="lens">{t('レンズ単体','Single lens')}</option>
          <option value="system">{t('光学系全体','Entire system')}</option>
        </select></label>
      <label className="analysis-window-field"><span>{mode==='lens'?t('レンズ前面','Lens front'):t('半径の基準面','Radius at')}</span>
        <select id="power-surface" disabled={busy} value={surfaceIndex} onChange={event=>select(+event.target.value)}>
          {(mode==='lens'?faces.slice(0,-1):faces).map((row,i)=><option key={i} value={i+1}>S{i+1}{row.shape?.base?.kind==='multiZone'?t(' · ゾーン',' · zones'):''}</option>)}
        </select></label>
      <button type="button" disabled={busy||!profiles.length} onClick={save}>{t('半径別CSV','Profile CSV')}</button>
    </>}
  </>;
  const note=active&&<div className="analysis-window-status zone-power-note" role="status">
    {mode==='lens'?t('前面への軸上平行光 · 単レンズの後頂点基準','Axial parallel rays · isolated lens back vertex'):whole?t('軸上平行光 · 最終屈折面の後頂点基準','Axial parallel rays · last refracting vertex'):
      t('屈折率差 × 周方向の曲率','Index step × circumferential curvature')}
    {profiles[0]?.joinsMm.length>0&&t('　破線はゾーン境界',' · Dashed lines mark zone edges')}
    {gaps>0&&t('　計算不能の '+gaps+' 点は欠測',' · '+gaps+' missing samples')}
    {saveError&&<span role="alert">{saveError}</span>}
  </div>;
  return {controls,note,run,active};
}
