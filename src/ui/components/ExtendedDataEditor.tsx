import { higherTermsKey } from '../../../optical/asphere-polynomial';
import { lazy, Suspense, useEffect, useId, useState } from 'react';
import {newShape} from '../../analysis/surface-contract.mjs';
import {surfaceRevision} from '../../app/SurfaceSession';
import {openOptics} from '../../app/physical/tools';
import {baseType,diffractionChoice,confirmPrescription,editFace,faceType,specialAvailable,typeList,typeLabel} from './SurfaceTypes';
import { getActiveConfiguration, loadSystemConfigurations } from '../../../data/table-configuration';
import { editPrescriptionSurface, opticalSubsystems, prescriptionValue, type PrescriptionField } from '../../../data/optical-subsystems';
import { editConfigurationLensValue, lensFieldLabels, lensValue, lensValueScope, parseLensValue, resolveLensTarget, supportsLensField, type LensField } from '../../../data/configuration-lens-values';
import { commitSubsystemChange, currentLensTarget, firstLensTarget, openLensConfiguration, selectLensTarget, useLensTarget } from '../../app/configuration-lens-session';
import { uiText } from '../../shared/ui-language';
import { LensSheet, numberValue, type SheetCell, type SheetEdit } from './LensSheet';
import { coefficientName } from './AsphereEditor';
import {designFaces,SurfaceList,type Face} from './DesignSurfaceList';
import { LensOptimizeAction } from './LensOptimizeAction';
import { canControl, cellControl } from '../../../data/lens-cell-controls';

import {SurfaceEquation} from './SurfaceEquation';

const SurfaceEditor=lazy(()=>import('./SurfaceEditor'));
type Layout = 'surface' | 'comparison';
const layoutPreference = 'coopt.extendedData.layout';
const listPreference = 'coopt.extendedData.surfaceList';

type Column = {
  label: string; key: LensField; routeKey?: PrescriptionField;
  applies: (face: Face)=>boolean;
};

function extendedColumns(faces: Face[]) {
  const columns: Column[]=[];
  const add=(key: LensField, routeKey: PrescriptionField|undefined, applies: Column['applies'], label=lensFieldLabels[key]??key)=>{
    if (faces.some(applies)) columns.push({key,routeKey,applies,label});
  };
  const grating = (face: Face) => face.row ? supportsLensField(face.row,'groovesPerMm') : !!face.imported && /G/.test(prescriptionValue(face.imported,'SUT'));
  add('groovesPerMm','GRY',grating);
  add('diffractionOrder','HOR',grating);
  add('radiusX','CUX',face=>face.toric);
  add('radiusY','CUY',face=>face.toric);
  add('conic','ASPHERE_K',face=>face.family!=='none',uiText('Conic')+' K');
  add('coef0',undefined,face=>!!face.row && face.family==='even','A2');
  for (const mode of ['even','odd','qcon'] as const) {
    if (!faces.some(face=>face.family===mode)) continue;
    for (let i=0;i<10;i++) add(`coef${i+1}`,`ASPHERE_COEF_${i}`,face=>face.family===mode,coefficientName(mode,i));
    if (mode === 'qcon') continue;
    const key = higherTermsKey(mode);
    const orders = new Set(faces.filter(f=>f.family===mode).flatMap(f=>Object.keys(f.row?.[key] ?? {}).map(Number)));
    for (const order of [...orders].sort((a,b)=>a-b)) {
      add(`A${order}`,undefined,face=>!!face.row && face.family===mode,`A${order}`);
    }
  }
  return columns;
}

function parameterCell(face: Face,column: Column,locked: boolean): SheetCell {
  if (!column.applies(face)) return {value:'',display:'—',readOnly:true};
  const {key,routeKey}=column;
  const value=face.row ? String(lensValue(face.row,key)) : prescriptionValue(face.imported!,routeKey!);
  const cell:SheetCell={value,readOnly:locked,scopeLabel:face.row?uiText(lensValueScope(face.row,key)==='common'?'Common value':'This configuration only'):undefined};
  if (key==='diffractionOrder') return {...cell,numeric:true,normalize:text=>{
    const n=numberValue(text);
    if(!Number.isSafeInteger(Number(n))) throw Error(uiText('Diffraction order must be an integer.'));
    return n;
  }};
  const radius=key==='radiusX'||key==='radiusY';
  return {...cell,numeric:true,coefficient:key.startsWith('coef') || key.startsWith('A'),normalize:text=>numberValue(text,radius,false,radius)};
}

