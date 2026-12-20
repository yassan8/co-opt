import type { Configuration } from './table-configuration';

/** Authored numeric constraints belong to the surface and configuration.
 * The LDE control only determines whether the optimizer may change a value. */
export type LensLimits = {min?:number; max?:number; allowedValues?:number[]};

export function hasLensLimits(value?:LensLimits) {
  return value?.min != null || value?.max != null || value?.allowedValues !== undefined;
}

export function lensLimits(row:any, key:string): LensLimits | undefined {
  const limits = row.lensConstraints?.[key];
  if (limits) return limits;
  // Direct file consumers can run without first opening an editor.
  const legacy = row.lensCellControls?.[key];
  if (legacy?.mode==='V' && hasLensLimits(legacy)) return numericLimits(legacy);
}

function numericLimits({min,max,allowedValues}:LensLimits): LensLimits {
  return {...(min!=null ? {min} : {}), ...(max!=null ? {max} : {}),
    ...(allowedValues!==undefined ? {allowedValues:sortedValues(allowedValues)} : {})};
}

function sortedValues(values:number[]) {
  return [...new Set(values)].sort((a,b)=>a-b);
}

export function parseAllowedValues(text:string):number[] | undefined {
  if (!text.trim()) return;
  const tokens=text.trim().split(/\s*[,、，;；]\s*|\s+/);
  if (tokens.some(v=>!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v) ||
      !Number.isFinite(Number(v)) || (Number(v)===0 && /[1-9]/.test(v.split(/[eE]/)[0]))))
    throw Error('Separate finite numbers with commas or spaces.');
  return sortedValues(tokens.map(Number));
}

export function withinLensLimits(value:number,limits:LensLimits) {
  return Number.isFinite(value) && value>=(limits.min??-Infinity) && value<=(limits.max??Infinity) &&
    (limits.allowedValues===undefined || limits.allowedValues.includes(value));
}

export function intersectLensLimits(a:LensLimits | undefined, b:LensLimits):LensLimits | undefined {
  const min=Math.max(a?.min??-Infinity,b.min??-Infinity);
  const max=Math.min(a?.max??Infinity,b.max??Infinity);
  if (min>max) return;
  const range={...(Number.isFinite(min)?{min}:{}), ...(Number.isFinite(max)?{max}:{})};
  const allowed=a?.allowedValues ?? b.allowedValues;
  if (!allowed) return range;
  const other=a?.allowedValues && b.allowedValues ? new Set(b.allowedValues) : undefined;
  const allowedValues=sortedValues(allowed.filter(v=>v>=min && v<=max && (!other || other.has(v))));
  if (allowedValues.length) return {...range,allowedValues};
}

export function lensLimitsError(key:string, limits:LensLimits) {
  const {min,max}=limits;
  if ((min!=null && !Number.isFinite(min)) || (max!=null && !Number.isFinite(max)))
    return 'Enter a finite number or leave the limit blank.';
  if (min!=null && max!=null && min>=max) return 'The lower limit must be less than the upper limit.';
  if (/^(semidia|semiX|semiY)$/.test(key) && ((min!=null && min<0) || (max!=null && max<=0)))
    return 'Aperture limits need a nonnegative lower limit and a positive upper limit.';
  const values=limits.allowedValues;
  if (values!==undefined) {
    if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite))
      return 'Separate finite numbers with commas or spaces.';
    if (/^(semidia|semiX|semiY)$/.test(key) && values.some(v=>v<=0))
      return 'Each allowed aperture must be positive.';
    if (!values.some(v=>v>=(min??-Infinity) && v<=(max??Infinity)))
      return 'No allowed value is within the limits.';
  }
}

// Copy on write. Project export uses shallow copies and must never change a
// loaded design, including the inactive prescription of a converted surface.
export function migrateLensLimits(row:any) {
  if (!row) return;
  const controls = row.lensCellControls;
  if (controls) for (const key of Object.keys(controls)) {
    const rule = controls[key];
    if (rule?.mode!=='V' || (!Object.prototype.hasOwnProperty.call(rule,'min') && !Object.prototype.hasOwnProperty.call(rule,'max') && !Object.prototype.hasOwnProperty.call(rule,'allowedValues'))) continue;
    if (key!=='material' && hasLensLimits(rule) && !Object.prototype.hasOwnProperty.call(row.lensConstraints??{},key)) {
      row.lensConstraints={...row.lensConstraints,[key]:numericLimits(rule)};
    }
    const {min,max,allowedValues,...variable}=rule;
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
