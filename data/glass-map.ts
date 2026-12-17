import { inDocument } from '../src/shared/optics-chart';
import { uiText } from '../src/shared/ui-language';
import type { Series } from '../src/shared/chart-raster';


// ES module entry point.

import { catalogMaterialName, getAllGlassDatabases } from './glass.ts';
import { installAppearance } from '../src/shared/appearance.ts';

interface GlassPoint {
  name: string;
  manufacturer: string;
  nd: number;
  vd: number;
}

export type RegionSelection = import('./glass-range').GlassRange;

export interface GlassSelection {
  name: string;
  manufacturer: string;
  nd: number | null;
  vd: number | null;
}

function isFiniteNumber(value: any): value is number {
  return Number.isFinite(value);
}

function buildGlassPoints(): GlassPoint[] {
  const dbs = getAllGlassDatabases();
  const points: GlassPoint[] = [];

  for (const db of dbs) {
    if (!Array.isArray(db)) continue;
    for (const g of db) {
      if (!g || typeof g !== 'object') continue;
      const nd = g.nd;
      const vd = g.vd;
      if (!isFiniteNumber(nd) || !isFiniteNumber(vd)) continue;
      if (vd <= 0 || nd <= 0) continue;

      points.push({
        name: catalogMaterialName(g),
        manufacturer: (String(g.manufacturer ?? 'Unknown').trim() || 'Unknown'),
        nd,
        vd,
      });
    }
  }

  return points;
}

// Conventional crown/flint guide in (νd, nd); points on the line are left unclassified.
// https://www.newglass.jp/interglad_n/glossary/G02_Category_J.htm
export const glassBoundary = [
  [55, 0, 55, 1.60], [55, 1.60, 50, 1.60], [50, 1.60, 50, 5],
].map(([x0,y0,x1,y1])=>({
  type:'line',x0,y0,x1,y1,
  line:{color:'#41556d',darkColor:'#d2dfef',width:1.55,dash:'dash'},
}));

function pointLabel(vd:number,nd:number,data?:[string,string,number,number]) {
  const label=data ? data[1]+'  '+data[0]+'\n' : '';
  return label+'nd '+nd.toFixed(5)+'    νd '+vd.toFixed(2);
}

// The Abbe axis is reversed. Specify the rectangle in data coordinates
// so the selected catalog interval follows zoom, reset and orientation.
export function setGlassMapRange(host: HTMLElement, region?: RegionSelection) {
  const shapes = region ? [{
    type:'rect', layer:'above', x0:region.vdMin, x1:region.vdMax,
    y0:region.ndMin, y1:region.ndMax, fillcolor:'rgba(15,100,207,0.11)',
    line:{color:'#074ca2', darkColor:'#b9deff', width:2},
  }] : [];
  inDocument(host.ownerDocument).relayout(host,{shapes:[...glassBoundary, ...shapes]});
}

