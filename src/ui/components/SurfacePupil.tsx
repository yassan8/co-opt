import {NumberBox,display,useLabel,type Controls,type Data} from './SurfaceControls';
import {surfaceKey,isStopRow,stopRadius} from '../../analysis/surface-contract.mjs';
import {resetEntranceCenter} from '../../analysis/surface-entrance.mjs';

export function PupilPanel({ctx,config,rows,center}:{ctx:Controls;config:Data;rows:Data[];center:()=>void}) {
  const t=useLabel(),s=ctx.settings,r=s.pupilRule,stop=r.domain==='stop';
  const set=(fn:(s:Data)=>void)=>ctx.update(d=>fn(d.settings));
  const clipped=r.boundary==='transmitted';
  const centered=!!s.editor?.centerFromStop,origin=s.pupilPose?.originMm;
  const N=r.rings,M=r.spokes??4*(N+1),wave=s.wavefront,ref=wave?.reference;
  const target=rows.find((f,i)=>s.stopSurfaceId?surfaceKey(f,i)===s.stopSurfaceId:isStopRow(f));
  const radius=stop?Number(stopRadius(target)):config.systemData?.entrancePupilDiameterMm/2;
  const rule=(key:string,v:number)=>set(a=>{if(v==null)delete a.pupilRule[key];else a.pupilRule[key]=v;});
  const optional=(key:string,v:number)=>set(a=>{if(v==null)delete a[key];else a[key]=v;});
  const fields=config.fieldSets?.find(q=>q.id==='field-default')?.rows??config.fieldSets?.[0]?.rows??config.object??[];
  const f=fields[s.fieldNumber-1];
  const offAxis=Number(f?.xHeightAngle||0)!==0||Number(f?.yHeightAngle||0)!==0;
  const offAxisField=offAxis&&!s.fields&&(!s.field||centered);
  const canCenter=!!target&&!s.fields&&!s.spectrum&&(centered||(!s.field&&!s.pupilPose));
  return <>
    <div className="sv-line">
      <label>{t('視野','Field')} <select aria-label={t('視野','Field')} value={s.fieldNumber} disabled={!!s.fields||!!s.field&&!centered}
        onChange={e=>set(a=>{resetEntranceCenter(a);a.fieldNumber=Number(e.target.value);})}>
        {fields.map((f,i)=><option key={i} value={i+1} disabled={f.enabled===false}>{i+1} · {f.position} ({f.xHeightAngle}, {f.yHeightAngle})</option>)}
      </select></label>
      <label>{t('波長 (nm)','Wavelength (nm)')}
        <NumberBox compact label={t('波長 (nm)','Wavelength (nm)')} disabled={!!s.spectrum} value={s.wavelengthNm} set={v=>set(a=>{
          if(v!==a.wavelengthNm)resetEntranceCenter(a);
          if(v!==a.wavelengthNm && a.wavefront?.reference.kind==='sphere') delete a.wavefront.reference.radiusMm;
          a.wavelengthNm=v;
        })}/>
      </label>
      <span>{t('像面固定','Fixed detector')}</span>
    </div>
    <div className="sv-line sv-section">
      <strong>{t('ガウス求積','Gaussian quadrature')}</strong>
      <select aria-label={t('面積平均','Area mean')} value={r.domain} onChange={e=>set(a=>{
        resetEntranceCenter(a);
        a.pupilRule.domain=e.target.value;
        delete a.pupilRadiusMm;delete a.stopSurfaceId;delete a.stopCenterMm;
      })}>
        <option value="entrance">{t('入射瞳の面積平均','Entrance pupil area mean')}</option>
        <option value="stop">{t('絞りの面積平均','Stop area mean')}</option>
      </select>
      {stop&&<select aria-label={t('絞り面','Target stop')} value={s.stopSurfaceId??''}
        onChange={e=>set(a=>{if(e.target.value)a.stopSurfaceId=e.target.value;else delete a.stopSurfaceId;delete a.pupilRadiusMm;})}>
        <option value="">{t('指定の絞り','Saved stop')}</option>
        {rows.slice(1,-1).map((row,i)=><option key={i} value={surfaceKey(row,i+1)}>S{i+1} · {row.comment}</option>)}
      </select>}
    </div>
    <div className="sv-line">
      <label>{t('半径 (mm)','Radius (mm)')}<NumberBox optional label={t('瞳半径 (mm)','Pupil radius (mm)')}
        value={s.pupilRadiusMm} placeholder={display(radius)} set={v=>optional('pupilRadiusMm',v)}/></label>
      <label>{t('開始面 Z (mm)','Start Z (mm)')}<NumberBox optional label={t('開始面 Z (mm)','Start Z (mm)')}
        value={origin?.[2]??s.originZMm} disabled={!!s.pupilPose} placeholder={t('自動・軸上','Auto, axial')} set={v=>optional('originZMm',v)}/></label>
      <label>{t('遮蔽比','Obscuration')} ε<NumberBox label="ε" value={r.innerRatio} set={v=>rule('innerRatio',v)}/></label>
    </div>
    {!stop&&(origin||offAxis&&canCenter)&&<div className="sv-line">
      <span data-sv-center>{t('入射瞳中心','Pupil centre')} X {display(origin?.[0]??0)}　Y {display(origin?.[1]??0)} mm</span>
      {canCenter&&<button type="button" onClick={center} title={t('絞り中心を通る主光線の開始面位置を計算し、この視野の積分中心に設定します。','Use the stop chief intersection at the start plane for this field.')}>
        {centered?t('再計算','Recalculate'):t('絞り主光線に合わせる','Centre on stop chief')}</button>}
      {centered&&<>
        <button type="button" onClick={()=>set(resetEntranceCenter)}>{t('原点に戻す','Reset centre')}</button>
        <small>{t('中心は固定です。レンズ変更後は再計算してください。','Fixed centre. Recalculate after lens edits.')}</small>
      </>}
    </div>}
    <div className="sv-line">
      <label>{t('リング','Rings')} N<NumberBox label={t('リング数','Rings')} value={N} set={v=>rule('rings',v)}/></label>
      <label>{t('方位','Spokes')} M<NumberBox label={t('方位数','Spokes')} disabled={r.spokes==null} value={M} set={v=>rule('spokes',v)}/></label>
      <label><input type="checkbox" checked={r.spokes==null} onChange={e=>rule('spokes',e.target.checked?undefined:M)}/>{t('自動','Auto')}</label>
      <label>φ (rad)<NumberBox label="φ (rad)" value={r.phaseRad} set={v=>rule('phaseRad',v)}/></label>
    </div>
    <div className="sv-line">
      <label>{t('積分範囲','Integration region')}
        <select aria-label={t('積分範囲','Integration region')} value={clipped?'transmitted':'fixed'}
          onChange={e=>set(a=>{
            if(e.target.value==='transmitted'){
              a.pupilRule.boundary='transmitted';
              // Only initialise a new rule. A loaded file, field switch or an
              // explicit choice of radius² must retain its sampling convention.
              if(offAxisField&&a.pupilRule.radialVariable==null)a.pupilRule.radialVariable='radius';
            }else{
              delete a.pupilRule.boundary;
              delete a.pupilRule.radialScan;
              delete a.pupilRule.radialVariable;
            }
          })}>
          <option value="fixed">{t('指定瞳・遮蔽点を除外','Nominal pupil, mask blocked points')}</option>
          <option value="transmitted">{t('通過瞳の境界を考慮','Integrate transmitted pupil')}</option>
        </select>
      </label>
      {clipped&&<>
        <label>{t('境界探索','Boundary scan')}
          <NumberBox label={t('境界探索の分割数','Radial scan subdivisions')}
            value={r.radialScan??16} set={v=>rule('radialScan',v)}/>
        </label>
        <label>{t('積分変数','Radial variable')}
          <select aria-label={t('積分変数','Radial variable')} value={r.radialVariable??'squaredRadius'}
            onChange={e=>set(a=>{a.pupilRule.radialVariable=e.target.value;})}>
            <option value="squaredRadius">{t('半径²（軸対称向き）','Radius² (axial symmetry)')}</option>
            <option value="radius">{t('半径（偏心・軸外向き）','Radius (decentered / off-axis)')}</option>
          </select>
        </label>
      </>}
    </div>
    {clipped&&offAxisField&&r.radialVariable!=='radius'&&<div className="sv-line" data-sv-radius-note>
      <small>{t('軸外では積分変数を「半径」にした場合とも比較し、RMSの収束を確認してください。',
        'For off-axis fields, compare with Radius and check RMS convergence.')}</small>
    </div>}
    {clipped&&<div className="sv-line"><small>{t(
      '各方位で通過区間を探し、区間ごとに N 点を配置します。細い通過域では方位数と境界探索の分割数（4〜256）を増やし、収束を確認してください。',
      'N points per clear interval. For narrow openings, refine the spokes and radial scan (4–256), then check convergence.')}</small></div>}
    <div className="sv-line">
      <span>{clipped?t('基準点数','Nominal points'):t('積分点','Integration rays')} {display(N*M)} · {t('補助光線','Auxiliary rays')} {s.includeReference?1:0}</span>
      {!clipped&&<span>{t('多項式の厳密次数','Polynomial degree')} {display(Math.min(4*N-1,M-1))}</span>}
      {M<4*N&&<strong role="alert">M &lt; 4N</strong>}
    </div>
    <div className="sv-line sv-section">
      <label>{t('スポット基準','Spot reference')}
        <select aria-label={t('スポット基準','Spot reference')} value={s.spotReference} onChange={e=>set(a=>{
          a.spotReference=e.target.value;
          if(a.spotReference==='chief')a.includeReference=true;
        })}>
          <option value="chief">{t('主光線','Chief ray')}</option><option value="centroid">{t('重心','Centroid')}</option>
        </select>
      </label>
      <label><input type="checkbox" disabled={s.spotReference==='chief'||!!wave||!!s.firstOrder} checked={s.includeReference}
        onChange={e=>set(a=>{a.includeReference=e.target.checked;})}/>{t('主光線を別追跡（重み0）','Separate chief ray (weight 0)')}</label>
      <label><input type="checkbox" checked={!!s.geometricChief}
        onChange={e=>set(a=>{a.geometricChief=e.target.checked;})}/>{t('遮蔽時も幾何主光線を使用','Geometric chief if blocked')}</label>
    </div>
    <div className="sv-line sv-section">
      <label>{t('波面基準','Wavefront reference')} <select aria-label={t('波面基準','Wavefront reference')} value={ref?.kind??''} onChange={e=>set(a=>{
        const kind=e.target.value;
        if (!kind) delete a.wavefront;
        else{
          a.includeReference=true;
          a.wavefront={reference:kind==='sphere'?{kind,centerMm:'chief',branch:'near'}:{kind},sign:'rayMinusChief',remove:['piston']};
        }
      })}>
        <option value="">{t('計算しない','Off')}</option><option value="detector">{t('像平面','Detector plane')}</option>
        <option value="sphere">{t('参照球','Reference sphere')}</option></select></label>
      {ref?.kind==='sphere'&&<>
        <label>{t('球半径 (mm)','Sphere radius (mm)')}<NumberBox label={t('球半径 (mm)','Sphere radius (mm)')} value={ref.radiusMm} set={v=>set(a=>{a.wavefront.reference.radiusMm=v;})}/></label>
        <select aria-label={t('交点','Branch')} value={ref.branch} onChange={e=>set(a=>{a.wavefront.reference.branch=e.target.value;})}><option value="near">near</option><option value="far">far</option></select>
        <span>{t('中心','Center')} · {ref.centerMm==='chief'?t('主光線','Chief'):ref.centerMm?.join(', ')}</span>
      </>}
    </div>
    {wave&&<div className="sv-line">
      <select aria-label={t('波面の符号','OPD sign')} value={wave.sign} onChange={e=>set(a=>{a.wavefront.sign=e.target.value;})}>
        <option value="rayMinusChief">{t('光線 − 主光線','Ray − chief')}</option>
        <option value="chiefMinusRay">{t('主光線 − 光線','Chief − ray')}</option>
      </select>
      <span>{t('除去','Remove')}</span>
      {['piston','tiltX','tiltY','defocus'].map(k=><label key={k}><input type="checkbox" checked={!!wave.remove?.includes(k)}
        onChange={e=>set(a=>{const modes=new Set(a.wavefront.remove??[]); if(e.target.checked)modes.add(k);else modes.delete(k);a.wavefront.remove=[...modes];})}/>{k}</label>)}
    </div>}
    <div className="sv-line sv-section">
      <label><input type="checkbox" checked={!!s.firstOrder} onChange={e=>set(a=>{
        if(e.target.checked){a.includeReference=true;a.firstOrder={azimuthRad:0};}
        else delete a.firstOrder;
      })}/>{t('一次光線写像','First-order ray map')}</label>
      {s.firstOrder&&<>
        <label>{t('方向 (rad)','Azimuth (rad)')}
          <NumberBox label={t('写像の方向 (rad)','Map azimuth (rad)')} value={s.firstOrder.azimuthRad}
            set={v=>set(a=>{a.firstOrder.azimuthRad=v;})}/></label>
        <button type="button" onClick={()=>set(a=>{a.firstOrder.azimuthRad=0;})}>X</button>
        <button type="button" onClick={()=>set(a=>{a.firstOrder.azimuthRad=Math.PI/2;})}>Y</button>
        <small>{t('主光線近傍の位置と方向勾配を像面まで追跡','Position and slope about the chief ray at the detector')}</small>
      </>}
    </div>
  </>;
}
