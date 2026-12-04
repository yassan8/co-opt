import { useEffect, useState, type ReactNode } from 'react';
import { getActiveConfiguration, loadSystemConfigurations, type Configuration } from '../../../data/table-configuration';
import { canConnectSubsystems, connectedSubsystems, createRowSubsystem, editPrescriptionSurface, lensSurface, opticalSubsystems, prescriptionConnections, prescriptionValue, type OpticalSubsystem, type SubsystemConnection } from '../../../data/optical-subsystems';
import { asphereFamily, editConfigurationLensValue, lensFields, lensValue, lensValueState, supportsLensField, surfaceIdentity } from '../../../data/configuration-lens-values';
import { commitSubsystemChange, currentLensTarget, firstLensTarget, openLensConfiguration, selectLensTarget, useLensEditScope, useLensTarget } from '../../app/configuration-lens-session';
import { expandBlocksToOpticalSystemRows } from '../../../data/block-schema';
import { uiText } from '../../shared/ui-language';
import { SubsystemLensDataEditor } from './SubsystemLensDataEditor';
import { ConfigurationLensValues } from './ConfigurationLensValues';
import { LensOptimizeAction } from './LensOptimizeAction';
import {designFaces,SurfaceList} from './DesignSurfaceList';
import { LensSheet } from './LensSheet';
import { DESIGN_CONNECTION_SELECTED_EVENT } from '../../app/nonsequential-render-overlay';

type IntentTab='lens'|'connections'|'components'|'configurations';
type EditorProps = {
  active: IntentTab;
  panelId: string;
  openLens: () => void;
  openExtended?: () => void;
  openTab:(tab:IntentTab)=>void;
  manageConfigurations?:()=>void;
  blockTools:ReactNode;
};

