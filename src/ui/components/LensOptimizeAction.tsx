import { useEffect, useRef, useState } from 'react';
import { lensPreviewEvent, type LensPreviewUpdate } from '../../app/optimizer-lens-preview';
import { cellControl, setEffectiveGlass } from '../../../data/lens-cell-controls';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { connectedSubsystems, type RowSubsystem } from '../../../data/optical-subsystems';
import { uiText } from '../../shared/ui-language';

import type { LensFitOptions } from '../../../optimization/lens-variables';

interface ActionProps extends Pick<LensFitOptions,'maxIterations'|'onIteration'> {
  group?:RowSubsystem;
  connectedOnly?:boolean;
  disabled?:boolean;
  onStart?:(controller:AbortController)=>void;
  onProgress?:(message:string)=>void;
  onFinish?:(status:"done"|"stopped"|"error",message:string)=>void;
}
export function LensOptimizeAction({group,connectedOnly=false,disabled=false,onStart,onProgress,onFinish,maxIterations,onIteration}:ActionProps) {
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
    && g.rows.some(row=>cellControl(row,'material')?.mode==='V' || Object.values(row.lensCellControls??{}).some((rule:any)=>rule.mode==='V')));
  const selected=group??candidates.find(g=>g.id===chosen)??candidates[0];
  if(!selected || !config) return null;
  const edges=connectedSubsystems(config);
  const ids=new Set([selected.id]);
  for(const id of ids) for(const edge of edges) {
    if(edge.from===id) ids.add(edge.to);
    if(edge.to===id) ids.add(edge.from);
  }
  const joined=ids.size>1 && candidates.some(g=>ids.has(g.id));
  const single=!connectedOnly && candidates.some(g=>g.id===selected.id);
  if(!single && !joined) return null;
  const connected=joined && (!single || scope==='connected');
  return <div className="di-row-tools">
    {!group && <label>{uiText('Optical system')} <select disabled={busy} value={selected.id} onChange={e=>{setChosen(e.target.value);setMessage('');}}>
      {candidates.map(item=><option key={item.id} value={item.id}>{uiText(item.name)}</option>)}</select></label>}
    {joined && single && <label>{uiText('Optimization scope')} <select disabled={busy} value={scope} onChange={e=>{setScope(e.target.value);setMessage('');}}>
      <option value="connected">{uiText('Connected optical systems')}</option><option value="single">{uiText('Selected optical system')}</option>
    </select></label>}
    <button type="button" disabled={busy||disabled||config.metadata?.locked} onClick={async()=>{
      if(controller.current) return;
      setBusy(true);
      const abort=new AbortController();
      controller.current=abort;
      onStart?.(abort);
      const report=(text:string)=>{setMessage(text);onProgress?.(text);};
      report(uiText("Running"));
      const runId=crypto.randomUUID();
      const send=(detail:LensPreviewUpdate)=>window.dispatchEvent(new CustomEvent(lensPreviewEvent,{detail}));
      send({runId,phase:'start'});
      try{
        const {optimizeLensSubsystem,optimizeConnectedLenses}=await import('../../../optimization/lens-subsystem-optimizer');
        const result=await (connected?optimizeConnectedLenses:optimizeLensSubsystem)(selected.id,report,abort.signal,{
          maxIterations,onIteration,
          onGlassAccepted(changes) {
            const opticalSubsystems=structuredClone(config.opticalSubsystems ?? []);
            for(const {groupId,index,value} of changes) {
              const owner=opticalSubsystems.find(item=>item.id===groupId);
              if(owner?.source==='rows' && owner.rows[index]) setEffectiveGlass(owner.rows[index],value);
            }
            send({runId,phase:'accepted',configurations:[{id:config.id,opticalSubsystems}]});
          },
        });
        setMessage(result);
        onFinish?.("done",result);
      }catch(e){
        const message=abort.signal.aborted?uiText("Stopped"):(e instanceof Error?e.message:String(e));
        setMessage(message);
        onFinish?.(abort.signal.aborted?"stopped":"error",message);
      }
      finally{send({runId,phase:'end'});controller.current=null;setBusy(false);}
    }}>{uiText(connected?'Optimize connected optical systems':'Optimize selected optical system')}</button>
    {busy && !onStart && <button type="button" onClick={()=>controller.current?.abort()}>{uiText("Stop")}</button>}
    {message && <output>{message}</output>}
  </div>;
}
