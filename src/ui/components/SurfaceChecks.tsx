import {surfaceKey} from '../../analysis/surface-contract.mjs';
import {NumberBox,useLabel,type Controls,type Data} from './SurfaceControls';

import {SurveyEquation} from './SurfaceEquation';

const surveyNames:Record<string,[string,string]>={
  localGeometry:['指定点の法線・主曲率','Normal and principal curvatures at a point'],
  manufacturing:['基準面からの高さの差','Height relative to a reference'],
  thickness:['2面間の軸方向厚さ','Axial thickness between surfaces'],
};
export function surveyName(kind:string,t:ReturnType<typeof useLabel>) {
  return Object.prototype.hasOwnProperty.call(surveyNames,kind)?t(...surveyNames[kind]):kind;
}

export function currentCheck(ctx:Controls,rows:Data[]) {
  const s=ctx.settings.editor.surveys?.[ctx.id]??{};
  const kind=s.kind??'manufacturing';
  const domain={kind:'effective',outerRadiusMm:ctx.radius,innerRadiusMm:0,measure:'projected',...s.domain};
  if (kind==='localGeometry') return {kind,surfaceId:ctx.id,...(s.uv&&ctx.shape.kind==='nurbsPatch'?{uv:s.uv}:{xyMm:s.xyMm??[0,0]})};
  if (kind==='thickness') {
    const next=ctx.index<rows.length-2?ctx.index+1:ctx.index-1;
    return {kind,frontId:ctx.id,backId:s.backId??(next>0?surfaceKey(rows[next],next):undefined),domain:{...domain,measure:'projected'},extrema:true};
  }
  const reference=(ctx.shape.kind==='nurbsPatch'&&s.reference?.kind==='base'?undefined:s.reference)??(ctx.shape.kind==='nurbsPatch'?{kind:'fitSphere',variables:['c','vertexMm']}:{kind:'base'});
  return {kind,surfaceId:ctx.id,domain,reference,removePiston:s.removePiston??true,extrema:s.extrema??true};
}

