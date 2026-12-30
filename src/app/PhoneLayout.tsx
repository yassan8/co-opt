import { useSyncExternalStore } from 'react';
import {physicalAnalyses,physicalEditors} from './physical/tools';
import { uiText as t } from '../shared/ui-language';
import { desktopKernels } from '../desktop/ipc/kernel-runtime';
import './PhoneLayout.css';

const key='coopt.ui.layout';
type Layout='auto'|'phone'|'desktop';
const query='(pointer:coarse) and (max-width:640px), (pointer:coarse) and (max-height:520px) and (max-width:980px)';
function read(): Layout {
  try {
    const value=localStorage.getItem(key);
    if (value==='phone' || value==='desktop') return value;
  } catch { /* Private browsing can disable storage. */ }
  return 'auto';
}
function media() {
  try {return (window.top ?? window).matchMedia(query);} catch {return window.matchMedia(query);}
}
function listen(fn:()=>void) {
  const match=media();
  const storage=(event:StorageEvent)=>{if(!event.key || event.key===key) fn();};
  match.addEventListener('change',fn);
  window.addEventListener('storage',storage);
  window.addEventListener(key,fn);
  return ()=>{
    match.removeEventListener('change',fn);
    window.removeEventListener('storage',storage);
    window.removeEventListener(key,fn);
  };
}
function isPhone() {
  if(desktopKernels())return false;
  const preference=read();
  return preference==='phone'||(preference==='auto' && media().matches);
}
export function usePhoneLayout() {return useSyncExternalStore(listen,isPhone,()=>false);}
export function LayoutPreference(){
  const preference=useSyncExternalStore(listen,read,()=>'auto' as const);
  if(desktopKernels())return null;
  return <label className="settings-field-row">
    <span>{t('Workspace layout')}</span>
    <select id="workspace-layout" value={preference} onChange={e=>{
      try {
        localStorage.setItem(key,e.target.value);
        window.dispatchEvent(new Event(key));
      } catch { /* The setting remains unchanged when storage is unavailable. */ }
    }}>
      <option value="auto">{t('Auto (screen size)')}</option>
      <option value="desktop">{t('Desktop layout')}</option>
      <option value="phone">{t('Phone layout')}</option>
    </select>
  </label>;
}

export function PhoneNavigation({active,open,editors,analyses,optimizing}:{
  active:string; open:(key:string)=>void; editors:readonly {key:string;label:string}[];
  analyses:readonly {value:string;label:string}[]; optimizing:boolean;
}){
  const buttons=[['intent','Lens'],['render','Render'],['requirements','Targets'],['optimize','Optimize']];
  return <nav className="phone-nav" aria-label={t('Workspace navigator')}>
    {buttons.map(([id,label])=><button key={id} type="button" aria-current={active===id?'page':undefined}
      data-running={id==='optimize'&&optimizing} onClick={()=>open(id)}>{t(label)}</button>)}
    <label data-active={!buttons.some(([id])=>id===active)}>
      {t('More')}⌄
      <select value="" aria-label={t('Analysis and editors')} onChange={e=>{if(e.target.value)open(e.target.value);}}>
        <option value="" disabled>{t('Analysis and editors')}</option>
        <optgroup label={t('Editors')}>
          {editors.filter(e=>e.key!=='intent'&&e.key!=='requirements').map(({key,label})=>
            <option value={key} key={key}>{t(label)}</option>)}
          {physicalEditors.map(a=><option key={a.key} value={'analysis-'+a.key}>{t(a.title)}</option>)}
          <option value="glass-editor">{t('Glass editor')}</option>
          <option value="console">{t('System Console')}</option>
        </optgroup>
        <optgroup label={t('Analysis')}>
          <option value="analysis-system-data">{t('System Data')}</option>
          {physicalAnalyses.map(a=><option key={a.key} value={'analysis-'+a.key}>{t(a.title)}</option>)}
          <option value="analysis-sag">{t('Surface sag')}</option>
          <option value="analysis-glass-map">{t('Glass Map')}</option>
          {analyses.map(({value,label})=><option value={'analysis-'+value} key={value}>{t(label)}</option>)}
        </optgroup>
      </select>
    </label>
  </nav>;
}
