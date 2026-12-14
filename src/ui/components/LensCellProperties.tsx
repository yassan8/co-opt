import { GlassRangeEditor } from './GlassRangeEditor';
import { displaySurfaceNumber } from '../../../data/optical-subsystems';
import { WindowCloseAction } from '../../app/MdiTitlebar';
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { GlassEditor } from '../../app/GlassEditor';
import { glassChange, glassRevision } from '../../../data/glass';
import { canControl, canFocus, cellControl, pickupSources, type CellControl } from '../../../data/lens-cell-controls';
import { lensValue, lensValueState, lensValueScope, parseLensValue, surfaceIdentity, type LensField } from '../../../data/configuration-lens-values';
import type { RowSubsystem } from '../../../data/optical-subsystems';
import { getActiveConfiguration, type Configuration } from '../../../data/table-configuration';
import { commitCellControl, lensProjectRevision } from '../../app/configuration-lens-session';
import { GlassEntryAlert, MissingLensGlass, validateLensMaterial } from './LensGlassEntry';
import { uiText } from '../../shared/ui-language';

export type CellAddress={config:Configuration; group:RowSubsystem; row:RowSubsystem['rows'][number]; field:LensField};
function cellSnapshot({row,field}:CellAddress) {
  return {revision:lensProjectRevision(),value:lensValue(row,field),rule:cellControl(row,field),surfaceType:row.surfType,scopeState:JSON.stringify(lensValueState(row,field)),activeId:getActiveConfiguration().id};
}

export function toggleLensVariable(address:CellAddress) {
  const {config,group,row,field}=address;
  const initial=cellSnapshot(address);
  if(config.metadata?.locked || initial.rule?.mode==='S' || !canControl(row,field)) return;
  commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,
    initial.rule?.mode==='V' ? undefined : {mode:'V'},undefined,initial);
}

function positionDialog(dialog:HTMLDialogElement,x:number,y:number) {
  const clamp=(v:number,max:number)=>Math.max(4,Math.min(v,max-4));
  dialog.style.left=clamp(x,window.innerWidth-dialog.offsetWidth)+'px';
  dialog.style.top=clamp(y,window.innerHeight-dialog.offsetHeight)+'px';
}

function EditorDialog({anchor,close,label,title,children}:{anchor?:DOMRect;close:()=>void;label:string;title:string;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  const drag=useRef<{x:number;y:number}|null>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    const {offsetWidth:w,offsetHeight:h}=dialog;
    if(anchor) {
      const gap=6;
      const beside=anchor.right+w+2*gap<=window.innerWidth || anchor.left>=w+2*gap;
      const x=anchor.right+w+2*gap<=window.innerWidth ? anchor.right+gap
        : beside ? anchor.left-w-gap : anchor.left;
      const y=beside ? anchor.top-30 : anchor.bottom+h+2*gap<=window.innerHeight
        ? anchor.bottom+gap : anchor.top-h-gap;
      positionDialog(dialog,x,y);
    } else positionDialog(dialog,(window.innerWidth-w)/2,(window.innerHeight-h)/2);
    const valueInput=dialog.querySelector<HTMLInputElement>('.lens-cell-value input, input[type=search]');
    valueInput?.focus({preventScroll:true});
    valueInput?.select();
    const fit=()=>positionDialog(dialog,dialog.offsetLeft,dialog.offsetTop);
    const observer=new ResizeObserver(fit);
    observer.observe(dialog);
    window.addEventListener('resize',fit);
    return ()=>{observer.disconnect();window.removeEventListener('resize',fit);dialog.close();};
  },[anchor]);
  return <dialog ref={ref} className={anchor?'lens-cell-properties':'lens-glass-picker'} aria-label={label} onCancel={close}>
    <div className="win-mdi-titlebar is-focused" onPointerDown={event=>{
      if(event.button!==0 || !event.isPrimary || (event.target as HTMLElement).closest('button'))return;
      event.preventDefault();
      event.stopPropagation();
      const box=ref.current!.getBoundingClientRect();
      drag.current={x:event.clientX-box.left,y:event.clientY-box.top};
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event=>{
      const start=drag.current;
      if(start && event.currentTarget.hasPointerCapture(event.pointerId))
        positionDialog(ref.current!,event.clientX-start.x,event.clientY-start.y);
    }} onLostPointerCapture={()=>{drag.current=null;}}>
      <span className="win-mdi-title" title={title}>{title}</span>
      <WindowCloseAction onClick={close}/>
    </div>
    {children}
  </dialog>;
}

