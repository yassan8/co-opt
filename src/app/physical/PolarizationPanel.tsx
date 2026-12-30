import {FitControls} from './FitControls';
import {useState} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Block,Choice,Fields,Metrics,Tick,colors} from './Controls';
import {openOptics} from './tools';
import {fmt,newPlate,percent,saveCsv,type PanelProps} from './model';

export function PolarReadout({p}:{p?:Data}){
  const t=useLabel();
  if(!p)return null;
  const phase=p.ellipticityDeg??0,azimuth=p.azimuthDeg??0;
  const ratio=Math.tan(Math.abs(phase)*Math.PI/180);
  return <div className="po-polar">
    <svg viewBox="-60 -60 120 120" role="img" aria-label={t('偏光楕円','Polarization ellipse')}>
      <circle r="46" stroke="currentColor" opacity=".2" fill="none"/>
      <path d="M-51 0 H51 M0 -51 V51" stroke="currentColor" opacity=".4" fill="none"/>
      <text x="48" y="-5">X</text><text x="4" y="-47">Y</text>
      {p.dop>1e-10&&<g transform={'rotate('+(-azimuth)+')'}>
        {ratio>1e-4?<ellipse rx="46" ry={46*ratio} fill="none" strokeWidth="2.1" stroke={colors[0]}/>:
          <path d="M-46 0 H46" stroke={colors[0]} strokeWidth="2.1"/>}
        {ratio>.02&&<path d={phase>0?'M42 3 L46 -4 L50 3Z':'M42 -3 L46 4 L50 -3Z'} fill={colors[0]}/>}
      </g>}
    </svg>
    <div><Metrics rows={[[t('偏光度','DoP'),percent(p.dop)],[t('直線偏光度','DoLP'),percent(p.dolp)],
      [t('方位角','Azimuth'),fmt(p.azimuthDeg)+'°'],[t('楕円率角','Ellipticity'),fmt(p.ellipticityDeg)+'°']]}/>
      <p>I, Q, U, V = ({p.stokes.map((x:number)=>fmt(x,5)).join(', ')})</p></div>
  </div>;
}
export function PlatePanel({source,index,changeFace,wavelength}:PanelProps) {
  const t=useLabel(),plate=source.rows[index].physical?.plate;
  const update=(patch:Data)=>changeFace({plate:{...plate,...patch}});
  const settings=([[t('直線偏光板','Polarizer'),newPlate()],
    [t('1/4 波長板','Quarter-wave'),{...newPlate(),perpendicular:1,retardanceDeg:90,referenceNm:wavelength}],
    [t('1/2 波長板','Half-wave'),{...newPlate(),perpendicular:1,retardanceDeg:180,referenceNm:wavelength}]] as const);
  return (
  <Block title={t('面上の偏光素子','Polarizing element')} tools={<button disabled={!plate} onClick={()=>changeFace({plate:null})}>
    {t('素子を外す','Remove')}</button>}>
    <div className="po-tools">{settings.map(([name,value])=><button key={name} onClick={()=>changeFace({plate:value})}>{name}</button>)}</div>
    {plate&&<>
      <Fields values={plate} update={update} fields={[[ 'axisDeg',t('主軸角','Axis'),'°'],['retardanceDeg',t('位相差','Retardance'),'°'],
        ['parallel',t('主軸透過率','T ∥')],['perpendicular',t('直交透過率','T ⊥')]]}/>
      <Tick label={t('光路差一定で波長換算','Constant optical path difference')} on={plate.referenceNm!=null}
        set={on=>update({referenceNm:on?wavelength:undefined})}/>
      <FitControls face={source.rows[index]?.physical} kind="plate" changeFace={changeFace}/>
      {plate.referenceNm!=null&&<Fields values={plate} update={update} fields={[[ 'referenceNm',t('基準波長','Reference'),'nm']]}/>}
    </>}
    <p>{t('主軸は面の局所 X 基準です。膜と回折による方向変化の後に適用します。','Axis from local X. The element acts on the outgoing wave after the interface.')}</p>
  </Block>
  );
}

