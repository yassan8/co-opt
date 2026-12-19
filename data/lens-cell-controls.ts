import { migrateLensLimits } from './lens-constraints';
import { validGlassRange, type GlassRange } from './glass-range';
import { findCatalogGlass } from './glass';
import { isApertureField, lensApertureShape } from './lens-aperture';
import { isStopRow } from '../src/analysis/surface-contract.mjs';
import { asphereFamily, lensValue, lensValueState, supportsLensField, surfaceIdentity, type LensField } from './configuration-lens-values';
import type { RowSubsystem } from './optical-subsystems';
import type { Configuration } from './table-configuration';
import { calculateImageDistance } from '../raytracing/core/ray-paraxial';

export type CellControl = {mode:'A'; issue?:string} | {mode:'V'; scale?:number; glassRange?:GlassRange} | {mode:'S'; kind?:'pickup'; sourceId:string; scale:number; offset:number} | {mode:'S'; kind:'focus'};
type Row = RowSubsystem['rows'][number];
export function canAutoRadius(group:RowSubsystem,row:Row,field:LensField) {
  return field==='semidia' && group.id==='sequential' && group.rows[0]!==row && group.rows[group.rows.length-1]!==row
    && !isStopRow(row) && !/^(object|image|gap)$/i.test(String(row['object type']??'').trim())
    && !/coord/i.test(row.surfType) && lensApertureShape(row)==='circular';
}
export function canVaryGlass(row:Row) {
  if (!supportsLensField(row,'material') || /^(object|image)$/i.test(String(row['object type'] ?? '').trim())
    || row.interaction === 'reflect') return false;
  const glass = findCatalogGlass(String(lensValue(row,'material')));
  return !!glass && glass.nd > 1;
}
export function canControl(row:Row, field:LensField) {
  if (field === 'material') return canVaryGlass(row);
  return !field.startsWith('A') && field!=='order' && field!=='groovesPerMm' && field!=='diffractionOrder' && supportsLensField(row,field);
}
export function lensControlKey(row:Row,field:LensField) {
  return (field==='conic'||field.startsWith('coef') ? asphereFamily(row)+':' : '')+field;
}
export function cellControl(row:Row,field:LensField):CellControl|undefined {
  if (!canControl(row,field)) return;
  const saved = row.lensCellControls?.[lensControlKey(row,field)];
  return saved ?? (field === 'material' && row.optimizeMaterial === 'V' ? {mode:'V'} : undefined);
}
export function pickupSources(group:RowSubsystem,row:Row,field:LensField) {
  if (field === 'material') return [];
  return group.rows.filter(other=>other!==row && canControl(other,field) && cellControl(other,field)?.mode!=='A' && lensControlKey(row,field)===lensControlKey(other,field)
    && Number.isFinite(Number(lensValue(other,field))));
}
export function canFocus(group:RowSubsystem,row:Row,field:LensField) {
  return field==='thickness' && group.rows.length>=3 && group.rows[group.rows.length-2]===row
    && group.rows[0]['object type']==='Object' && group.rows[group.rows.length-1]?.['object type']==='Image'
    && group.rows.every(s=>!(/coord/i.test(s.surfType) || s.interaction==='reflect' || s.material==='MIRROR'
      || ['decenterX','decenterY','decenterZ','tiltX','tiltY','tiltZ'].some(k=>Number(s[k]??s.parameters?.[k]??0)!==0)));
}
export function setCellControl(group:RowSubsystem,row:Row,field:LensField,control:CellControl|undefined) {
  if (!canControl(row,field)) throw Error('この項目に V／S は設定できません。');
  if (control?.mode==='A' && !canAutoRadius(group,row,field)) throw Error('A はストップ面以外の円形レンズ面の開口半径に指定してください。');
  if (field === 'material') {
    if (control?.mode === 'S') throw Error('ガラスには固定または最適化変数を指定してください。');
    if(control?.mode==='V' && control.glassRange!==undefined && !validGlassRange(control.glassRange)) throw Error('ガラスの範囲を確認してください。');
    delete row.optimizeMaterial;
  } else if (control?.mode==='V' && !Number.isFinite(Number(lensValue(row,field)))) throw Error('可変にする前に有限の初期値を入力してください。');
  if (control?.mode === 'V' && isApertureField(field)) {
    const initial = Number(lensValue(row,field));
    if (!(initial > 0)) throw Error('開口を可変にするには、正の初期寸法を入力してください。');
    row[field] = initial;
    if (field === 'semidia') delete row.__cooptActualSemidia;
  }
  if(control?.mode==='S' && control.kind==='focus' && !canFocus(group,row,field)) throw Error('近軸合焦は中心順次光学系の像面直前の面間隔で指定してください。');
  if (control?.mode==='S' && control.kind!=='focus') {
    const sources=pickupSources(group,row,field).filter(item=>surfaceIdentity(item)===control.sourceId);
    if (sources.length!==1 || !Number.isFinite(control.scale) || !Number.isFinite(control.offset)) throw Error('参照面・倍率・加算値を確認してください。');
    sources[0].configurationSurfaceId=control.sourceId;
  }
  row.configurationSurfaceId=surfaceIdentity(row);
  migrateLensLimits(row);
  const key=lensControlKey(row,field);
  const controls={...row.lensCellControls};
  if (control) controls[key]=control; else delete controls[key];
  if (Object.keys(controls).length) row.lensCellControls=controls; else delete row.lensCellControls;
}

