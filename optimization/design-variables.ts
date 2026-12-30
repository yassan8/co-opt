import { rowOwner as prescriptionRowOwner } from '../data/discrete-table';
import {physicalVariables} from '../data/physical-fit';
import { fixedFlatMesh, surfaceVariables } from '../src/analysis/surface-variables.mjs';
import { displaySurfaceNumber } from '../data/optical-subsystems';
import { lensLimits } from '../data/lens-constraints';
import { cellControl, lensControlKey, resolvePickups, setEffectiveGlass, setEffectiveNumber } from '../data/lens-cell-controls';
import { lensFields, lensValue, lensValueState, supportsLensField, surfaceIdentity } from '../data/configuration-lens-values';

import { isApertureField } from '../data/lens-aperture';

export interface ToleranceVariableDescriptor {
  id: string;
  configId?: string;
  blockId: string;
  blockType: string;
  key: string;
  value: number;
  label: string;
  unit: string;
  category: 'radius' | 'thickness' | 'material' | 'asphere' | 'decenter' | 'tilt' | 'aperture' | 'position' | 'other';
  suggestedCompensator?: boolean;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isNumericString(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (t === '') return false;
  const n = Number(t);
  return Number.isFinite(n);
}

function normalizeMaybeNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '') return value;
    if (/^inf(inity)?$/i.test(s)) return value;
    if (isNumericString(s)) return Number(s);
  }
  return value;
}

// Encode each owner independently so file-supplied IDs cannot collide with the field delimiter.
const keyPart = (value: string) => encodeURIComponent(value).replace(/\./g, '%2E');
export { prescriptionRowOwner };

function* prescriptionParameters(config) {
  for (const group of config?.opticalSubsystems ?? []) {
    if (group.source !== 'rows') continue;
    for (const row of group.rows) {
      const owner = prescriptionRowOwner(group.id, surfaceIdentity(row));
      for (const key of lensFields) {
        if (!supportsLensField(row, key)) continue;
        const control = cellControl(row, key);
        yield {id: owner + '.' + key, blockId: owner, blockType: row.surfType, key, value: lensValue(row,key),
          mode: control?.mode ?? 'F', group, row};
      }
    }
  }
}

export function findPrescriptionParameter(config, id: string) {
  const dot = id.lastIndexOf('.');
  if (dot < 1) return;
  const owner = id.slice(0,dot), key = id.slice(dot+1);
  const slash = owner.indexOf('/');
  if (slash < 0) {
    const surface = config?.opticalSurfaces?.find(s => keyPart(s.id) === owner);
    if (surface && Object.prototype.hasOwnProperty.call(surface.parameters,key)) return {surface,key};
    return;
  }
  const field = lensFields.find(f => f === key);
  const group = config?.opticalSubsystems?.find(g => g.source === 'rows' && keyPart(g.id) === owner.slice(0,slash));
  const row = group?.rows.find(r => keyPart(surfaceIdentity(r)) === owner.slice(slash+1));
  if (row && field && supportsLensField(row,field)) return {group,row,field};
}

// Shape variables use the same qualified owner as LDE variables. Encode the
// entire surface parameter name so its dots never act as field separators.
function* shapeParameters(config, filter?: string, includeFixed=false, opticalOnly=false) {
  for (const group of config?.opticalSubsystems ?? []) {
    if (group.source !== 'rows') continue;
    const settings = group.surfaceV1 ?? (group.id === 'sequential' ? config.surfaceV1 : undefined);
    if (!settings && !includeFixed) continue;
    for (const [i,row] of group.rows.entries()) {
      const blockId = prescriptionRowOwner(group.id, surfaceIdentity(row));
      if (filter && !filter.startsWith(blockId+'.shape/')) continue;
      if (opticalOnly && fixedFlatMesh(row,i,settings)) continue;
      for (const surface of surfaceVariables(row,i,settings,{includeFixed})) {
        const key = 'shape/' + keyPart(surface.name);
        const id = blockId + '.' + key;
        if (!filter || filter===id) yield {id, blockId, blockType:row.surfType, key, ...surface};
      }
    }
  }
}
function* physicalParameters(config,filter?:string) {
  for(const group of config?.opticalSubsystems??[]) {
    if(group.source!=='rows')continue;
    for(const row of group.rows){
      if(!row?.physical?.fit?.length)continue;
      const blockId=prescriptionRowOwner(group.id,surfaceIdentity(row));
      if(filter&&!filter.startsWith(blockId+'.physical/'))continue;
      for(const entry of physicalVariables(row.physical)){
        const id=blockId+'.'+entry.key;
        if(!filter||filter===id)yield {id,blockId,blockType:row.surfType,...entry};
      }
    }
  }
}
function shapeParameter(config, id: string) {
  if(id.includes('.physical/'))return physicalParameters(config,id).next().value||undefined;
  if (id.includes('.shape/')) {
    for (const entry of shapeParameters(config,id)) return entry;
  }
}

