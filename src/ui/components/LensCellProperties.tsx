import { useEffect, useRef, useState } from 'react';
import { canFocus, cellControl, pickupSources, type CellControl } from '../../../data/lens-cell-controls';
import { lensValue, lensValueState, parseLensValue, surfaceIdentity, type LensField } from '../../../data/configuration-lens-values';
import type { RowSubsystem } from '../../../data/optical-subsystems';
import type { Configuration } from '../../../data/table-configuration';
import { commitCellControl, lensProjectRevision, useLensEditScope } from '../../app/configuration-lens-session';
import { uiText } from '../../shared/ui-language';

export type CellAddress={config:Configuration; group:RowSubsystem; row:RowSubsystem['rows'][number]; field:LensField};
export function LensCellProperties({address,label,close}:{address:CellAddress;label:string;close:()=>void}) {
  const {config,group,row,field}=address;
  const original=cellControl(row,field);
  const [initial]=useState(()=>({revision:lensProjectRevision(),value:lensValue(row,field),rule:original,surfaceType:row.surfType}));
  const [mode,setMode]=useState<'F'|'V'|'S'|'focus'>(original?.mode==='S' && original.kind==='focus'?'focus':original?.mode??'F');
  const sources=pickupSources(group,row,field);
  const pickup=original?.mode==='S' && original.kind!=='focus'?original:undefined;
  const [source,setSource]=useState(pickup?.sourceId??(sources.length?surfaceIdentity(sources[0]):''));
  const [scale,setScale]=useState(String(pickup?.scale??1)), [offset,setOffset]=useState(String(pickup?.offset??0));
  const [value,setValue]=useState(String(lensValue(row,field)));
  const [error,setError]=useState('');
  const [editScope]=useLensEditScope();
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal();},[]);
  const submit=()=>{
    try {
      if(mode==='S' && (!scale.trim() || !offset.trim())) throw Error(uiText('Enter a valid value for this surface.'));
      const control:CellControl|undefined=mode==='focus'?{mode:'S',kind:'focus'}:mode==='S'?{mode,sourceId:source,scale:Number(scale),offset:Number(offset)}:mode==='V'?{mode}:undefined;
      const state=lensValueState(row,field);
      const scope=editScope==='auto' ? (state && state.override===undefined?'common':'override') : editScope;
      const edit=mode!=='S' && value!==String(lensValue(row,field)) ? {scope,value:parseLensValue(field,value)} as const : undefined;
      commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,control,edit,initial);
      close();
    } catch(e) {setError(e instanceof Error?e.message:String(e));}
  };
  return <dialog ref={ref} className="asphere-editor lens-cell-properties" aria-label={uiText('Cell properties')+' · '+label} onCancel={close}>
    <form onSubmit={event=>{event.preventDefault();submit();}}>
      <h3>{label}</h3>
      <fieldset><legend>{uiText('Cell control')}</legend>{([['F','Fixed value'],['V','Optimization variable'],['S','Pickup solve'],['focus','Paraxial focus solve']] as const).map(([key,name])=>
        (key!=='focus' || canFocus(group,row,field)) && <label key={key}><input type="radio" name="cell-mode" checked={mode===key} disabled={key==='S'&&!sources.length} onChange={()=>setMode(key)}/>{uiText(name)}</label>)}</fieldset>
      {mode==='S' ? <div className="lens-pickup-fields">
        <label>{uiText('Reference surface')}<select value={source} onChange={e=>setSource(e.target.value)}>{sources.map(item=><option key={surfaceIdentity(item)} value={surfaceIdentity(item)}>S{item.surfaceNumber??group.rows.indexOf(item)} {item.comment}</option>)}</select></label>
        <label>{uiText('Scale factor')}<input type="number" step="any" required value={scale} onChange={e=>setScale(e.target.value)}/></label>
        <label>{uiText('Additive offset')}<input type="number" step="any" required value={offset} onChange={e=>setOffset(e.target.value)}/></label>
      </div>:mode!=='focus' && <label>{uiText('Value')}<input autoFocus value={value} onChange={e=>setValue(e.target.value)}/></label>}
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={close}>{uiText('Cancel')}</button><button type="submit">{uiText('Apply changes')}</button></footer>
    </form>
  </dialog>;
}
