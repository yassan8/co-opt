import { useEffect, useRef, useState } from 'react';
import { mountGlassMap, setGlassMapRange } from '../../../data/glass-map';
import { type GlassRange, validGlassRange } from '../../../data/glass-range';
import { glassCandidates } from '../../../optimization/glass-candidates';
import type { Configuration } from '../../../data/table-configuration';
import { uiText as t } from '../../shared/ui-language';
import './LensRanges.css';

const keys=['ndMin','ndMax','vdMin','vdMax'] as const;
export function GlassRangeEditor({range,current,config,apply,close}:{
  range?:GlassRange; current:string; config:Configuration;
  apply:(next?:GlassRange)=>void; close:()=>void;
}){
  const [text,setText]=useState(()=>keys.map(key=>range?String(range[key]):''));
  const plot=useRef<HTMLDivElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    const dispose=mountGlassMap(plot.current!,selection=>setText(keys.map(key=>String(Number(selection[key].toFixed(7))))));
    return ()=>{dispose();el.close();};
  },[]);
  const [ndMin,ndMax,vdMin,vdMax]=text.map(v=>v.trim()!==''?Number(v):NaN);
  const next={ndMin,ndMax,vdMin,vdMax};
  const valid=validGlassRange(next);
  useEffect(()=>{
    if (plot.current) setGlassMapRange(plot.current,valid?{ndMin,ndMax,vdMin,vdMax}:undefined);
  },[valid,ndMin,ndMax,vdMin,vdMax]);
  const candidates=valid?glassCandidates(config,current,undefined,{optimize:{glassRange:next}}).slice(1):[];
  return <dialog ref={dialog} className="lens-range-editor" aria-label={t('Replacement range')} onCancel={close}>
    <form onSubmit={e=>{e.preventDefault(); if(candidates.length)apply(next);}}>
      <header><strong>{t('Glass Map')} · {current}</strong><button type="button" aria-label={t('Close')} onClick={close}>×</button></header>
      <div className="lens-range-plot" ref={plot}/>
      <p>{t('Drag a rectangle or enter limits. The current glass remains the reference.')}</p>
      <div className="lens-range-grid">
        {keys.map((key,i)=><label key={key}>{key.startsWith('nd')?'nd':'Vd'} {t(i%2?'Max':'Min')}
          <input inputMode="decimal" type="number" step="any" value={text[i]} onChange={event=>{
            const copy=text.slice(); copy[i]=event.currentTarget.value; setText(copy);
          }}/></label>)}
      </div>
      <output aria-live="polite">{!valid?t('Select an nd and Vd range.'):candidates.length
        ? t('Replacements')+' ('+candidates.length+') · '+candidates.join(' / ')
        :t('No replacement matches the range and manufacturer filter.')}</output>
      <footer>
        <button type="button" onClick={()=>apply(undefined)}>{t('Clear range')}</button>
        <button type="button" onClick={close}>{t('Cancel')}</button>
        <button type="submit" disabled={!candidates.length}>{t('Use range')}</button>
      </footer>
    </form>
  </dialog>;
}