export function OpticalSubsystemEditor({active, panelId, openLens, openExtended,openTab,manageConfigurations,blockTools}: EditorProps) {
  const [config, setConfig] = useState(getActiveConfiguration);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [editScope, setEditScope] = useLensEditScope();
  const target = useLensTarget();
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [align, setAlign] = useState(true);
  const [relatedOnly,setRelatedOnly]=useState(false);
  const [blockSurface,setBlockSurface]=useState<{configId:Configuration['id'];blockId:string}|null>(null);
  const [derivedIndex,setDerivedIndex]=useState(0);
  const [blocksOpen,setBlocksOpen]=useState(false);
  useEffect(() => {
    const refresh = () => setConfig(getActiveConfiguration());
    window.addEventListener('coopt:system-configurations-updated', refresh);
    window.addEventListener('storage', refresh);
    const projectLoaded=()=>{setSelectedId('');setAdding(false);setConnecting(false);setRelatedOnly(false);setBlockSurface(null);setBlocksOpen(false);setNewName('');refresh();};
    const revealBlocks=()=>setBlocksOpen(true);
    window.addEventListener(DESIGN_CONNECTION_SELECTED_EVENT,revealBlocks);
    window.addEventListener('coopt:project-replaced',projectLoaded);
    return () => {
      window.removeEventListener('coopt:system-configurations-updated', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('coopt:project-replaced',projectLoaded);
      window.removeEventListener(DESIGN_CONNECTION_SELECTED_EVENT,revealBlocks);
    };
  }, []);
  useEffect(()=>{if(active!=='lens') setBlockSurface(null);},[active]);
  useEffect(()=>{
    if(config && !currentLensTarget()){
      const first=opticalSubsystems(config)[0];
      if(first) selectLensTarget(firstLensTarget(config,first.id));
    }
  },[config]);
  useEffect(()=>{
    const open=(e:Event)=>{
      const blockId=(e as CustomEvent<string>).detail;
      const current=getActiveConfiguration();
      if(!current?.blocks?.some(b=>b.blockId===blockId)) return;
      setBlockSurface({configId:current.id,blockId});setDerivedIndex(0);openLens();
    };
    window.addEventListener('coopt:open-block-prescription',open);
    return ()=>window.removeEventListener('coopt:open-block-prescription',open);
  },[openLens]);
  if (!config) return null;
  const groups = opticalSubsystems(config);
  const selected = groups.find(g => g.id === (target?.groupId || selectedId)) ?? (target ? undefined : groups[0]);
  const faces=active==='components'||active==='configurations'?designFaces(config,selected):[];
  const face=faces.find(f=>f.id===target?.surfaceId);
  const selectGroup = (id: string) => {
    selectLensTarget(firstLensTarget(getActiveConfiguration(),id));setSelectedId(id);
    if(relatedOnly) setFromId(id);
  };
  const checkedActive = (project: ReturnType<typeof loadSystemConfigurations>) => {
    const active = project.configurations.find(c => String(c.id) === String(project.activeConfigId));
    if (!active || active.id !== config.id) throw Error(uiText('The configuration changed. Select the surface again.'));
    if (active.metadata?.locked) throw Error(uiText('This configuration is locked.'));
    active.opticalSubsystems ??= opticalSubsystems(active);
    return active;
  };
  const run = (edit: Parameters<typeof commitSubsystemChange>[0]) => {
    try { commitSubsystemChange(edit); setError(''); return true; } catch(cause) {setError(String(cause)); return false;}
  };
  const commit = (change: (active: Configuration) => void) => run(project=>change(checkedActive(project)));
  const save = (change: (groups: OpticalSubsystem[]) => OpticalSubsystem[]) => commit(active => { active.opticalSubsystems = change(active.opticalSubsystems!); });
  const update = (id: string, change: Partial<OpticalSubsystem>) => save(list => list.map(g => g.id === id ? { ...g, ...change } as OpticalSubsystem : g));
  const add = (name: string, rows: Configuration['opticalSystem']) => {
    const group = createRowSubsystem(name, rows);
    if (save(list => [...list, group])) {
      selectGroup(group.id);
      setAdding(false);
      setNewName('');
    }
  };
  const addFile = async (file?: File) => {
    if (!file) return;
    try {
      const project = JSON.parse(await file.text());
      const system = project.configurations;
      const cfg = system?.configurations?.find((c: any) => String(c.id) === String(system.activeConfigId)) ?? system?.configurations?.[0] ?? project;
      const rows = cfg.opticalSystem?.length ? cfg.opticalSystem : cfg.blocks?.length ? expandBlocksToOpticalSystemRows(cfg.blocks).rows : null;
      if (!Array.isArray(rows) || !rows.length || rows.some(row => !row || typeof row !== 'object')) throw new Error(uiText('No surface prescription found'));
      add(cfg.name || file.name, rows);
    } catch (cause) { setError(String(cause)); }
  };
  const prescribed = prescriptionConnections(groups);
  const edges = connectedSubsystems(config);
  const visibleEdges=relatedOnly?edges.filter(e=>e.from===selected?.id||e.to===selected?.id):edges;
  const from = groups.find(g => g.id === fromId) ?? groups[0];
  const targets = groups.filter(g => from && canConnectSubsystems(edges, from.id, g.id));
  const to = targets.find(g => g.id === toId) ?? targets[0];
  const canAlign = to?.source === 'rows' && !edges.some(e => e.to === to.id && e.align);
  const changeLink=(edge:SubsystemConnection,patch:Partial<SubsystemConnection>)=>commit(c=>{
    c.subsystemConnections=connectedSubsystems(c).map(p=>p.from===edge.from&&p.to===edge.to?{...p,...patch}:p);
    c.subsystemRouting='explicit';
  });
  const configPicker = <label>{uiText('Configuration')} <select aria-label={uiText('Configuration')} value={config.id} onChange={e=>void openLensConfiguration(e.target.value).catch(cause=>setError(String(cause)))}>
        {loadSystemConfigurations().configurations.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>;
  const groupPicker=(groups.length>0 || target) && <label>{uiText('Optical system')} <select aria-label={uiText('System to edit')} value={selected?.id??''} onChange={e=>selectGroup(e.target.value)}>
    {!selected && <option value="">{uiText('Unused in this configuration')}</option>}
    {groups.map(g=><option key={g.id} value={g.id}>{uiText(g.name)}</option>)}</select></label>;
  const facePicker=selected && <label>{uiText('Selected surface')} <select value={face?.id??''} onChange={e=>selectLensTarget({groupId:selected.id,surfaceId:e.target.value})}>
    {!face && <option value="">{uiText('Select a surface')}</option>}
    {faces.map(f=><option value={f.id} key={f.id}>S{f.number}{f.label?' · '+f.label:''}</option>)}</select></label>;
  const openLinks=()=>{setRelatedOnly(true);if(selected) setFromId(selected.id);openTab('connections');};
  const blockId=blockSurface?.configId===config.id?blockSurface.blockId:undefined;
  const showDerived=active==='lens' && !!config.blocks?.length && (!!blockId || !groups.length);
  const derived=showDerived ? expandBlocksToOpticalSystemRows(config.blocks).rows.map((row,i)=>({row,i}))
    .filter(({row})=>!blockId || row._blockId===blockId) : [];
  const blockRow=derived[Math.min(derivedIndex,derived.length-1)];
  const openBlock=(id:string)=>{
    setBlocksOpen(true);openTab('components');
    requestAnimationFrame(()=>{
      const row=Array.from(document.querySelectorAll<HTMLElement>('#block-inspector .block-inspector-row')).find(el=>el.dataset.blockId===id);
      if(!row) return;
      if(!row.classList.contains('selected')) row.click();
      document.querySelector<HTMLElement>('#block-inspector .block-inspector-row.selected')?.scrollIntoView({block:'nearest'});
    });
  };
  const showAdd = adding || !groups.length && !config.blocks?.length;
  const showConnect = groups.length >= 2 && (connecting || !edges.length);
  const endpointButton = (group: OpticalSubsystem, exit: boolean) => {
    const index = group.source === 'rows' && exit ? group.rows.length-1 : 0;
    const row = group.source === 'rows' ? group.rows[index] : undefined;
    const number = group.source === 'route' ? (exit ? group.last : group.first) : row?.surfaceNumber ?? index;
    return <button className="di-endpoint" type="button" title={uiText('Open in lens data editor')}
      disabled={group.source==='rows' && !row} onClick={()=>{
        selectLensTarget({groupId:group.id, surfaceId:row ? surfaceIdentity(row) : 'route:'+number});
        openLens();
      }}>{uiText(group.name)} · S{number}</button>;
  };
  return <section className="optical-subsystems" data-has-blocks={!!config.blocks?.length} data-manages-layout={groups.length > 0 && !config.blocks?.length} data-has-routes={groups.some(g => g.source === 'route')} aria-label={uiText('Subsystem design')}>
    <div id={panelId+'-lens'} role="tabpanel" aria-labelledby={panelId+'-tab-lens'} hidden={active!=='lens'}>
    <section className="subsystem-editor-section" aria-label={uiText('Lens data editor')}>
      <div className="di-context-strip">
      {configPicker}
      {groupPicker}
        {selected?.source==='rows' && <label>{uiText('Edit scope')} <select aria-label={uiText('LDE value edit scope')} value={editScope} onChange={e=>setEditScope(e.target.value as typeof editScope)}>
          <option value="auto">{uiText('Use the current field scope')}</option>
          <option value="override">{uiText('Override in this configuration')}</option><option value="common">{uiText('Edit common value')}</option>
        </select></label>}
        {(!!groups.length || !!config.blocks?.length) && <button className="di-add-system" type="button" aria-expanded={showAdd} aria-controls={panelId+'-add'} onClick={()=>setAdding(!adding)}>{uiText('Add optical system')}</button>}
      </div>
      {showAdd && <div className="di-create-system" id={panelId+'-add'}>
        <form onSubmit={e => {
          e.preventDefault();
          const name = newName.trim() || uiText('Optical system') + ' ' + (groups.length + 1);
          add(name, [lensSurface(0, 'Object'), lensSurface(1), lensSurface(2, 'Image')]);
        }}><label>{uiText('New system name')} <input value={newName} onChange={e => setNewName(e.target.value)} /></label>
          <button type="submit">{uiText('Create optical system')}</button></form>
        <label>{uiText('Add subsystem from a co-opt file')} <input type="file" accept=".json" onChange={e => { void addFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </div>}
      {showDerived && <div className="subsystem-editor-section">
        {derived.length>0 && <LensSheet caption={uiText('Surfaces generated by blocks')} headings={['Block','Surface type','Radius (mm)','Thickness (mm)','Material']}
          ids={derived.map(({i})=>i)} cells={derived.map(({row})=>[row._blockId,row.surfType,row.radius,row.thickness,row.material].map((v,c)=>({
            value:String(v??''),numeric:c===2||c===3,readOnly:true})))}
          selectedRow={Math.min(derivedIndex,derived.length-1)} onSelectRow={setDerivedIndex} apply={()=>{}}/>}
        <div className="di-context-strip">
          {blockRow?.row._blockId && <button type="button" onClick={()=>openBlock(blockRow.row._blockId)}>{uiText('Edit source block')}</button>}
          {blockId && <button type="button" onClick={()=>{setBlockSurface(null);setDerivedIndex(0);}}>{uiText('Return to system prescription')}</button>}
        </div>
      </div>}
      {selected && !showDerived && <>
        <SubsystemLensDataEditor key={String(config.id)+':'+selected.id} config={config} group={selected} openExtended={openExtended}
          changeRows={fn => run(project=>{
            const active=checkedActive(project);
            const group=active.opticalSubsystems!.find(g=>g.id===selected.id);
            if(group?.source!=='rows') return;
            const previous=new Map(group.rows.map(row=>[surfaceIdentity(row),structuredClone(row)]));
            for(const row of group.rows) row.configurationSurfaceId=surfaceIdentity(row);
            fn(group.rows);
            for(const row of group.rows){
              row.configurationSurfaceId??=crypto.randomUUID();
              const old=previous.get(surfaceIdentity(row));
              if(!old) continue;
              for(const field of lensFields) if(supportsLensField(row,field) && supportsLensField(old,field) && lensValue(old,field)!==lensValue(row,field)){
                if((field==='conic'||field.startsWith('coef')) && asphereFamily(old)!==asphereFamily(row)) continue;
                const value=lensValue(row,field);
                if(Object.prototype.hasOwnProperty.call(old,field)) row[field]=old[field]; else delete row[field];
                if(field==='radiusY' && row.surfType==='Toric') row.radius=old.radius;
                const saved=lensValueState(old,field);
                const scope=editScope==='auto' ? saved && saved.override===undefined?'common':'override' : editScope;
                editConfigurationLensValue(project,{groupId:group.id,surfaceId:surfaceIdentity(row)},field,scope,value);
              }
            }
          })}
          changePrescription={changes => commit(active => {
            if (selected.source === 'route') for (const {id,field,value} of changes) editPrescriptionSurface(active, selected, id, field, value);
          })} /></>}
      {selected?.source==='rows' && <LensOptimizeAction key={String(config.id)+selected.id} group={selected}/>}
      {selected && <button type="button" onClick={()=>openTab('configurations')}>{uiText('Configuration lens values')}</button>}
    </section>
    </div>
    <div id={panelId+'-connections'} role="tabpanel" aria-labelledby={panelId+'-tab-connections'} hidden={active!=='connections'}>
    <section className="subsystem-editor-section" aria-label={uiText('Subsystem connections')}>
      <div className="di-context-strip">{configPicker}
        {groups.length>0 && <label><input type="checkbox" checked={relatedOnly} onChange={e=>{
          setRelatedOnly(e.target.checked);if(e.target.checked && selected) setFromId(selected.id);
        }}/>{uiText('Selected system only')}</label>}
        {relatedOnly && groupPicker}
        {groups.length>=2 && edges.length>0 && <button className="di-add-system" type="button" aria-controls={panelId+'-connect'}
          aria-expanded={showConnect} onClick={()=>setConnecting(!connecting)}>{uiText('New connection')}</button>}
      </div>
      {showConnect && <div id={panelId+'-connect'} className="di-connect-tools"><label>{uiText('Upstream exit')} <select value={from?.id ?? ''} onChange={e => setFromId(e.target.value)}>
        {groups.map(g => <option key={g.id} value={g.id}>{uiText(g.name)}</option>)}</select></label>
        <span aria-hidden="true">→</span><label>{uiText('Downstream entrance')} <select value={to?.id ?? ''} disabled={!to} onChange={e => setToId(e.target.value)}>
          {!to && <option value="">{uiText('No available destination')}</option>}{targets.map(g => <option key={g.id} value={g.id}>{uiText(g.name)}</option>)}</select></label>
        <button className="di-connect-action" type="button" disabled={!to} onClick={() => {
          const added = commit(c => {
          const live = opticalSubsystems(c), all = connectedSubsystems(c);
          if (!from || !to || !live.some(g => g.id === from.id) || !live.some(g => g.id === to.id) || !canConnectSubsystems(all,from.id,to.id)) return;
          const relative = to.source === 'rows' && align && !all.some(e => e.to === to.id && e.align);
          c.subsystemConnections=[...all,{from:from.id,to:to.id,align:relative}]; c.subsystemRouting='explicit';
          });
          if (added) setConnecting(false);
        }}>{uiText('Connect systems')}</button>
        {canAlign && <label><input type="checkbox" checked={align} onChange={e => setAlign(e.target.checked)} />{uiText('Place relative to upstream exit')}</label>}
      </div>}
      {groups.length < 2 && <div className="di-connect-tools"><p>{uiText('Create two optical systems to connect an exit to an entrance.')}</p>
        <button type="button" onClick={()=>{setAdding(true);openLens();}}>{uiText('Add optical system')}</button></div>}
      {relatedOnly && selected && !visibleEdges.length && <p>{uiText('This system has no connections.')}</p>}
      {visibleEdges.length > 0 && <div className="subsystem-link-table"><table><thead><tr>{['Upstream exit','Downstream entrance','Junction','Junction interaction','Placement'].map(t => <th scope="col" key={t}>{uiText(t)}</th>)}<th scope="col">{uiText('Actions')}</th></tr></thead>
        <tbody>{visibleEdges.map(e => {
          const a = groups.find(g => g.id === e.from), b = groups.find(g => g.id === e.to);
          if (!a || !b) return null;
          const matched = prescribed.some(p=>p.from===a.id && p.to===b.id);
          const join = edges.filter(edge=>edge.to===b.id).length>1;
          const split = edges.filter(edge=>edge.from===a.id).length>1;
          const owner = e.sharedSurface || matched ? (join?a:b) : (join?b:a);
          const nativeJunction = owner.source === 'route' && config.interferometerPrescription?.design.routes
            .find(route=>route.setting===owner.setting)?.surfaces.find(surface=>surface.id===(join?owner.last:owner.first));
          return <tr key={e.from+'>'+e.to}><td>{endpointButton(a,true)}</td>
            <td>{endpointButton(b,false)}</td>
            <td>{[split && uiText('Split'), join && uiText('Merge')].filter(Boolean).join(' / ') || '—'}</td>
            <td>{owner.source==='rows' ? <select aria-label={uiText('Junction interaction')+' '+uiText(a.name)+' → '+uiText(b.name)} value={e.interaction??''}
                onChange={event=>changeLink(e,{interaction:(event.target.value||undefined) as typeof e.interaction})}><option value="">{uiText('Use surface interaction')}</option><option value="reflect">{uiText('Reflect')}</option><option value="transmit">{uiText('Transmit')}</option></select>
              : nativeJunction ? uiText(prescriptionValue(nativeJunction,'SUT').includes('M')?'Reflect':'Transmit') : '—'}</td>
            <td><details><summary>{uiText(matched ? 'Imported optical path' : e.align ? 'Relative to upstream exit' : 'Keep current placement')}</summary>
              {b.source === 'rows' && <select aria-label={uiText('Placement')+' '+a.name+' → '+b.name} value={e.align?'relative':'fixed'}
              onChange={event=>changeLink(e,{align:event.target.value==='relative'})}>
              <option value="fixed">{uiText('Keep current placement')}</option>
              <option value="relative" disabled={edges.some(other=>other.to===e.to&&other.from!==e.from&&other.align)}>{uiText('Relative to upstream exit')}</option>
            </select>}
              {a.source==='rows' && b.source==='rows' && <label><input type="checkbox" checked={!!e.sharedSurface} onChange={event=>changeLink(e,{sharedSurface:event.target.checked})}/>{uiText('Shared junction surface')}</label>}
              {matched && <span>{uiText('Placement follows the imported surface frames.')}</span>}
            </details></td>
            <td><button type="button" onClick={() => commit(c => {
              c.subsystemConnections = connectedSubsystems(c).filter(x => x.from !== e.from || x.to !== e.to); c.subsystemRouting='explicit';
            })}>{uiText('Disconnect')}</button></td></tr>;
        })}</tbody></table></div>}
    {groups.length > 0 && <details className="subsystem-placement-settings"><summary>{uiText('Subsystem placement and visibility')}</summary>{groups.map(g => {
      const count = g.source === 'rows' ? g.rows.length : config.interferometerPrescription?.design.routes.find(r => r.setting === g.setting)?.surfaces.filter(s => s.id >= g.first && s.id <= g.last).length;
      return <details key={g.id}><summary onClick={() => selectGroup(g.id)}>{uiText(g.name)} · {count} {uiText('prescribed surfaces')}</summary>
        <label>{uiText('Name')} <input key={g.name} defaultValue={uiText(g.name)} onBlur={e => { const name = e.target.value.trim(); if (name && name !== uiText(g.name)) update(g.id, { name }); }} /></label>
        <label><input type="checkbox" checked={g.visible} onChange={e => update(g.id, { visible: e.target.checked })} />{uiText('Show in optical layout')}</label>
        {g.source === 'rows' && <>{(['positionMm', 'rotationDeg'] as const).map(key => <fieldset key={key}><legend>{uiText(key === 'positionMm' ? 'Position (mm)' : 'Rotation (deg)')}</legend>
          {['X', 'Y', 'Z'].map((axis, i) => <label key={axis}>{axis}<input aria-label={axis + ' ' + key} type="number" step="any" defaultValue={g[key][i]} onBlur={e => {
            if (!Number.isFinite(e.target.valueAsNumber)) return;
            const values = [...g[key]]; values[i] = e.target.valueAsNumber; update(g.id, { [key]: values });
          }} /></label>)}</fieldset>)}<button type="button" onClick={() => commit(c => {
            c.opticalSubsystems = c.opticalSubsystems!.filter(x => x.id !== g.id);
            c.subsystemConnections = c.subsystemConnections?.filter(e => e.from !== g.id && e.to !== g.id);
          })}>{uiText('Remove')}</button></>}
      </details>;
    })}</details>}
    </section>
    </div>
    <div id={panelId+'-components'} role="tabpanel" aria-labelledby={panelId+'-tab-components'} hidden={active!=='components'}>
      {groups.length>0 && active==='components' && <section className="subsystem-editor-section">
        <div className="di-context-strip">{configPicker}{groupPicker}</div>
        {selected && <SurfaceList id={panelId+'-parts'} faces={faces} selectedId={target?.surfaceId} showBlock
          onSelect={surfaceId=>selectLensTarget({groupId:selected.id,surfaceId})}/>}
        <div className="di-context-strip">
          <button type="button" disabled={!face} onClick={openLens}>{uiText('Open in lens data editor')}</button>
          {openExtended && <button type="button" disabled={!face} onClick={openExtended}>{uiText('Extended data editor')}</button>}
          <button type="button" disabled={!selected} onClick={openLinks}>{uiText('Connections of this system')}</button>
        </div>
      </section>}
      <div hidden={!!groups.length && !config.blocks?.length}>
        {!!groups.length && <button type="button" aria-expanded={blocksOpen} onClick={()=>setBlocksOpen(!blocksOpen)}>{uiText('Block design')}</button>}
        <div hidden={!!groups.length && !blocksOpen}>{blockTools}</div>
      </div>
    </div>
    <div id={panelId+'-configurations'} role="tabpanel" aria-labelledby={panelId+'-tab-configurations'} hidden={active!=='configurations'}>
      {active==='configurations' && <section className="subsystem-editor-section">
        <div className="di-context-strip">{configPicker}{groupPicker}{facePicker}
          {manageConfigurations && <button type="button" onClick={manageConfigurations}>{uiText('Manage configurations')}</button>}
        </div>
        {target ? <ConfigurationLensValues key={target.groupId+':'+target.surfaceId} config={config}/> : <p>{uiText('Select a subsystem surface to compare its parameters.')}</p>}
        {face && <button type="button" onClick={openLens}>{uiText('Open in lens data editor')}</button>}
      </section>}
    </div>
    {error && <p role="alert">{error}</p>}
  </section>;
}
