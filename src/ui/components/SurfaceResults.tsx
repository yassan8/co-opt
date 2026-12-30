import {useState} from 'react';
import {desktopKernels} from '../../desktop/ipc/kernel-runtime';
import {surfaceCsv} from '../../analysis/surface-csv.mjs';
import {display,useLabel,type Data} from './SurfaceControls';

import {surveyName} from './SurfaceChecks';

const metrics:Record<string,string>={
  'point.x':'X座標','point.y':'Y座標','point.z':'高さ Z',
  'normal.x':'単位法線 X','normal.y':'単位法線 Y','normal.z':'単位法線 Z',
  areaElement:'面積要素',slope:'傾き α',slopeSquared:'傾きの二乗',kappa1:'主曲率 κ₁',kappa2:'主曲率 κ₂',
  radius1:'主曲率半径 R₁',radius2:'主曲率半径 R₂',fitC:'近似球の曲率',fitVertex:'近似球の頂点 Z',
  areaMm2:'評価面積',piston:'平均高さ差（ピストン）',departureMeanSquare:'高さ差の平均二乗',
  departureRms:'高さ差 RMS',departurePV:'高さ差 PV',slopeMeanSquare:'面の傾きの平均二乗',
  slopeRms:'面の傾き RMS',normalAngleRms:'基準法線との差 RMS',sagMin:'最小サグ',sagMax:'最大サグ',
  departureMin:'最小高さ差',departureMax:'最大高さ差',maxSlope:'最大傾き',maxNormalAngle:'基準法線との差の最大値',
  maxAbsCurvature:'主曲率の最大絶対値',minAreaElement:'最小面積要素',centerThickness:'中心厚さ',
  minimumThickness:'最小軸方向厚さ',maximumThickness:'最大軸方向厚さ',minimumRimThickness:'最小コバ厚',maximumRimThickness:'最大コバ厚',
};

export async function saveOutput(data:Data,format:string) {
  const name='co-opt-'+data.conditions.op+'-'+data.conditions.requestSha256.slice(0,10)+'.'+format;
  const text=format==='csv'?'\uFEFF'+[...surfaceCsv(data)].join(''):JSON.stringify(data,null,2);
  return saveSurfaceFile(name,text,format);
}

