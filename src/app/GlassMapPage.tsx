import {glassChange} from '../../data/glass';
import { useEffect, useRef, useState } from 'react';
import { inDocument } from '../shared/optics-chart';
import { mountGlassMap, type RegionSelection, type GlassSelection } from '../../data/glass-map';
import { uiText, useUiLanguage } from '../shared/ui-language';

export default function GlassMapPage() {
  const ref = useRef<HTMLDivElement>(null);
  const language = useUiLanguage();
  const [selection, setSelection] = useState<RegionSelection | GlassSelection>();
  useEffect(() => {
    const plot = ref.current!;
    const redraw = () => mountGlassMap(plot,setSelection,undefined,{inspect:setSelection,reset:()=>setSelection(undefined)});
    let dispose = redraw();
    const refresh = (event: StorageEvent) => {
      if (event.key === 'coopt.glassMap.defaultManufacturers') {
        dispose();
        dispose = redraw();
      }
    };
    const update=()=>{setSelection(undefined);dispose();dispose=redraw()};
    window.addEventListener(glassChange,update);
    window.addEventListener('storage', refresh);
    return () => { window.removeEventListener(glassChange,update);window.removeEventListener('storage', refresh); dispose(); };
  }, [language]);
  return <div className="analysis-window-page analysis-window-page--glass-map">
    <div className="analysis-window-commandbar">
      <span className="analysis-reference-note">{uiText('Catalog values · no optical calculation')}</span>
      <span title={uiText('Crown on the left, flint on the right. Below nd 1.60 the boundary is νd 55, above it νd 50.')}>
        <svg aria-hidden="true" width="36" height="11" viewBox="0 0 36 11" style={{verticalAlign:'middle'}}>
          <path d="M1 8H17V3H35" stroke="currentColor" strokeDasharray="5 3" fill="none" strokeWidth="1.5"/>
        </svg> {uiText('Crown / flint boundary')}
      </span>
      <button type="button" onClick={()=>{if(ref.current)inDocument(document).reset(ref.current);}}>{uiText('Fit all')}</button>
      <span>{uiText('Drag to zoom. Double-click to reset.')}</span>
    </div>
    <div className="analysis-window-canvas" ref={ref} />
    {selection && <output className="analysis-window-status" aria-live="polite">
      {'name' in selection
        ? [selection.manufacturer, selection.name, 'nd '+selection.nd?.toFixed(5), 'νd '+selection.vd?.toFixed(2)].join(' · ')
        : 'νd '+selection.vdMin.toFixed(2)+' – '+selection.vdMax.toFixed(2)+'　nd '+selection.ndMin.toFixed(5)+' – '+selection.ndMax.toFixed(5)}
    </output>}
  </div>;
}
