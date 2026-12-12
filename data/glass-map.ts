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
  price: number | null;
}

export interface RegionSelection {
  ndMin: number;
  ndMax: number;
  vdMin: number;
  vdMax: number;
}

export interface GlassSelection {
  name: string;
  manufacturer: string;
  price: number | null;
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
        price: isFiniteNumber((g as any).price) ? Number((g as any).price) : null,
      });
    }
  }

  return points;
}

export function mountGlassMap(
  host: HTMLElement,
  onRegionSelected: (region: RegionSelection) => void,
  onGlassSelected?: (glass: GlassSelection) => void,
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
  const prices = points.flatMap(p => p.price && p.price > 0 ? [p.price] : []);
  const min = prices.length ? Math.min(...prices) : 1;
  const max = prices.length ? Math.max(...prices) : 1;
  const scale = {
    cmin: Math.log10(min), cmax: Math.log10(max),
    colorscale: [[0, '#0000ff'], [.5, '#00ff00'], [1, '#ff0000']],
  };
  const traces: Series[] = [];
  if (prices.length) {
    const ticks = [min, ...[1,2,3,5,8,10,13,20,34,50,80,100,130,200,340,500,800,1000].filter(t=>t>min&&t<max), max]
      .filter((t,i,a)=>!i || Math.log10(t/a[i-1]) >= .06);
    traces.push({
      type: 'scatter', mode: 'markers', showlegend: false, hoverinfo: 'skip', x: [0,0], y: [0,0],
      marker: { ...scale, size: 1, opacity: 0, color: [scale.cmin,scale.cmax], showscale: true,
        colorbar: { title: uiText('Price index'), tickvals: ticks.map(Math.log10), ticktext: ticks.map(String) } },
    });
  }
  for (const m of manufacturers) {
    const group = points.filter(p => p.manufacturer === m);
    let legend = true;
    for (const priced of [true,false]) {
      const rows = group.filter(p => ((p.price ?? 0)>0) === priced);
      if (!rows.length) continue;
      traces.push({
        type: 'scatter', mode: 'markers', name: m, legendgroup: m, showlegend: legend, legendColor:'#64748b',
        visible: !selected.length || selected.includes(m) ? true : 'legendonly',
        x: rows.map(p=>p.vd), y: rows.map(p=>p.nd),
        customdata: rows.map(p=>[p.name,m,p.price,p.nd,p.vd]),
        text: rows.map(p=>m+' '+p.name+' · nd '+p.nd.toFixed(5)+' · Vd '+p.vd.toFixed(2)
          +' · '+uiText('Price index')+' '+(p.price?.toFixed(4) ?? '—')),
        marker: { ...scale, size: 9, opacity: .85, color: priced ? rows.map(p=>Math.log10(p.price!)) : '#9ca3af' },
      });
      legend = false;
    }
  }
  const layout = {
    margin: {l:60,r:30,t:70,b:55}, dragmode:'select',
    xaxis: {title:uiText('Abbe number Vd'), range:[105,15], dtick:10},
    yaxis: {title:uiText('Refractive index nd'), range:[1.3,2.2]},
  };
  void chart.render(host,traces,layout).then(el=>{
    el.on?.('selection', ({range})=>{
      if (!range?.x || !range?.y) return;
      const [vdMin,vdMax] = range.x, [ndMin,ndMax] = range.y;
      if ([vdMin,vdMax,ndMin,ndMax].every(Number.isFinite)) onRegionSelected({vdMin,vdMax,ndMin,ndMax});
    });
    let previous = '', clicked = 0;
    el.on?.('point', ({points})=>{
      const data = points?.[0]?.customdata;
      if (!data) return;
      const [name,manufacturer,price,nd,vd] = data;
      const now = Date.now(), key = manufacturer + '/' + name;
      if (previous === key && now-clicked < 350) onGlassSelected?.({name,manufacturer,price,nd,vd});
      previous = key;
      clicked = now;
    });
  });
  return () => chart.purge(host);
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
    apply.disabled = false;
    apply.onclick = ()=>{ onRegionSelected(region);w.close(); };
  }, glass=>{ if (onGlassSelected && onGlassSelected(glass)!==false) w.close(); });
  w.addEventListener('pagehide',dispose,{once:true});
  return w;
}
