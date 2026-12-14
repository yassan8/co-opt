import { useState } from 'react';
import { uiText as t } from '../../shared/ui-language';
import { cellControl } from '../../../data/lens-cell-controls';
import { displaySurfaceNumber, type RowSubsystem } from '../../../data/optical-subsystems';
import { lensValue, surfaceIdentity, supportsLensField, type LensField } from '../../../data/configuration-lens-values';
import type { Configuration } from '../../../data/table-configuration';
import { LensCellProperties, type CellAddress } from './LensCellProperties';

interface Props {
  config: Configuration;
  group: RowSubsystem;
  selected: number;
  select: (row:number)=>void;
  add: ()=>void;
  full: ()=>void;
}
const columns = [['radius','Radius'],['thickness','Thickness'],['material','Glass']] as const;
function format(value:string|number) {
  if(value==='INF') return '∞';
  if(typeof value==='string') return value || 'AIR';
  return Number.isFinite(value) ? String(Number(value.toPrecision(7))) : '—';
}

export function PhoneLensSheet({config,group,selected,select,add,full}:Props) {
  const [edit,setEdit]=useState<{address:CellAddress;label:string;anchor:DOMRect}|null>(null);
  const locked=!!config.metadata?.locked;
  return <>
    <table className="phone-lens-sheet" aria-label={t('Lens data editor')}>
      <thead><tr><th scope="col">{t('Surface')}</th>
        {columns.map(([field,label])=><th scope="col" key={field}>{t(label)}{field!=='material' && ' (mm)'}</th>)}
      </tr></thead>
      <tbody>{group.rows.map((row,i)=>{
        const sn='S'+displaySurfaceNumber(group,i);
        const type=String(row['object type']??'');
        const stop=type.toLowerCase()==='stop';
        return <tr key={surfaceIdentity(row)} data-selected={i===selected}>
          <th scope="row"><button type="button" onClick={()=>select(i)} title={String(row.comment??'')}>
            {sn}{stop && <small>{t('Stop')}</small>}</button></th>
          {columns.map(([key,label])=>{
            const field:LensField=key==='radius' && row.surfType==='Toric'?'radiusY':key;
            const name=sn+' · '+t(field==='radiusY'?'Y radius (mm)':label);
            const supported=supportsLensField(row,field);
            const mode=cellControl(row,field)?.mode;
            const display=supported ? format(lensValue(row,field)) : '—';
            return <td key={key}><button type="button" aria-label={name+' '+display+(mode?' '+mode:'')}
              data-field={field} data-control={mode} disabled={locked||!supported}
              onClick={e=>{
                select(i);
                setEdit({address:{config,group,row,field},label:name,anchor:e.currentTarget.getBoundingClientRect()});
              }}>{display}{mode && <sup>{mode}</sup>}</button>
            </td>;
          })}
        </tr>;
      })}</tbody>
    </table>
    <div className="di-row-tools phone-sheet-tools">
      <button type="button" disabled={locked} onClick={add}>{t('Add surface')}</button>
      <button type="button" onClick={full}>{t('All columns')}</button>
    </div>
    {edit && <LensCellProperties {...edit} close={()=>setEdit(null)}/>}
  </>;
}