export function SurveyPanel({ctx,rows}:{ctx:Controls;rows:Data[]}) {
  const t=useLabel(),check:Data=currentCheck(ctx,rows);
  const patch=(fn:(s:Data)=>void)=>ctx.update(d=>{
    const surveys=d.settings.editor.surveys??={};
    const s=surveys[ctx.id]??={};
    fn(s);
  });
  const {domain,kind,reference}=check;
  const measures=['localGeometry','manufacturing','thickness'];
  return <>
    <p className="sv-check-note">{t('設計値で計算します。製造誤差が結像に及ぼす影響は公差解析で調べます。',
      'Inspect the nominal geometry. Tolerance analysis studies how manufacturing errors affect imaging.')}</p>
    <div className="sv-line">
      <label>{t('測定項目','Measure')}
        <select value={kind} onChange={e=>patch(a=>{a.kind=e.target.value;})}>
          {measures.map(k=><option key={k} value={k}>{surveyName(k,t)}</option>)}
        </select>
      </label>
      {kind==='thickness'&&<label>{t('後面','Back surface')}
        <select value={check.backId??''} onChange={e=>patch(a=>{a.backId=e.target.value;})}>
          {rows.slice(1,-1).map((r,i)=>i+1===ctx.index?null:<option key={i} value={surfaceKey(r,i+1)}>S{i+1} · {r.comment}</option>)}
        </select>
      </label>}
      {kind==='localGeometry'&&ctx.shape.kind==='nurbsPatch'&&<label>
        <input type="checkbox" checked={!!check.uv} onChange={e=>patch(a=>{if(e.target.checked)a.uv=[.5,.5];else delete a.uv;})}/>UV</label>}
    </div>
    <SurveyEquation check={check}/>
    <p className="sv-check-note">{kind==='localGeometry'?
      t('指定点の単位法線 n、Z軸に対する傾き α、符号付き主曲率 κ と曲率半径 R を求めます。',
        'At the selected point, find unit normal n, tilt α to Z, signed principal curvatures κ and radii R.'):
      kind==='thickness'?
      t('共通のZ方向に測った符号付きの厚さです。両面の最初の交点を使うため、最短距離とは異なります。',
        'Signed difference of the first intersection heights along common Z. This can differ from the shortest distance.'):
      check.removePiston?t('基準面との高さの差 d から面積加重平均を引いてRMSを求めます。傾きは面自体の値です。',
        'Subtract the area-weighted mean of the height difference d for RMS. Slope refers to the surface itself.'):
      t('基準面との高さの差 d をそのまま面積加重してRMSを求めます。傾きは面自体の値です。',
        'Compute the area-weighted RMS of the full height difference d. Slope refers to the surface itself.')}</p>
    {kind==='localGeometry'?<div className="sv-line">
      {(check.uv?['u','v']:['x (mm)','y (mm)']).map((k,i)=>{
        const key=check.uv?'uv':'xyMm';
        return <label key={k}>{k}<NumberBox label={k} value={check[key][i]}
          set={v=>patch(a=>{a[key]=[...check[key]];a[key][i]=v;})}/></label>;
      })}
    </div>:<>
      <div className="sv-line sv-section">
        <label>{t('領域','Domain')}<select value={domain.kind} onChange={e=>patch(a=>{a.domain={...domain,kind:e.target.value};})}>
          <option value="effective">{t('有効開口','Clear aperture')}</option><option value="mechanical">{t('機械外形','Mechanical')}</option>
        </select></label>
        {['outerRadiusMm','innerRadiusMm'].map((k,i)=>{
          const label=i?t('内半径 (mm)','Inner (mm)'):t('外半径 (mm)','Outer (mm)');
          return <label key={k}>{label}<NumberBox label={label} value={domain[k]} set={v=>patch(a=>{a.domain={...domain,[k]:v};})}/></label>;
        })}
        {kind==='manufacturing'&&<select aria-label={t('面積','Area')} value={domain.measure}
          onChange={e=>patch(a=>{a.domain={...domain,measure:e.target.value};})}>
          <option value="projected">{t('投影面積','Projected area')}</option><option value="actual">{t('実面積','Actual area')}</option>
        </select>}
      </div>
      {kind==='manufacturing'&&<div className="sv-line">
        <label>{t('基準面','Reference')}<select value={reference.kind} onChange={e=>patch(a=>{
          const key=e.target.value;
          a.reference=key==='fitSphere'?{kind:key,variables:['c','vertexMm']}:key==='base'?{kind:key}:
            {kind:key,c:0,...(key==='conic'?{k:0}:{}),vertexMm:0};
        })}>
          {ctx.shape.kind!=='nurbsPatch'&&<option value="base">{t('基底面','Base')}</option>}
          <option value="fitSphere">{t('球を再フィット','Refit sphere')}</option>
          <option value="sphere">{t('指定球','Fixed sphere')}</option><option value="conic">{t('指定円錐','Fixed conic')}</option>
        </select></label>
        {['c','k','vertexMm'].filter(k=>k in reference).map(k=><label key={k}>{k}<NumberBox label={k} value={reference[k]} set={v=>patch(a=>{a.reference={...reference,[k]:v};})}/></label>)}
        <label><input type="checkbox" checked={check.removePiston} onChange={e=>patch(a=>{a.removePiston=e.target.checked;})}/>{t('ピストン除去','Remove piston')}</label>
        <label><input type="checkbox" checked={check.extrema} onChange={e=>patch(a=>{a.extrema=e.target.checked;})}/>{t('極値の推定','Estimate extrema')}</label>
      </div>}
      {check.extrema&&<p className="sv-check-note">{t('最大・最小値は格子点や外周の標本から推定します。','Extrema are estimates from grid and rim samples.')}</p>}
    </>}
    <div className="sv-line sv-section">
      <button type="button" onClick={()=>ctx.update(d=>{
        const list=d.settings.checks??=[];
        let n=1;
        while(list.some(c=>c.id==='g'+n)) n++;
        list.push({id:'g'+n,...check});
      })}>{t('この条件を評価項目に追加','Add this check to the objective')}</button>
    </div>
    {(ctx.settings.checks??[]).map((a,i)=><div key={a.id} className="sv-line">
      <code>check.{a.id}</code> {surveyName(a.kind,t)} · {a.surfaceId??a.frontId}
      <button type="button" onClick={()=>ctx.update(d=>d.settings.checks.splice(i,1))}>{t('削除','Remove')}</button>
    </div>)}
  </>;
}