export async function saveSurfaceFile(name:string,text:string,format:string) {
  if(desktopKernels()){
    const {saveTextFromNativeDialog}=await import('../../desktop/adapters/file');
    await saveTextFromNativeDialog(text,{defaultPath:name,filters:[{name:format.toUpperCase(),extensions:[format]}]});
    return;
  }
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([text],{type:format==='csv'?'text/csv;charset=utf-8':'application/json'}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),20000);
}
// Display only evaluated coordinates. A partially transmitted pupil is not
// interpolated across central obscurations or empty angular sectors.
function Edges({result}:{result:Data}) {
  const r=result.pupilRule,e=result.pupilBoundary;
  const lines=e?.intervals as Data[]|undefined;
  if(!lines?.length||!e.scannedSpokes)return null;
  if(e.rotationalSymmetry)return <>
    {lines.map((s,i)=><g key={i} stroke="currentColor" opacity=".65" fill="none" strokeWidth=".7">
      {s.rho[0]>0&&<circle r={64*s.rho[0]}/>}
      {s.rho[1]<1&&<circle r={64*s.rho[1]}/>}
    </g>)}
  </>;
  const path=lines.map(s=>{
    const angle=s.angleRad??(r.phaseRad+2*Math.PI*s.spoke/r.spokes);
    const x=64*Math.cos(angle),y=-64*Math.sin(angle);
    return 'M'+(x*s.rho[0])+','+(y*s.rho[0])+'L'+(x*s.rho[1])+','+(y*s.rho[1]);
  }).join(' ');
  return <path d={path} stroke="currentColor" opacity=".14" strokeWidth=".6" fill="none"/>;
}
function Spot({result,opd}:{result:Data;opd:boolean}) {
  const t=useLabel(),[alternate,toggle]=useState(false);
  const rays=result.rays as Data[];
  const switches=result.pupilBoundary?.apertureCrossings as Data[]|undefined;
  const wave=opd&&!!result.wavefront?.samples;
  const pupil=wave?!alternate:alternate;
  const pts=rays?.filter(p=>pupil||p.xyMm);
  if (!pts?.length)return null;
  const values=new Map<number,number>();
  let peak=0;
  if(wave)for(const s of result.wavefront.samples){
    values.set(s.id,s.residualWaves);
    peak=Math.max(peak,Math.abs(s.residualWaves));
  }
  const [x,y]=pupil?[0,0]:result.referenceMm;
  const xy=(p:Data)=>pupil?p.uv:p.xyMm;
  let extent=pupil?1:0;
  for(const p of pts)extent=Math.max(extent,Math.abs(xy(p)[0]-x),Math.abs(xy(p)[1]-y));
  const scale=64/(extent||1);
  const step=Math.max(1,Math.ceil(pts.length/4096));
  const label=pupil?(wave?t('残差OPD','Residual OPD'):t('瞳','Pupil')):t('スポット','Spot');
  const color=(id:number)=>{
    if(!wave||!pupil)return '#1764bd';
    const f=Math.max(-1,Math.min(1,(values.get(id)??0)/(peak||1)));
    return 'hsl('+(f<0?212:14)+' '+Math.round(82*Math.abs(f))+'% '+(68-28*Math.abs(f))+'%)';
  };
  return <div className="sv-spot">
    <button type="button" title={t('スポット / 瞳','Spot / pupil')} onClick={()=>toggle(!alternate)}>
      <svg viewBox="-74 -74 148 148" role="img" aria-label={label}>
        <path d="M-68,0 H68 M0,-68 V68" stroke="currentColor" opacity=".3" fill="none"/>
        {pupil&&<><circle r={64} stroke="currentColor" opacity=".5" fill="none"/>
          {result.pupilRule.innerRatio>0&&<circle r={64*result.pupilRule.innerRatio} stroke="currentColor" opacity=".5" fill="none"/>}
          <Edges result={result}/></>}
        {pts.filter((_,i)=>i%step===0).map(r=><circle key={r.id} cx={(xy(r)[0]-x)*scale} cy={-(xy(r)[1]-y)*scale}
          r={pts.length>512?1:wave&&pupil?2.8:2} fill={!r.xyMm?'#888':color(r.id)}>
          <title>{r.id+' · '+xy(r).map(display).join(', ')+' · w '+display(r.weight)+
            (values.has(r.id)?' · '+display(values.get(r.id))+' λ':'')+(!r.xyMm?' · '+t('遮蔽','Blocked'):'')}</title></circle>)}
        {pupil&&switches?.map((p,i)=><circle key={'cut-'+i} data-sv-switch=""
          cx={64*p.rho*Math.cos(p.angleRad)} cy={-64*p.rho*Math.sin(p.angleRad)}
          r="1.8" fill="white" stroke="currentColor" strokeWidth=".9">
          <title>{p.fromSurfaceId+' → '+p.toSurfaceId+' · '+display(p.angleRad*180/Math.PI)+'° · ρ '+display(p.rho)}</title>
        </circle>)}
      </svg>
      {pupil?(wave?<span className="sv-opd-key">{peak>0?<><b>−{Number(peak.toPrecision(3))}</b> λ <b>+{Number(peak.toPrecision(3))}</b></>:'0 λ'}</span>:t('瞳 ±1','Pupil ±1')):'±'+display(extent*1000)+' µm'}
      {step>1&&' · 1/'+step}
    </button>
  </div>;
}
function BoundaryReport({result:r}:{result:Data}){
  const t=useLabel(),b=r.pupilBoundary;
  if(!b)return null;
  const [min,max]=b.outerRangeMm;
  return <div data-sv-boundary>
    <div>{t('通過面積率','Clear area')}　{display(100*b.clearFraction)} %
      {!!b.limitingSurfaceIds.length&&<>　{t('制限面','Limited by')} {b.limitingSurfaceIds.join(', ')}</>}</div>
    <div>{t('通過区間の外側半径','Outer radii')}　{display(min)}{min!==max?' – '+display(max):''} mm</div>
    <div>{t('積分点','Integration points')} {r.pointCount}　{t('境界探索','Boundary probes')} {b.probes}
      {b.rotatedNodes>0&&<>　{t('回転で再利用','Rotated')} {b.rotatedNodes}</>}
      {b.reflectedNodes>0&&<>　{t('鏡映で再利用','Mirrored')} {b.reflectedNodes}</>}</div>
    {b.arcCount>0&&<div title={b.samplesPerArc?.join(' / ')}>
      {t('方位の分割区間','Angular intervals')} {b.arcCount}
      {!!b.apertureCrossings?.length&&<>　{t('○ 制限面の切替','○ Aperture changes')} {b.apertureCrossings.length}</>}
    </div>}
    {(b.emptySpokes>0||b.maxIntervalsPerSpoke>1)&&<div>{t('通過なし','Empty spokes')} {b.emptySpokes} / {r.pupilRule.spokes}　
      {t('最大区間数','Max. intervals')} {b.maxIntervalsPerSpoke}</div>}
  </div>;
}
export function SurfaceResults({data,take,fail,opd=false}:{data:Data;opd?:boolean;take?:()=>void;fail:(s:string)=>void}) {
  const t=useLabel();
  const outer=data.result,r=outer.result??outer,rows=r.rows as Data[]|undefined,columns=r.gradient?.columns??[];
  const op=data.conditions.op;
  const survey=['manufacturing','thickness','localGeometry'].includes(op);
  const label=(key:string)=>survey&&Object.prototype.hasOwnProperty.call(metrics,key)?t(metrics[key],key):key;
  const conv=outer.convergence??r.convergence;
  const save=(format:string)=>saveOutput(data,format).catch(e=>fail(String(e)));
  return <>
    <div className="sv-line sv-result-tools">
      <strong>{data.conditions.backend==='native-rust'?'Native Rust':'Rust-WASM'} · FP64</strong>
      <span title={op}>{survey?surveyName(op,t):data.conditions.op==='traceWithJacobian'?t('光線追跡','Ray trace'):
        data.conditions.op==='checkConvergence'?t('収束確認','Convergence'):
        data.conditions.op==='optimize'?t('最適化','Optimization'):t('面形状','Surface')}</span>
      <small title={'SHA-256 · '+data.conditions.requestSha256}>ID {data.conditions.requestSha256.slice(0,10)}</small>
      <button type="button" onClick={()=>save('json')}>JSON</button>
      {!!rows?.length&&<button type="button" onClick={()=>save('csv')}>CSV</button>}
    </div>
    {r.pointCount!=null&&<div className="sv-summary"><Spot result={r} opd={opd}/>
      <div>
        <div>{t('スポット RMS','Spot RMS')}　<strong data-sv-spot>{display(r.spotRmsUm)} µm</strong></div>
        {r.waveRms!=null&&<div>{t('波面 RMS','Wave RMS')}　<strong>{display(r.waveRms)} λ</strong></div>}
        <div>{t('透過率','Throughput')}　{display(100*r.throughput)} %　{display(r.passedWeight)} / {display(r.inputWeight)}</div>
        <BoundaryReport result={r}/>
        <div>{r.pupilBoundary?t('積分点の通過 / 遮蔽 / 失敗','Nodes passed / blocked / failed'):t('通過 / 遮蔽 / 失敗','Pass / blocked / failed')}　{r.passed} / {r.blocked} / {r.failed}</div>
        <div>{r.pupilRule.rings} × {r.pupilRule.spokes}　{t('補助','Aux.')} {r.auxiliaryCount}　{display(r.wavelengthNm)} nm</div>
        <small>{t('図を押すと瞳とスポットを切替','Click plot to toggle pupil / spot.')}</small>
      </div>
    </div>}
    {r.firstOrder?.valid&&<details open>
      <summary>{t('一次光線写像','First-order ray map')} · {display(r.firstOrder.azimuthRad)} rad</summary>
      <table><thead><tr><th>{t('出力方向','Output direction')}</th><th>A</th><th>B (mm)</th><th>C (mm⁻¹)</th><th>D</th></tr></thead>
        <tbody>{['along','across'].map((k,i)=><tr key={k}>
          <th>{i?t('直交方向','Across'):t('指定方向','Along')}</th>
          {r.firstOrder[k].flat().map((v,j)=><td key={j} title={String(v)}>{display(v)}</td>)}
        </tr>)}</tbody>
      </table>
    </details>}
    {outer.decision&&<div className="sv-line sv-section">
      <strong>{outer.decision==='verifiedCandidate'?t('検証済み候補','Verified candidate'):t('判定保留','Hold')}</strong>
      <span>{t('採択','Accepted')} {outer.accepted} / {outer.iterations}　{display(outer.initialCost)} → {display(outer.cost)}</span>
      {take&&outer.decision==='verifiedCandidate'&&outer.accepted>0&&<button type="button" onClick={take}>{t('候補を編集画面に反映','Use candidate in draft')}</button>}
    </div>}
    {conv&&<details open={conv.status!=='converged'}>
      <summary>{t('収束確認','Convergence')} · {conv.status}</summary>
      {conv.tests.map(q=><p key={q.test}>{q.test} · {q.within?'OK':t('保留','Hold')} {q.issue?.message}
        {q.metrics?.map(m=><span key={m.id}>　{m.id} Δ {display(m.absoluteDelta)} / {display(m.tolerance)} {m.unit}</span>)}</p>)}
    </details>}
    {r.extrema?.estimated&&<details><summary>{t('推定極値','Estimated extrema')} · {r.extrema.evaluations}</summary>
      {Object.entries(r.extrema.metrics).map(([key,a]:[string,Data])=><p key={key} title={key}>{label(key)}　XY {a.xyMm.map(display).join(', ')} mm　Δ {display(a.gridDelta)} {a.unit} {a.tied?' · tie':''} {a.limitReached?' · limit':''}</p>)}
    </details>}
    {(r.warnings??[]).map((w,i)=><p key={i}>{String(w)}</p>)}
    {(rows||r.parameters)&&<div className="sv-scroll">
      <table><thead><tr><th>{survey?t('測定値','Metric'):t('評価ID','Metric ID')}</th><th>{t('値','Value')}</th><th>{t('単位','Unit')}</th>
        {columns.map((v,i)=><th key={i} title={v.method}>{v.id}<br/>{v.method} · {r.gradient.direction?'Jv':r.gradient.units[i]}</th>)}
        <th>{t('診断','Status')}</th></tr></thead>
        <tbody>{(rows??r.parameters).map(q=><tr key={q.id}>
          <th title={q.id}>{label(q.id)}</th><td title={String(q.value)}>{display(q.value)}</td><td>{q.unit}</td>
          {q.derivatives?.map((v,i)=><td key={i} title={v==null?q.issue?.message??columns[i].issue?.message:String(v)}>{display(v)}</td>)}
          <td title={q.issue?.message}>{q.issue?.code??(q.fixed?t('固定','Fixed'):'')}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {r.principalRadii?.map((a,i)=>a.state!=='finite'&&<p key={i}>R{i+1} · {a.state==='infinite'?t('無限大','infinite'):a.state==='undefined'?t('未定義','undefined'):a.state}</p>)}
  </>;
}
