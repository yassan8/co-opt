import {useState} from 'react';
import {supportsWaveImage} from '../../analysis/surface-model.mjs';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Block,Choice,Fields,Metrics,Plot,Raster,Tick,colors} from './Controls';
import {fmt,pair,percent,saveCsv,type PanelProps} from './model';

const geometric=['irradiance','electrons','dn','snr','q','u','v','count'];
function GridView({wave,trace,roi}:{wave:boolean;trace:Data;roi:number}){
  const t=useLabel(),[log,setLog]=useState(false),[channel,switchChannel]=useState(wave?'intensity':'irradiance');
  const labels:Record<string,string>={irradiance:t('放射照度','Irradiance')+' (W/m²)',electrons:t('信号','Signal')+' (e⁻/px)',
    dn:t('デジタル出力','Digital output')+' (DN)',snr:'SNR',q:wave?'Q / Imax':'Q / I',u:wave?'U / Imax':'U / I',
    v:wave?'V / Imax':'V / I',count:t('光線数','Ray count'),intensity:t('相対強度','Relative intensity')};
  const g=wave?trace.waveMap:trace.sensor;
  const maps=wave?g:g.maps;
  const options=wave?['intensity','q','u','v']:geometric;
  const nx:number=wave?g.grid:g.binsX,ny:number=wave?g.grid:g.binsY;
  const dx=wave?g.pitchUm[0]:g.widthMm/nx,dy=wave?g.pitchUm[1]:g.heightMm/ny;
  const width=wave?dx*(nx-1):g.widthMm,height=wave?dy*(ny-1):g.heightMm;
  const units=wave?'µm':'mm',values:number[]=maps[channel];
  const signed=['q','u','v'].includes(channel);
  const save=()=>saveCsv(wave?'diffraction-image':'sensor',[
    [...(wave?['offset_x_um','offset_y_um','I_over_peak','Q_over_peak','U_over_peak','V_over_peak']:
      ['x_mm','y_mm','W_per_m2','electrons_per_pixel','DN','SNR','Q_over_I','U_over_I','V_over_I','rays'])],
    ...values.map((_,i)=>[(i%nx-(nx-1)/2)*dx,((ny-1)/2-Math.floor(i/nx))*dy,...options.map(k=>maps[k][i])])]);
  return <Block title={wave?t('観測面の相対強度','Observation plane intensity'):t('受光分布','Detector map')} tools={
    <div className="po-tools">
      <select value={channel} aria-label={t('分布の種類','Map quantity')} onChange={e=>switchChannel(e.target.value)}>
        {options.map(k=><option key={k} value={k}>{labels[k]}</option>)}
      </select>
      {!signed&&<Tick label="log" on={log} set={setLog}/>}
      <button onClick={save}>CSV</button>
    </div>}>
    <Raster width={width} height={height} nx={nx} ny={ny} values={values} signed={signed} roi={roi}
      label={labels[channel]} units={units} nodes={wave} log={!signed&&log}/>
    <details><summary>{t('中心断面','Central sections')}</summary>
      {(['X','Y'] as const).map((axis,i)=>{
        const n=i?ny:nx;
        const x=Array.from({length:n},(_,j)=>(j-(n-1)/2)*(i?dy:dx));
        const v=x.map((_,j)=>values[i?(ny-1-j)*nx+Math.floor(nx/2):Math.floor(ny/2)*nx+j]);
        return <Plot key={axis} height={175} x={x} xTitle={axis+' ('+units+')'} yTitle={labels[channel]}
          series={[{name:axis,color:colors[i],values:v}]}/>;
      })}
    </details>
  </Block>;
}