export function listDesignVariables(config, opticalOnly=false) {
  const parameters: {id:string; blockId:string; blockType:string; key:string; value:any}[] = Array.from(prescriptionParameters(config)).filter(p => p.mode === 'V')
    .map(({group,row,mode,...descriptor}) => descriptor);
  for(const {id,blockId,blockType,key,value} of physicalParameters(config))
    parameters.push({id,blockId,blockType,key,value});
  for (const {id,blockId,blockType,key,value} of shapeParameters(config,undefined,false,opticalOnly))
    parameters.push({id,blockId,blockType,key,value});
  for (const surface of config?.opticalSurfaces ?? []) {
    for (const key of Object.keys(surface.variables ?? {})) {
      if (surface.variables[key].optimize?.mode !== 'V') continue;
      parameters.push({id:keyPart(surface.id)+'.'+key,blockId:surface.id,blockType:surface.type,key,value:surface.parameters[key]});
    }
  }
  return parameters;
}

function lastZoneBoundary(row) {
  const base=row?.shape?.base;
  return base?.kind==='multiZone' ? Number(base.zones.at(-1)?.innerMm??0) : 0;
}

export function designVariableOptions(config, id: string) {
  const shape = shapeParameter(config,id);
  if (shape) return {optimize:shape.limits};
  const parameter = findPrescriptionParameter(config,id);
  if (parameter?.surface) return parameter.surface.variables?.[parameter.key];
  if (!parameter?.row) return null;
  const state = lensValueState(parameter.row,parameter.field);
  const control = cellControl(parameter.row, parameter.field);
  const constraint = parameter.field==='material' ? undefined : lensLimits(parameter.row,lensControlKey(parameter.row,parameter.field));
  const edge=parameter.field==='semidia'?lastZoneBoundary(parameter.row):0;
  const margin=edge>0?Math.min((Number(lensValue(parameter.row,parameter.field))-edge)/2,1e-8*Math.max(1,edge)):0;
  const limits = control?.mode === 'V' ? {
    min: isApertureField(parameter.field) ? Math.max(Number.MIN_VALUE,edge+margin, constraint?.min ?? 0) : constraint?.min,
    max: constraint?.max,
    ...(constraint?.allowedValues!==undefined ? {allowedValues:constraint.allowedValues} : {}),
    ...(parameter.field==='material' && control.glassRange ? {glassRange:control.glassRange} : {}),
    scale: Number.isFinite(control.scale) && Number(control.scale) > 0 ? control.scale : undefined,
  } : {};
  return { optimize: {...limits, scope: state && state.override === undefined ? 'global' : 'perConfig'} };
}

export function getDesignVariableValue(config, id: string) {
  const shape = shapeParameter(config,id);
  if (shape) return shape.value;
  const p = findPrescriptionParameter(config,id);
  if (p?.row) return lensValue(p.row,p.field);
  return p?.surface ? p.surface.parameters[p.key] : '';
}

export function setDesignVariableValue(config, id: string, value) {
  const shape = shapeParameter(config,id);
  if (shape) return shape.set(Number(value));
  const p = findPrescriptionParameter(config,id);
  if (!p || (p.row && cellControl(p.row,p.field)?.mode==='A')) return false;
  if (p.surface) { p.surface.parameters[p.key] = value; return true; }
  const state = lensValueState(p.row,p.field);
  const common = state !== undefined && state.override === undefined;
  if (p.field === 'material') {
    setEffectiveGlass(p.row,String(value));
  } else {
    const n = Number(value);
    if (p.field === 'semidia' && n<=lastZoneBoundary(p.row)) return false;
    if (!Number.isFinite(n) || (isApertureField(p.field) && n <= 0)) return false;
    setEffectiveNumber(p.row,p.field,n);
  }
  if (common && state) { state.common = lensValue(p.row,p.field); delete state.override; }
  resolvePickups(config);
  return true;
}

const TOLERANCE_KEY_PATTERN = /(radius|thickness|conic|coef|coefficient|qcon|decenter|tilt|position[xyz]|rotation[xyz]|rindex|refractiveindex|abbe|semi(?:dia|diameter)|wedge|distance|focal(?:length)?[xy]?|pixelpitch|pitchum)/i;
const TOLERANCE_KEY_DENY_PATTERN = /(sample|sampling|count|number|rays?|wavelength|power|weight|primary|mode|shape|profile|order|density|efficiency|reflect|transmi|phase|exposure|bitdepth|saturation|fillfactor|quantum|responsivity|period|amplitude|offset|height|width|depth)/i;

