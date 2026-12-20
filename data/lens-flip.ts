import { numericAbbe } from './lens-medium';
import { migrateLensLimits, type LensLimits } from './lens-constraints';
import { asphereFamily, lensValue, poseLensFields, type LensField } from './configuration-lens-values';
import { displaySurfaceNumber, opticalSubsystems, surfaceIdentity, type RowSubsystem } from './optical-subsystems';
import { prescriptionRowOwner } from '../optimization/design-variables';
import type { Configuration } from './table-configuration';

type Row = RowSubsystem['rows'][number];
const gapFields = ['thickness', 'material', 'rindex', 'Ref Index', 'abbe', 'Abbe', 'vd', 'Vd', 'refIndex', 'ref index', 'optimizeT', 'optimizeMaterial', 'optimizeRI', 'optimizeAbbe', '__commandParaxialFocus', '__cooptGapThickness'];
const sagFields = ['radius', 'radiusX', 'radiusY', 'axis', 'qconOffset', 'qcon_offset', 'coef0', ...Array.from({length:10}, (_,i) => 'coef' + (i+1))];
const signed = new Set(sagFields);

function negate(value: number | string) {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0 ? -value : value;
  if (!Number.isFinite(Number(value)) || Number(value) === 0) return value;
  const text = value.trim();
  return text.startsWith('-') ? text.slice(1) : '-' + text.replace(/^\+/, '');
}

function copyField(to: Row, from: Row, key: string) {
  if (Object.prototype.hasOwnProperty.call(from, key)) to[key] = from[key];
  else delete to[key];
}

function reverseFace(face: Row, gap: Row, slot: Row) {
  const row = structuredClone(face);
  row.configurationSurfaceId = surfaceIdentity(face);
  row.id = slot.id;
  for (const data of [row, row.parameters].filter(Boolean)) {
    for (const terms of [data.higherEven, data.higherOdd]) {
      if (terms) for (const order of Object.keys(terms)) terms[order] *= -1;
    }
    for (const key of sagFields) if (data[key] != null) data[key] = negate(data[key]);
  }
  for (const key of gapFields) {
    copyField(row, gap, key);
    if (row.parameters || gap.parameters) {
      row.parameters ??= {};
      copyField(row.parameters, gap.parameters ?? {}, key);
    }
  }
  if (row.lensCellControls || gap.lensCellControls) {
    row.lensCellControls ??= {};
    for (const key of ['thickness','material']) copyField(row.lensCellControls, gap.lensCellControls ?? {}, key);
    if (!Object.keys(row.lensCellControls).length) delete row.lensCellControls;
  }
  if (row.lensConstraints || gap.lensConstraints) {
    const limits:Record<string,LensLimits> = row.lensConstraints ?? {};
    copyField(limits,gap.lensConstraints ?? {},'thickness');
    for (const [key,{min,max,allowedValues}] of Object.entries(limits)) {
      if (signed.has(key.split(':').pop()!)) {
        limits[key]={...(max!=null?{min:-max}:{}),...(min!=null?{max:-min}:{}),
          ...(allowedValues?{allowedValues:allowedValues.map(v=>-v).sort((a,b)=>a-b)}:{})};
      }
    }
    if (Object.keys(limits).length) row.lensConstraints=limits;
    else delete row.lensConstraints;
  }
  // The common value belongs to the same face in all configurations.
  // Record the flipped prescription as an override only in the active one.
  for (const [key,state] of Object.entries(row.configurationLensValues ?? {})) {
    const [family,fieldName] = key.split(':');
    if (family && family !== asphereFamily(row)) continue;
    const field = fieldName as LensField;
    const value = lensValue(row,field);
    const vd = field==='material' ? numericAbbe(row) : undefined;
    if (value === lensValue(face,field) && (field!=='material' || vd===numericAbbe(face))) continue;
    const stored = state as {common:number|string;override?:number|string;commonAbbe?:number};
    if (value === stored.common && vd === stored.commonAbbe) delete stored.override;
    else stored.override = value;
  }
  return row;
}

/** Flip a centered transmitting stack about its midpoint. Surface data follows the face.
 * The space after the last selected face belongs to the surrounding system. */
