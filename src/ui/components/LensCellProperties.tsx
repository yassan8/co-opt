import { numericIndex, numericAbbe } from '../../../data/lens-medium';
import { GlassRangeEditor } from './GlassRangeEditor';
import { displaySurfaceNumber } from '../../../data/optical-subsystems';
import { EditorDialog } from '../../app/EditorDialog';
import { useId, useState, useSyncExternalStore } from 'react';
import { GlassEditor } from '../../app/GlassEditor';
import { glassChange, glassRevision } from '../../../data/glass';
import { canAutoRadius, canControl, canFocus, cellControl, pickupSources, type CellControl } from '../../../data/lens-cell-controls';
import { lensValue, lensValueState, lensValueScope, parseLensValue, surfaceIdentity, type LensField } from '../../../data/configuration-lens-values';
import type { RowSubsystem } from '../../../data/optical-subsystems';
import { getActiveConfiguration, type Configuration } from '../../../data/table-configuration';
import { commitCellControl, lensProjectRevision } from '../../app/configuration-lens-session';
import { GlassEntryAlert, MissingLensGlass, validateLensMaterial } from './LensGlassEntry';
import { uiText } from '../../shared/ui-language';

export type CellAddress={config:Configuration; group:RowSubsystem; row:RowSubsystem['rows'][number]; field:LensField};
function cellSnapshot({row,field}:CellAddress) {
  return {revision:lensProjectRevision(),abbe:field==='material'?numericAbbe(row):undefined,value:lensValue(row,field),rule:cellControl(row,field),surfaceType:row.surfType,scopeState:JSON.stringify(lensValueState(row,field)),activeId:getActiveConfiguration().id};
}

export function toggleLensVariable(address:CellAddress) {
  const {config,group,row,field}=address;
  const initial=cellSnapshot(address);
  if(config.metadata?.locked || initial.rule?.mode==='S' || !canControl(row,field)) return;
  commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,
    initial.rule?.mode==='V' ? undefined : {mode:'V'},undefined,initial);
}

export function toggleAutoRadius(address:CellAddress) {
  const {config,group,row,field}=address;
  const initial=cellSnapshot(address);
  if (config.metadata?.locked || initial.rule?.mode==='S' || !canAutoRadius(group,row,field)) return;
  commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,
    initial.rule?.mode==='A' ? undefined : {mode:'A'},undefined,initial);
}

function GlassPicker({label,material,abbe,pick,close}:{label:string;material:string;abbe?:number;pick:(name:string)=>void;close:()=>void}) {
  const version=useSyncExternalStore(subscribeToGlass,glassRevision);
  const title=uiText('Glass editor');
  return <EditorDialog close={close} label={title} title={title+' · '+label}>
    <GlassEditor close={close} issues={[]} version={version} source={{material, abbe}} onPick={pick}/>
  </EditorDialog>;
}

function subscribeToGlass(refresh:()=>void) {
  window.addEventListener(glassChange,refresh);
  return ()=>window.removeEventListener(glassChange,refresh);
}