function Projection({data:p}:{data:Data}){
  const t=useLabel();
  const save=()=>saveCsv('projected-pattern',[
    ['point','source_x_mm','source_y_mm','x_mm','y_mm','rms_um','distortion_percent','mtf_x','mtf_y'],
    ...p.samples.map((r:Data)=>[r.sourceId+1,...r.objectMm,...(r.centerMm??[null,null]),r.rmsUm,r.residualPercent,...(r.geometricMtf??[null,null])])]);
  return <Block title={t('投影パターン','Projected pattern')} tools={<button onClick={save}>CSV</button>}>
    <Metrics rows={[[t('有効点数','Received points'),p.lit+' / '+p.points],[t('投影幅','Width'),' '+fmt(p.widthMm)+' mm'],
      [t('投影高さ','Height'),fmt(p.heightMm)+' mm'],[t('最大歪み','Max distortion'),fmt(p.distortionPercent)+'%'],
      [t('最大 RMS','Worst RMS'),fmt(p.worstRmsUm)+' µm'],[t('最小 MTF','Min MTF'),fmt(p.minimumMtf)]]}/>
    {!p.complete&&<p role="alert">{t('点が欠けています。評価は受光した点だけの参考値です。','Missing points. Values only cover received points.')}</p>}
    <p>{t('各点の重心をアフィン変換で近似し、残差を投影範囲の半対角で正規化しています。','Residual centroid error after an affine fit, relative to the projected half diagonal.')}</p>
    <div className="po-scroll"><table>
      <thead><tr><th>#</th><th>X (mm)</th><th>Y (mm)</th><th>RMS (µm)</th><th>Δ (%)</th><th>MTF X</th><th>MTF Y</th></tr></thead>
      <tbody>{p.samples.map((r:Data)=><tr key={r.sourceId}><td>{r.sourceId+1}</td>
        {[r.centerMm?.[0],r.centerMm?.[1],r.rmsUm,r.residualPercent,r.geometricMtf?.[0],r.geometricMtf?.[1]].map((v,i)=>
          <td key={i}>{fmt(v,4)}</td>)}</tr>)}</tbody>
    </table></div>
  </Block>;
}

