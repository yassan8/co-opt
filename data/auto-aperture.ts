import { glassRevision } from './glass';
import { cellControl, resolvePickups, setEffectiveNumber } from './lens-cell-controls';
import type { Configuration } from './table-configuration';
import { traceClearRadii } from '../raytracing/core/auto-aperture';

// Save, the undo transaction and the accepted-step preview can all request
// the same prescription. Bound the cache and retain no ray paths or models.
const recent = new Map<string,number[]>();
export function hasAutoRadii(rows?:Configuration['opticalSystem']) {
  return rows?.some(row=>row.lensCellControls?.semidia?.mode==='A') ?? false;
}

/** Call after pickups and paraxial focus. One solution for ALL A faces of
 * this configuration. A failed field must not partially shrink the lens. */
export function resolveAutoRadii(config:Configuration, strict=false) {
  const group=config.opticalSubsystems?.find(g=>g.id==='sequential');
  if (group?.source!=='rows' || !hasAutoRadii(group.rows)) return false;
  const rows=group.rows;
  const auto=rows.flatMap((r,i)=>cellControl(r,'semidia')?.mode==='A'?[i]:[]);
  const fields=(config.object?.length ? config.object : config.fieldSets?.find(s=>s.id==='field-default')?.rows
    ?? config.fieldSets?.[0]?.rows ?? []).filter(r=>r.enabled!==false);
  const source=config.source?.length ? config.source : config.sourceSets?.find(s=>s.id==='source-default')?.rows
    ?? config.sourceSets?.[0]?.rows ?? [];
  const wavelengths=[...new Set(source.filter(r=>r.enabled!==false).map(r=>Number(r.wavelength)))];
  let changed=false;
  try {
    const key=JSON.stringify([glassRevision(),fields,wavelengths,auto,rows.map(r=>{
      const {lensCellControls,configurationLensValues,lensConstraints,...geometry}=r;
      if (lensCellControls?.semidia?.mode==='A') {
        delete geometry.semidia;
        delete geometry.__cooptActualSemidia;
      }
      return geometry;
    })]);
    let radii=recent.get(key);
    if (!radii) {
      radii=traceClearRadii(rows,fields,wavelengths,auto).radiiMm;
      if (recent.size>=8) recent.delete(recent.keys().next().value);
      recent.set(key,radii);
    }
    for (const i of auto) {
      const row=rows[i], control=row.lensCellControls.semidia;
      if (control.issue || row.semidia!==radii[i] || row.__cooptActualSemidia!=null) {
        setEffectiveNumber(row,'semidia',radii[i]);
        delete control.issue;
        changed=true;
      }
    }
  } catch (cause) {
    if (strict) throw cause;
    const issue=cause instanceof Error ? cause.message : String(cause);
    for (const i of auto) {
      const control=rows[i].lensCellControls.semidia;
      if (control.issue!==issue) {control.issue=issue;changed=true;}
    }
  }
  return changed;
}

/** Probes use the last accepted apertures. Trace shortlisted steps and
 * remeasure merit before publishing. Rejected steps leave no radii behind. */
export function stageAutoRadii(configs:Configuration[]) {
  const previous=configs.flatMap(config=>{
    const group=config.opticalSubsystems?.find(g=>g.id==='sequential');
    return group?.source==='rows' ? group.rows.filter(r=>r.lensCellControls?.semidia?.mode==='A')
      .map(row=>({row,value:Number(row.semidia)})) : [];
  });
  const rollback=()=>previous.forEach(({row,value})=>setEffectiveNumber(row,'semidia',value));
  let changed=false;
  try {
    for (const config of configs) {
      resolvePickups(config);
      if (resolveAutoRadii(config,true)) changed=true;
    }
  } catch (error) {
    rollback();
    throw error;
  }
  return {changed,rollback};
}
