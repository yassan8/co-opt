import {useEffect,useState} from 'react';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {FitControls} from './FitControls';
import {Block,Choice,Fields,Metrics,Plot,Tick,colors} from './Controls';
import {newDoe,run,fmt,percent,saveCsv,type PanelProps} from './model';
import {surfaceKey} from '../../analysis/surface-contract.mjs';
import {ExecutionDetails} from '../ExecutionPanel';
import {executionReport} from '../../shared/execution';
import {openOptics} from './tools';

export function DiffractionSettings({source,index,changeFace,wavelength}:PanelProps){
  const t=useLabel(),row=source.rows[index];
  const doe=row.physical?.diffraction,kind=doe?.kind??'none';
  const edit=(p:Data)=>changeFace({diffraction:{...doe,...p}});
  return (
  <Block title={t('回折面','Phase surface')}>
    <Choice label={t('種類','Type')} items={[[ 'none',t('なし','None')],['kinoform',t('回折レンズ','Kinoform')],['grating',t('直線回折格子','Linear grating')]]} value={kind}
      set={k=>{changeFace({diffraction:k==='none'?null:newDoe(wavelength,k)});}}/>
    {doe&&<>
      <Fields values={doe} update={edit} fields={[[ 'order',t('追跡次数 m','Traced order m')],['designNm',t('設計波長','Design λ'),'nm'],['levels',t('段数・0で連続','Levels, 0 continuous')]]}/>
      <Fields values={doe} update={edit} fields={kind==='grating'?[
        ['densityLpMm',t('刻線密度','Line density'),'mm⁻¹'],['axisDeg',t('分散方向','Dispersion axis'),'°']]:
        [['focalMm',t('焦点距離','Focal length'),'mm'],['a4','A₄','cycle/mm⁴']]}/>
      <Fields values={doe} update={edit} fields={[[ 'depthUm',t('1周期の高さ','Full ramp depth'),'µm'],['deltaN',t('実効光路差 / 高さ','OPD / height')]]}/>
      <FitControls face={row.physical} kind="doe" changeFace={changeFace}/>
      <p>{t('次数と局所位相勾配で方向を計算し、段数と実効光路差から効率を求めます。','Direction uses local phase slope and order. Efficiency uses levels and effective optical depth.')}</p>
    </>}
  </Block>
  );
}

