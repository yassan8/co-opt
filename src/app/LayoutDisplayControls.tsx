import { useEffect, useState } from 'react';
import { uiText as t } from '../shared/ui-language';
import { readLayoutDisplay, setLayoutDisplay, subscribeLayoutDisplay } from '../shared/layout-display';
import './LayoutDisplayControls.css';

const presets = [
  ['', 'Match theme'], ['#ffffff', 'White'], ['#e7edf5', 'Light grey'],
  ['#081426', 'Deep navy'], ['#000000', 'Black'],
] as const;

export function LayoutDisplayControls() {
  const [value, setValue] = useState(readLayoutDisplay);
  useEffect(() => subscribeLayoutDisplay(() => setValue(readLayoutDisplay())), []);
  const {background, front} = value;
  const custom = !presets.some(([hex]) => hex === background);
  return <div className="layout-display-controls">
    <div role="group" aria-label={t('Background color')}>
      <span>{t('Background color')}</span>
      {presets.map(([hex, label]) =>
        <button type="button" key={label} aria-label={t(label)} title={t(label)}
          aria-pressed={background===hex} style={hex ? {background:hex} : undefined}
          onClick={()=>setLayoutDisplay({...value,background:hex})}>
          {!hex && t('Auto')}
        </button>)}
      <input type="color" aria-label={t('Custom background color')} title={t('Custom background color')}
        data-custom={custom} value={background || '#ffffff'}
        onChange={e=>setLayoutDisplay({...value,background:e.target.value})}/>
    </div>
    <label><input type="checkbox" checked={front}
      onChange={e=>setLayoutDisplay({...value,front:e.target.checked})}/>{t('Draw rays in front of lenses')}</label>
  </div>;
}
