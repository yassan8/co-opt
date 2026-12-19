import { numericAbbe, numericIndex, setLensMedium } from './lens-medium';
import { apertureFieldApplies, apertureHalfSize, isApertureField, type ApertureField } from './lens-aperture';
import { higherTermsKey, polynomialFamily, setPolynomialCoefficient } from '../optical/asphere-polynomial.ts';
import { opticalSubsystems, surfaceIdentity, type RowSubsystem } from './optical-subsystems';
import type { Configuration, SystemConfiguration } from './table-configuration';

export type LensTarget = { groupId: string; surfaceId: string };
export const poseLensFields = ['decenterX','decenterY','decenterZ','tiltX','tiltY','tiltZ'] as const;
export type LensField = ApertureField | 'groovesPerMm' | 'diffractionOrder' | 'thickness' | 'radius' | 'radiusX' | 'radiusY' | 'material' | 'conic' | 'order' | typeof poseLensFields[number] | `coef${number}` | `A${number}`;
export type LensValue = number | string;
export type LensScope = 'common' | 'override' | 'reset';
export const lensFields: LensField[] = ['thickness','radius','radiusX','radiusY','material','conic',
  ...Array.from({length:11},(_,i): LensField=>`coef${i}`), ...poseLensFields, 'order', 'semidia', 'semiX', 'semiY', 'groovesPerMm', 'diffractionOrder'];

export const lensFieldLabels: Partial<Record<LensField,string>> = {
  thickness:'Thickness (mm)',radius:'Radius (mm)',radiusX:'X radius (mm)',radiusY:'Y radius (mm)',material:'Material',conic:'Conic',
  semidia:'Clear radius (mm)',semiX:'X half-width (mm)',semiY:'Y half-height (mm)',groovesPerMm:'Grooves/mm',diffractionOrder:'Diffraction order',
  decenterX:'Decenter X (mm)',decenterY:'Decenter Y (mm)',decenterZ:'Decenter Z (mm)',
  tiltX:'Tilt X (deg)',tiltY:'Tilt Y (deg)',tiltZ:'Tilt Z (deg)',order:'Transform order',
};

// The override's effective Abbe number is on the row. Keep the common
// number as well so resetting an override restores the whole medium.
type StoredValue = { common: LensValue; override?: LensValue; commonAbbe?: number };
type LensRow = RowSubsystem['rows'][number];
export { surfaceIdentity };

export function resolveLensTarget(config: Configuration | undefined, target: LensTarget | null) {
  if (!config || !target) return;
  const group = opticalSubsystems(config).find(group=>group.id===target.groupId);
  if (group?.source !== 'rows') return;
  const rows = group.rows.filter(row=>surfaceIdentity(row)===target.surfaceId);
  if (rows.length===1) return {group,row:rows[0],index:group.rows.indexOf(rows[0])};
}

export function lensValue(row: LensRow, field: LensField): LensValue {
  if (field === 'semiX' || field === 'semiY') return apertureHalfSize(row,field) ?? '';
  if (field === 'semidia') return row.semidia == null || row.semidia === '' || !Number.isFinite(Number(row.semidia)) ? String(row.semidia ?? '') : Number(row.semidia);
  if (field.startsWith('A')) {
    const family = polynomialFamily(row);
    return family ? Number(row[higherTermsKey(family)]?.[field.slice(1)] ?? 0) : 0;
  }
  if (field==='order') {
    const order=Number(row.order ?? (/^coord[ -]?break$/i.test(row.surfType)?0:row.coef1) ?? 0);
    return order===0 ? 0 : 1;
  }
  const raw = row[field] ?? row.parameters?.[field] ?? (field==='radiusX'||field==='radiusY'?row.radius:undefined);
  if(field==='material') return String(raw??'AIR');
  return /^(inf(?:inity)?|∞)$/i.test(String(raw)) ? 'INF' : Number(raw??0);
}