export function ReliefSection({source,index}:Pick<PanelProps,'source'|'index'>) {
  const t=useLabel(),row=source.rows[index],r=Number(row.__cooptActualSemidia??row.semidia);
  const doe=row.physical?.diffraction,kind=doe?.kind??'none';
  const [settings,patch]=useState({axis:doe?.kind==='grating'?doe.axisDeg??0:0,span:2*r,center:0,
    scale:1,view:'shape'});
  const [profile,show]=useState<Data>();
  const update=(p:Data)=>patch(s=>({...s,...p}));
  const key=JSON.stringify([row,settings.axis,settings.span,settings.center]);
  useEffect(()=>{
    const ctrl=new AbortController();
    const timer=setTimeout(async()=>{
      const fromMm=Math.max(-r,settings.center-settings.span/2),toMm=Math.min(r,settings.center+settings.span/2);
      try{
        const out=await run(source,{op:'physicalProfile',surfaceIndex:index,axisDeg:settings.axis,fromMm,toMm},ctrl.signal);
        if(!ctrl.signal.aborted)show({key,...out});
      }catch(e){if(!ctrl.signal.aborted)show({key,error:(e as Error).message});}
    },160);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[key]);
  const curve=profile?.key===key?profile:undefined,data=curve?.result;
  const raw=settings.view==='height'&&!!doe;
  const lines=data?(raw?[{name:t('回折段差','Relief'),color:colors[1],values:data.reliefUm}]:
    [{name:t('基底面','Base'),color:colors[0],values:data.baseMm,dashed:!!doe},
    ...doe&&data.resolved?[{name:t('合成','Profile')+' ×'+settings.scale,color:colors[1],
      values:data.baseMm.map((v:number|null,i:number)=>v==null?null:v+settings.scale*data.reliefUm[i]/1000)}]:[]]):[];
  const saveProfile=()=>saveCsv('sag-S'+index,[['coordinate_mm','base_mm','relief_um','total_mm'],
    ...data.coordinateMm.map((v:number,i:number)=>[v,data.baseMm[i],data.reliefUm[i],data.sagMm[i]])]);
  return <div className="po-section">
  <Block title={t('SAG 断面','Sag section')} tools={<button disabled={!data} onClick={saveProfile}>CSV</button>}>
    <Fields values={settings} update={update} fields={[['axis',t('方位','Azimuth'),'°'],['center',t('中心','Center'),'mm'],['span',t('表示幅','Span'),'mm']]}/>
    <div className="po-tools">
      <button onClick={()=>update({axis:0})}>X</button><button onClick={()=>update({axis:90})}>Y</button>
      <button onClick={()=>update({span:2*r,center:0})}>{t('全体','Full')}</button>
      {kind==='grating'&&<button onClick={()=>update({axis:doe.axisDeg,span:4/doe.densityLpMm,center:0,view:'height'})}>{t('4周期','4 periods')}</button>}
      {doe&&<Choice label={t('表示','View')} value={settings.view} set={view=>update({view})}
        items={[[ 'shape',t('合成','Profile')],['height',t('段差のみ','Relief')]]}/>}
      {doe&&!raw&&<Choice label={t('段差倍率','Relief scale')} value={settings.scale}
        set={v=>update({scale:+v})} items={[1,10,50,100,500,1000].map(n=>[String(n),'×'+n])}/>}
    </div>
    {curve?.error&&<p role="alert">{curve.error}</p>}
    {data&&<>
      {!data.resolved&&<p role="alert">{t('段差が多すぎます。表示幅を狭めてください。','Too many steps. Reduce the section span.')}</p>}
      <Plot series={lines} x={data.coordinateMm} xTitle="r (mm)" yTitle={raw?'h (µm)':'SAG (mm)'}
        markers={data.zoneRadiiMm.flatMap((x:number)=>[-x,x])}/>
      <p>{t('表示倍率は作図のみに適用します。CSV は実寸です。','Magnification only affects this drawing. CSV uses true heights.')}</p>
    </>}
  </Block>
    {curve?.step&&<ExecutionDetails report={executionReport('physicalProfile','completed',[curve.step])}/>}
  </div>;
}

export function OrderPanel({source,index,wavelength,trace,traceNow,busy}:PanelProps){
  const t=useLabel(),row=source.rows[index],doe=row.physical?.diffraction;
  const [settings,patch]=useState({angle:0,x:0,y:0,maxOrder:5,actual:true});
  const [orders,display]=useState<Data>();
  const [line,selectLine]=useState(0);
  const [localNm,setLocalNm]=useState<number>();
  const activeLine=Math.min(line,Math.max(0,(trace?.probes?.length??1)-1));
  const probe=trace?.probes?.[activeLine]?.surfaces?.find((s:Data)=>s.surfaceId===surfaceKey(row,index));
  const useProbe=settings.actual&&!!trace?.probes?.length;
  const real=useProbe&&probe;
  const nm=useProbe?trace?.spectrum[activeLine].wavelengthNm:(localNm??wavelength);
  const missing=useProbe&&!probe;
  const local=real?{direction:probe.incident,normal:probe.normal,xyMm:probe.localMm.slice(0,2)}:
    {angleDeg:settings.angle,xyMm:[settings.x,settings.y]};
  const update=(p:Data)=>patch(s=>({...s,...p}));
  const oKey=JSON.stringify([source.rows.map(r=>[r.material,r.interaction,r.abbe]),index,doe,nm,missing,local,settings.maxOrder]);
  useEffect(()=>{
    if(!doe||missing)return;
    const ctrl=new AbortController();
    const timer=setTimeout(async()=>{
      try{
        const out=await run(source,{op:'diffractionOrders',surfaceIndex:index,maxOrder:settings.maxOrder,
          wavelengthNm:nm,...local},ctrl.signal);
        if(!ctrl.signal.aborted)display({oKey,...out});
      }catch(e){if(!ctrl.signal.aborted)display({oKey,error:(e as Error).message});}
    },160);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[oKey]);
  const ans=orders?.oKey===oKey&&doe?orders:undefined,table=ans?.result;
  const saveOrders=()=>saveCsv('orders-S'+index,[['m','power','propagating_efficiency','phase_deg','angle_deg','l','m_dir','n','issue'],
    ...table.orders.map((o:Data)=>[o.order,o.scalarWeight,o.efficiency,o.phaseDeg,o.angleDeg,...o.direction??[null,null,null],o.issue])]);
  if(!doe)return <p>{t('選択した面に回折構造がありません。','No diffraction structure on this surface.')}</p>;
  return <div>
    <div className="po-tools">
      <button disabled={busy} onClick={traceNow}>{t('指定光線を追跡','Trace probe')}</button>
      <button onClick={()=>openOptics('sag',index)}>{t('面のSAG','Surface sag')}</button>
      <span>{t('追跡次数','Traced order')} m = {doe.order}</span>
    </div>
      <Block title={t('次数別の回折効率','Diffraction orders')+' · '+fmt(nm)+' nm'}
        tools={<button disabled={!table} onClick={saveOrders}>CSV</button>}>
        {!!trace?.probes?.length&&<Tick label={t('追跡した指定光線の入射位置・方向を使用','Use the traced probe intercept and direction')} on={settings.actual} set={actual=>update({actual})}/>}
        {useProbe?<Choice label={t('追跡波長 (nm)','Traced λ (nm)')} value={activeLine} set={v=>selectLine(+v)}
          items={trace!.spectrum.map((s:Data,i:number)=>[String(i),fmt(s.wavelengthNm)])}/>:
          <Fields values={{nm}} update={p=>setLocalNm(p.nm)} fields={[['nm',t('評価波長','Evaluation λ'),'nm']]}/>}
        {missing?<p role="alert">{t('指定光線はこの面で評価できません。追跡条件を確認するか、手動で入射角を指定してください。','Probe unavailable at this surface. Check the trace or set a local incidence manually.')}</p>:
        !real?<Fields values={settings} update={update} fields={[[ 'angle',t('入射角 XZ','Incidence XZ'),'°'],['x','X','mm'],['y','Y','mm']]}/>:
          <p>{t('指定光線','Probe')} (x, y) = ({fmt(local.xyMm[0])}, {fmt(local.xyMm[1])}) mm · θ = {fmt(probe.angleDeg)}°</p>}
        <Fields values={settings} update={update} fields={[[ 'maxOrder',t('表示次数 ±','Orders ±')]]}/>
        {ans?.error&&<p role="alert">{ans.error}</p>}
        {table&&<>
          <div className="po-scroll po-order-table"><table>
            <thead><tr><th>m</th><th>{t('効率','Efficiency')}</th><th>φ (°)</th><th>θ (°)</th><th>l</th><th>mᵧ</th><th>n</th></tr></thead>
            <tbody>{table.orders.map((o:Data)=><tr key={o.order} aria-selected={o.order===doe.order}>
              <td>{o.order}</td>
              <td>{percent(o.efficiency<1e-20?0:o.efficiency)}</td><td>{fmt(o.phaseDeg)}</td>{o.issue?<td colSpan={4}>{o.issue}</td>:<>
              <td>{fmt(o.angleDeg)}</td>{o.direction.map((v:number,j:number)=><td key={j}>{fmt(v,4)}</td>)}</>}</tr>)}</tbody>
          </table></div>
          <Metrics rows={[[t('伝搬する次数の和','Propagating sum'),percent(table.propagatingWeight)],
             [t('表の範囲外','Outside range'),percent(table.unlistedWeight)],
             [t('段差高さ','Relief'),' '+fmt(table.heightUm)+' µm']]}/>
          <p>{t('薄い位相面のスカラー近似です。薄膜の透過・反射率は光線追跡時に適用します。','Scalar thin-phase approximation. Coating transmission and reflection apply during tracing.')}</p>
        </>}
      </Block>
      {ans?.step&&<ExecutionDetails report={executionReport('physicalProfile','completed',[ans.step])}/>}
  </div>;
}
