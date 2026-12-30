import {useState} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {fmt,saveCsv} from '../physical/model';
import {Raster,Choice} from '../physical/Controls';
import {RayDiagram} from './RayDiagram';
import {binRows} from './model';

const fixed=(v:number,n=4)=>Number.isFinite(v)?v.toFixed(n):'—';
const pct=(v:number,n=4)=>Number.isFinite(v)?fixed(v*100,n)+'%':'—';
export const names=(t:ReturnType<typeof useLabel>)=>({
  open:t('鏡筒なし','Open'),barrel:t('鏡筒のみ','Barrel'),baffled:t('鏡筒＋遮光板','Barrel + baffles')
});
type Props={report:Data;apply:(z:number,r:number)=>void;roi:number};
export function Comparison({report,id,choose}:{report:Data;id:string;choose:(s:string)=>void}){
  const t=useLabel(),label=names(t),[,b,a]=report.cases;
  return <>
    <div className="cl-scroll">
      <table className="cl-main-table" aria-label={t('受光効率の比較','Efficiency comparison')}>
        <thead><tr><th>{t('条件','Case')}</th><th>{t('受光量','Received')} <small>mW</small></th>
          <th>{t('受光効率','Efficiency')}</th><th>{t('直達効率','Direct')}</th>
          <th>{t('反射迷光','Stray')} <small>µW</small></th><th>{t('迷光比','Stray share')}</th>
          <th>{t('均斉度','Uniformity')}</th></tr></thead>
        <tbody>{report.cases.map((r:Data)=><tr key={r.id} data-case={r.id} className={id===r.id?'is-selected':''}
          onClick={()=>choose(r.id)}>
          <td><button aria-pressed={id===r.id}>{label[r.id]}</button></td>
          <td>{fixed(r.receivedMw,6)}</td><td>{pct(r.efficiency)}</td><td>{pct(r.directEfficiency)}</td>
          <td>{fixed(r.strayMw*1e3)}</td><td>{pct(r.strayFraction)}</td><td>{pct(r.sensor.uniformity,2)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {a&&<div className="cl-change">
      <span>{t('遮光板の効果','Baffle effect')}</span>
      <span>{b.strayMw>0?<>{t('迷光低減','Stray reduction')} <b>{pct(1-a.strayMw/b.strayMw,2)}</b></>:
        t('鏡筒単体の反射迷光はゼロ','No stray power in the barrel alone')}</span>
      <span>{t('直達効率の低下','Direct loss')} <b>{fixed((b.directEfficiency-a.directEfficiency)*100)} {t('ポイント','pp')}</b></span>
      <span>{t('受光量の差','Received Δ')} <b>{fmt((a.receivedMw-b.receivedMw)*1e3)} µW</b></span>
    </div>}
  </>;
}
export function Maps({report,roi}:{report:Data;roi:number}){
  const t=useLabel(),labels=names(t);
  const [channel,set]=useState('stray');
  const max=Math.max(...report.cases.map((r:Data)=>r.maps[channel].reduce((a:number,b:number)=>Math.max(a,b),0)));
  return <div className="cl-maps">
    <div className="cl-tools"><Choice label={t('放射照度','Irradiance')} value={channel} set={set} items={[
      ['total',t('合計','Total')],['direct',t('直達光','Direct')],['stray',t('反射迷光','Stray')]]}/>
      <span>{t('全条件共通','Shared scale')} · 0 – {fmt(max,5)} W/m²</span></div>
    <div className="cl-map-grid">{report.cases.map((r:Data)=><section key={r.id}>
      <header className="cl-tools"><strong>{labels[r.id]}</strong><button onClick={()=>saveCsv('co-light-'+r.id,binRows(r))} className="cl-end"
        aria-label={labels[r.id]+' CSV'}>CSV</button></header>
      <Raster values={r.maps[channel]} scaleMax={max} nx={r.sensor.binsX} ny={r.sensor.binsY} roi={roi}
        width={r.sensor.widthMm} height={r.sensor.heightMm} units="mm" label="W/m²"/>
    </section>)}</div>
  </div>;
}
export function Budget({report}:{report:Data}){
  const t=useLabel(),namesById=names(t);
  const keys=[
    ['inputMw',t('光源','Source')],['upstreamLossMw',t('レンズまでの損失','Upstream loss')],['toHousingMw',t('レンズ出射','At lens exit')],
    ['directMw',t('直達受光','Direct at sensor')],['strayMw',t('反射迷光','Stray at sensor')],['scatteredStrayMw',t('　うち散乱','Of which scattered')],
    ['entranceBlockedMw',t('鏡筒入口で遮光','Entrance stop')],['wallAbsorbedMw',t('内壁吸収','Wall absorption')],
    ['baffleAbsorbedMw',t('遮光板吸収','Baffle absorption')],['returnedMw',t('レンズ側へ戻る','Return to lens')],['outsideSensorMw',t('受光範囲・角度外','Outside area / angle')],
    ['truncatedMw',t('打切り残量','Truncated')],['balanceErrorMw',t('収支誤差','Imbalance')],
    ['wallHits',t('内壁衝突回数','Wall hits')],['baffleHits',t('遮光板衝突回数','Plate hits')],['strayCount',t('受光した迷光の本数','Stray rays')],
    ['directCount',t('直達光の本数','Direct rays')]];
  return <div className="cl-scroll"><table>
    <thead><tr><th>{t('項目','Measure')}</th>{report.cases.map((r:Data)=><th key={r.id}>{namesById[r.id]}</th>)}</tr></thead>
    <tbody>{keys.map(([key,label])=><tr key={key}><td>{label}{key.endsWith('Mw')?' (mW)':''}</td>
      {report.cases.map((r:Data)=><td key={r.id}>{key.endsWith('Mw')?fmt(r[key],8):r[key]}</td>)}</tr>)}</tbody>
  </table></div>;
}
export function Spectral({report}:{report:Data}){
  const t=useLabel(),label=names(t);
  return <div className="cl-scroll"><table>
    <thead><tr><th>{t('条件','Case')}</th><th>nm</th><th>{t('入射','Input')} mW</th><th>{t('直達','Direct')} mW</th>
      <th>{t('迷光','Stray')} µW</th><th>{t('受光効率','Efficiency')}</th><th>{t('迷光比','Stray share')}</th></tr></thead>
    <tbody>{report.cases.flatMap((r:Data)=>r.spectrum.map((q:Data,i:number)=><tr key={r.id+i}>
      <td>{label[r.id]}</td><td>{q.wavelengthNm}</td><td>{fmt(q.inputMw)}</td><td>{fmt(q.directMw)}</td>
      <td>{fmt(q.strayMw*1000)}</td><td>{pct(q.efficiency)}</td><td>{pct(q.strayFraction)}</td>
    </tr>))}</tbody>
  </table></div>;
}
export function Scan({report,apply}:Pick<Props,'report'|'apply'>){
  const t=useLabel(),s=report.baffleScan,best=s.rows[s.bestIndex];
  const rows:Data[]=[...s.rows].sort((a,b)=>Number(b.withinLimit)-Number(a.withinLimit)||a.strayMw-b.strayMw||a.directLossPp-b.directLossPp);
  if(best)rows.unshift(...rows.splice(rows.indexOf(best),1));
  const columns=['zMm','radiusMm','wallRadiusMm','strayMw','strayReduction','directLossPp','efficiency','withinLimit'];
  return <div className="cl-scan">
    <header className="cl-tools"><strong>{t('完全吸収の遮光板 1 枚','Single black baffle')}</strong>
      <span>{t('有効','Valid')} {rows.length} · {t('鏡筒外','Excluded')} {s.skipped}</span>
      <button onClick={()=>saveCsv('co-light-scan',[columns,...rows.map(r=>columns.map(k=>r[k]))])} className="cl-end">CSV</button>
    </header>
    <p>{t('鏡筒単体からの直達効率低下','Direct loss vs. barrel')} ≤ {s.maxDirectLossPp} {t('ポイント','pp')} · {best?
      t('先頭が迷光最小の候補です。置換後に再追跡します。','Lowest stray first. Replacing all plates retraces the model.'):
      t('上限内で迷光を減らせる候補はありません。','No trial reduces stray power within the limit.')}</p>
    <div className="cl-scroll"><table><thead><tr><th>Z (mm)</th><th>{t('半径','Radius')} mm</th>
      <th>{t('迷光','Stray')} µW</th><th>{t('低減率','Reduction')}</th><th>{t('直達低下','Direct loss')} pp</th>
      <th>{t('受光効率','Efficiency')}</th><th>{t('全遮光板','All plates')}</th></tr></thead>
      <tbody>{rows.map((r,i)=><tr key={i} className={r===best?'is-selected':''}><td>{r.zMm}</td><td>{r.radiusMm}</td>
        <td>{fixed(r.strayMw*1e3)}</td><td>{pct(r.strayReduction,2)}</td><td>{fixed(r.directLossPp,5)}</td>
        <td>{pct(r.efficiency)}</td><td>{r.withinLimit?<button onClick={()=>apply(r.zMm,r.radiusMm)}>{t('置換して追跡','Replace & trace')}</button>:t('上限超過','Above limit')}</td>
      </tr>)}</tbody>
    </table></div>
  </div>;
}
export function Definitions(){
  const t=useLabel();
  return <>
      <p>{t('最終面を出た光線のうち、内壁・遮光板で1回以上反射または散乱して受光した成分を迷光とします。レンズ内ゴースト、戻り光の再入射、回折による広がりは含みません。',
      'Stray power here reaches the sensor after at least one wall or baffle interaction. No lens ghosts, re-entry or diffraction spreading.')}</p>
      <p>{t('受光効率は受光量 ÷ 光源の全光束、直達効率は直達受光量 ÷ 全光束、迷光比は迷光 ÷ 受光量、均斉度はセンサーの集計範囲での最小放射照度 ÷ 平均です。',
      'Efficiency and direct efficiency use total emitted power. Stray share uses received power. Uniformity is minimum / mean irradiance in the ROI.')}</p>
  </>;
}

export default function Results({report,roi,apply}:Props){
  const t=useLabel(),[id,select]=useState(report.cases[report.cases.length-1].id);
  const [tab,open]=useState(report.baffleScan?'scan':'map');
  const selected=report.cases.find((r:Data)=>r.id===id)??report.cases[0];
  const tabs=[['map',t('受光分布','Irradiance')],['power',t('光量収支','Power budget')],['spectrum',t('波長別','Spectrum')]];
  if(report.baffleScan)tabs.push(['scan',t('遮光板の候補','Candidates')]);
  return <div className="cl-report">
    <Comparison report={report} id={selected.id} choose={select}/>
    {report.cases.some((r:Data)=>r.truncatedMw>0||r.returnedMw>0)&&<p className="cl-warning">
      {t('戻り光または打切り残量があります。光量収支を確認してください。','Check the budget for returned or truncated power.')}</p>}
    <RayDiagram report={report} selected={selected}/>
    <div className="cl-tabs">{tabs.map(([k,label])=><button key={k} aria-pressed={tab===k} onClick={()=>open(k)}>{label}</button>)}</div>
    {tab==='map'?<Maps report={report} roi={roi}/>:tab==='power'?<Budget report={report}/>:tab==='spectrum'?<Spectral report={report}/>:<Scan report={report} apply={apply}/>}
    <details className="cl-notes"><summary>{t('計算の範囲と指標','Scope and definitions')}</summary>
      <Definitions/>
    </details>
  </div>;
}