export function setEffectiveGlass(row:Row,value:string) {
  row.material=value;
  const saved=lensValueState(row,'material');
  if(saved) saved.override=value;
}

export function setEffectiveNumber(row:Row,field:LensField,value:number) {
  if (!Number.isFinite(value)) throw Error('計算結果が有限値ではありません。');
  if (isApertureField(field) && value <= 0) throw Error('開口寸法には正の値を指定してください。');
  row[field]=value;
  if (field === 'semidia') delete row.__cooptActualSemidia;
  if(field==='radiusY' && row.surfType==='Toric') row.radius=value;
  const saved=lensValueState(row,field);
  if(saved) saved.override=value;
}

/** Resolve pickups before publishing a change or evaluating an optimizer candidate. */
export function resolvePickups(config:Configuration) {
  let changed=false;
  for(const group of config.opticalSubsystems??[]) {
    if(group.source!=='rows' || !group.rows.some(row=>row.lensCellControls)) continue;
    const byId=new Map(group.rows.map(row=>[surfaceIdentity(row),row]));
    const visiting=new Set<Row>();
    let focus:Row|undefined;
    function evaluate(row:Row,field:LensField):number {
      const control=cellControl(row,field);
      if(control?.mode!=='S') return Number(lensValue(row,field));
      if(control.kind==='focus') throw Error('合焦で決まる面間隔を同じ光学系の参照元には指定できません。');
      if(visiting.has(row)) throw Error('参照面が循環しています。');
      const source=byId.get(control.sourceId);
      if(!source || !canControl(source,field) || lensControlKey(source,field)!==lensControlKey(row,field)) throw Error('参照元の面または項目がありません。先に連動を解除してください。');
      if (cellControl(source,field)?.mode==='A') throw Error('A の半径を参照すると通過瞳が循環します。先に開口の連動を解除してください。');
      visiting.add(row);
      const value=evaluate(source,field)*control.scale+control.offset;
      if(lensValue(row,field)!==value) {setEffectiveNumber(row,field,value);changed=true;}
      visiting.delete(row);
      return value;
    }
    for(const row of group.rows) for(const key of Object.keys(row.lensCellControls??{})) {
      const field=key.split(':').pop() as LensField;
      if(lensControlKey(row,field)!==key || !canControl(row,field)) throw Error('面形状を変更する前に V／S を解除してください。');
      const rule=cellControl(row,field);
      if (rule?.mode==='A' && !canAutoRadius(group,row,field)) throw Error('面を変更する前に自動開口 A を解除してください。');
      if(field==='material' && rule?.mode==='S') throw Error('ガラスには参照面を指定できません。');
      if(rule?.mode==='S' && rule.kind==='focus') {
        if(!canFocus(group,row,field)) throw Error('この面に設定した近軸合焦を解除してから処方を変更してください。');
        focus=row;
      }else if(rule?.mode==='S') evaluate(row,field);
    }
    if(focus){
      const primary=config.source?.slice().reverse().find(s=>/^(1|true|yes|primary|primary wavelength)$/i.test(String(s.primary).trim()))??config.source?.[0];
      const distance=calculateImageDistance(group.rows,Number(primary?.wavelength??0.5875618));
      if(typeof distance!=='number' || !Number.isFinite(distance)) throw Error('近軸像位置を計算できません。処方と波長を確認してください。');
      if(lensValue(focus,'thickness')!==distance) {setEffectiveNumber(focus,'thickness',distance);changed=true;}
    }
  }
  return changed;
}
