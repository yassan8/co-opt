import { useEffect, useMemo, useState } from 'react';
import { lensValue, resolveLensTarget, supportsLensField } from '../../data/configuration-lens-values';
import { numericAbbe } from '../../data/lens-medium';
import { displaySurfaceNumber } from '../../data/optical-subsystems';
import { getActiveConfiguration } from '../../data/table-configuration';
import { uiText } from '../shared/ui-language';
import { LensCellProperties, type CellAddress } from '../ui/components/LensCellProperties';
import { useLensTarget } from './configuration-lens-session';
import { GlassEditor } from './GlassEditor';

// Follow the live LDE selection in the non-modal catalog. Picking opens a
// draft for the indicated surface and leaves the design untouched until Apply.
export function LensGlassCatalog(props:{close:()=>void; issues:string[]; version:number}) {
  const selected = useLensTarget();
  const [revision, refresh] = useState(0);
  const [draft, setDraft] = useState<{address:CellAddress; label:string; anchor:DOMRect; initialMaterial:string}>();
  useEffect(()=>{
    const update=()=>refresh(n=>n+1);
    const events=['coopt:system-configurations-updated','coopt:project-replaced','coopt:active-configuration-changed'];
    for (const event of events) window.addEventListener(event,update);
    return ()=>{for (const event of events) window.removeEventListener(event,update);};
  },[]);
  const current = useMemo(()=>{
    if (!selected) return;
    const config = getActiveConfiguration();
    const face = resolveLensTarget(config,selected);
    if (!face || !supportsLensField(face.row,'material')) return;
    const {row,group,index}=face;
    const source = {label:'S'+displaySurfaceNumber(group,index), material:String(lensValue(row,'material')), abbe:numericAbbe(row)};
    return {config,row,group,source};
  },[selected,revision]);
  return <>
    <GlassEditor {...props} source={current?.source}
      onAssign={current && !current.config.metadata?.locked ? (name,anchor)=>setDraft({
        address:{config:current.config,row:current.row,group:current.group,field:'material'},
        anchor,initialMaterial:name,label:current.source.label+' · '+uiText('Material')
      }) : undefined}/>
    {draft && <LensCellProperties {...draft} close={()=>setDraft(undefined)}/>}
  </>;
}