export function LensCellProperties({address,label,close,anchor,initialMaterial}:{initialMaterial?:string;address:CellAddress;label:string;close:()=>void;anchor:DOMRect}) {
  const {config,group,row,field}=address;
  const [initial]=useState(()=>cellSnapshot(address));
  const original=initial.rule;
  const variable=original?.mode==='V'?original:undefined;
  const [range,setRange]=useState(variable?.glassRange);
  const [mapping,setMapping]=useState(false);
  const [allRadii,setAllRadii]=useState(false);
  const [mode,setMode]=useState<'F'|'V'|'A'|'S'|'focus'>(original?.mode==='S' && original.kind==='focus'?'focus':original?.mode??'F');
  const sources=pickupSources(group,row,field);
  const pickup=original?.mode==='S' && original.kind!=='focus'?original:undefined;
  const [source,setSource]=useState(pickup?.sourceId??(sources.length?surfaceIdentity(sources[0]):''));
  const [scale,setScale]=useState(String(pickup?.scale??1)), [offset,setOffset]=useState(String(pickup?.offset??0));
  const [value,setValue]=useState(initialMaterial ?? String(initial.value));
  const [abbeText,setAbbeText]=useState(String(initial.abbe ?? ''));
  const numeric = field==='material' && numericIndex(value)!==undefined;
  const abbe = numeric && abbeText.trim() ? Number(abbeText) : undefined;
  const checkAbbe=()=>{
    if (abbe===undefined || (Number.isFinite(abbe) && abbe>0)) return true;
    setError(uiText('Enter a positive Abbe number or leave it blank.'));
    return false;
  };
  const [error,setError]=useState<string|MissingLensGlass>('');
  const controllable=canControl(field==='material'?{...row,material:value}:row,field);
  const originalScope=lensValueScope(row,field);
  const [scope,setScope]=useState(originalScope);
  const [choosing,setChoosing]=useState(false);
  const chooseMaterial=(name:string)=>{
    setValue(name);
    setAbbeText('');
    setError('');
  };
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
      const control:CellControl|undefined=mode==='focus'?{mode:'S',kind:'focus'}
        :mode==='S'?{mode,sourceId:source,scale:Number(scale),offset:Number(offset)}
        :mode==='A'?{mode}
        :mode==='V'?{mode,...(field==='material' && range?{glassRange:range}:{}),
          ...(variable?.scale!=null?{scale:variable.scale}:{})}
        :undefined;
      if (!checkAbbe()) return;
      const changed=value!==String(initial.value) || abbe!==initial.abbe;
      if (changed && field==='material') validateLensMaterial(value);
      const inherit=scope==='common' && originalScope!=='common';
      const edit=mode!=='S' && mode!=='A' && mode!=='focus' && (changed || scope!==originalScope)
        ? {scope:inherit && !changed?'reset' as const:scope, value:parseLensValue(field,value),inherit:inherit && changed,abbe:numeric?abbe??null:undefined} : undefined;
      commitCellControl(config.id,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,controllable?control:undefined,edit,initial,mode==='A' && allRadii);
      close();
    } catch(e) {setError(e instanceof MissingLensGlass ? e : e instanceof Error?e.message:String(e));}
  };
  return <><EditorDialog anchor={anchor} title={label} label={uiText('Cell properties')+' · '+label} close={close}>
    <form onSubmit={event=>{event.preventDefault();submit();}}>
      {controllable && <fieldset aria-label={uiText('Cell control')}>{([['F','Fixed value'],['V','Optimization variable'],['A','A · Auto radius'],['S','Pickup solve'],['focus','Paraxial focus solve']] as const).map(([key,name])=>
        (field!=='material' || key==='V' || key==='F') && (key!=='A' || canAutoRadius(group,row,field)) && (key!=='focus' || canFocus(group,row,field)) && <label key={key} title={key==='V'?uiText(field==='material'
          ? 'Optimization compares catalog glasses. The Glass Map manufacturer filter applies to replacements.'
          : 'Set numeric limits in Requirements → Variable limits.'):undefined}><input type="radio" name="cell-mode" checked={mode===key} disabled={key==='S'&&!sources.length} onChange={()=>setMode(key)}/>{uiText(name)}</label>)}</fieldset>}
      {mode==='A' ? <div className="lens-auto-radius">
        <span>{uiText('Use the largest transmitted ray height over enabled fields and wavelengths. The stop sets the reference.')}</span>
        <label><input type="checkbox" checked={allRadii} onChange={e=>setAllRadii(e.target.checked)}/>
          {uiText('Apply to all circular lens faces, including V (exclude stops and pickups)')}</label>
        {original?.mode==='A' && original.issue && <span role="alert">{original.issue}</span>}
      </div> : mode==='S' ? <div className="lens-pickup-fields">
        <label>{uiText('Reference surface')}<select value={source} onChange={e=>setSource(e.target.value)}>{sources.map(item=><option key={surfaceIdentity(item)} value={surfaceIdentity(item)}>S{displaySurfaceNumber(group,group.rows.indexOf(item))} {item.comment}</option>)}</select></label>
        <label>{uiText('Scale factor')}<input type="number" step="any" required value={scale} onChange={e=>setScale(e.target.value)}/></label>
        <label>{uiText('Additive offset')}<input type="number" step="any" required value={offset} onChange={e=>setOffset(e.target.value)}/></label>
      </div>:field==='material' ? <>
        <div className="lens-cell-value lens-material-value">
          <label htmlFor={inputId}>{uiText(numeric?'Refractive index nd':'Material')}</label>
          <input id={inputId} value={value} placeholder={uiText('Glass name or nd')} onChange={e=>{setValue(e.target.value);setError('');}}/>
          <button type="button" aria-haspopup="dialog" onClick={()=>{if(checkAbbe()) setChoosing(true);}}>{uiText('Glass editor')}…</button>
        </div>
        {numeric && <label>{uiText('Abbe number νd')}
          <input type="number" inputMode="decimal" min="0" step="any" placeholder={uiText('Blank for no dispersion')}
            value={abbeText} onChange={e=>{setAbbeText(e.target.value);setError('');}}/>
        </label>}
      </>:mode!=='focus' && <label className="lens-cell-value">{uiText('Value')}{field==='order'?<select value={value} onChange={e=>setValue(e.target.value)}>
        <option value="0">{uiText('Decenter then tilt')}</option><option value="1">{uiText('Tilt then decenter')}</option>
      </select>:<input value={value} onChange={e=>{setValue(e.target.value);setError('');}}/>} </label>}
      {mode==='V' && controllable && field==='material' &&
        <button type="button" className="lens-glass-range" aria-haspopup="dialog" onClick={()=>setMapping(true)}>
          {uiText('Replacement range')} · {range
            ? 'nd '+Number(range.ndMin.toFixed(5))+'–'+Number(range.ndMax.toFixed(5))+' / Vd '+Number(range.vdMin.toFixed(2))+'–'+Number(range.vdMax.toFixed(2))
            : uiText('Glass Map')+'…'}
        </button>}
      {mode!=='S' && mode!=='A' && mode!=='focus' && <label>{uiText('Edit scope')}<select value={scope} onChange={e=>setScope(e.target.value as typeof scope)}>
        <option value="override">{uiText('This configuration only')}</option><option value="common">{uiText('Common value')}</option>
      </select></label>}
      {error instanceof MissingLensGlass ? <GlassEntryAlert issue={error} choose={chooseMaterial}/>
        : error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={close}>{uiText('Cancel')}</button><button type="submit">{uiText('Apply changes')}</button></footer>
    </form>
  </EditorDialog>
  {mapping && <GlassRangeEditor config={config} range={range} current={value} close={()=>setMapping(false)}
    apply={next=>{setRange(next);setMapping(false);}}/>}
  {choosing && <GlassPicker label={label} material={value} abbe={abbe} close={returnToValue} pick={name=>{
    chooseMaterial(name);
    returnToValue();
  }}/> }
  </>;
}
