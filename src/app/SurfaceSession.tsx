import {createContext, useContext, lazy, Suspense, useEffect, useState, type ReactNode} from 'react';
import {setCellControl} from '../../data/lens-cell-controls';
import {getActiveConfiguration,type Configuration} from '../../data/table-configuration';
import {opticalSubsystems} from '../../data/optical-subsystems';
import {commitSubsystemChange} from './configuration-lens-session';
import {commitDraft} from '../analysis/surface-edit.mjs';
import {newShape} from '../analysis/surface-contract.mjs';
import {useLabel, type Data, type SurfaceDraft} from '../ui/components/SurfaceControls';

export const ShapeOptimizer=lazy(()=>import('../ui/components/ShapeOptimizer'));
const SurfaceEditor=lazy(()=>import('../ui/components/SurfaceEditor'));
export type SurfaceView='pupil'|'shape'|'spot'|'opd'|'targets';

// The prescription and undo stack belong to the workspace, not its MDI iframes.
function commit(configId:unknown, initial:Data, draft:SurfaceDraft, restore:boolean, title:string) {
  commitSubsystemChange(project=>{
    const active=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
    if (!active||configId!==active.id) throw Error('The active configuration changed. / 構成が変更されました。');
    if (active.metadata?.locked) throw Error('Locked configuration / 読取専用の構成です。');
    active.opticalSubsystems??=opticalSubsystems(active);
    const group=active.opticalSubsystems.find(g=>g.id==='sequential'&&g.id===initial.id);
    if (group?.source!=='rows') throw Error('Expected a sequential prescription. / 逐次光学系を選択してください。');
    commitDraft(group.rows,group,initial,draft,restore);
    // The outer radius of the final annulus is the LDE clear radius.
    // Apply its V flag in the same undo transaction as the shape itself.
    draft.group.rows.forEach((r,i)=>{
      const next=r.lensCellControls?.semidia;
      if (next?.mode!==initial.rows[i].lensCellControls?.semidia?.mode) {
        setCellControl(group,group.rows[i],'semidia',next);
      }
    });
  },title);
}
function editReference(id:unknown, data:Pick<Configuration['systemData'],'imageSpace'|'afocalReferencePlane'|'opdReferenceMode'>, title:string) {
  commitSubsystemChange(project=>{
    const c=project.configurations.find(cfg=>String(cfg.id)===String(project.activeConfigId));
    if (!c || c.id!==id) throw Error('The active configuration changed. / 構成が変更されました。');
    if (c.metadata?.locked) throw Error('Locked configuration / 読取専用の構成です。');
    c.systemData = {...c.systemData,...data};
  },title);
}
const session={active:getActiveConfiguration,commit,editReference};
export function changeImageSpace(id:unknown,enabled:boolean,plane:'exit-pupil'|'image-plane',title:string) {
  connect().editReference(id,{imageSpace:enabled?'afocal':'focal',afocalReferencePlane:plane},title);
}
export function changeOpdReference(id:unknown,mode:'exit-pupil'|'real-exit-pupil'|undefined,title:string) {
  connect().editReference(id,{opdReferenceMode:mode},title);
}
type Workspace=Window&{__cooptSurfaceSession?:typeof session};
export function installSurfaceSession(){
  const host=window as Workspace;
  host.__cooptSurfaceSession=session;
  host.dispatchEvent(new Event('coopt:surface-session-ready'));
  return ()=>{if(host.__cooptSurfaceSession===session)delete host.__cooptSurfaceSession;};
}
function workspace():Workspace {
  try {
    const w=window.parent!==window?window.parent:window.opener;
    if(w && !w.closed && w.location.origin===window.location.origin)return w;
  } catch { /* Unrelated opener */ }
  return window;
}
const connect=()=>workspace().__cooptSurfaceSession??session;

