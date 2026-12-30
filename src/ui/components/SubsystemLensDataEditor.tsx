import { PhoneLensSheet } from './PhoneLensSheet';
import { usePhoneLayout } from '../../app/PhoneLayout';
import {getAllGlassDatabases,catalogMaterialName,glassRevision,glassChange} from '../../../data/glass';
import { apertureFieldApplies, isApertureField, lensApertureShape } from '../../../data/lens-aperture';
import { edgeFlatWidth, setEdgeFlatWidth, supportsEdgeFlat } from '../../../data/lens-edge-flat';
import { newShape } from '../../analysis/surface-contract.mjs';
import {openOptics} from '../../app/physical/tools';
import {baseType,diffractionChoice,changesPrescription,confirmPrescription,editFace,faceType,setNativeType,specialAvailable,typeList,typeLabel} from './SurfaceTypes';
import { useId, useMemo, useSyncExternalStore, useState, type ReactNode } from 'react';
import { displaySurfaceNumber, lensSurface, opticalSubsystems, prescriptionPoseFields, prescriptionValue, subsystemSurfaces, type OpticalSubsystem, type PrescriptionField } from '../../../data/optical-subsystems';
import { subsystemGeometry } from '../../../data/subsystem-geometry';
import type { Configuration } from '../../../data/table-configuration';
import { uiText } from '../../shared/ui-language';
import { LensSheet, numberValue, type SheetCell } from './LensSheet';
import { lensFields, lensValue, lensValueScope, supportsLensField, surfaceIdentity, type LensField } from '../../../data/configuration-lens-values';
import { commitLensFlip, selectLensTarget, useLensTarget } from '../../app/configuration-lens-session';
import { cellControl } from '../../../data/lens-cell-controls';

type Props = {
  config: Configuration; group: OpticalSubsystem;
  contextControls: ReactNode;
  openExtended?: () => void;
  changeRows: (fn: (rows: Configuration['opticalSystem'], group: Extract<OpticalSubsystem,{source:'rows'}>) => void) => boolean;
  changePrescription: (changes: {id:number; field:PrescriptionField; value:string}[]) => void;
};
const routeTypes: Record<string,string> = {
  S: 'Spherical', SD: 'Spherical', SM: 'Spherical mirror', SDM: 'Spherical mirror',
  A: 'Toric', AD: 'Toric', AM: 'Toric mirror', ADM: 'Toric mirror',
  SMGD: 'Reflective diffraction grating',
};
const apertureHints = {
  'Clear radius (mm)': 'Distance from the center to the edge of a circular aperture (half its diameter).',
  'X half-width (mm)': 'Distance from the center to the edge along X. For an 8 mm wide aperture, enter 4.',
  'Y half-height (mm)': 'Distance from the center to the edge along Y. For a 4 mm high aperture, enter 2.',
};
const poseTitles = ['Decenter X (mm)', 'Decenter Y (mm)', 'Decenter Z (mm)', 'Tilt X (deg)', 'Tilt Y (deg)', 'Tilt Z (deg)'];
const xyz = (values: number[]): SheetCell => ({value:values.join(', '),display:values.map(v=>v.toFixed(3)).join(', '),coordinates:values,readOnly:true});
const referenceLabel = (value: string) => value === 'AUTO' ? uiText('Previous surface (automatic)') : value === '1' ? uiText('World origin') : 'S'+value;
const objectTypeLabel = (value: string) => uiText(value === 'Stop' ? 'Stop surface' : value);
const routeTypeLabel = (value: string) => routeTypes[value] ? uiText(routeTypes[value]) : value;
const routeShapeLabel = (value: string) => value==='even'||value==='odd'
  ? uiText(value==='even'?'Aspheric even':'Aspheric odd') : routeTypeLabel(value);
const valueScopeLabel = (row: Configuration['opticalSystem'][number], field: LensField) => {
  return uiText(lensValueScope(row,field)==='common'?'Common value':'This configuration only');
};
const routeColumns: [PrescriptionField,string][] = [['COM','Comment'],['SUT','Surface type'],['CUY','Y radius (mm)'],['CUX','X radius (mm)'],
  ['SREF','Reference surface'],['THR','Reference distance (mm)'],['GLA','Material'],['REX','X semi-aperture (mm)'],['REY','Y semi-aperture (mm)']];

