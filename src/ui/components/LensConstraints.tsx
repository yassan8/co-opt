import { useEffect, useState } from 'react';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { displaySurfaceNumber, type RowSubsystem } from '../../../data/optical-subsystems';
import { lensFields, lensFieldLabels, lensValue, lensValueScope, resolveLensTarget, surfaceIdentity, type LensField } from '../../../data/configuration-lens-values';
import { canControl, cellControl, lensControlKey } from '../../../data/lens-cell-controls';
import { hasLensLimits, lensLimits, lensLimitsError, parseAllowedValues, withinLensLimits, setLensLimits, type LensLimits } from '../../../data/lens-constraints';
import { coefficientOrder, polynomialFamily } from '../../../optical/asphere-polynomial';
import { commitSubsystemChange, lensProjectRevision } from '../../app/configuration-lens-session';
import { useAcceptedLensConfiguration, useLensOptimizationRunning } from '../../app/optimizer-lens-preview';
import { uiText as t } from '../../shared/ui-language';
import { LensSheet, type SheetCell, type SheetEdit } from './LensSheet';
import { PhoneField } from './PhoneRequirements';
import './LensConstraints.css';

function parameterLabel(row:RowSubsystem['rows'][number],field:LensField) {
  const family=polynomialFamily(row);
  if (family && field.startsWith('coef')) return 'A'+coefficientOrder(family,Number(field.slice(4)));
  return t(lensFieldLabels[field]??field);
}

// Keep the radius before the axial spacing, as in the lens data editor.
const dimensions:LensField[]=['radius','radiusX','radiusY','thickness'];
const fields=[...dimensions,...lensFields.filter(field=>!dimensions.includes(field))];
function entries(group:RowSubsystem) {
  return group.rows.flatMap((row,i)=>fields.flatMap(field=>{
    if (field==='material' || !canControl(row,field)) return [];
    const mode=cellControl(row,field)?.mode;
    const key=lensControlKey(row,field);
    const limits=lensLimits(row,key)??{};
    if (mode!=='V' && !hasLensLimits(limits)) return [];
    const current=lensValue(row,field);
    const value=Number(current);
    const status=mode!=='V' ? (mode==='S'?'Solved':'Fixed value') :
      lensLimitsError(key,limits) ? 'Invalid limits' : !hasLensLimits(limits) ? 'No limits' :
      withinLensLimits(value,limits) ? 'In range' : 'Out of range';
    return [{target:{groupId:group.id,surfaceId:surfaceIdentity(row)},field,key,mode,limits,
      surface:'S'+displaySurfaceNumber(group,i), label:parameterLabel(row,field), current:String(current), status:t(status),
      outside:status==='Out of range' || status==='Invalid limits',
      common:lensValueScope(row,field)==='common'}];
  }));
}

const headings=['Item','Current','Lower limit','Upper limit','Allowed values','Status'];
const sides=['min','max'] as const;
const readOnly=(value:string,numeric=false):SheetCell=>({value,numeric,readOnly:true});

