import type {Configuration} from '../../data/table-configuration';
import type {NativeOpdMapResponse} from '../shared/contracts/optics';
import {useLabel} from '../ui/components/SurfaceControls';
import {changeOpdReference} from './SurfaceSession';

export function OpdReferenceField({config,busy=false,settings=false,onError}:{
  config:Configuration; busy?:boolean; settings?:boolean; onError:(message:string)=>void;
}) {
  const t=useLabel();
  const label=t('OPD参照球','OPD reference sphere');
  return <label className={settings?'settings-field-row':'analysis-window-field'}
    title={t('この構成のOPD、評価・制約、最適化で共通です。像面位置は変更しません。',
      'Shared by OPD, requirements and optimization for this configuration. The image stays fixed.')}>
    <span>{label}</span>
    <select aria-label={label} value={config.systemData?.opdReferenceMode??''}
      disabled={busy||!!config.metadata?.locked}
      onChange={e=>{
        const mode=e.target.value==='real-exit-pupil'?'real-exit-pupil':
          e.target.value==='exit-pupil'?'exit-pupil':undefined;
        onError('');
        try { changeOpdReference(config.id,mode,label); }
        catch (error) { onError(error instanceof Error?error.message:String(error)); }
      }}>
      <option value="">{t('共通設定（従来）','Shared settings (legacy)')}</option>
      <option value="exit-pupil">{t('近軸射出瞳','Paraxial exit pupil')}</option>
      <option value="real-exit-pupil">{t('実主光線と光軸の交点','Real chief ray / axis intersection')}</option>
    </select>
  </label>;
}

export type SphereMeta = Pick<NativeOpdMapResponse,'exitPupil'|'referenceMode'|'usedObjectIndex'|
  'wavelengthUm'|'referenceSphereRadiusMm'|'referenceSphereCenter'> & {
    displayStats:{rms:number; count:number; min:number; max:number; peakToPeak:number};
  };

export function opdSourceName(source: NonNullable<NativeOpdMapResponse['exitPupil']>['source'], t: ReturnType<typeof useLabel>) {
  return source==='real-chief-ray'?t('実主光線','Real chief ray'):
    source==='paraxial-limit'?t('軸上・近軸極限','On axis · paraxial limit'):
    source==='explicit'?t('指定位置','Explicit position'):t('近軸射出瞳','Paraxial exit pupil');
}

export function SphereInfo({fields,removeDefocus}:{fields:SphereMeta[];removeDefocus:boolean}) {
  const t=useLabel();
  if(!fields.length) return null;
  const row=(field:SphereMeta)=>{
    const ref=field.exitPupil;
    const center=field.referenceSphereCenter;
    if(!ref || !Number.isFinite(field.referenceSphereRadiusMm)) return null;
    const mode=opdSourceName(ref.source,t);
    const tooltip=[
      center && t('固定像面上の中心','Center on fixed image')+' ('+[center.x,center.y,center.z].map(x=>+x.toFixed(9)).join(', ')+') mm',
      ref.stopCenterMissMm!=null && t('絞り中心からのずれ','Stop center miss')+' '+ref.stopCenterMissMm.toExponential(2)+' mm'
    ].filter(Boolean).join('\n');
    return <div key={field.usedObjectIndex} title={tooltip} data-reference={field.referenceMode}
      data-rms={field.displayStats.rms} data-radius={field.referenceSphereRadiusMm}
      data-exit-pupil-z={ref.positionFromLastSurfaceMm}>
      F{field.usedObjectIndex+1} · <strong>RMS {field.displayStats.rms.toFixed(9)} λ</strong> · {mode} · {t('射出瞳','Exit pupil')} z = {ref.positionFromLastSurfaceMm.toFixed(9)} mm
      {' '}(S{ref.lastSurface} {t('頂点基準','vertex')}) · R = {field.referenceSphereRadiusMm!.toFixed(9)} mm
    </div>;
  };
  const header=<>{+(fields[0].wavelengthUm*1000).toFixed(6)} nm · {removeDefocus?
    t('ピストン・チルト・デフォーカス除去','Piston, tilt and defocus removed'):
    t('ピストン・チルト除去、デフォーカス保持','Piston and tilt removed, defocus retained')}</>;
  if(fields.length===1) {
    const stats=fields[0].displayStats;
    return <div className="af-plane opd-spheres">
      {header} · {stats.count} {t('点','points')}
      <span> · P–V {stats.peakToPeak.toFixed(5)} λ ({stats.min.toFixed(5)} … {stats.max.toFixed(5)})</span>
      {row(fields[0])}
    </div>;
  }
  return <details className="af-plane opd-spheres" open>
    <summary>{t('参照球','Reference spheres')} · {header}</summary>
    {fields.map(row)}
  </details>;
}
