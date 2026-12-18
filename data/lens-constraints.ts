import type { Configuration } from './table-configuration';

/** Authored numeric constraints belong to the surface and configuration.
 * The LDE control only determines whether the optimizer may change a value. */
export type LensLimits = {min?:number; max?:number};

export function hasLensLimits(value?:LensLimits) {
  return value?.min != null || value?.max != null;
}

export function lensLimits(row:any, key:string): LensLimits | undefined {
  const limits = row.lensConstraints?.[key];
  if (limits) return limits;
  // Direct file consumers can run without first opening an editor.
  const legacy = row.lensCellControls?.[key];
  if (legacy?.mode==='V' && hasLensLimits(legacy)) return numericLimits(legacy);
}

function numericLimits({min,max}:LensLimits): LensLimits {
  return {...(min!=null ? {min} : {}), ...(max!=null ? {max} : {})};
}

export function intersectLensLimits(a:LensLimits | undefined, b:LensLimits):LensLimits | undefined {
  const min=Math.max(a?.min??-Infinity,b.min??-Infinity);
  const max=Math.min(a?.max??Infinity,b.max??Infinity);
  if (min>max) return;
  return {...(Number.isFinite(min)?{min}:{}), ...(Number.isFinite(max)?{max}:{})};
}

export function lensLimitsError(key:string, limits:LensLimits) {
  const {min,max}=limits;
  if ((min!=null && !Number.isFinite(min)) || (max!=null && !Number.isFinite(max)))
    return 'Enter a finite number or leave the limit blank.';
  if (min!=null && max!=null && min>=max) return 'The lower limit must be less than the upper limit.';
  if (/^(semidia|semiX|semiY)$/.test(key) && ((min!=null && min<0) || (max!=null && max<=0)))
    return 'Aperture limits need a nonnegative lower limit and a positive upper limit.';
}

// Copy on write. Project export uses shallow copies and must never change a
// loaded design, including the inactive prescription of a converted surface.
export function migrateLensLimits(row:any) {
  if (!row) return;
  const controls = row.lensCellControls;
  if (controls) for (const key of Object.keys(controls)) {
    const rule = controls[key];
    if (rule?.mode!=='V' || (!Object.prototype.hasOwnProperty.call(rule,'min') && !Object.prototype.hasOwnProperty.call(rule,'max'))) continue;
    if (key!=='material' && hasLensLimits(rule) && !Object.prototype.hasOwnProperty.call(row.lensConstraints??{},key)) {
      row.lensConstraints={...row.lensConstraints,[key]:numericLimits(rule)};
    }
    const {min,max,...variable}=rule;
    row.lensCellControls={...row.lensCellControls,[key]:variable};
  }
  if (row.surfaceOriginal?.lensCellControls) {
    const original = {...row.surfaceOriginal};
    migrateLensLimits(original);
    if (original.lensCellControls!==row.surfaceOriginal.lensCellControls) row.surfaceOriginal=original;
  }
}

export function migrateConfigurationLensLimits(config: Configuration) {
  for (const group of config.opticalSubsystems??[]) {
    if (group.source==='rows') for (const row of group.rows) migrateLensLimits(row);
  }
}

export function setLensLimits(row:any,key:string,limits:LensLimits) {
  const error=lensLimitsError(key,limits);
  if (error) throw Error(error);
  migrateLensLimits(row);
  const constraints={...row.lensConstraints};
  if (hasLensLimits(limits)) constraints[key]=numericLimits(limits);
  else delete constraints[key];
  if (Object.keys(constraints).length) row.lensConstraints=constraints;
  else delete row.lensConstraints;
}
