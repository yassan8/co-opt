import { useEffect, useRef, useState } from 'react';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { connectedSubsystems, type RowSubsystem } from '../../../data/optical-subsystems';
import { uiText } from '../../shared/ui-language';

export function LensOptimizeAction({group,disabled=false}:{group?:RowSubsystem;disabled?:boolean}) {
  const [config,setConfig]=useState(getActiveConfiguration);
  const [chosen,setChosen]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [scope,setScope]=useState('connected');
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  useEffect(()=>{
    const refresh=()=>setConfig(getActiveConfiguration());
    window.addEventListener('coopt:system-configurations-updated',refresh);
    window.addEventListener('storage',refresh);
    return ()=>{window.removeEventListener('coopt:system-configurations-updated',refresh);window.removeEventListener('storage',refresh);};
  },[]);
  const candidates=(config?.opticalSubsystems??[]).filter((g):g is RowSubsystem=>g.source==='rows'
    && g.rows.some(row=>Object.values(row.lensCellControls??{}).some((rule:any)=>rule.mode==='V')));
  const selected=group??candidates.find(g=>g.id===chosen)??candidates[0];
  if(!selected || !config) return null;
  const edges=connectedSubsystems(config);
  const ids=new Set([selected.id]);
  for(const id of ids) for(const edge of edges) {
    if(edge.from===id) ids.add(edge.to);
    if(edge.to===id) ids.add(edge.from);
  }
  const joined=ids.size>1 && candidates.some(g=>ids.has(g.id));
  const single=candidates.some(g=>g.id===selected.id);
  if(!single && !joined) return null;
  const connected=joined && (!single || scope==='connected');
  return <div className="di-row-tools">
    {!group && <label>{uiText('Optical system')} <select disabled={busy} value={selected.id} onChange={e=>{setChosen(e.target.value);setMessage('');}}>
      {candidates.map(item=><option key={item.id} value={item.id}>{uiText(item.name)}</option>)}</select></label>}
    {joined && single && <label>{uiText('Optimization scope')} <select disabled={busy} value={scope} onChange={e=>{setScope(e.target.value);setMessage('');}}>
      <option value="connected">{uiText('Connected optical systems')}</option><option value="single">{uiText('Selected optical system')}</option>
    </select></label>}
    <button type="button" disabled={busy||disabled||config.metadata?.locked} onClick={async()=>{
      setBusy(true);setMessage('');
      const abort=new AbortController();
      controller.current=abort;
      try{
        const {optimizeLensSubsystem,optimizeConnectedLenses}=await import('../../../optimization/lens-subsystem-optimizer');
        setMessage(connected?await optimizeConnectedLenses(selected.id,setMessage,abort.signal):await optimizeLensSubsystem(selected.id));
      }catch(e){setMessage(e instanceof Error?e.message:String(e));}
      finally{controller.current=null;setBusy(false);}
    }}>{uiText(connected?'Optimize connected optical systems':'Optimize selected optical system')}</button>
    {busy && connected && <button type="button" onClick={()=>controller.current?.abort()}>{uiText('Cancel')}</button>}
    {message && <output>{message}</output>}
  </div>;
}
