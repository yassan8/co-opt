import { useCallback, useSyncExternalStore } from 'react';
import { uiText } from '../shared/ui-language';
import { displayColour, onPaletteChange, paletteLabels, readPalette, setPalette, type PaletteName, type PaletteTarget } from '../shared/optical-palette';
import { wavelengthColor } from '../shared/spectral-color';

export function OpticalPaletteField({target}:{target:PaletteTarget}) {
  const subscribe=useCallback((fn:()=>void)=>onPaletteChange(target,fn),[target]);
  const value=useSyncExternalStore(subscribe,()=>readPalette(target));
  const rays=target==='layout';
  const preview=[0.42,0.486,0.55,0.588,0.61,0.656,0.69,0.72];
  const original=['#0000ff','#00cc00','#ff8000','#8000ff','#ff0080','#00ff80','#ffff00','#aa00ff'];
  const byWave=value==='visible'||value==='aberration';
  return <div className="optical-palette">
    <label><span>{uiText(rays?'Layout rays':'Analysis curves')}</span>
      <select data-palette={target} value={value} onChange={e=>setPalette(target,e.target.value as PaletteName)}>
        {Object.entries(paletteLabels).map(([k,label])=><option key={k} value={k}>{uiText(label)}</option>)}
      </select>
    </label>
    <div className="optical-palette-preview" aria-hidden="true">
      {preview.map((um,i)=><i key={i} style={{background:displayColour(value,i,um) ?? (rays ? original[i] : wavelengthColor(um))}}/>)}
    </div>
    {rays && byWave && <small>{uiText('Rays at the same wavelength share one colour.')}</small>}
    {value==='visible' && <small>{uiText('Approximate visible colours. UV and IR are grey.')}</small>}
  </div>;
}