export function AnalysisGradient({ctx}:{ctx:Controls}) {
  const t=useLabel();
  return (
    <div className="sv-line">
      <label>{t('解析時の微分','Analysis gradient')}
        <select value={ctx.settings.editor.method} onChange={e=>ctx.update(d=>{d.settings.editor.method=e.target.value;})}>
          <option value="adRequired">{t('前進モードAD','Forward AD')}</option><option value="auto">Auto</option>
          <option value="finiteDifferenceCheck">{t('中心差分で検算','Central difference check')}</option>
          <option value="valueOnly">{t('値のみ','Values only')}</option>
        </select>
      </label>
      <small>{t('面係数だけの最適化は前進モードADを使用します。','The coefficient-only study uses forward AD.')}</small>
    </div>
  );
}
export function CoefficientTargets({ctx}:{ctx:Controls}) {
  const t=useLabel(),o=ctx.settings.optimization;
  const patch=(fn:(v:Data)=>void)=>ctx.update(d=>fn(d.settings.optimization));
  const labels=[t('目標','Target'),t('以下','Upper'),t('以上','Lower')];
  const kinds=['target','upper','lower'];
  const names=new Map([
    ['spotRmsUm',t('スポット RMS (µm)','Spot RMS (µm)')],
    ['spotMeanSquareUm2',t('スポット平均二乗 (µm²)','Mean square spot (µm²)')],
    ['throughput',t('瞳の通過率 (0～1)','Pupil throughput (0–1)')],
    ['waveRms',t('波面 RMS (λ)','Wavefront RMS (λ)')],
  ]);
  const metrics=(ctx.settings.checks??[]).flatMap(c=>{
    const names=c.kind==='thickness'?['centerThickness','minimumThickness','maximumThickness']:
      c.kind==='localGeometry'?['point.z','slope','kappa1','kappa2']:['departureRms','departurePV','slopeRms'];
    return names.map(k=>'check.'+c.id+'.'+k);
  });
  return <>
    <p>{t('［KKT-SQP（面係数の試算）］の専用条件です。変数と上下限は拡張データエディタ、視野と波長は［設定］→［瞳のガウス求積］で指定します。',
      'These targets apply only to KKT-SQP (coefficient trial). Set V and bounds in the extended editor. Choose the field and wavelength in Settings → Pupil quadrature.')}</p>
    <div className="sv-line">
      <label>{t('瞳の通過率の下限 (%)','Minimum pupil throughput (%)')}
        <NumberBox label={t('瞳の通過率の下限 (%)','Minimum pupil throughput (%)')} value={100*(o.minimumThroughput??0)}
          set={v=>patch(a=>{a.minimumThroughput=v/100;})} compact/>
      </label>
      <small>{t('0 で無効。周辺光線を遮ってスポットを小さく見せる候補を除きます。例えば 90 なら瞳の重みの 90% 以上を通します。',
        '0 disables this limit. For example, 90 requires at least 90% of the weighted pupil to pass, preventing an improvement by clipping rays.')}</small>
    </div>
    <div className="sv-line sv-section"><strong>{t('評価関数','Objective')}</strong>
      <button type="button" onClick={()=>patch(a=>a.targets.push({id:'spotRmsUm',target:0,scale:100,weight:1}))}>{t('評価を追加','Add target')}</button>
    </div>
    <datalist id="sv-objectives">{metrics.map(id=><option key={id} value={id}/>)}</datalist>
    <div className="sv-scroll"><table>
      <thead><tr><th>{t('評価項目','Measure')}</th><th>{t('条件','Bound')}</th><th>{t('値','Value')}</th><th>{t('尺度','Scale')}</th><th>{t('重み','Weight')}</th><th>{t('必須','Hard')}</th><th/></tr></thead>
      <tbody>{o.targets.map((a,i)=>{
        const key=kinds.find(k=>k in a);
        const edit=(fn:(item:Data)=>void)=>patch(b=>fn(b.targets[i]));
        return <tr key={i}><td>
          <select className="sv-item" aria-label={t('評価項目 ','Measure ')+(i+1)}
            value={names.has(a.id)?a.id:''} onChange={e=>edit(b=>{b.id=e.target.value;})}>
            {Array.from(names,([id,name])=><option key={id} value={id}>{name}</option>)}
            <option value="">{t('その他の評価項目…','Other measure…')}</option>
          </select>
          {!names.has(a.id)&&<input className="sv-target" type="text" list="sv-objectives"
            aria-label={t('評価項目のID ','Measure ID ')+(i+1)} value={a.id}
            onChange={e=>edit(b=>{b.id=e.target.value;})}/>}
        </td>
          <td><select value={key} aria-label={t('条件 ','Bound ')+i} onChange={e=>edit(b=>{const x=b[key];delete b[key];b[e.target.value]=x;})}>
            {kinds.map((k,j)=><option key={k} value={k}>{labels[j]}</option>)}
          </select></td>
          {[key,'scale','weight'].map(k=><td key={k}><NumberBox label={k+' '+i} value={a[k]??1} set={v=>edit(b=>{b[k]=v;})}/></td>)}
          <td><input aria-label={'hard '+i} type="checkbox" checked={!!a.hard} onChange={e=>edit(b=>{b.hard=e.target.checked;})}/></td>
          <td><button type="button" aria-label={t('評価項目を削除 ','Remove target ')+(i+1)} disabled={o.targets.length<2} onClick={()=>patch(b=>b.targets.splice(i,1))}>×</button></td>
        </tr>;
      })}</tbody>
    </table></div>
  </>;
}