function toleranceCategory(key) {
  const value = String(key ?? '').toLowerCase();
  if (value.includes('radius') || value.includes('focal')) return 'radius';
  if (value.includes('thickness') || value.includes('distance')) return 'thickness';
  if (value.includes('rindex') || value.includes('refractive') || value.includes('abbe')) return 'material';
  if (value.includes('conic') || value.includes('coef') || value.includes('qcon')) return 'asphere';
  if (value.includes('decenter')) return 'decenter';
  if (value.includes('tilt') || value.includes('rotation')) return 'tilt';
  if (value.includes('semi')) return 'aperture';
  if (value.includes('position')) return 'position';
  return 'other';
}

function toleranceUnit(key, category) {
  const value = String(key ?? '').toLowerCase();
  if (category === 'tilt' || value.includes('angle')) return 'deg';
  if (category === 'material' || category === 'asphere') return '';
  if (value.includes('pitchum')) return 'µm';
  return 'mm';
}

function readableToleranceKey(key) {
  return String(key ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (value) => value.toUpperCase());
}

/**
 * Enumerates manufacturing/alignment values independently from Optimize's V flags.
 * Categorical and calculation-control fields are intentionally omitted.
 */
export function toleranceCoefficient(config, id: string) {
  if (id.includes('.shape/')) {
    for (const entry of shapeParameters(config,id,true)) return entry;
  }
}

export function listToleranceVariablesFromConfig(config): ToleranceVariableDescriptor[] {
  const out: ToleranceVariableDescriptor[] = [];
  for (const {id,blockId,blockType,key,name,value,unit} of shapeParameters(config,undefined,true)) {
    out.push({id,blockId,blockType,key,value,category:'asphere',label:name,unit});
  }
  for (const p of prescriptionParameters(config)) {
    if (p.key === 'order' || p.key === 'material' || !Number.isFinite(Number(p.value))) continue;
    const category = toleranceCategory(p.key);
    out.push({id:p.id, blockId:p.blockId, blockType:p.blockType, key:p.key, value:Number(p.value), category,
      label:p.group.name+' · '+(p.row.comment || 'S'+displaySurfaceNumber(p.group,p.group.rows.indexOf(p.row)))+' · '+readableToleranceKey(p.key),
      unit:toleranceUnit(p.key,category), suggestedCompensator:p.key==='thickness' && p.group.rows.at(-2)===p.row});
  }
  for (const surface of config?.opticalSurfaces ?? []) {
    for (const [key,raw] of Object.entries(surface.parameters)) {
      if (!TOLERANCE_KEY_PATTERN.test(key) || TOLERANCE_KEY_DENY_PATTERN.test(key) || !Number.isFinite(Number(raw))) continue;
      const category = toleranceCategory(key);
      out.push({id:keyPart(surface.id)+'.'+key,blockId:surface.id,blockType:surface.type,key,value:Number(raw),category,
        label:(surface.label || surface.id)+' · '+readableToleranceKey(key),unit:toleranceUnit(key,category)});
    }
  }

  for (const connection of (Array.isArray(config.designConnections) ? config.designConnections : [])) {
    const ownerId = String(connection?.id ?? '').trim();
    if (!ownerId) continue;
    for (const key of CONNECTION_VARIABLE_KEYS) {
      const value = Number(assemblyVariableValue(config, 'connection', connection, key));
      if (!Number.isFinite(value)) continue;
      const id = `connection:${ownerId}.${key}`;
      out.push({
        id,
        blockId: `connection:${ownerId}`,
        blockType: 'PortConnection',
        key,
        value,
        label: `${String(connection?.label ?? ownerId)} · ${readableToleranceKey(key)}`,
        unit: key === 'distanceMm' ? 'mm' : 'deg',
        category: key === 'distanceMm' ? 'position' : 'tilt',
      });
    }
  }

  for (const group of (Array.isArray(config.opticalSubsystems) ? config.opticalSubsystems : [])) {
    const ownerId = String(group?.id ?? '').trim();
    if (!ownerId) continue;
    for (const key of GROUP_VARIABLE_KEYS) {
      const value = Number(assemblyVariableValue(config, 'group', group, key));
      if (!Number.isFinite(value)) continue;
      const id = `group:${ownerId}.${key}`;
      out.push({
        id,
        blockId: `group:${ownerId}`,
        blockType: 'SequentialGroupPose',
        key,
        value,
        label: `${String(group?.name ?? ownerId)} · ${readableToleranceKey(key)}`,
        unit: key.startsWith('position') ? 'mm' : 'deg',
        category: key.startsWith('position') ? 'position' : 'tilt',
      });
    }
  }
  return out;
}

