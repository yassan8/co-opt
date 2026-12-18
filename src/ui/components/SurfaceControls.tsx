import {useEffect,useRef,useState} from 'react';
import {useUiLanguage} from '../../shared/ui-language';
import type {defaultEditorState} from '../../analysis/surface-edit.mjs';

export type SurfaceDraft=ReturnType<typeof defaultEditorState>;
export type Data=Record<string,any>;
export type Controls={
  index:number;id:string;radius:number;shape:Data;settings:Data;
  apertureV?:{active:boolean;locked:boolean;toggle:(on:boolean)=>void};
  update:(fn:(d:SurfaceDraft)=>void)=>void;
  edit:(fn:(s:Data)=>void)=>void;
  sources?:Data[];
  previewPower?:Data;
  setPower?:(conditions:Data)=>void;
};
export const useLabel=()=>{
  const lang=useUiLanguage();
  return (ja:string,en:string)=>lang==='ja'?ja:en;
};
export const display=(x:number)=>x==null?'—':Number.isFinite(x)?String(+x.toPrecision(9)):'—';
const string=(x:number)=>x==null||!Number.isFinite(x)?'':String(x);
export function NumberBox({value,label,set,optional=false,disabled=false,compact=false,placeholder}:{
  value?:number;label:string;set:(v:number)=>void;optional?:boolean;disabled?:boolean;placeholder?:string;compact?:boolean;
}) {
  // A full precision edit buffer is restored on focus. The short label
  // never feeds a rounded value back into the optical design.
  const visible=compact&&Number.isFinite(value)?display(value):string(value);
  const [text,setText]=useState(()=>visible);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(document.activeElement!==input.current)setText(visible);
  },[visible]);
  const invalid=!disabled && (!text.trim()?!optional:!Number.isFinite(Number(text)));
  return <input type="text" ref={input} aria-label={label} inputMode="decimal" aria-invalid={invalid}
    title={string(value)} onFocus={()=>{if(compact)setText(string(value));}}
    disabled={disabled} spellCheck={false} autoComplete="off" value={text} placeholder={placeholder}
    onChange={e=>{
      const next=e.target.value;
      setText(next);
      set(next.trim()?Number(next):optional?undefined:NaN);
    }} onBlur={()=>{if(!invalid)setText(visible);}}/>;
}
export function Variable({ctx,id,disabled=false}:{ctx:Controls;id:string;disabled?:boolean}) {
  const t=useLabel(),vars=ctx.settings.optimization.variables as Data[];
  const v=vars.find(k=>k.id===id);
  const patch=(fn:(v:Data)=>void)=>ctx.update(d=>fn(d.settings.optimization.variables.find(k=>k.id===id)));
  return <>
    <td><input type="checkbox" title={id} aria-label={t('可変 ','V ')+id} disabled={disabled&&!v} checked={!!v}
      onChange={e=>{
        const on=e.target.checked;
        ctx.update(d=>{
          const o=d.settings.optimization;
          if(on) o.variables.push({id});
          else o.variables=o.variables.filter(k=>k.id!==id);
        });
      }}/></td>
    {['lower','upper','scale'].map(k=><td key={k} className="sv-limit">{v?<NumberBox optional label={id+' '+k} value={v[k]}
      set={x=>patch(item=>{if(x==null)delete item[k];else item[k]=x;})}/>:null}</td>)}
  </>;
}
export function VariableHead() {
  const t=useLabel();
  return <><th title={t('最適化変数','Variable')}>V</th><th>{t('下限','Min')}</th><th>{t('上限','Max')}</th><th>{t('尺度','Scale')}</th></>;
}