export function asphereFamily(row: LensRow) {
  const type=String(row.surfType??'');
  return /qcon/i.test(type)?'qcon':/aspher.*odd/i.test(type)?'odd':/aspher/i.test(type)?'even':'';
}
export function supportsLensField(row: LensRow, field: LensField) {
  if (row.surfType==='Freeform v1' && ['radius','radiusX','radiusY','conic','groovesPerMm','diffractionOrder'].includes(field)) return false;
  if (isApertureField(field)) return !/coord/i.test(row.surfType) && apertureFieldApplies(row,field);
  if (field==='groovesPerMm' || field==='diffractionOrder') {
    if (/coord/i.test(row.surfType) || /^(object|image|stop)$/i.test(String(row['object type'] ?? '').trim())) return false;
    // Sequential lenses have no grating interaction. A connected reflective
    // element may already carry grating data, including an order of zero.
    const mirror = row.interaction === 'reflect' || row.opticalRole === 'sample'
      || (row.interaction !== 'transmit' && String(row.material).toUpperCase() === 'MIRROR');
    return mirror && (Number(row.groovesPerMm || 0) !== 0 || Number(row.diffractionOrder || 0) !== 0
      || !!lensValueState(row,'groovesPerMm') || !!lensValueState(row,'diffractionOrder'));
  }
  if (poseLensFields.some(key=>key===field)) return true;
  if (field==='order') return /coord/i.test(row.surfType);
  if (field.startsWith('A')) {
    const order = Number(field.slice(1));
    return Number.isSafeInteger(order) && order > 22 && polynomialFamily(row) === (order % 2 ? 'odd' : 'even');
  }
  if(field==='coef0') return asphereFamily(row)==='even';
  if(field==='conic'||field.startsWith('coef')) return !!asphereFamily(row);
  if(field==='radiusX'||field==='radiusY') return row.surfType==='Toric';
  if(field==='radius' && row.surfType==='Toric') return false;
  return !/coord/i.test(row.surfType);
}

const fieldFamily=(row:LensRow,field:LensField)=>field==='conic'||field.startsWith('coef')||field.startsWith('A')?asphereFamily(row):'';
export function lensValueState(row: LensRow, field: LensField): StoredValue | undefined {
  return row.configurationLensValues?.[fieldFamily(row,field)+':'+field];
}

export function lensValueScope(row: LensRow, field: LensField): 'override'|'common' {
  const state=lensValueState(row,field);
  return state && state.override===undefined ? 'common' : 'override';
}