function GlassPicker({label,pick,close}:{label:string;pick:(name:string)=>void;close:()=>void}) {
  const version=useSyncExternalStore(subscribeToGlass,glassRevision);
  const title=uiText('Glass editor');
  return <EditorDialog close={close} label={title} title={title+' · '+label}>
    <GlassEditor close={close} issues={[]} version={version} onPick={pick}/>
  </EditorDialog>;
}

function subscribeToGlass(refresh:()=>void) {
  window.addEventListener(glassChange,refresh);
  return ()=>window.removeEventListener(glassChange,refresh);
}

export function LensCellProperties({address,label,close,anchor}:{address:CellAddress;label:string;close:()=>void;anchor:DOMRect}) {
  const {config,group,row,field}=address;
  const [initial]=useState(()=>cellSnapshot(address));
  const original=initial.rule;
  const variable=original?.mode==='V'?original:undefined;
  const [lower,setLower]=useState(String(variable?.min??''));
  const [upper,setUpper]=useState(String(variable?.max??''));
  const [range,setRange]=useState(variable?.glassRange);
  const [mapping,setMapping]=useState(false);
  const [mode,setMode]=useState<'F'|'V'|'S'|'focus'>(original?.mode==='S' && original.kind==='focus'?'focus':original?.mode??'F');
  const sources=pickupSources(group,row,field);
  const pickup=original?.mode==='S' && original.kind!=='focus'?original:undefined;
  const [source,setSource]=useState(pickup?.sourceId??(sources.length?surfaceIdentity(sources[0]):''));
  const [scale,setScale]=useState(String(pickup?.scale??1)), [offset,setOffset]=useState(String(pickup?.offset??0));
  const [value,setValue]=useState(String(lensValue(row,field)));
  const [error,setError]=useState<string|MissingLensGlass>('');
  const controllable=canControl(field==='material'?{...row,material:value}:row,field);
  const originalScope=lensValueScope(row,field);
  const [scope,setScope]=useState(originalScope);
  const [choosing,setChoosing]=useState(false);
  const inputId=useId();
  const returnToValue=()=>{
    setChoosing(false);
    requestAnimationFrame(()=>{
      const input=document.getElementById(inputId) as HTMLInputElement|null;
      input?.focus({preventScroll:true});
      input?.select();
    });
  };
  const submit=()=>{
    try {
      if(mode==='S' && (!scale.trim() || !offset.trim())) throw Error(uiText('Enter a valid value for this surface.'));
      const bounds=field==='material'? (range?{glassRange:range}:{}) : {
        ...(lower.trim()?{min:Number(lower)}:{}), ...(upper.trim()?{max:Number(upper)}:{}),
        ...(variable?.scale!=null?{scale:variable.scale}:{})
      };
      if(mode==='V' && field!=='material' && (
        lower.trim() && (!Number.isFinite(Number(lower)) || Number(lower)>Number(value)) ||
        upper.trim() && (!Number.isFinite(Number(upper)) || Number(upper)<Number(value)) ||
        lower.trim() && upper.trim() && Number(lower)>=Number(upper))) {
        throw Error(uiText('Use increasing limits that include the initial value.'));
      }
      const control:CellControl|undefined=mode==='focus'?{mode:'S',kind:'focus'}:mode==='S'?{mode,sourceId:source,scale:Number(scale),offset:Number(offset)}:mode==='V'?{mode,...bounds}:undefined;
      const changed=value!==String(initial.value);
      if (changed && field==='material') validateLensMaterial(value);
      const inherit=scope==='common' && originalScope!=='common';
      const edit=mode!=='S' && mode!=='focus' && (changed || scope!==originalScope)
        ? {scope:inherit && !changed?'reset' as const:scope, value:parseLensValue(field,value),inherit:inherit && changed} : undefined;
      commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,controllable?control:undefined,edit,initial);
      close();
    } catch(e) {setError(e instanceof MissingLensGlass ? e : e instanceof Error?e.message:String(e));}
  };
  return <><EditorDialog anchor={anchor} title={label} label={uiText('Cell properties')+' · '+label} close={close}>
    <form onSubmit={event=>{event.preventDefault();submit();}}>
      {controllable && <fieldset aria-label={uiText('Cell control')}>{([['F','Fixed value'],['V','Optimization variable'],['S','Pickup solve'],['focus','Paraxial focus solve']] as const).map(([key,name])=>
        (field!=='material' || key==='V' || key==='F') && (key!=='focus' || canFocus(group,row,field)) && <label key={key} title={field==='material' && key==='V'?uiText('Optimization compares catalog glasses. The Glass Map manufacturer filter applies to replacements.'):undefined}><input type="radio" name="cell-mode" checked={mode===key} disabled={key==='S'&&!sources.length} onChange={()=>setMode(key)}/>{uiText(name)}</label>)}</fieldset>}
      {mode==='S' ? <div className="lens-pickup-fields">
        <label>{uiText('Reference surface')}<select value={source} onChange={e=>setSource(e.target.value)}>{sources.map(item=><option key={surfaceIdentity(item)} value={surfaceIdentity(item)}>S{displaySurfaceNumber(group,group.rows.indexOf(item))} {item.comment}</option>)}</select></label>
        <label>{uiText('Scale factor')}<input type="number" step="any" required value={scale} onChange={e=>setScale(e.target.value)}/></label>
        <label>{uiText('Additive offset')}<input type="number" step="any" required value={offset} onChange={e=>setOffset(e.target.value)}/></label>
      </div>:field==='material' ? <div className="lens-cell-value lens-material-value">
        <label htmlFor={inputId}>{uiText('Value')}</label>
        <input id={inputId} value={value} onChange={e=>{setValue(e.target.value);setError('');}}/>
        <button type="button" aria-haspopup="dialog" onClick={()=>setChoosing(true)}>{uiText('Glass editor')}…</button>
      </div>:mode!=='focus' && <label className="lens-cell-value">{uiText('Value')}{field==='order'?<select value={value} onChange={e=>setValue(e.target.value)}>
        <option value="0">{uiText('Decenter then tilt')}</option><option value="1">{uiText('Tilt then decenter')}</option>
      </select>:<input value={value} onChange={e=>{setValue(e.target.value);setError('');}}/>} </label>}
      {mode==='V' && controllable && (field==='material' ?
        <button type="button" className="lens-glass-range" aria-haspopup="dialog" onClick={()=>setMapping(true)}>
          {uiText('Replacement range')} · {range
            ? 'nd '+Number(range.ndMin.toFixed(5))+'–'+Number(range.ndMax.toFixed(5))+' / Vd '+Number(range.vdMin.toFixed(2))+'–'+Number(range.vdMax.toFixed(2))
            : uiText('Glass Map')+'…'}
        </button> :
        <div className="lens-variable-bounds">
          <label>{uiText('Lower limit')}<input inputMode="decimal" placeholder="−∞" value={lower} onChange={e=>setLower(e.target.value)}/></label>
          <label>{uiText('Upper limit')}<input inputMode="decimal" placeholder="+∞" value={upper} onChange={e=>setUpper(e.target.value)}/></label>
        </div>)}
      {mode!=='S' && mode!=='focus' && <label>{uiText('Edit scope')}<select value={scope} onChange={e=>setScope(e.target.value as typeof scope)}>
        <option value="override">{uiText('This configuration only')}</option><option value="common">{uiText('Common value')}</option>
      </select></label>}
      {error instanceof MissingLensGlass ? <GlassEntryAlert issue={error} choose={name=>{setValue(name);setError('');}}/>
        : error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={close}>{uiText('Cancel')}</button><button type="submit">{uiText('Apply changes')}</button></footer>
    </form>
  </EditorDialog>
  {mapping && <GlassRangeEditor config={config} range={range} current={value} close={()=>setMapping(false)}
    apply={next=>{setRange(next);setMapping(false);}}/>}
  {choosing && <GlassPicker label={label} close={returnToValue} pick={name=>{
    setValue(name);
    setError('');
    returnToValue();
  }}/> }
  </>;
}
