import {useEffect, useState} from 'react';
import {getBestAnalysisWindow, safeCall} from '../analysis-rows';
import {uiText as t} from '../../shared/ui-language';

type Size={width:string,height:string};
function activeSize():Size|null {
  return safeCall(()=>{
    const sensor=getBestAnalysisWindow().getActiveConfiguration?.()?.physicalOptics?.sensor;
    const w=Number(sensor?.widthMm),h=Number(sensor?.heightMm);
    return w>0&&h>0&&Number.isFinite(w)&&Number.isFinite(h)?{width:String(w),height:String(h)}:null;
  },null);
}

// The map extent is shared on request. A geometric analysis is still free to
// use a different crop and does not inherit electronic gain, tilt or offset.
export function UseSensorSize({copy,disabled}:{copy:(size:Size)=>void;disabled?:boolean}) {
  const [size,set]=useState(activeSize);
  useEffect(()=>{
    const w=getBestAnalysisWindow();
    const update=()=>set(activeSize());
    w.addEventListener('coopt:system-configurations-updated',update);
    w.addEventListener('coopt:loaded-file-updated',update);
    return ()=>{
      w.removeEventListener('coopt:system-configurations-updated',update);
      w.removeEventListener('coopt:loaded-file-updated',update);
    };
  },[]);
  return size?<button type="button" disabled={disabled} data-use-sensor-size
    title={t('Use detector width and height only')+' · '+size.width+' × '+size.height+' mm'}
    onClick={()=>{const current=activeSize();if(current)copy(current);}}>
    {t('Use sensor size')}
  </button>:null;
}