export function ExtendedDataEditor({openLde}: {openLde:()=>void}) {
  const [config,setConfig]=useState(getActiveConfiguration);
  const [error,setError]=useState('');
  const id=useId();
  const [layout,setLayout]=useState<Layout>(()=>{
    try { return localStorage.getItem(layoutPreference)==='comparison'?'comparison':'surface'; }
    catch { return 'surface'; }
  });
  const [controlledOnly,setControlledOnly]=useState(false);
  const [listOpen,setListOpen]=useState(()=>{
    try {return localStorage.getItem(listPreference)!=='hidden';} catch {return true;}
  });
  const [parameter,setParameter]=useState<LensField>();
  function chooseLayout(next:Layout) {
    setLayout(next);
    try {localStorage.setItem(layoutPreference,next);} catch { /* The layout still works in this session. */ }
  }
  const target=useLensTarget();
  useEffect(()=>{
    const update=()=>{setConfig(getActiveConfiguration());setError('');};
    const openProject=()=>{
      const active=getActiveConfiguration();
      const first=opticalSubsystems(active)[0];
      if (!currentLensTarget() && first) selectLensTarget(firstLensTarget(active,first.id));
      update();
    };
    openProject();
    const events=['coopt:system-configurations-updated','storage'];
    events.forEach(name=>window.addEventListener(name,update));
    window.addEventListener('coopt:project-replaced',openProject);
    return ()=>{
      events.forEach(name=>window.removeEventListener(name,update));
      window.removeEventListener('coopt:project-replaced',openProject);
    };
  },[]);
  const groups=opticalSubsystems(config);
  const group=groups.find(g=>g.id===target?.groupId);
  const faces=designFaces(config,group);
  const index=faces.findIndex(face=>face.id===target?.surfaceId);
  const selected=faces[index];
  const comparing=layout==='comparison';
  const canChoose=!comparing&&!!group&&specialAvailable(group,index);
  const special=canChoose&&newShape(selected?.row);
  function chooseType(value:string) {
    if (!canChoose||!group||!selected?.row||faceType(selected.row)===value) return;
    confirmPrescription(selected.row,value,()=>{
      try {
        commitSubsystemChange(project=>{
          const live=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
          if(!live||live.id!==config.id||live.metadata?.locked)throw Error(uiText('The configuration changed. Select the surface again.'));
          live.opticalSubsystems??=opticalSubsystems(live);
          const owner=live.opticalSubsystems.find(g=>g.id===group.id);
          if(owner?.source!=='rows'||owner.rows.length!==faces.length||
             JSON.stringify(owner.rows[index])!==JSON.stringify(selected.row))throw Error(uiText('The configuration changed. Select the surface again.'));
          editFace(owner,live,index,value);
        },uiText('Surface type'));
        if(diffractionChoice(value))openOptics('relief',index);
        setError('');
      }catch(e){setError(String(e.message??e));}
    });
  }
  const showList=!comparing && listOpen && !!faces.length;
  const available=extendedColumns(comparing?faces:selected?[selected]:[]);
  const columns=available.filter(column=>{
    return comparing || !controlledOnly || !selected?.row || !!cellControl(selected.row,column.key);
  });
  const locked=!!config.metadata?.locked;
  function fieldCell(face:Face,column:Column):SheetCell {
    const cell=parameterCell(face,column,locked);
    if(!face.row || group?.source!=='rows' || !column.applies(face) || !canControl(face.row,column.key)) return cell;
    return {...cell,address:{config,group,row:face.row,field:column.key},readOnly:locked || cellControl(face.row,column.key)?.mode==='S'};
  }
  const apply=(changes: SheetEdit[])=>commitSubsystemChange(project=>{
    const active=project.configurations.find(c=>String(c.id)===String(project.activeConfigId));
    const liveTarget=currentLensTarget();
    if (!active || active.id!==config.id || !group || liveTarget?.groupId!==group.id || liveTarget.surfaceId!==selected?.id)
      throw Error(uiText('The configuration changed. Select the surface again.'));
    if (active.metadata?.locked) throw Error(uiText('This configuration is locked.'));
    const liveGroup=opticalSubsystems(active).find(g=>g.id===group.id);
    if (!liveGroup || liveGroup.source!==group.source) throw Error(uiText('Unused in this configuration'));
    if (liveGroup.source==='route') active.opticalSubsystems??=opticalSubsystems(active);
    for (const {r,c,value} of changes) {
      const face=comparing?faces[r]:selected;
      const column=comparing?columns[c-1]:c===0?columns[r]:undefined;
      if (!face || !column || !column.applies(face)) throw Error(uiText('Selection includes a read-only cell or exceeds the sheet.'));
      if (liveGroup.source==='route' && column.routeKey) {
        const surface=active.interferometerPrescription?.design.routes.find(path=>path.setting===liveGroup.setting)?.surfaces.find(s=>s.id===face.number);
        if (!surface || surface.id<liveGroup.first || surface.id>liveGroup.last || !face.imported
          || prescriptionValue(surface,'SUT')!==prescriptionValue(face.imported,'SUT')
          || surface.asphere?.mode!==face.imported.asphere?.mode || !!surface.worldFrame!==face.fixedPose)
          throw Error(uiText('The configuration changed. Select the surface again.'));
        editPrescriptionSurface(active,liveGroup,face.number,column.routeKey,value);
      } else {
        const destination={groupId:group.id,surfaceId:face.id};
        const resolved=resolveLensTarget(active,destination);
        if (!resolved || (resolved.row.surfType||'Spherical')!==face.type) throw Error(uiText('Unused in this configuration'));
        editConfigurationLensValue(project,destination,column.key,lensValueScope(resolved.row,column.key),parseLensValue(column.key,value));
      }
    }
  },'Edit extended surface data');
  function sheet() {
    if(!group || !faces.length || !comparing && !selected) return null;
    if(special)return <Suspense fallback={<span role="status">…</span>}>
      <SurfaceEditor key={index+surfaceRevision(config,group)} view="shape" config={config} group={group} start={index}/>
    </Suspense>;
    if(!columns.length && !comparing && !available.length && canChoose &&
        selected?.row && /^(spherical|standard)$/i.test(selected.row.surfType??'Spherical') &&
        !Number(selected.row.conic??0)) return null;
    const axes=comparing?['X','Y','Z','H','w'].filter(axis=>faces.some(face=>face.mesh?.[axis])):[];
    if(!columns.length&&!axes.length) return <p>{uiText(comparing?'No applicable parameters in this view.':
      controlledOnly && available.length>0 && selected?.row?'No V or S parameters for this surface in this view.':'No applicable parameters for this surface in this view.')}</p>;
    if(comparing) return <LensSheet key={JSON.stringify([config.id,group.id,faces.map(f=>[f.id,f.type,f.fixedPose])])}
      caption={uiText(group.name)} ids={faces.map(face=>face.number)} headings={['Surface type',...columns.map(column=>column.label),...axes.map(axis=>'V '+axis)]}
      selectedRow={index} onSelectRow={r=>selectLensTarget({groupId:group.id,surfaceId:faces[r].id})}
      cells={faces.map(face=>[
        {value:face.type,display:typeLabel(face.row?faceType(face.row):face.type),readOnly:true},
        ...columns.map(column=>fieldCell(face,column)),
        ...axes.map(axis=>{
          const points=face.mesh?.[axis];
          return {value:points?points.count+'/'+points.total:'—',readOnly:true};
        })
      ])} apply={apply}/>

    const face=selected!;
    const labels=columns.map(column=>uiText(column.label));
    const cells=columns.map(column=>{
      const value=fieldCell(face,column);
      const mode=face.row && cellControl(face.row,column.key)?.mode;
      return [value,{value:mode??'',display:mode??'—',readOnly:true,address:value.address}];
    });
    return <LensSheet key={JSON.stringify([config.id,group.id,face.id,face.type,columns.map(column=>column.key)])}
      caption={'S'+face.number+' · '+uiText(face.type)} rowHeading="Item" headings={['Value','V／S']} rowLabels={labels}
      cells={cells} selectedRow={Math.max(0,columns.findIndex(column=>column.key===parameter))}
      onSelectRow={r=>setParameter(columns[r].key)} apply={apply}/>;
  }
  return <section className="extended-data-editor" aria-label={uiText('Extended data editor')}>
    <div className="extended-view-bar">
      <div className="extended-layout-switch" role="group" aria-label={uiText('Table layout')}>
        {(['surface','comparison'] as const).map(mode=><button type="button" key={mode} aria-pressed={layout===mode}
          onClick={()=>chooseLayout(mode)}>{uiText(mode==='surface'?'By surface':'Compare surfaces')}</button>)}
      </div>
    </div>
    <div className="di-context-strip">
      <label>{uiText('Configuration')}<select aria-label={uiText('Configuration')} value={config.id} onChange={e=>void openLensConfiguration(e.target.value).catch(cause=>setError(String(cause)))}>
        {loadSystemConfigurations().configurations.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      {groups.length>0 && <label>{uiText('Optical system')}<select aria-label={uiText('System to edit')} value={group?.id??''} onChange={e=>selectLensTarget(firstLensTarget(config,e.target.value))}>
        {!group && <option value="">{uiText(target?'Unused in this configuration':'Select an optical system')}</option>}
        {groups.map(g=><option key={g.id} value={g.id}>{uiText(g.name)}</option>)}</select></label>}
    </div>
    <div className="asphere-toolbar">
      {!comparing && !!faces.length && <button type="button" className="extended-list-toggle" aria-expanded={showList}
        aria-controls={showList?id+'-faces':undefined} onClick={()=>{
          setListOpen(!listOpen);
          try {localStorage.setItem(listPreference,listOpen?'hidden':'visible');} catch { /* Use the in-window preference. */ }
        }}>{uiText('Surface list')}</button>}
      {group && !showList && <label>{uiText('Selected surface')}<select aria-label={uiText('Selected surface')} value={selected?.id??''} onChange={e=>selectLensTarget({groupId:group.id,surfaceId:e.target.value})}>
        {!selected && <option value="">{uiText('Unused in this configuration')}</option>}
        {faces.map(face=><option key={face.id} value={face.id}>S{face.number}{face.label?' · '+face.label:''}</option>)}</select></label>}

      {canChoose&&selected?.row&&<label>{uiText('Surface type')}
        <select aria-label={uiText('Surface type')} value={faceType(selected.row)} disabled={locked}
          onChange={e=>chooseType(e.target.value)}>
          {typeList(selected.row,true).map(k=><option key={k} value={k}>{typeLabel(k)}</option>)}
        </select></label>}
      {canChoose&&selected?.row&&group?.id==='sequential'&&<>
        {selected.row.physical?.diffraction&&<span>{uiText('Base surface')} · {typeLabel(baseType(selected.row))}</span>}
        <button type="button" onClick={()=>openOptics('coating',index)}>{uiText('Coating assignment')}</button>
        <button type="button" onClick={()=>openOptics('plate',index)}>{uiText('Surface polarization')}</button>
        <button type="button" onClick={()=>openOptics('relief',index)}>{uiText('Diffraction settings')}</button>
        <button type="button" onClick={()=>openOptics('sag',index)}>{uiText('Surface sag')}</button>
      </>}
      <button type="button" onClick={openLde}>{uiText('Open lens data editor')}</button>
      {!comparing && !special && available.length>0 && group?.source==='rows' && <label className="extended-control-filter"><input type="checkbox" checked={controlledOnly}
        onChange={e=>setControlledOnly(e.target.checked)}/>{uiText('V/S only')}</label>}
    </div>
    {target && !selected && <p>{uiText('Unused in this configuration')}</p>}
    {!groups.length && <p>{uiText('Create or load an optical subsystem in the lens data editor.')}</p>}
    {selected?.fixedPose && <p>{uiText('This surface uses an imported world frame.')}</p>}
    {group?.source==='route' && <p>{uiText('V and S are available for row-based LDE systems. This imported route uses its native prescription.')}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="extended-editor-body" data-split={showList || undefined}>
      {showList && group && <SurfaceList id={id+'-faces'} faces={faces} selectedId={selected?.id}
        onSelect={surfaceId=>selectLensTarget({groupId:group.id,surfaceId})}/>}
      <div role="region" aria-label={uiText('Shape and coefficients')} data-layout={layout}>
        {canChoose&&!special&&selected?.row&&<SurfaceEquation row={selected.row} index={index}/>}
        {sheet()}
      </div>
    </div>
    {group?.source==='rows' && !special && <LensOptimizeAction key={String(config.id)+group.id} group={group}/>}
  </section>;
}