export function PolarizationPanel({source,change,trace,traceNow,busy}:PanelProps) {
  const t=useLabel(),a=source.config.physicalOptics;
  const [line,select]=useState(0);
  const i=Math.min(line,Math.max(0,(trace?.probes?.length??1)-1)),p=trace?.probes?.[i];
  const probe=a.probe;
  const save=()=>saveCsv('polarization',[
    ['wavelength_nm','surface','theta_deg','x_mm','y_mm','Rs','Rp','Ts','Tp','delta_deg','I','Q','U','V','m','eta',
      'Jxx_re','Jxx_im','Jxy_re','Jxy_im','Jyx_re','Jyx_im','Jyy_re','Jyy_im'],
    ...trace!.probes.flatMap((p:Data,i:number)=>p.surfaces?.map((r:Data)=>[trace!.spectrum[i].wavelengthNm,r.surfaceId,r.angleDeg,
      r.localMm[0],r.localMm[1],r.rs,r.rp,r.ts,r.tp,r.deltaDeg,...r.stokes,r.order,r.efficiency,...r.jones.flat(2)])??[])
  ]);
  return <div className="po-split po-polar-view">
    <div>
      <p>{t('入射偏光','Input polarization')} [I, Q, U, V] = {a.emitter.stokes.join(', ')}</p>
      <button onClick={()=>openOptics('emitter')}>{t('光源配置','Source placement')}</button>
      <Block title={t('指定光線','Probe ray')} tools={<button disabled={busy} onClick={traceNow}>{t('追跡','Trace')}</button>}>
        <Fields values={{u:probe[0],v:probe[1]}} fields={[[ 'u','u'],['v','v']]} update={p=>change(d=>{
          d.settings.probe=[p.u??probe[0],p.v??probe[1]];
        })}/>
        <p>{a.emitter.mode==='pupil'?t('正規化瞳座標','Normalized pupil'):a.emitter.mode==='projection'?
          t('中央に最も近い発光点からの光線','From the nearest lit point to the center'):
          t('発光面中央からの配光座標','Angular coordinates from emitter center')} · u² + v² ≤ 1</p>
      </Block>
    </div>
    <div>
      {!trace?<p>{t('［追跡］で面ごとの偏光状態とセンサーでの合成値を表示します。','Trace to inspect the per-face polarization and detector sum.')}</p>:<>
        <Block title={t('指定光線の偏光','Probe polarization')} tools={<Choice label="λ (nm)" value={i} set={v=>select(+v)}
          items={trace.spectrum.map((s:Data,i:number)=>[String(i),fmt(s.wavelengthNm)])}/>}>
          {p?.issue?<p role="alert">{p.issue.code} · {p.issue.surfaceId} {p.issue.message}</p>:<>
            <PolarReadout p={p?.polarization}/>
            <div className="po-jones"><strong>Jones</strong><table><tbody>{p?.jones.map((row:number[][],i:number)=><tr key={i}>
              {row.map(([r,s],j)=><td key={j}>{fmt(r,5)} {s<0?'−':'+'} {fmt(Math.abs(s),5)}i</td>)}</tr>)}</tbody></table></div>
          </>}
        </Block>
        {p?.surfaces&&<Block title={t('面通過後のストークス量','Stokes after each face')} tools={<button onClick={save}>CSV</button>}>
          <div className="po-scroll"><table><thead><tr><th>{t('面','Face')}</th><th>θ (°)</th><th>I</th><th>Q</th><th>U</th><th>V</th><th>Rₛ</th><th>Rₚ</th><th>Δ (°)</th></tr></thead>
            <tbody>{p.surfaces.map((r:Data,i:number)=><tr key={i}><td title={r.surfaceId}><button onClick={()=>openOptics('plate',i+1)}>S{i+1}</button></td>
              <td>{fmt(r.angleDeg,4)}</td>{r.stokes.map((v:number,j:number)=><td key={j}>{fmt(v,4)}</td>)}<td>{fmt(r.rs,4)}</td><td>{fmt(r.rp,4)}</td><td>{fmt(r.deltaDeg,4)}</td></tr>)}</tbody>
          </table></div>
        </Block>}
        <Block title={t('センサー全体・全波長の和','Sensor sum, all wavelengths')}>
          <PolarReadout p={trace.sensor.polarization}/>
          <p>{t('受光量は mW。指定光線は入射強度 1 を基準に表示します。','Received quantities in mW. The probe uses unit incident intensity.')}</p>
        </Block>
      </>}
    </div>
  </div>;
}
