import { isApertureField } from './lens-aperture';
import { asphereFamily, lensValue, lensValueState, supportsLensField, surfaceIdentity, type LensField } from './configuration-lens-values';
import type { RowSubsystem } from './optical-subsystems';
import type { Configuration } from './table-configuration';
import { calculateImageDistance } from '../raytracing/core/ray-paraxial';

export type CellControl = {mode:'V'; min?:number; max?:number; scale?:number} | {mode:'S'; kind?:'pickup'; sourceId:string; scale:number; offset:number} | {mode:'S'; kind:'focus'};
type Row = RowSubsystem['rows'][number];
export function canControl(row:Row, field:LensField) {
  return !field.startsWith('A') && field!=='order' && field!=='material' && field!=='groovesPerMm' && field!=='diffractionOrder' && supportsLensField(row,field);
}
function storageKey(row:Row,field:LensField) {
  return (field==='conic'||field.startsWith('coef') ? asphereFamily(row)+':' : '')+field;
}
export function cellControl(row:Row,field:LensField):CellControl|undefined {
  return canControl(row,field) ? row.lensCellControls?.[storageKey(row,field)] : undefined;
}
export function pickupSources(group:RowSubsystem,row:Row,field:LensField) {
  return group.rows.filter(other=>other!==row && canControl(other,field) && storageKey(row,field)===storageKey(other,field)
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
  if (control?.mode==='V' && !Number.isFinite(Number(lensValue(row,field)))) throw Error('可変にする前に有限の初期値を入力してください。');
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
  const key=storageKey(row,field);
  const controls={...row.lensCellControls};
  if (control) controls[key]=control; else delete controls[key];
  if (Object.keys(controls).length) row.lensCellControls=controls; else delete row.lensCellControls;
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
      if(!source || !canControl(source,field) || storageKey(source,field)!==storageKey(row,field)) throw Error('参照元の面または項目がありません。先に連動を解除してください。');
      visiting.add(row);
      const value=evaluate(source,field)*control.scale+control.offset;
      if(lensValue(row,field)!==value) {setEffectiveNumber(row,field,value);changed=true;}
      visiting.delete(row);
      return value;
    }
    for(const row of group.rows) for(const key of Object.keys(row.lensCellControls??{})) {
      const field=key.split(':').pop() as LensField;
      if(storageKey(row,field)!==key || !canControl(row,field)) throw Error('面形状を変更する前に V／S を解除してください。');
      const rule=cellControl(row,field);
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