export function DetectorPanel({source,trace,busy,traceNow}:PanelProps){
  const t=useLabel();
  const s=source.config.physicalOptics.sensor;
  if(!trace)return <div className="po-empty"><button disabled={busy} onClick={traceNow}>{t('光線追跡して受光分布を表示','Trace and show detector map')}</button></div>;
  const q=trace.sensor,r=trace.received;
  const save=()=>saveCsv('throughput',[['lambda_nm','weight','qe','transmission','efficiency','received_mw','mean_x_mm','mean_y_mm','rms_um','dop'],
    ...trace.spectrum.map((l:Data)=>[l.wavelengthNm,l.weight,l.qe,l.transmission,l.efficiency,l.received.powerMw,
      ...(l.received.centerMm??[null,null]),l.received.rmsUm,l.polarization.dop])]);
  return <div className="po-split po-results"><div>
    <GridView trace={trace} wave={false} roi={s.roi}/>
    <Block title={t('波長別の透過と受光','Spectral throughput')} tools={<button onClick={save}>CSV</button>}>
      <div className="po-scroll"><table><thead><tr>
        <th>λ (nm)</th><th>{t('重み','Weight')}</th><th>QE</th><th>{t('通過','Passed')}</th><th>{t('受光','Received')}</th><th>RMS (µm)</th><th>DoP</th></tr></thead>
        <tbody>{trace.spectrum.map((l:Data,i:number)=><tr key={i}><td>{fmt(l.wavelengthNm)}</td><td>{fmt(l.weight,4)}</td><td>{fmt(l.qe,4)}</td>
          <td>{percent(l.transmission)}</td><td>{percent(l.efficiency)}</td><td>{fmt(l.received.rmsUm,5)}</td><td>{percent(l.polarization.dop)}</td></tr>)}</tbody></table></div>
    </Block>
    {trace.outsideSensor+Object.keys(trace.losses).length>0&&<Block title={t('未受光の内訳','Uncollected rays')}>
      <Metrics rows={[[t('受光範囲外','Off sensor'),trace.outsideSensor],...Object.entries(trace.losses as Record<string,number>)]}/>
    </Block>}
  </div><div>
    {trace.projection&&<Projection data={trace.projection}/>}
    <Block title={t('受光結果','Collection')}>
      <Metrics rows={[[t('透過・反射後','Throughput'),percent(trace.transmission)],[t('受光効率','Collection'),percent(trace.efficiency)],
        [t('受光量','Flux'),fmt(q.receivedMw)+' mW'],[t('受光光線数','Detected'),trace.detected+' / '+trace.launched],
        [t('重心 X, Y (mm)','Centroid X, Y (mm)'),r.centerMm?.map((x:number)=>fmt(x)).join(', ')??'—'],
        ['D4σ (mm)',pair(r.d4SigmaMm)],['RMS',fmt(r.rmsUm)+' µm'],['DoP',percent(q.polarization.dop)]]}/>
    </Block>
    <Block title={t('中央領域の放射照度','ROI irradiance')}>
      <Metrics rows={[[t('平均値','Mean'),fmt(q.meanWm2)+' W/m²'],[t('最小値','Minimum'),fmt(q.minWm2)+' W/m²'],
        [t('最大値','Peak'),fmt(q.roiMaxWm2)+' W/m²'],[t('均斉度（最小 / 平均）','Min / mean'),percent(q.uniformity)],
        [t('変動係数','CV'),percent(q.coefficientOfVariation)],[t('空セル','Empty bins'),q.emptyBins+' / '+q.roiBins]]}/>
      {q.emptyBins>0&&!trace.projection&&<p>{t('空セルは均斉度に含みます。光線数または分割数を変えて収束を確認してください。','Empty bins count. Check convergence by changing samples or bins.')}</p>}
    </Block>
    <Block title={t('画素と信号','Pixel and signal')}>
      <Metrics rows={[[t('ピッチ (µm)','Pitch (µm)'),pair(q.pitchUm)],[t('ナイキスト (lp/mm)','Nyquist (lp/mm)'),pair(q.nyquistLpMm)],
        [t('画素 MTF','Pixel MTF'),pair(q.pixelMtf)],[t('幾何 MTF × 画素 MTF','Geometric × pixel MTF'),pair(r.geometricMtf)],
        [t('最大信号','Peak signal'),fmt(q.peakElectrons)+' e⁻'],['SNR',fmt(q.peakSnr)],[t('飽和セル','Saturated bins'),q.saturatedBins]]}/>
      <p>{t('セル内の平均画素信号。画素ノイズは統計値で表示します。','Signal per average pixel in each bin. Noise is modeled statistically.')}</p>
    </Block>
  </div></div>;
}

