import { requirementConstraintResiduals } from './sqp-feasibility.ts';
import { insideGlassRange, type GlassRange } from '../data/glass-range';
import { findCatalogGlass, findSimilarGlassesByNdVd, getGlassDataWithSellmeier } from '../data/glass';
import { lensValue } from '../data/configuration-lens-values';
import type { RowSubsystem } from '../data/optical-subsystems';
import type { Configuration } from '../data/table-configuration';

// One violated hard limit can exclude a glass only against a feasible
// incumbent. Use the actual primary metrics at the requested wavelength,
// not an nd/Vd estimate. Ambiguous cases go through the full evaluator.
export function violatesGlassPower(limits:{req:any; scenarioWeight?:number}[], config:string,
  measure:(req:any)=>Record<string,number>|null) {
  const cache=new Map<string,Record<string,number>>();
  for (const {req:r,scenarioWeight} of limits) {
    if (!r.enabled || !(Number(r.weight??1)>0 && Number(scenarioWeight??1)>0)
        || !['EFL','ENPD','FNO_IMG'].includes(r.operand) || !['=','<=','>='].includes(r.op)
        || (r.configId && String(r.configId)!==config)
        || [r.param2,r.param3,r.param4,r.param5].some(p=>String(p??'').trim())) continue;
    const line=String(r.param1??'').trim();
    if (line && !(Number(line)>0)) continue;
    let metrics:Record<string,number>|null;
    try { metrics=cache.get(line) ?? measure({...r,configId:config}); }
    catch { continue; }
    if (!metrics) continue;
    cache.set(line,metrics);
    const value=metrics[r.operand], target=Number(r.target??0), tol=Math.max(0,Number(r.tol??0));
    if (![value,target,tol].every(Number.isFinite) || Math.abs(value)>=1e8) continue;
    const margin=1e-9*Math.max(1,Math.abs(value),Math.abs(target));
    if (requirementConstraintResiduals(r.op,value,target,tol).some(r=>r>margin)) return true;
  }
  return false;
}

// A power-preserving change can eliminate the off-axis chief ray. A failure
// penalty has no useful derivative. Backtrack the lens radii, keeping the new
// glass in place, before forming any Jacobian. Null requests the ordinary
// evaluation at the incumbent geometry, not an automatic glass rejection.
export async function traceableGlassSeed(seed:number[], current:number[],
    traceable:(point:number[])=>Promise<boolean>) {
  if (await traceable(seed)) return seed;
  if (seed.every((v,i)=>v===current[i])) return null;
  for (const factor of [0.5,0.25,0]) {
    const point=factor ? current.map((v,i)=>v+factor*(seed[i]-v)) : current;
    if (await traceable(point)) return point;
  }
  return null;
}

// Preserve the paraxial surface power (nAfter - nBefore) / R at the d-line as
// a starting point. Only radii present in the optimizer vector can move.
export function glassRadiusSeed(group:RowSubsystem, index:number, from:string, to:string,
  x:number[], radiusColumn:(row:RowSubsystem['rows'][number])=>number) {
  const seed=x.slice();
  const oldNd=findCatalogGlass(from)?.nd, newNd=findCatalogGlass(to)?.nd;
  if(!oldNd || !newNd || oldNd===newNd) return seed;
  const neighborIndex=(i:number)=>{
    const material=String(group.rows[i]?.material??'AIR').trim();
    return /^(AIR|VACUUM|)$/i.test(material) ? 1 : findCatalogGlass(material)?.nd;
  };
  for(const [surface,neighbor] of [[index,index-1],[index+1,index+1]]) {
    const row=group.rows[surface];
    if(!row || row.interaction==='reflect' || /coord|toric|paraxial/i.test(row.surfType)) continue;
    const column=radiusColumn(row);
    const outside=neighborIndex(neighbor);
    if(column<0 || !outside || oldNd===outside) continue;
    const ratio=(newNd-outside)/(oldNd-outside);
    if(ratio>0 && Number.isFinite(ratio)) seed[column]*=ratio;
  }
  return seed;
}

export function isAirMaterialName(name:unknown) {
  const s = String(name ?? '').trim();
  if (!s) return false;
  return s.toUpperCase() === 'AIR';
}

export function isMaterialKey(key:unknown) {
  const s = String(key ?? '').trim();
  if (!s) return false;
  return /^material\d*$/i.test(s);
}

export function glassExists(name:unknown) {
  const s = String(name ?? '').trim();
  if (!s) return false;
  if (s.toUpperCase() === 'AIR') return true;
  try {
    return !!getGlassDataWithSellmeier(s);
  } catch {
    return false;
  }
}

function getPreferredGlassManufacturers() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = JSON.parse(localStorage.getItem('coopt.glassMap.defaultManufacturers') || '[]');
    if (!Array.isArray(raw)) return [];
    const allow = new Set(['SCHOTT', 'HOYA', 'HIKARI', 'OHARA', 'SUMITA', 'CDGM', 'SPECIAL']);
    const out = [];
    for (const value of raw) {
      const upper = String(value ?? '').trim().toUpperCase();
      if (!upper || !allow.has(upper)) continue;
      out.push(upper);
    }
    return Array.from(new Set(out));
  } catch {
    return [];
  }
}

// Keep the incumbent first, even when the user's manufacturer filter has changed.
// Only compare real catalog entries, never AIR, mirrors or numeric index placeholders.
export function glassCandidates(config:Configuration, current:string, row?:any, entry?:any) {
  const preferred = getPreferredGlassManufacturers();
  const rule = row?.lensCellControls?.material;
  const range:GlassRange|undefined = rule?.mode==='V' ? rule.glassRange : entry?.optimize?.glassRange;
  const names:string[] = [];
  const seen = new Set<string>();
  const add = (value:unknown) => {
    const name = String(value ?? '').trim();
    if (!name || names.length >= 12) return;
    const glass = findCatalogGlass(name);
    if (!glass || !(glass.nd > 1)) return;
    if (name !== current && range!==undefined && !insideGlassRange(range, glass)) return;
    if (name !== current && preferred.length && !preferred.includes(String(glass.manufacturer).toUpperCase())) return;
    // Optical merit cannot distinguish trade names with the very same dispersion law.
    const key = JSON.stringify([glass.formula,glass.coefficients,glass.nd,glass.vd,glass.min,glass.max]);
    if (seen.has(key)) return;
    names.push(name);
    seen.add(key);
  };
  add(current);
  const specified = entry?.candidates ?? entry?.options;
  if (Array.isArray(specified) && specified.length) {
    specified.forEach(add);
  } else {
    for (const group of config.opticalSubsystems ?? []) {
      if (group.source === 'rows') for (const surface of group.rows) add(lensValue(surface,'material'));
      for (const [key,value] of Object.entries((group as any).parameters ?? {})) if (isMaterialKey(key)) add(value);
    }
    ['N-BK7','FUSED SILICA','N-SF11','N-F2','N-LAK10','S-BSL7','S-FPL53'].forEach(add);
  }
  const glass = findCatalogGlass(current);
  const nd = Number(glass?.nd ?? row?.rindex ?? current);
  const vd = Number(glass?.vd ?? row?.abbe);
  if (names.length < 12 && nd > 1 && nd < 4 && Number.isFinite(vd) && vd > 0) {
    for (const match of findSimilarGlassesByNdVd(nd,vd,Number.MAX_SAFE_INTEGER)) {
      add(match.name);
      if (names.length >= 12) break;
    }
  }
  return names;
}