export function flipLensRange(config: Configuration, groupId: string, first: number, last: number) {
  if (config.metadata?.locked) throw Error('This configuration is locked.');
  const group = opticalSubsystems(config).find(g=>g.id === groupId);
  if (group?.source !== 'rows') throw Error('Select an LDE optical system with sequential surface rows.');
  const base = displaySurfaceNumber(group,0);
  const start = first-base, end = last-base;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end >= group.rows.length || start >= end)
    throw Error('Select at least two consecutive surfaces in ascending order.');
  const faces = group.rows.slice(start,end+1);
  for (const face of faces) {
    const role = String(face['object type'] ?? '').trim();
    const shape = String(face.surfType || 'Spherical').trim();
    if (/^(object|image)$/i.test(role)) throw Error('The flip range cannot include the object or image surface.');
    if (!/^(spherical|standard|plane|flat|toric|aspheric (even|odd)|qcon)$/i.test(shape)
      || /mirror|reflect|grating|thin.?lens|paraxial/i.test([role,face.interaction,face.material,face.elementKind].join(' '))
      || [face._thinLensFocalLength,face._thinLensFocalLengthX,face._thinLensFocalLengthY,face.__cooptCombinedPower].some(v=>v!=null)
      || Number(face.groovesPerMm ?? 0) !== 0 || (face.opticalRole && face.opticalRole !== 'surface')
      || poseLensFields.some(k=>Number(face[k] ?? face.parameters?.[k] ?? 0) !== 0))
      throw Error('Lens flip requires centered transmitting surfaces. Check the surface type, tilt and decenter.');
  }

  faces.forEach(migrateLensLimits);
  const flipped = new Set(faces.map(surfaceIdentity));
  const gapOwner = new Map<string,string>();
  const reversed = faces.map((slot,i)=>{
    const face = faces[faces.length-1-i];
    const gap = i === faces.length-1 ? faces[i] : faces[faces.length-2-i];
    gapOwner.set(surfaceIdentity(gap),surfaceIdentity(face));
    return reverseFace(face,gap,slot);
  });
  // Zoom scenarios use the same owner/field addresses as design variables.
  const addresses = new Map<string,{id:string; sign:number}>();
  for (const face of faces) {
    const faceId = surfaceIdentity(face);
    const owner = prescriptionRowOwner(group.id,faceId);
    for (const key of sagFields) addresses.set(owner+'.'+key,{id:owner+'.'+key,sign:-1});
    const newOwner = prescriptionRowOwner(group.id,gapOwner.get(faceId)!);
    for (const key of ['thickness','material']) addresses.set(owner+'.'+key,{id:newOwner+'.'+key,sign:1});
  }
  for (const scenario of config.scenarios ?? []) {
    if (!scenario.overrides) continue;
    const next: Record<string,unknown> = {};
    for (const [key,value] of Object.entries(scenario.overrides)) {
      const target = addresses.get(key);
      next[target?.id ?? key] = target?.sign === -1 ? negate(value as number|string) : value;
    }
    scenario.overrides = next;
  }
  if (start === 0 && group.rows[0].surfaceNumber != null) group.firstSurfaceNumber ??= base;
  group.rows.splice(start,faces.length,...reversed);
  // A pickup can cross either boundary of the selection. Transform both sides of its equation.
  for (const row of group.rows) {
    for (const [key,rule] of Object.entries(row.lensCellControls ?? {})) {
      const pickup = rule as {mode:string;kind?:string;sourceId:string;scale:number;offset:number};
      if (pickup.mode !== 'S' || pickup.kind === 'focus') continue;
      const field = key.split(':').pop()!;
      if (field === 'thickness') pickup.sourceId = gapOwner.get(pickup.sourceId) ?? pickup.sourceId;
      if (signed.has(field)) {
        const targetSign = flipped.has(surfaceIdentity(row)) ? -1 : 1;
        const sourceSign = flipped.has(pickup.sourceId) ? -1 : 1;
        pickup.scale *= targetSign * sourceSign;
        pickup.offset *= targetSign;
      }
    }
  }
}
