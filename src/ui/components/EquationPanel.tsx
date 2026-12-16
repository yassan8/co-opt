import {lazy, Suspense, useState, type ReactNode} from 'react';
import {useLabel} from './SurfaceControls';
import './SurfaceEquation.css';

// Keep the typesetter out of the main page and analysis bundles.
const MathLine=lazy(()=>import('./SurfaceMath'));

export function Formula({lines,source=false}:{lines:string[];source?:boolean}) {
  const t=useLabel();
  if(source)return <textarea className="sv-eq-source" aria-label={t('TeX ソース','TeX source')}
    readOnly spellCheck={false} onFocus={e=>e.currentTarget.select()}
    value={lines.map(line=>'\\['+line+'\\]').join('\n')} rows={Math.min(5,lines.join('').split('\\\\').length+lines.length)}/>;
  // amsmath §3.6. Align on the first relation only, keeping cases and
  // secondary definitions intact. The copy view retains standalone TeX.
  const line=lines.length===1?lines[0]:'\\begin{aligned}'+
    lines.map(s=>s.replace('=','&=')).join('\\\\')+'\\end{aligned}';
  return <div className="sv-eq-body" tabIndex={0}>
    <Suspense fallback={<span>…</span>}><MathLine line={line}/></Suspense>
  </div>;
}


export function useEquationView() {
  const [expanded,expand]=useState(true);
  const [values,substitute]=useState(false);
  const [source,showSource]=useState(false);
  return {expanded,expand,values,substitute,source,showSource};
}

export function EquationPanel({view,title,units,canSubstitute=true,children}:{
  view:ReturnType<typeof useEquationView>;title:string;units:string;canSubstitute?:boolean;children:ReactNode;
}) {
  const t=useLabel();
  const {expanded,expand,values,substitute,source,showSource}=view;
  return <div className="sv-eq">
    <div className="sv-eq-tools">
      <button type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{title}</button>
      {expanded&&<>
        {canSubstitute&&<label><input type="checkbox" checked={values}
          onChange={e=>substitute(e.target.checked)}/>{t('数値を代入','Substitute values')}</label>}
        <label><input type="checkbox" checked={source} onChange={e=>showSource(e.target.checked)}/>TeX</label>
        <span>{units}</span>
      </>}
    </div>
    {expanded&&children}
  </div>;
}