export function mountGlassMap(
  host: HTMLElement,
  onRegionSelected: (region: RegionSelection) => void,
  onGlassSelected?: (glass: GlassSelection) => void,
  browse?: {inspect:(glass:GlassSelection)=>void; reset:()=>void},
) {
  const chart = inDocument(host.ownerDocument);
  const points = buildGlassPoints();
  const manufacturers = [...new Set(points.map(p => p.manufacturer))].sort();
  let defaults: string[] = [];
  try {
    const stored = JSON.parse(localStorage.getItem('coopt.glassMap.defaultManufacturers') || '[]');
    if (Array.isArray(stored)) defaults = stored.map(v => String(v).toUpperCase());
  } catch { /* Use all manufacturers when settings are unavailable. */ }
  const selected = manufacturers.filter(m => defaults.includes(m.toUpperCase()));
  const palette=['#2865c7','#b54363','#05816c','#9050c3','#bb680d','#047ea4','#7f683a','#64748b'];
  const traces:Series[]=manufacturers.map((m,i)=>{
    const rows=points.filter(p=>p.manufacturer===m);
    const color=i<palette.length?palette[i]:'hsl('+((i*137)%360)+',65%,38%)';
    return {
      type:'scatter',mode:'markers',name:m,legendgroup:m,showlegend:true,legendColor:color,
      visible:!selected.length||selected.includes(m)?true:'legendonly',
      x:rows.map(p=>p.vd),y:rows.map(p=>p.nd),
      customdata:rows.map(p=>[p.name,m,p.nd,p.vd]),
      marker:{size:9,opacity:.85,color},
    };
  });
  const layout = {
    margin: {l:60,r:30,t:70,b:55}, dragmode:browse?'zoom':'select',reportViewport:!!browse,
    shapes:glassBoundary, pointLabel,
    xaxis: {title:uiText('Abbe number νd'), range:[105,15]},
    yaxis: {title:uiText('Refractive index nd'), range:[1.3,2.2]},
  };
  void chart.render(host,traces,layout).then(el=>{
    let previousRange='';
    if (browse) el.on?.('reset',()=>{previousRange='';browse.reset();});
    el.on?.(browse?'viewport':'selection', ({range})=>{
      if (!range?.x || !range?.y) return;
      const vdMin=Math.min(...range.x),vdMax=Math.max(...range.x);
      const ndMin=Math.min(...range.y),ndMax=Math.max(...range.y);
      const key=[vdMin,vdMax,ndMin,ndMax].join('/');
      if(browse && previousRange===key)return;
      previousRange=key;
      if ([vdMin,vdMax,ndMin,ndMax].every(Number.isFinite)) onRegionSelected({vdMin,vdMax,ndMin,ndMax});
    });
    let previous = '', clicked = 0;
    el.on?.('point', ({points})=>{
      const data = points?.[0]?.customdata;
      if (!data) return;
      const [name,manufacturer,nd,vd] = data;
      browse?.inspect({name,manufacturer,nd,vd});
      const now = Date.now(), key = manufacturer + '/' + name;
      if (previous === key && now-clicked < 350) onGlassSelected?.({name,manufacturer,nd,vd});
      previous = key;
      clicked = now;
    });
  });
  // Consume the one-finger drag on the chart only. Otherwise a browser
  // can interpret the next tap on Apply as stopping a scroll gesture.
  const canvas = host.querySelector('canvas');
  const onMove = (e: TouchEvent) => {
    if (e.cancelable && e.touches.length === 1) e.preventDefault();
  };
  canvas?.addEventListener('touchmove', onMove, { passive: false });
  return () => {
    canvas?.removeEventListener('touchmove', onMove);
    chart.purge(host);
  };
}

export function openGlassMapWindow(
  onRegionSelected: (region: RegionSelection) => void,
  onGlassSelected?: (glass: GlassSelection) => boolean | void
): Window | null {
  const w = window.open('', 'coopt_glass_map', 'popup=yes,width=800,height=600');
  if (!w) { alert(uiText('Allow popups to open the glass map.')); return null; }
  const doc = w.document;
  doc.title = uiText('Glass Map');
  doc.body.style.cssText = 'margin:0;height:100vh;display:flex;flex-direction:column;font:13px system-ui,sans-serif';
  const toolbar = doc.createElement('div'), apply = doc.createElement('button'), plot = doc.createElement('div');
  toolbar.style.cssText = 'padding:8px;display:flex;align-items:center;gap:10px';
  apply.id = 'apply';
  apply.disabled = true;
  apply.textContent = uiText('Apply region');
  toolbar.append(apply,uiText('Drag to select a region.'));
  plot.id = 'plot';
  plot.style.cssText = 'flex:1;min-height:0';
  doc.body.replaceChildren(toolbar,plot);
  installAppearance(w);
  const dispose = mountGlassMap(plot,region=>{
    setGlassMapRange(plot, region);
    apply.disabled = false;
    apply.onclick = ()=>{ onRegionSelected(region);w.close(); };
  }, glass=>{ if (onGlassSelected && onGlassSelected(glass)!==false) w.close(); });
  w.addEventListener('pagehide',dispose,{once:true});
  return w;
}