export function surfaceRevision(config:Data,group:Data) {
  return JSON.stringify([config.id,config.metadata?.locked,config.surfaceV1,config.systemData,config.sourceSets,
    config.fieldSets,config.object,config.source,group]);
}
export function applySurfaceDraft(config:Data,initial:Data,draft:SurfaceDraft,restore:boolean,title:string) {
  connect().commit(config.id,initial,draft,restore,title);
}
function readContext() {
  const config=connect().active();
  if (!config) return null;
  const group=opticalSubsystems(config).find(g=>g.id==='sequential');
  if (group?.source!=='rows'||group.rows.length<3) return null;
  return {config,group,revision:surfaceRevision(config,group),special:group.rows.some(newShape),
    configured:!!((group as Data).surfaceV1||(config as Data).surfaceV1)};
}
export function useSurfaceContext(enabled=true) {
  const [context,setContext]=useState(()=>enabled?readContext():null);
  const [selected,choose]=useState(false);
  useEffect(()=>{
    if(!enabled)return;
    const host=workspace();
    const refresh=()=>{const next=readContext();setContext(old=>old?.revision===next?.revision?old:next);};
    const reset=()=>{choose(false);refresh();};
    const names=['coopt:surface-session-ready','coopt:system-configurations-updated'];
    names.forEach(name=>host.addEventListener(name,refresh));
    host.addEventListener('coopt:project-replaced',reset);
    const storage=()=>{if(host===window)refresh();};
    window.addEventListener('storage',storage);
    refresh();
    return ()=>{
      names.forEach(name=>host.removeEventListener(name,refresh));
      host.removeEventListener('coopt:project-replaced',reset);
      window.removeEventListener('storage',storage);
    };
  },[enabled]);
  return {context,selected,choose};
}

export function useShapeOptimization(enabled:boolean) {
  const {context,selected,choose}=useSurfaceContext(enabled);
  const settings=(context?.group as Data)?.surfaceV1??(context?.config as Data)?.surfaceV1;
  const available=!!context && !!(settings?.optimization?.variables??settings?.gradient?.variables)?.length;
  return {available,active:available&&selected?context:null,choose};
}

const SamplingContext=createContext<((next:boolean)=>void)|null>(null);

// The conventional plot is always available. Quadrature is an optional
// measurement, with its own weights, reference and CSV export.
export function PupilAnalysisMode({quadrature=false}:{quadrature?:boolean}) {
  const choose=useContext(SamplingContext);
  const t=useLabel();
  if (!choose) return null;
  return <label className={quadrature?'sv-session-mode':'analysis-window-field'}>
    <span>{t('瞳の計算法','Pupil sampling')}</span>
    <select value={quadrature?'gauss':'standard'} onChange={e=>choose(e.target.value==='gauss')}>
      <option value="standard">{t('通常の計算','Standard sampling')}</option>
      <option value="gauss">{t('ガウス求積','Gaussian quadrature')}</option>
    </select>
  </label>;
}

export function SurfaceSession({view,children}:{view:Exclude<SurfaceView,'shape'>;children?:ReactNode}) {
  const t=useLabel();
  const {context,selected:quadrature,choose}=useSurfaceContext();
  if (!context) return view==='pupil'?<p>{t('逐次光学系を開いてください。','Open a sequential prescription.')}</p>:children;
  const {config,group,special,configured,revision}=context;
  // Gaussian shape diagnostics use their own reference and do not implement
  // the real-chief sphere. Keep the OPD chart on the shared ray kernel here.
  if(view==='opd' && (config.systemData?.imageSpace==='afocal' ||
    config.systemData?.opdReferenceMode==='real-exit-pupil')) return children;
  if(view!=='pupil'&&!special&&!configured)return children;
  const panel=<SurfaceEditor key={revision} view={view} config={config} group={group} start={1}/>;
  if(view==='pupil')return panel;
  if(view==='targets'){
    const s=(group as Data).surfaceV1??(config as Data).surfaceV1;
    if(!special&&!s?.optimization?.variables?.length&&!s?.gradient?.variables?.length)return null;
    return <details className="sv-targets">
      <summary>{t('面係数の試算条件','Coefficient trial settings')}</summary>
      <Suspense fallback={null}>{panel}</Suspense>
    </details>;
  }
  return <SamplingContext.Provider value={choose}>
    {quadrature ? <div className="sv-session"><PupilAnalysisMode quadrature/>{panel}</div> : children}
  </SamplingContext.Provider>;
}
