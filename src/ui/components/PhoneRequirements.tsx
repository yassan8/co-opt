import { isDiagramMetric,diagrams } from '../../../data/curve-operand-definitions';
import { useState, useId, useEffect, type ReactNode } from 'react';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { getPrimaryWavelength } from '../../app/psf-input';
import { uiText as t } from '../../shared/ui-language';
import { SheetOptions, type SheetCell, type SheetEdit } from './LensSheet';
import './PhoneRequirements.css';

type Req = Record<string,any>;
type Props = {
  rows: Req[];
  cells: SheetCell[][];
  headings: string[];
  select:(id:string|null)=>void;
  selected:number;
  details:ReactNode;
  change:(edits:SheetEdit[])=>void;
  add:()=>void;
  remove:()=>void;
  save:(next:Req[])=>void;
  full:()=>void;
  limits:()=>void;
  groups:()=>void;
  digits:()=>void;
  recalculate:()=>Promise<void>;
};

export function PhoneField({cell,label,change}:{cell:SheetCell;label:string;change:(value:string)=>void}){
  const id=useId();
  const [input,setInput]=useState(cell.value);
  useEffect(()=>setInput(cell.value),[cell.value]);
  if(cell.readOnly)return null;
  const name=cell.choiceLabel??(v=>v);
  return <label className="target-field"><span>{label}</span>
    {cell.toggle?<input type="checkbox" checked={cell.value==='1'} onChange={e=>change(e.target.checked?'1':'0')}/>
     :cell.choices?<select value={cell.value} onChange={e=>change(e.target.value)}>
       <SheetOptions choices={cell.choices} groups={cell.choiceGroups} label={v=>name(v)||'—'}/>
     </select>
     :<><input list={cell.suggestions?id:undefined} value={input}
       aria-invalid={cell.numeric && !!input.trim() && !Number.isFinite(Number(input))}
       onChange={e=>{setInput(e.target.value); e.target.setCustomValidity('');}}
       onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing)e.currentTarget.blur();}}
       onBlur={e=>{
         if(input===cell.value)return;
         try { change(cell.normalize?cell.normalize(input):input); }
         catch(error){e.target.setCustomValidity(String((error as Error).message));e.target.reportValidity();}
       }}/>
       {cell.suggestions && <datalist id={id}>{cell.suggestions.map(v=><option key={v} value={v}>{name(v)}</option>)}</datalist>}
     </>}
  </label>;
}

function EflLimits({rows,save,close}:Pick<Props,'rows'|'save'>&{close:()=>void}) {
  const [config]=useState(()=>getActiveConfiguration());
  const source=config.source??[];
  const wave=getPrimaryWavelength(undefined,source);
  const primary=String(source.findIndex(s=>Number(s.wavelength)===wave && /primary|true|yes|^1$/i.test(String(s.primary)))+1||1);
  const configId=String(config.id);
  const matches=rows.filter(r=>r.rowType!=='memo' && r.operand==='EFL' &&
    String(r.configId===''||r.configId==null?configId:r.configId)===configId && ['', '0','ALL'].includes(String(r.param2??'').trim()) && !String(r.param3??'').trim() &&
    ['', '0','PRIMARY','DEFAULT',primary].includes(String(r.wavelengthScope||r.param1||'').toUpperCase()));
  const lower=matches.find(r=>r.op==='>=');
  const upper=matches.find(r=>r.op==='<=');
  const ambiguous=matches.some(r=>r!==lower && r!==upper || r.enabled===false ||
    r.sqpRole==='objective'||Number(r.tol||0)!==0||Number(r.weight??1)<=0);
  const [min,setMin]=useState(String(lower?.target??''));
  const [max,setMax]=useState(String(upper?.target??''));
  const valid=Number.isFinite(wave) && Number.isFinite(Number(min)) && Number.isFinite(Number(max))
    && !!(min.trim()||max.trim()) && (!lower||!!min.trim()) && (!upper||!!max.trim())
    && (!min.trim()||!max.trim()||Number(min)<=Number(max));
  const submit=()=>{
    if(!valid||ambiguous||String(getActiveConfiguration().id)!==configId)return;
    const next=rows.slice();
    const set=(existing:Req|undefined,op:string,value:string)=>{
      if(!value.trim())return;
      const update={target:Number(value),current:null,status:'Pending',_violation:null,_contribution:null};
      if(existing) next[rows.indexOf(existing)]={...existing,...update};
      else next.push({id:next.length+1,enabled:true,operand:'EFL',configId,op,
        sqpRole:'constraint',weight:1,tol:0,wavelengthScope:'PRIMARY',fieldScope:'DEFAULT',...update});
    };
    set(lower,'>=',min);
    set(upper,'<=',max);
    save(next);
    close();
  };
  return <form className="phone-efl" onSubmit={e=>{e.preventDefault();submit();}}>
    <strong>{t('Effective focal length')} (mm)</strong>
    <div>{config.name} · {t('Primary wavelength')} {Number.isFinite(wave)?Number((wave*1000).toFixed(4))+' nm':'—'}</div>
    {ambiguous?<p>{t('Edit the existing focal length requirement in the list.')}</p>:<>
      <label className="target-field"><span>{t('Lower limit')}</span>
        <input value={min} required={!!lower} placeholder="−∞" onChange={e=>setMin(e.target.value)}/></label>
      <label className="target-field"><span>{t('Upper limit')}</span>
        <input value={max} required={!!upper} placeholder="+∞" onChange={e=>setMax(e.target.value)}/></label>
      {!valid && <span role="status">{t('Enter one or both limits in increasing order.')}</span>}
    </>}
    <div className="phone-target-tools">
      <button type="button" onClick={close}>{t('Cancel')}</button>
      {!ambiguous && <button type="submit" disabled={!valid}>{t('Apply limits')}</button>}
    </div>
  </form>;
}

