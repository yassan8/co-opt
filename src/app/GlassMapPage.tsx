import {glassChange} from '../../data/glass';
import { useEffect, useRef, useState } from 'react';
import { mountGlassMap, type RegionSelection, type GlassSelection } from '../../data/glass-map';
import { uiText, useUiLanguage } from '../shared/ui-language';

export default function GlassMapPage() {
  const ref = useRef<HTMLDivElement>(null);
  const language = useUiLanguage();
  const [selection, setSelection] = useState<RegionSelection | GlassSelection>();
  useEffect(() => {
    const plot = ref.current!;
    const redraw = () => mountGlassMap(plot, setSelection, setSelection);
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
      <span>{uiText('Drag to select a region. Double-click a glass to inspect it.')}</span>
    </div>
    <div className="analysis-window-canvas" ref={ref} />
    {selection && <output className="analysis-window-status" aria-live="polite">
      {'name' in selection
        ? [selection.manufacturer, selection.name, 'nd '+selection.nd?.toFixed(5), 'Vd '+selection.vd?.toFixed(2)].join(' · ')
        : 'Vd '+selection.vdMin.toFixed(2)+' – '+selection.vdMax.toFixed(2)+'　nd '+selection.ndMin.toFixed(5)+' – '+selection.ndMax.toFixed(5)}
    </output>}
  </div>;
}
