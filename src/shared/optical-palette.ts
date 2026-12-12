import { wavelengthColor } from './spectral-color';
import type { Series } from './chart-raster';

export const paletteLabels = {
  default: 'Original colours',
  categorical: 'False colour',
  visible: 'Visible spectrum',
  aberration: 'Aberration colours',
  contrast: 'High contrast',
};
export type PaletteName = keyof typeof paletteLabels;
export type PaletteTarget = 'layout' | 'analysis';
const keys = {layout:'coopt.palette.layout',analysis:'coopt.palette.analysis'};
const categorical = ['#225adc','#dd3b3b','#06916f','#973dd7','#ed7913','#0086a3','#d4378c','#876229'];
const contrast = ['#0072b2','#d55e00','#009e73','#cc79a7','#4d4089','#ac7900','#1996bf','#734128'];

export function readPalette(target:PaletteTarget):PaletteName {
  try {
    const value=localStorage.getItem(keys[target]);
    if (value && Object.prototype.hasOwnProperty.call(paletteLabels,value)) return value as PaletteName;
  } catch { /* The numerical engine also runs without browser storage. */ }
  return 'default';
}

export function setPalette(target:PaletteTarget, value:PaletteName) {
  if (!Object.prototype.hasOwnProperty.call(paletteLabels,value)) return;
  localStorage.setItem(keys[target],value);
  window.dispatchEvent(new Event(keys[target]));
}

// Storage events cover the other MDI frames. The writing frame receives
// its own notification directly, including changes from the layout panel.
export function onPaletteChange(target:PaletteTarget, fn:()=>void, win=window) {
  const changed=(event:StorageEvent)=>{if (!event.key || event.key===keys[target]) fn();};
  win.addEventListener('storage',changed);
  win.addEventListener(keys[target],fn);
  return ()=>{
    win.removeEventListener('storage',changed);
    win.removeEventListener(keys[target],fn);
  };
}

// A display approximation in RGB, not a colour measurement. Keep out-of-band
// rays visible and distinguish them from the visible spectrum.
export function visibleColour(um:number) {
  const nm=um*1000;
  if (nm<380 || nm>780) return '#788393';
  const rgb = nm<440 ? [(440-nm)/60,0,1] :
    nm<490 ? [0,(nm-440)/50,1] : nm<510 ? [0,1,(510-nm)/20] :
    nm<580 ? [(nm-510)/70,1,0] : nm<645 ? [1,(645-nm)/65,0] : [1,0,0];
  const edge = nm<420 ? 0.45+0.55*(nm-380)/40 : nm>700 ? 0.45+0.55*(780-nm)/80 : 1;
  return '#'+rgb.map(x=>Math.round(245*(edge*x)**0.85).toString(16).padStart(2,'0')).join('');
}

export function displayColour(name:PaletteName,slot:number,um?:number):string|undefined {
  if (name==='categorical' || name==='contrast') {
    const colours=name==='categorical'?categorical:contrast;
    return colours[slot%colours.length];
  }
  if (!um || !Number.isFinite(um) || um<=0) return;
  if (name==='visible') return visibleColour(um);
  if (name==='aberration') return wavelengthColor(um);
}

// Preserve raw traces for commands and exports. A wavelength always has the
// same colour across the panels of one analysis, including its legend keys.
export function traceColours(traces:Series[], mode:PaletteName) {
  const colours=new Map<Series,string>();
  if (mode==='default') return colours;
  const waves=new Map<Series,number>();
  for (const s of traces) {
    if (s.z || s.marker?.colorscale || Array.isArray(s.marker?.color) || s.paletteIndex != null) continue;
    const label=s.legendLabel || s.name || '';
    const nm = Number(s.wavelengthNm ?? (s.wavelengthUm ? s.wavelengthUm*1000 :
      /([\d.]+)\s*nm\b/i.exec(label)?.[1]));
    if (nm>0 && Number.isFinite(nm)) waves.set(s,nm);
  }
  const order=[...new Set(waves.values())].sort((a,b)=>a-b);
  for (const s of traces) {
    const nm=waves.get(s);
    const slot=s.paletteIndex ?? (nm ? order.indexOf(nm) : -1);
    if (slot<0) continue;
    const value=displayColour(mode,slot,nm ? nm/1000 : undefined);
    if(value) colours.set(s,value);
  }
  return colours;
}