export function editConfigurationLensValue(project: SystemConfiguration, target: LensTarget, field: LensField, scope: LensScope, value?: LensValue, configId=project.activeConfigId, abbe?: number | null) {
  if (!lensFields.includes(field) && !/^A\d+$/.test(field)) throw Error('Unsupported lens field.');
  if (scope!=='reset' && field==='order' && value!==0 && value!==1) throw Error('Transform order must be 0 or 1.');
  if (scope !== 'reset' && ((isApertureField(field) && !(Number(value) > 0))
    || (field === 'diffractionOrder' && !Number.isSafeInteger(value)))) throw Error('Enter a valid value for this surface.');
  const acceptsInfinity = field==='thickness'||field.startsWith('radius');
  if (scope!=='reset' && !(field==='material' ? typeof value==='string' && !!value.trim()
    : typeof value==='number' && Number.isFinite(value) || acceptsInfinity && value==='INF')) {
    throw Error('Enter a valid value for this surface.');
  }
  const source = resolveLensTarget(project.configurations.find(c=>String(c.id)===String(configId)),target);
  const family = source && fieldFamily(source.row,field);
  const members = project.configurations.flatMap(config=>{
    const resolved = resolveLensTarget(config,target);
    return resolved && supportsLensField(resolved.row,field) && fieldFamily(resolved.row,field)===family ? [{config,row:resolved.row}] : [];
  });
  const active = members.find(({config})=>String(config.id)===String(configId));
  if (!active) throw Error('The selected surface or field is unused in this configuration.');
  const controlKey=(fieldFamily(active.row,field) ? fieldFamily(active.row,field)+':' : '')+field;
  if(active.row.lensCellControls?.[controlKey]?.mode==='A') throw Error('A の開口半径は光線追跡で決まります。入力するには固定に戻してください。');
  if(active.row.lensCellControls?.[controlKey]?.mode==='S') throw Error('S の値は参照面から計算します。値を入力するには固定に戻してください。');
  const owner = members.find(({row})=>lensValueState(row,field)?.common!==undefined) ?? active;
  const shared = lensValueState(owner.row,field);
  const common = shared?.common ?? lensValue(active.row,field);
  const nextCommon = scope==='common' ? value! : common;
  const medium = field==='material';
  if (abbe != null && (!medium || !numericIndex(value) || !(abbe>0) || !Number.isFinite(abbe))) {
    throw Error('Invalid Abbe number.');
  }
  const commonAbbe = medium ? shared?.commonAbbe ??
    (shared?.override===undefined ? numericAbbe(owner.row,common) : undefined) : undefined;
  // Inline edits of a numeric index retain its dispersion. An explicit blank clears it.
  const inputAbbe = medium && numericIndex(value) ? (abbe===undefined ? numericAbbe(active.row) : abbe ?? undefined) : undefined;
  const nextCommonAbbe = scope==='common' ? inputAbbe : commonAbbe;
  for (const member of members) {
    const {row,config} = member;
    if(['S','A'].includes(row.lensCellControls?.[controlKey]?.mode)) continue;
    const previous = lensValue(row,field);
    const saved = lensValueState(row,field);
    // Existing unequal prescriptions start as overrides without changing their effective values.
    const previousAbbe = medium ? numericAbbe(row,previous) : undefined;
    let override = saved ? saved.override : previous===common && previousAbbe===commonAbbe ? undefined : previous;
    if (member===active && scope==='override') override = value;
    if (member===active && scope==='reset') override = undefined;
    const next = override ?? nextCommon;
    const nextAbbe = override===undefined ? nextCommonAbbe : member===active && scope==='override' ? inputAbbe : previousAbbe;
    const changed = next!==previous || nextAbbe!==previousAbbe;
    if ((changed || !saved && member===active) && config.metadata?.locked) throw Error('An affected configuration is locked.');
    row.configurationSurfaceId = target.surfaceId;
    row.configurationLensValues = {...row.configurationLensValues,[family+':'+field]:{
      common:nextCommon, ...(nextCommonAbbe!==undefined?{commonAbbe:nextCommonAbbe}:{}),
      ...(override!==undefined?{override}:{})
    }};
    if (changed) {
      if (medium) setLensMedium(row,String(next),nextAbbe);
      else if (field.startsWith('A')) setPolynomialCoefficient(row,Number(field.slice(1)),Number(next));
      else row[field] = next;
      if (field === 'semidia') delete row.__cooptActualSemidia;
      if(field==='radiusY' && row.surfType==='Toric') row.radius=next;
    }
  }
}

export function parseLensValue(field: LensField, raw: string): LensValue {
  const value=raw.trim();
  if(!value) throw Error('Enter a value.');
  if(field==='material') return value;
  return /^(inf(?:inity)?|∞)$/i.test(value)?'INF':Number(value);
}

export function lensFieldByName(name: string): LensField | undefined {
  const aliases: Record<string,LensField> = {SEMIDIA:'semidia',SEMIX:'semiX',SEMIY:'semiY',REX:'semiX',REY:'semiY',K:'conic',RDY:'radius',THI:'thickness',GLA:'material',RADIUS:'radius',RADIUSX:'radiusX',RADIUSY:'radiusY',MATERIAL:'material',THICKNESS:'thickness'};
  return aliases[name.toUpperCase()] ?? [...poseLensFields,'order' as const].find(key=>key.toUpperCase()===name.toUpperCase());
}

export function invalidateLensRequirements(project: SystemConfiguration, affectedIds: ReadonlySet<string>) {
  const changed = new Set<string>();
  project.systemRequirements = (project.systemRequirements??[]).map(row=>{
    const hint=String(row.configId??'').trim();
    const configId=hint || project.activeConfigId;
    if(!affectedIds.has(String(configId))||row.rowType==='memo'||row.enabled===false||!row.operand||Number(row.weight??1)<=0)return row;
    changed.add(String(row.id));
    return {...row,current:null,status:'Pending',_lensEvaluationRevision:crypto.randomUUID(),_violation:null,_contribution:null,score:null};
  });
  return changed;
}