const CONNECTION_VARIABLE_KEYS = ['distanceMm', 'azimuthDeg', 'elevationDeg'];
const GROUP_VARIABLE_KEYS = ['positionX', 'positionY', 'positionZ', 'rotationX', 'rotationY', 'rotationZ'];

function assemblyVariableValue(config, kind, owner, key) {
  if (kind === 'connection') return normalizeMaybeNumber(owner?.[key]);
  const axis = 'XYZ'.indexOf(key.slice(-1));
  const values = key.startsWith('position') ? owner?.positionMm : owner?.rotationDeg;
  return values && axis >= 0 ? normalizeMaybeNumber(values[axis]) : '';
}

/** Continuous Port-route layout variables, expressed with the same descriptors as block variables. */
export function listAssemblyDesignVariables(config) {
  if (!config || typeof config !== 'object') return [];
  const out = [];
  for (const connection of (Array.isArray(config.designConnections) ? config.designConnections : [])) {
    const ownerId = String(connection?.id ?? '').trim();
    if (!ownerId) continue;
    for (const key of CONNECTION_VARIABLE_KEYS) {
      const entry = connection?.variables?.[key];
      if (entry?.optimize?.mode !== 'V') continue;
      out.push({
        id: `connection:${ownerId}.${key}`,
        blockId: `connection:${ownerId}`,
        blockType: 'PortConnection',
        key,
        value: assemblyVariableValue(config, 'connection', connection, key),
      });
    }
  }
  for (const group of (Array.isArray(config.opticalSubsystems) ? config.opticalSubsystems : [])) {
    const ownerId = String(group?.id ?? '').trim();
    if (!ownerId) continue;
    for (const key of GROUP_VARIABLE_KEYS) {
      const entry = group?.rootTransformVariables?.[key];
      if (entry?.optimize?.mode !== 'V') continue;
      out.push({
        id: `group:${ownerId}.${key}`,
        blockId: `group:${ownerId}`,
        blockType: 'SequentialGroupPose',
        key,
        value: assemblyVariableValue(config, 'group', group, key),
      });
    }
  }
  return out;
}

export function getAssemblyVariableEntry(config, variableId) {
  const match = String(variableId ?? '').trim().match(/^(connection|group):(.+)\.([^.]+)$/);
  if (!match || !config || typeof config !== 'object') return null;
  const [, kind, ownerId, key] = match;
  if (kind === 'connection') {
    const owner = (config.designConnections ?? []).find((item) => String(item?.id) === ownerId);
    return owner?.variables?.[key] ?? null;
  }
  const owner = (config.opticalSubsystems ?? []).find((item) => String(item?.id) === ownerId);
  return owner?.rootTransformVariables?.[key] ?? null;
}

export function getAssemblyDesignVariableValue(config, variableId) {
  const match = String(variableId ?? '').trim().match(/^(connection|group):(.+)\.([^.]+)$/);
  if (!match || !config || typeof config !== 'object') return '';
  const [, kind, ownerId, key] = match;
  const owner = kind === 'connection'
    ? (config.designConnections ?? []).find((item) => String(item?.id) === ownerId)
    : (config.opticalSubsystems ?? []).find((item) => String(item?.id) === ownerId);
  return owner ? assemblyVariableValue(config, kind, owner, key) : '';
}

export function setAssemblyDesignVariableValue(config, variableId, newValue) {
  const match = String(variableId ?? '').trim().match(/^(connection|group):(.+)\.([^.]+)$/);
  const numeric = Number(newValue);
  if (!match || !Number.isFinite(numeric) || !config || typeof config !== 'object') return false;
  const [, kind, ownerId, key] = match;
  if (kind === 'connection') {
    if (!CONNECTION_VARIABLE_KEYS.includes(key)) return false;
    const owner = (config.designConnections ?? []).find((item) => String(item?.id) === ownerId);
    if (!owner) return false;
    owner[key] = key === 'distanceMm' ? Math.max(0, numeric) : (key === 'elevationDeg' ? Math.max(-90, Math.min(90, numeric)) : numeric);
    if (owner.variables?.[key]) owner.variables[key].value = owner[key];
    return true;
  }
  if (!GROUP_VARIABLE_KEYS.includes(key)) return false;
  const owner = (config.opticalSubsystems ?? []).find((item) => String(item?.id) === ownerId);
  if (!owner) return false;
  if (owner.source !== 'rows') return false;
  const axis = 'XYZ'.indexOf(key.slice(-1));
  (key.startsWith('position') ? owner.positionMm : owner.rotationDeg)[axis] = numeric;
  if (owner.rootTransformVariables?.[key]) owner.rootTransformVariables[key].value = numeric;
  return true;
}