export function FieldPanel({source,change,busy,trace,traceNow}:PanelProps){
  const t=useLabel(),a=source.config.physicalOptics,g=trace?.waveMap;
  const set=(patch:Data)=>change(d=>{
    Object.assign(d.settings.waveMap,patch);
  });
  if(!supportsWaveImage(a.emitter))return <p>{t('拡散光の照射には受光分布を使います。物理光学伝搬には、瞳・結像、パターン投影、または平行配光の面光源を選択してください。','Use the detector map for diffuse sources. For a wave image select a pupil field, a projection point or a collimated beam with finite width.')}</p>;
  const projected=a.emitter.mode==='projection';
  const pointLabel=t('投影点番号','Pattern point');
  const w={offsetMm:0,...a.waveMap};
  return <div className="po-split po-wave"><div>
    <Block title={projected?t('投影点からの伝搬','Projection point propagation'):t('最終面から観測面への伝搬','Last surface to observation plane')}>
      {projected&&<>
        <Tick label={t('投影点を指定','Select pattern point')} on={w.pointNumber!=null}
          set={selected=>{if(selected)set({pointNumber:g?.pointNumber??1});
            else change(d=>{delete d.settings.waveMap.pointNumber;});}}/>
        {w.pointNumber!=null&&<Fields values={w} update={set} fields={[[ 'pointNumber',pointLabel]]}/>}
        <p>{t('左上を1として行順で指定。自動では光軸に最も近い点です。点ごとに独立した相対強度を表示します。','Row-major from 1 at top left. Automatic selects the lit point nearest the axis. Relative intensity of that point only.')}</p>
      </>}
      <Fields values={w} update={set} fields={[[ 'offsetMm',t('センサーからの移動 Δz','Offset from sensor Δz'),'mm']]}/>
      <p>{t('像面基準の位置','Position from image')} {fmt(a.sensor.defocusMm+(w.offsetMm??0))} mm</p>
      <div className="po-tools">
        <Choice label={t('計算','Engine')} value={w.engine} items={[[ 'auto',t('自動','Auto')],['cpu','CPU · FP64'],['gpu',t('GPU 優先','Prefer GPU')]]} set={engine=>set({engine})}/>
        <Choice label={t('基準','Center')} value={w.center} items={[[ 'probe',t('指定光線','Probe')],['sensor',t('センサー中心','Sensor')]]} set={center=>set({center})}/>
      </div>
      <Fields values={w} update={set} fields={[[ 'widthUm',t('幅','Width'),'µm'],['heightUm',t('高さ','Height'),'µm'],['grid',t('各辺の点数・奇数','Grid, odd')]]}/>
      <p>{t('瞳で等面積に抽出した光線の複素振幅を波長別に合成します。受光分布の絶対光量とは区別してください。',
        'Relative coherent amplitude sum on equal-area pupil samples, incoherent across wavelengths. Use the detector map for absolute flux.')}</p>
      <button disabled={busy} onClick={traceNow}>{t('伝搬を計算','Calculate propagation')}</button>
    </Block>
    {g&&<Block title={t('強度断面の評価','Intensity profile')}>
      {projected&&<p data-wave-point={g.pointNumber}>{pointLabel} {g.pointNumber} · {pair(g.objectMm)} mm</p>}
      {g.gaussianPupilRadii&&<p>{t('平行ガウスビーム · 入射半径 2.5 w','Collimated Gaussian · incident radius 2.5 w')}</p>}
      <Metrics rows={[[t('半値全幅 (µm)','FWHM (µm)'),pair(g.fwhmUm)],[t('相対ピーク','Relative peak'),fmt(g.peak)],
        [t('ピーク偏位 (µm)','Peak offset (µm)'),g.peakOffsetUm?.map((v:number)=>fmt(v)).join(', ')??'—'],
        ['MTF · '+fmt(g.frequencyLpMm)+' lp/mm',pair(g.mtf)],[t('周辺 / ピーク','Edge / peak'),percent(g.edgeRatio)]]}/>
      {g.edgeRatio>.05&&<p role="alert">{t('端に強度が残っています。範囲を広げてください。','Power at image edges. Try a wider window.')}</p>}
      {g.fwhmUm.some((w:number,i:number)=>w!=null&&w/g.pitchUm[i]<3)&&<p role="alert">{t('半値幅が3点未満です。分割を細かくしてください。','Fewer than three samples across FWHM. Increase grid resolution.')}</p>}
      {g.engines.map((r:Data,i:number)=><p key={i}>{fmt(r.wavelengthNm)} nm · {r.backend} · {r.samples}
        {r.maxAuditError!=null?' · Δ FP64 '+fmt(r.maxAuditError,3):''}{r.fallback?' · '+r.fallback:''}</p>)}
    </Block>}
  </div>
  <div>{g?<GridView trace={trace!} wave={true} roi={1}/>:<p>{t('検出面上で、選択した回折次数の相対強度と偏光を表示します。','Displays intensity and polarization for the selected diffraction order at the sensor.')}</p>}</div>
  </div>;
}