function watchCatalog(callback:()=>void){
  window.addEventListener(glassChange,callback);
  return ()=>window.removeEventListener(glassChange,callback);
}
export function SubsystemLensDataEditor({config,group,changeRows,changePrescription,openExtended,contextControls}:Props) {
  const revision=useSyncExternalStore(watchCatalog,glassRevision,glassRevision);
  const suggestions=useMemo(()=>getAllGlassDatabases().flat().map(catalogMaterialName),[revision]);
  const phone=usePhoneLayout();
  const [full,setFull]=useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [selection,setSelection] = useState<[number,number] | null>(null);
  const [flip,setFlip] = useState<[number,number] | null>(null);
  const [flipError,setFlipError] = useState('');
  const flipId = useId();
  const target = useLensTarget();
  const selectedIndex = (ids: string[]) => target?.groupId===group.id ? ids.indexOf(target.surfaceId) : 0;
  const selectRow = (ids: string[], index: number) => {
    if (ids[index]) selectLensTarget({groupId:group.id,surfaceId:ids[index]});
  };
  const flipButton = (flipReason:string, openFlip?:()=>void) => <>
    <button type="button" disabled={!!flipReason} aria-describedby={flipReason ? flipId+'-reason' : undefined}
      aria-expanded={!flipReason && !!flip} aria-controls={!flipReason && flip ? flipId : undefined}
      onClick={flip ? ()=>setFlip(null) : openFlip}>{uiText('Flip lens…')}</button>
    {flipReason && <span id={flipId+'-reason'}>{uiText(flipReason)}</span>}
  </>;
  const shapeToolbar = (faces:{id:number; label:string}[], rowIndex:number) => <div className="asphere-toolbar">
    <button type="button" onClick={()=>window.dispatchEvent(new Event('coopt:open-glass'))}>{uiText('Glass editor')}</button>
    <label><span className="di-picker-label">{uiText('Selected surface')}</span> <select title={uiText('Selected surface')} aria-label={uiText('Selected surface')} value={faces[rowIndex]?.id??''} onChange={e=>{
      const i=faces.findIndex(face=>String(face.id)===e.currentTarget.value);
      selectRow(group.source==='rows'?group.rows.map(surfaceIdentity):faces.map(face=>'route:'+face.id),i);
    }}>
      {rowIndex<0 && <option value="">{uiText('Unused in this configuration')}</option>}
      {faces.map(({id,label},i)=><option key={i} value={id}>S{id}{label ? ' · '+label : ''}</option>)}
    </select></label>
    {openExtended && <button type="button" disabled={rowIndex<0 || !faces.length} onClick={()=>{
      selectRow(group.source==='rows'?group.rows.map(surfaceIdentity):faces.map(face=>'route:'+face.id),rowIndex);
      openExtended();
    }} aria-label={uiText('Extended data editor')} title={uiText('Extended data editor')} data-compact={uiText('Extended')}><span>{uiText('Extended data editor')}</span></button>}

    <div className="extended-layout-switch" role="group" aria-label={uiText('Lens data editor')}>
      {(['Lens data','Surface pose'] as const).map((name,i)=><button key={name} type="button" aria-pressed={advanced===!!i} onClick={()=>setAdvanced(!!i)} aria-label={uiText(name)} title={uiText(name)} data-compact={uiText(i ? 'Pose' : 'Lens')}><span>{uiText(name)}</span></button>)}
    </div>
  </div>;
  if(group.source==='route'){
    const route=config.interferometerPrescription?.design.routes.find(r=>r.setting===group.setting);
    const surfaces=route?.surfaces.filter(s=>s.id>=group.first&&s.id<=group.last)??[];
    const identities=surfaces.map(s=>'route:'+s.id);
    const index = selectedIndex(identities);
    const positions=subsystemSurfaces(config,group);
    const columns: [PrescriptionField,string][] = routeColumns.filter(([key]) => advanced ? ['SREF','THR'].includes(key) : key !== 'SREF');
    if (advanced) columns.push(...prescriptionPoseFields.map((key,i): [PrescriptionField,string] => [key,poseTitles[i]]));
    const cells=surfaces.map((s,i)=>{
      const row:SheetCell[]=columns.map(([k])=>{
        const value=prescriptionValue(s,k);
        if(k==='SREF')return {value,display:referenceLabel(value),choiceLabel:referenceLabel,
          readOnly:!!s.worldFrame, choices:[...new Set(['AUTO','1',...(route?.surfaces??[]).slice(0,route?.surfaces.indexOf(s)).filter(p=>p.id>1).map(p=>String(p.id)),value])],
          normalize:text=>text===uiText('World origin')?'1':text.trim().replace(/^S(?=\d)/i,'')};
        if(k==='SUT'){
          const shape=s.asphere && s.asphere.mode!=='none'?s.asphere.mode:value;
          const choices=[value,...['SD','AD','SDM','ADM','SMGD'].filter(type=>routeTypes[type]!==routeTypes[value])];
          if(/^(S|SD|SM|SDM)$/.test(value) || shape!==value) choices.push('even','odd');
          return {value:shape,display:routeShapeLabel(shape),choiceLabel:routeShapeLabel,choices};
        }
        if(k==='THR'||prescriptionPoseFields.some(key=>key===k))return {value,numeric:true,readOnly:!!s.worldFrame,normalize:v=>numberValue(v)};
        if(k==='CUX'&&!prescriptionValue(s,'SUT').includes('A'))return {value:prescriptionValue(s,'CUY'),numeric:true,readOnly:true};
        if(k==='CUY'||k==='CUX')return {value,numeric:true,normalize:(v:string)=>numberValue(v,true,false,true)};
        if(k==='REX'||k==='REY')return {value,numeric:true,normalize:(v:string)=>numberValue(v,false,true)};
        return {value,normalize:(v:string)=>{if(!v.trim()&&k!=='COM')throw Error(uiText('Enter a valid value for this surface.'));return v.trim();}};
      });
      row.push(xyz(positions[i].position.toArray()));return row;
    });
    return <><div className="di-lens-body">{contextControls}{shapeToolbar(surfaces,index)}
      {advanced && <p>{uiText('Existing reference surfaces are preserved. Select Previous surface (automatic) to use the preceding surface on this path.')}</p>}<LensSheet caption={uiText(group.name)+' · Z'+group.setting} ids={surfaces.map(s=>s.id)}
      selectedRow={index} onSelectRow={i=>selectRow(identities,i)}
      headings={[...columns.map(([,title])=>title),uiText('Calculated XYZ (mm)')]} cells={cells}
      apply={edits=>changePrescription(edits.flatMap(({r,c,value})=>{
        const surface=surfaces[r], id=surface.id, field=columns[c][0];
        if(field!=='SUT') return [{id,field,value}];
        if(value==='even'||value==='odd') return [{id,field:'ASPHERE_MODE',value}];
        const changes:{id:number;field:PrescriptionField;value:string}[]=[];
        if(surface.asphere && surface.asphere.mode!=='none') changes.push({id,field:'ASPHERE_MODE',value:'none'});
        changes.push({id,field,value});
        return changes;
      }))}/>
      </div>
      <div className="di-row-tools di-surface-actions" role="group" aria-label={uiText('Surface operations')}>
        {flipButton('Lens flip is unavailable for paths with referenced surfaces.')}
      </div>
    </>;
  }
  const rows=group.rows;
  const identities=rows.map(surfaceIdentity);
  const index = selectedIndex(identities);
  const faces = rows.map((r,i)=>({id:displaySurfaceNumber(group,i),label:r.comment||''}));
  const columns:[string,string][]=[['object type','Object'],['surfType','Surface type'],['comment','Comment'],['radius','Radius (mm)'],
    ['thickness','Thickness (mm)'],['material','Material'],['apertureShape','Aperture shape']];
  for (const [field,label] of [['semidia','Clear radius (mm)'],['semiX','X half-width (mm)'],['semiY','Y half-height (mm)']] as const) {
    if (rows.some(row=>apertureFieldApplies(row,field))) columns.push([field,label]);
  }
  if(group.id==='sequential')columns.push(['film','Thin film']);
  columns.push(['edgeFlatWidthMm','Edge flat width (mm)'],['interaction','Surface interaction'],['opticalRole','Optical role']);
  if(advanced){
    columns.splice(0,columns.length,['effect','Frame affected']);
    ['decenterX','decenterY','decenterZ','tiltX','tiltY','tiltZ'].forEach((key,i)=>columns.push([key,poseTitles[i]]));
    columns.push(['order','Transform order']);
  }
  if(rows.some(row=>row.surfaceNumber!=null)) columns.push(['sourceNumber','Source surface number']);
  const insert=(before:number)=>changeRows(draft=>{
    const added={...lensSurface(before),configurationSurfaceId:crypto.randomUUID()};
    draft.splice(before,0,added);
    draft.forEach((s,j)=>{s.id=j;});
  });
  if(phone && !full) return <div className="di-lens-body">{contextControls}
    <PhoneLensSheet config={config} group={group} selected={index} select={i=>selectRow(identities,i)}
      add={()=>insert(Math.max(0,rows.length-1))} full={()=>setFull(true)}/>
  </div>;
  const selectable = faces.filter((_,i)=>!/^(object|image)$/i.test(String(rows[i]['object type']??'')));
  const openFlip = () => {
    const range = selection && index >= selection[0] && index <= selection[1] ? selection : [index,index];
    const first = selectable.indexOf(faces[range[0]]);
    const last = selectable.indexOf(faces[range[1]]);
    const from = Math.max(0, Math.min(first, selectable.length-2));
    setFlip([selectable[from].id,selectable[Math.max(from+1,last)].id]);
    setFlipError('');
  };
  // A selection/preview render reads coordinates only. It must never
  // publish computation steps into another window during React render.
  const geometry = subsystemGeometry(config,opticalSubsystems(config),{reportExecution:false});
  const pose = geometry.resolveFrames(group)?.pose;
  const origins = geometry.rowOrigins.get(group.id);
  const cells=rows.map((r,i)=>[...columns.map(([k]):SheetCell=>{
    const isBreak = /coord/i.test(r.surfType);
    if(k==='film'){
      if(!specialAvailable(group,i))return {value:'',display:'—',readOnly:true};
      const f=r.physical?.film;
      const label=f?.name|| (f?String(f.layers.length)+'L':'—');
      return {value:f?label:'',display:label,hint:uiText('Open coating settings'),readOnly:true,
        activate:()=>openOptics('coating',i)};
    }
    if(k==='effect') return {value:uiText(isBreak?'Subsequent surfaces':'This surface only'),readOnly:true};
    if(k==='sourceNumber') return {value:String(r.surfaceNumber??'—'),readOnly:true};
    const isLegacyBreak = /^coord[ -]?break$/i.test(r.surfType);
    const value=String(k==='thickness' && isBreak
      ? r.__cooptGapThickness??(isLegacyBreak?r.thickness:0)??0
      : r[k]??r.parameters?.[k]??'');
    if(k==='object type')return {
      value, display:objectTypeLabel(value), choiceLabel:objectTypeLabel,
      choices:[...new Set(['','Stop',value])], readOnly:i===0||i===rows.length-1,
    };
    if(k==='surfType'){
      const name=faceType(r);
      return {value:name,display:typeLabel(name),hint:diffractionChoice(name)?uiText('Base surface')+' · '+typeLabel(baseType(r)):undefined,choices:typeList(r,specialAvailable(group,i)),choiceLabel:typeLabel};
    }
    if(k==='radius'&&newShape(r))return {value:'',display:'—',readOnly:true};
    const options:Record<string,string[]>={interaction:['transmit','reflect'],opticalRole:['surface','slit','sample'],apertureShape:['circular','elliptical','rectangular','square']};
    if(options[k]){const v=k==='apertureShape'?lensApertureShape(r):value||options[k][0];return {value:v,display:uiText(v),choices:options[k],choiceLabel:uiText,readOnly:k==='apertureShape' && r.opticalRole==='slit'};}
    if (k === 'edgeFlatWidthMm') {
      if (!supportsEdgeFlat(r)) return {value:'',display:'—',readOnly:true};
      const outer = Number(r.semidia) + edgeFlatWidth(r);
      return {value:String(edgeFlatWidth(r)),normalize:text=>{
        const width = Number(text.trim());
        if (!Number.isFinite(width) || width < 0 || width >= outer) throw Error(uiText('Flat width must be smaller than the lens radius.'));
        return String(width);
      }};
    }
    if(isApertureField(k)) {
      if(!supportsLensField(r,k)) return {value:'',display:'—',readOnly:true};
      return {value:String(lensValue(r,k)),normalize:v=>numberValue(v,false,true)};
    }
    if(k==='order')return {value:String(lensValue(r,'order')),choices:['0','1'],choiceLabel:v=>uiText(v==='0'?'Decenter then tilt':'Tilt then decenter'),display:/coord/i.test(r.surfType)?uiText(lensValue(r,'order')===0?'Decenter then tilt':'Tilt then decenter'):'—',readOnly:!/coord/i.test(r.surfType)};
    if(k==='material')return {value,suggestions};
    if(k==='comment')return {value};
    if(advanced) return {value:String(lensValue(r,k as LensField)),normalize:v=>numberValue(v)};
    return {value,normalize:v=>numberValue(v,k.startsWith('radius')||k==='thickness',k==='semidia')};
  }).map((entry,c)=>{
    const column=columns[c][0];
    const cell={...entry,numeric:!!entry.normalize && column!=='diffractionOrder'};
    const field=column==='radius' && r.surfType==='Toric' ? 'radiusY' : column as LensField;
    if (!lensFields.includes(field) || !supportsLensField(r,field) || cell.readOnly) return {...cell,readOnly:cell.readOnly||!!config.metadata?.locked};
    const control=cellControl(r,field);
    return {...cell,scopeLabel:control?.mode==='A'?undefined:valueScopeLabel(r,field),address:{config,group,row:r,field},
      readOnly:!!config.metadata?.locked || control?.mode==='S' || control?.mode==='A'};
  }), xyz(pose && origins?.[i] ? geometry.rowFrame(origins[i]).premultiply(pose).elements.slice(12,15) : [])]);
  const autoIssue=rows.find(row=>row.lensCellControls?.semidia?.mode==='A' && row.lensCellControls.semidia.issue)
    ?.lensCellControls?.semidia?.issue;
  const flipReason = rows.some(newShape) ? 'Lens flip is unavailable for freeform surfaces.' : config.metadata?.locked ? 'This configuration is locked.'
    : selectable.length < 2 ? 'Lens flip requires two or more surfaces between object and image.' : '';
  return <><div className="di-lens-body">{contextControls}
    {phone && <div className="di-row-tools phone-sheet-tools"><button type="button" onClick={()=>setFull(false)}>{uiText('Compact columns')}</button></div>}
    {shapeToolbar(faces,index)}
    {autoIssue && <div className="lens-glass-correction" role="alert">{uiText('Automatic radius unchanged.')} {autoIssue}</div>}
    {advanced && <p>{uiText('Use a coordinate break to change the frame for subsequent surfaces. For a mirror, enter the tilt on its reflecting surface. XYZ is calculated from the surface spacing and subsystem placement.')}</p>}
    <LensSheet caption={uiText(group.name)} headingHints={apertureHints} ids={faces.map(s=>s.id)} headings={[...columns.map(([,t])=>t),'Calculated XYZ (mm)']} cells={cells}
    selectedRow={index} onSelectRow={i=>selectRow(identities,i)} onSelectRows={(first,last)=>setSelection([first,last])}
    rowMovable={i=>!/^(object|image)$/i.test(String(rows[i]['object type']??'').trim())}
    onMoveRow={config.metadata?.locked ? undefined : (from,to)=>{
      const moved=changeRows((draft,owner)=>{
        if(draft.some((row,i)=>surfaceIdentity(row)!==identities[i]) || draft.length!==identities.length)
          throw Error(uiText('The configuration changed. Select the surface again.'));
        if(owner.firstSurfaceNumber==null && Math.min(from,to)===0) owner.firstSurfaceNumber=displaySurfaceNumber(owner,0);
        const slotIds=draft.map(face=>face.id);
        const [row]=draft.splice(from,1);
        draft.splice(to,0,row);
        draft.forEach((face,i)=>{face.id=slotIds[i];});
      });
      if(moved){selectRow(identities,from);setSelection(null);setFlip(null);}
    }}
    apply={edits=>{
      const convert=edits.find(e=>columns[e.c][0]==='surfType'&&changesPrescription(rows[e.r],e.value));
      if (convert) {
        if(edits.length!==1)throw new Error(uiText('Select one surface.'));
        const {r,value}=convert;
        const initial=faceType(rows[r]);
        confirmPrescription(rows[r],value,()=>{
          if (changeRows((draft,owner)=>{
            if (!draft[r] || surfaceIdentity(draft[r])!==identities[r] || faceType(draft[r])!==initial)
              throw Error(uiText('The configuration changed. Select the surface again.'));
            editFace(owner,config,r,value);
          })) {
            selectRow(identities,r);
            if(diffractionChoice(value))openOptics('relief',r);
          }
        });
        return;
      }
      return changeRows(draft=>{for(const {r,c,value} of edits){
      const column=columns[c][0];
      const k=column, row=draft[r];
      if (k === 'edgeFlatWidthMm') {
        if (!setEdgeFlatWidth(row, Number(value))) throw Error(uiText('Flat width must be smaller than the lens radius.'));
        continue;
      }
      if(k==='thickness' && /coord/i.test(row.surfType)){
        row.__cooptGapThickness=value==='INF'?value:Number(value);
        continue;
      }
      if(k==='object type'&&value==='Stop')for(const other of draft)if(other['object type']==='Stop')other['object type']='';
      if(k==='surfType'){
        setNativeType(row,value);
        continue;
      }
      row[k]=['object type','material','comment','interaction','apertureShape','opticalRole'].includes(k)||value==='INF'||value===''?value:Number(value);
      if(k==='apertureShape') {
        if (row._apertureShape) row._apertureShape=value;
        if (value==='circular') { delete row.semiX; delete row.semiY; }
      }
      if(k==='semidia') delete row.__cooptActualSemidia;
      if(row.surfType==='Toric'&&(k==='radius'||k==='radiusY'))row.radius=row.radiusY=row[k];
    }});
    }}/>
    </div>
    <div className="di-row-tools di-surface-actions" role="group" aria-label={uiText('Surface operations')}>
      <button type="button" disabled={config.metadata?.locked} onClick={()=>insert(Math.max(0,rows.length-1))}>{uiText('Add surface')}</button>
      <button type="button" disabled={config.metadata?.locked || index<=0} onClick={()=>insert(index)}>{uiText('Insert surface before')}</button>
      <button type="button" disabled={config.metadata?.locked || index<=0 || index>=rows.length-1} onClick={()=>{
        const nextSurface = identities[index+1];
        const removed = changeRows(draft=>{draft.splice(index,1);draft.forEach((s,j)=>{s.id=j;});});
        if (removed && nextSurface) selectLensTarget({groupId:group.id,surfaceId:nextSurface});
      }}>{uiText('Remove surface')}</button>
      {flipButton(flipReason,openFlip)}
    </div>
    {flip && !flipReason && <form id={flipId} className="di-row-tools di-flip-range" aria-label={uiText('Flip lens')} onSubmit={event=>{
      event.preventDefault();
      try {
        commitLensFlip(config.id,group.id,flip[0],flip[1]);
        setFlip(null); setSelection(null); setFlipError('');
      } catch(error) { setFlipError(uiText(error instanceof Error ? error.message : String(error))); }
    }}>
      {(['First surface','Last surface'] as const).map((label,k)=><label key={label}>{uiText(label)} <select value={flip[k]} onChange={event=>{
        const id=Number(event.currentTarget.value);
        setFlip(k===0?[id,flip[1]]:[flip[0],id]); setFlipError('');
      }}>{selectable.map(face=><option key={face.id} value={face.id}>S{face.id}{face.label?' · '+face.label:''}</option>)}</select></label>)}
      <button type="submit" disabled={flip[0]>=flip[1] || !!config.metadata?.locked}>{uiText('Flip lens')}</button>
      <button type="button" onClick={()=>setFlip(null)}>{uiText('Cancel')}</button>
      {flipError && <span role="alert">{flipError}</span>}
    </form>}
  </>;
}
