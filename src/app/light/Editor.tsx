import {useState} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Fields} from '../physical/Controls';
import {fmt} from '../physical/model';
import {newPlate,wall,startingGrid,scanSettings,example,type Housing,type Grid,type Mode} from './model';

type Settings={housing:Housing;update:(v:Housing)=>void;disabled:boolean;scan:(g:Data)=>void;reset:()=>void;demo?:(mode:Mode)=>void};
export function TrialGrid({h,start}:{h:Housing;start:(g:Data)=>void}){
  const t=useLabel();
  const [grid,change]=useState<Grid>(()=>startingGrid(h));
  const s=scanSettings(grid);
  return <div className="cl-inner">
    <p>{t('鏡筒だけの状態に、完全吸収の板を1枚置いて比較します。入力範囲を等分します。','Compare one black plate in the empty barrel. Positions and clear radii are evenly spaced.')}</p>
    <Fields values={grid} update={v=>change({...grid,...v})} fields={[
      ['start',t('最小 Z','Min Z'),'mm'],['end',t('最大 Z','Max Z'),'mm'],
      ['inner',t('最小半径','Min radius'),'mm'],['outer',t('最大半径','Max radius'),'mm'] ]}/>
    <Fields values={grid} update={v=>change({...grid,...v})} fields={[
      ['maxDirectLossPp',t('許容する直達効率の低下','Direct efficiency loss limit'),t('ポイント','pp')]]}/>
    <div className="cl-tools"><button onClick={()=>start(s)}>{t('候補を比較','Run scan')} · {s.positionsMm.length} × {s.radiiMm.length}</button>
      <button onClick={()=>change(startingGrid(h))}>{t('範囲を再設定','Reset range')}</button></div>
  </div>;
}
const pct=(v:number)=>Number((100*(v??0)).toPrecision(12));
export function SurfaceFinish({obj,set}:{obj:Data;set:(v:Data)=>void}){
  const t=useLabel();
  return <Fields values={{reflectance:pct(obj.reflectance),diffuseFraction:pct(obj.diffuseFraction)}}
    update={v=>{const k=Object.keys(v)[0];set({[k]:v[k]/100});}}
    fields={[[ 'reflectance',t('反射率','Reflectance'),'%'],['diffuseFraction',t('反射中の拡散率','Diffuse share'),'%']]}/>;
}
export default function Editor({housing:h,update,disabled,scan,reset,demo}:Settings){
  const t=useLabel(),b=h.barrel;
  const tube=(p:Data)=>update({...h,barrel:{...b,...p}});
  const set=(i:number,p:Data)=>update({...h,baffles:h.baffles.map((r,j)=>i===j?{...r,...p}:r)});
  return <fieldset className="cl-edit" disabled={disabled}>
    <legend className="cl-sr">{t('鏡筒と遮光板','Housing')}</legend>
    <section>
      <h3>{t('鏡筒','Barrel')}<button onClick={reset}>{t('読込値に戻す','Revert')}</button></h3>
      <div className="cl-inner">
        <div className="cl-tools cl-examples"><span>{t('LED 設定例','LED examples')}</span>
          {(['straight','tapered'] as const).map(m=><button key={m} onClick={()=>demo?demo(m):update(example(m))}>
            {m==='straight'?t('直筒','Straight'):t('先細り','Tapered')}</button>)}</div>
        <Fields values={b} update={tube} fields={[
          ['startMm',t('入口 Z','Start Z'),'mm'],['endMm',t('出口 Z','End Z'),'mm'],
          ['entranceRadiusMm',t('入口内半径','Entrance radius'),'mm'],['exitRadiusMm',t('出口内半径','Exit radius'),'mm']]}/>
        <SurfaceFinish obj={b} set={tube}/>
        <p>{t('最終面の頂点を Z = 0 とし、センサーの法線方向に測ります。','Z starts at the last vertex along the sensor normal.')}</p>
      </div>
    </section>
    <section>
      <h3>{t('遮光板','Baffles')} · {h.baffles.length}
        <button disabled={h.baffles.length>=16} onClick={()=>update({...h,baffles:[...h.baffles,newPlate(h)].sort((x,y)=>x.zMm-y.zMm)})}>{t('＋ 追加','+ Add')}</button></h3>
      {!h.baffles.length&&<p className="cl-inner">{t('遮光板なし','No baffles')}</p>}
      {h.baffles.map((r,i)=>{
        const radius=wall(b,r.zMm),outside=!(r.zMm>b.startMm&&r.zMm<b.endMm&&r.radiusMm>=0&&r.radiusMm<radius);
        return <div className="cl-inner cl-plate" key={i} role="group" aria-label={t('遮光板 ','Baffle ')+(i+1)}>
          <div className="cl-tools"><strong>{i+1}</strong>
            <span>{t('内半径','Wall radius')} {fmt(radius,5)} mm</span>
            <button className="cl-end" onClick={()=>update({...h,baffles:h.baffles.filter((_,k)=>k!==i)})}>{t('削除','Remove')}</button></div>
          <Fields values={r} update={v=>set(i,v)} fields={[['zMm',t('位置 Z','Position Z'),'mm'],['radiusMm',t('開口半径','Clear radius'),'mm']]}/>
          <SurfaceFinish obj={r} set={v=>set(i,v)}/>
          {outside&&<p role="alert">{t('鏡筒の内側に置き、開口半径を内半径より小さくしてください。','Check Z. Clear radius must be smaller than the wall radius.')}</p>}
        </div>;
      })}
    </section>
    <details className="cl-fold"><summary>{t('遮光板の位置・開口を探索','Scan baffle positions and radii')}</summary>
      <TrialGrid h={h} start={scan} key={JSON.stringify([h.barrel,h.baffles[0]?.zMm,h.baffles[0]?.radiusMm])}/>
    </details>
    <details className="cl-fold"><summary>{t('追跡条件','Tracing options')}</summary><div className="cl-inner">
      <Fields values={h} update={v=>update({...h,...v})} fields={[
        ['maxInteractions',t('最大衝突回数','Max interactions')],['minRelativePower',t('相対光量下限','Power cutoff')],['seed',t('乱数シード','Scatter seed')]]}/>
      <p>{t('拡散率は反射した光のうちランバート散乱する割合です。残りは鏡面反射します。','Diffuse share is the Lambertian part of reflected power. The rest is specular.')}</p>
    </div></details>
  </fieldset>;
}
