import './afocal.css';
import { OpdReferenceField } from './OpdReference';
import type { AngularView } from './AfocalAnalysisPage';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import type { AfocalLocation, AfocalPlane } from '../shared/contracts/optics';
import { useLabel } from '../ui/components/SurfaceControls';
import { changeImageSpace, useSurfaceContext } from './SurfaceSession';

const AngularPage=lazy(()=>import('./AfocalAnalysisPage'));

export function ImageSpaceView({type,children}:{type:AngularView;children:ReactNode}) {
  const {context}=useSurfaceContext();
  if(context?.config.systemData?.imageSpace!=='afocal')return <>{children}</>;
  return <Suspense fallback={null}>
    <AngularPage type={type} config={context.config} key={context.revision}/>
  </Suspense>;
}

export function ImageSpaceSettings({children}:{children:ReactNode}) {
  const t = useLabel();
  const {context}=useSurfaceContext();
  const [error,setError]=useState('');
  const config=context?.config;
  const data=config?.systemData;
  const afocal=data?.imageSpace==='afocal';
  const location=data?.afocalReferencePlane ?? 'exit-pupil';
  const save=(enabled:boolean,plane:AfocalLocation)=>{
    if (!config) return;
    setError('');
    try {
      changeImageSpace(config.id,enabled,plane,t('像側の設定','Image space'));
    } catch(e) { setError(e instanceof Error?e.message:String(e)); }
  };
  return <>
    <div className="settings-subtitle">{t('像側の設定','Image space')}</div>
    <label className="settings-field-row">
      <span>{t('使用中の構成','Active configuration')}{config ? ' · '+config.name : ''}</span>
      <select aria-label={t('像側の設定','Image space')} disabled={!config||!!config.metadata?.locked}
        value={afocal?'afocal':'focal'} onChange={e=>save(e.target.value==='afocal',location)}>
        <option value="focal">{t('結像','Focal')}</option>
        <option value="afocal">{t('像側アフォーカル','Afocal image space')}</option>
      </select>
    </label>
    {!afocal && config && <>
      <OpdReferenceField config={config} settings onError={setError}/>
      <div className="settings-note">{t(
        'OPDと評価・制約、最適化に共通の設定です。実主光線を選ぶと、視野・波長ごとに絞り中心を通る主光線を追跡します。固定像面での主光線位置を球の中心にします。',
        'Applies to OPD, requirements and optimization. The real chief ray passes through the stop center for each field and wavelength. Its intercept at the fixed image is the sphere center.')}</div>
    </>}
    {afocal && <>
      <label className="settings-field-row">
        <span>{t('基準平面の位置','Reference plane location')}</span>
        <select disabled={!!config?.metadata?.locked} value={location}
          onChange={e=>save(true,e.target.value==='image-plane'?'image-plane':'exit-pupil')}>
          <option value="exit-pupil">{t('射出瞳','Exit pupil')}</option>
          <option value="image-plane">{t('像面','Image surface')}</option>
        </select>
      </label>
      <div className="settings-note">{t(
        '各視野の基準波長の射出主光線に垂直な平面を使います。PSF は mrad、MTF は cycles/mrad で表示します。設定はこの構成に保存されます。',
        'Each plane is normal to the primary outgoing chief of its field. PSF uses mrad and MTF uses cycles/mrad. Saved with this configuration.')}</div>
    </>}
    {error && <div role="alert" className="analysis-window-error">{error}</div>}
    {!afocal && children}
  </>;
}

export function PlaneInfo({location,planes=[]}:{location:AfocalLocation;planes?:AfocalPlane[]}) {
  const t=useLabel();
  const label=t('像側アフォーカル','Afocal image space')+' · '+(location==='exit-pupil'?t('射出瞳','Exit pupil'):t('像面','Image surface'));
  if(!planes.length) return <div className="af-plane">{label} · {t('各視野の基準主光線に垂直','Normal to each primary chief')}</div>;
  const xyz=(xs:number[])=>xs.map(x=>+x.toFixed(7)).join(', ');
  return <details className="af-plane">
    <summary>{label} · {t('基準波長','Primary')} {+(planes[0].wavelengthUm*1000).toFixed(5)} nm</summary>
    {planes.map(p=><div key={p.objectIndex}>{t('視野','Field')} {p.objectIndex+1} · P = ({xyz(p.pointMm)}) mm · {t('法線','Normal')} = ({xyz(p.normal)})</div>)}
  </details>;
}