export function PhoneRequirements({rows,cells,headings,selected,select,details,change,add,remove,save,full,limits,groups,digits,recalculate}:Props){
  const [efl,setEfl]=useState(false);
  const [busy,setBusy]=useState(false);
  const row=rows[selected];
  const values=cells[selected];
  const label=(c:SheetCell)=>c.display??c.value;
  return <section className="phone-targets" aria-label={t('Requirements')}>
    {row ? <>
      <div className="phone-target-tools">
        <button type="button" onClick={()=>select(null)}>‹ {t('Requirements')}</button>
        <span>{row.id} / {rows.length}</span>
        <button type="button" onClick={remove}>{t('Delete selected')}</button>
      </div>
      <div className="phone-target-form" key={String(row.id)+row.operand}>
        {row.rowType!=='memo' && <output>{t('Current')}　{label(values[6])||'—'}　{label(values[7])}</output>}
        {values.slice(0,6).map((cell,c)=><PhoneField key={c} cell={cell}
          label={row.rowType==='memo'?t('Memo'):t(headings[c])}
          change={value=>change([{r:selected,c,value}])}/>)}
        {details}
      </div>
    </>:<>
      <div className="phone-target-tools">
        <button type="button" onClick={()=>setEfl(!efl)} aria-expanded={efl}>{t('Focal length')}</button>
        <button type="button" onClick={()=>{setEfl(false);add();}}>{t('Add requirement')}</button>
        <button type="button" onClick={limits}>{t('Variable limits')}</button>
        <button type="button" onClick={groups}>{t('Discrete variable groups')}</button>
        <button type="button" onClick={digits}>{t('Digit check')}</button>
        <button type="button" disabled={busy} onClick={async()=>{setBusy(true);try {await recalculate();} finally {setBusy(false);}}}>{t('Recalculate all')}</button>
      </div>
      {efl && <EflLimits rows={rows} save={save} close={()=>setEfl(false)}/>}
      <div className="phone-target-line phone-target-head"><span>{t('Requirement')}</span><span>{t('Target')}</span><span>{t('Current')}</span></div>
      {rows.map((r,i)=>{
        const v=cells[i];
        return <button key={r.id} type="button" className="phone-target-line" data-off={r.enabled===false}
          onClick={()=>{setEfl(false);select(String(r.id));}}>
          <span>{r.id}　{label(v[1])}{r.rowType!=='memo' && <small>{isDiagramMetric(r.operand) && (t(diagrams[r.operand].driver==='field'?'Normalized field':'Normalized pupil')+' '+r.param3+' · ')}
            {[9,10,11].map(c=>label(v[c])).filter(s=>s&&s!=='—').join(' · ')}</small>}</span>
          <span>{v[2].value} {v[3].value}{r.operand==='DIST'?'%':''}</span>
          <span>{label(v[6])||'—'}<small>{r.enabled===false?t('Disabled'):label(v[7])}</small></span>
        </button>;
      })}
      <div className="phone-target-tools"><button type="button" onClick={full}>{t('All columns')}</button></div>
    </>}
  </section>;
}