export function LensConstraints({back,phone}:{back:()=>void;phone:boolean}) {
  const [config,setConfig]=useState(getActiveConfiguration);
  const [groupId,setGroupId]=useState('');
  const [selection,select]=useState(0);
  const revision=lensProjectRevision();
  useEffect(()=>{
    const sync=()=>setConfig(getActiveConfiguration());
    const events=['coopt:system-configurations-updated','coopt:project-replaced','coopt:configuration-changed'];
    events.forEach(name=>window.addEventListener(name,sync));
    return ()=>events.forEach(name=>window.removeEventListener(name,sync));
  },[]);
  const accepted=useAcceptedLensConfiguration(config.id);
  const running=useLensOptimizationRunning();
  const locked=running || !!config.metadata?.locked;
  const groups=(accepted?.opticalSubsystems??config.opticalSubsystems??[]).filter((g):g is RowSubsystem=>g.source==='rows');
  const group=groups.find(g=>g.id===groupId)??groups[0];
  const items=group?entries(group):[];
  const selected=Math.min(selection,items.length-1);
  const cells:SheetCell[][]=items.map(item=>[
    readOnly(item.label+(item.common?' · '+t('Common value'):'')), readOnly(item.current,true),
    ...sides.map(side=>({value:String(item.limits[side]??''),hint:item.label,numeric:true,readOnly:locked,clearable:true})),
    {value:Array.isArray(item.limits.allowedValues)?item.limits.allowedValues.join(', '):'',
      hint:t('Separate finite numbers with commas or spaces.'),readOnly:locked,clearable:true},
    {...readOnly(item.status),different:item.outside},
  ]);

  // Commit a paste in one undo step. Validate the final pair, not its two
  // intermediate edits. Never clamp an out-of-range starting prescription.
  function apply(changes:SheetEdit[]) {
    if (locked) throw Error(t('Variable limits are read-only.'));
    const edits=new Map<number,LensLimits>();
    for (const {r,c,value} of changes) {
      const side=sides[c-2];
      if ((!side && c!==4) || !items[r]) throw Error(t('Selection includes a read-only cell or exceeds the sheet.'));
      const next=edits.get(r)??{...items[r].limits};
      if (c===4) {
        try {
          const values=parseAllowedValues(value);
          if (values) next.allowedValues=values;
          else delete next.allowedValues;
        } catch (e) {
          throw Error(items[r].surface+' '+items[r].label+' · '+t((e as Error).message));
        }
      } else if (value.trim()) next[side]=Number(value);
      else delete next[side];
      edits.set(r,next);
    }
    commitSubsystemChange(project=>{
      const active=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
      for (const [r,limits] of edits) {
        const {target,field,key,mode,surface,label,limits:old}=items[r];
        const row=resolveLensTarget(active,target)?.row;
        const live=row && lensLimits(row,key);
        if (!row || !active || active.id!==config.id || active.metadata?.locked || revision!==lensProjectRevision() ||
          !canControl(row,field) || lensControlKey(row,field)!==key || cellControl(row,field)?.mode!==mode ||
          old.min!==live?.min || old.max!==live?.max ||
          JSON.stringify(old.allowedValues)!==JSON.stringify(live?.allowedValues)) throw Error(t('The lens changed. Reopen variable limits.'));
        const error=lensLimitsError(key,limits);
        if (error) throw Error(surface+' '+label+' · '+t(error));
        setLensLimits(row,key,limits);
      }
    },t('Variable limits'));
  }
  const title=t('Variable limits');
  const identity=JSON.stringify([revision,config.id,group?.id,locked,items.map(i=>[i.target.surfaceId,i.key,i.mode])]);
  const hint=running?t('Variable limits are read-only.'):config.metadata?.locked?t('This configuration is locked.'):
    t('V only. Enter allowed values separated by commas or spaces. Clear a cell to remove its limit.');
  return <section className={'lens-constraints '+(phone?'phone-targets':'requirements-section ide-section-card')} aria-label={title}>
    <div className={phone?'phone-target-tools':'ide-toolbar window-commandbar'} role="toolbar" aria-label={title}>
      <button type="button" onClick={back}>‹ {t('Requirements')}</button>
      <strong>{title}</strong>
      <span className="lens-constraint-name" title={config.name}>{config.name}</span>
      {groups.length>1 && <select aria-label={t('Optical system')} value={group.id}
        onChange={e=>{setGroupId(e.target.value);select(0);}}>
        {groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
      </select>}
    </div>
    {!items.length ? <p>{t('Set V on a numeric cell in the lens data editor to add a limit.')}</p> : <>
      <p>{hint}</p>
      {phone ? <div className="lens-limit-touch" key={identity}>
        {items.map((item,r)=><fieldset key={r}>
          <legend>{item.surface}　{cells[r][0].value}</legend>
          <output>{t('Current')}　{item.current}　<span data-different={item.outside||undefined}>{item.status}</span></output>
          {[...sides,'allowedValues'].map((side,i)=>locked ? <span key={side}>{t(headings[i+2])}　{cells[r][i+2].value||'—'}</span> :
            <PhoneField key={side} cell={cells[r][i+2]} label={t(headings[i+2])} change={value=>apply([{r,c:i+2,value}])}/>)}
        </fieldset>)}
      </div> : <div className="record-sheet lens-limit-grid">
        <LensSheet key={identity} caption={title} headings={headings} cells={cells}
          rowLabels={items.map(it=>it.surface)} selectedRow={selected} onSelectRow={select} apply={apply}/>
      </div>}
    </>}
  </section>;
}
