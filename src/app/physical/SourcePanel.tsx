import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {isStopRow} from '../../analysis/surface-contract.mjs';
import {type PanelProps,fmt} from './model';
import {Fields,Block,Choice,Matrix,Tick} from './Controls';

export function Incident({source,change}:Pick<PanelProps,'source'|'change'>){
  const t=useLabel(), e=source.config.physicalOptics.emitter;
  const presets:[string,number[]][]=[
    [t('無偏光','Unpolarized'),[1,0,0,0]],['X',[1,1,0,0]],['Y',[1,-1,0,0]],['+45°',[1,0,1,0]],
    [t('円偏光 +V','Circular +V'),[1,0,0,1]],[t('円偏光 −V','Circular −V'),[1,0,0,-1]]
  ];
  const [I,Q,U,V]=e.stokes;
  return <Block title={t('入射偏光','Incident polarization')+' · I = '+fmt(I)}>
    <div className="po-tools">{presets.map(([name,stokes])=>
      <button key={name} aria-pressed={JSON.stringify(stokes)===JSON.stringify(e.stokes)}
        onClick={()=>change(d=>{d.settings.emitter.stokes=stokes;})}>{name}</button>)}</div>
    <Fields values={{Q,U,V}} fields={[['Q','Q / I'],['U','U / I'],['V','V / I']]} update={p=>change(d=>{
      const s={Q,U,V,...p};d.settings.emitter.stokes=[1,s.Q,s.U,s.V];
    })}/>
    {Math.hypot(Q,U,V)>1+1e-10&&<p role="alert">Q² + U² + V² ≤ 1</p>}
  </Block>;
}

export function SourcePanel({source,change}:PanelProps) {
  const t=useLabel(),a=source.config.physicalOptics,e=a.emitter;
  const set=(p:Data)=>change(d=>Object.assign(d.settings,p));
  const emit=(p:Data)=>change(d=>Object.assign(d.settings.emitter,p));
  const pupil=e.mode==='pupil',led=e.mode==='illumination';
  const fieldItems=(source.config.object??[]).flatMap((r:Data,j:number)=>r.enabled===false?[]:
    [[String(j+1),'F'+(j+1)+' · '+(r.yHeightAngle??0)+' '+(/angle/i.test(r.position)?'°':'mm')]]);
  const stop=source.rows.findIndex(isStopRow);
  const first=source.rows[1]?.semidia;
  const open=stop<1||!pupil;
  const pattern=e.patternValues??[];
  const count=e.mode==='projection'?e.rows*e.columns:1;
  const total=Number.isFinite(count*e.samples)?(count*e.samples).toLocaleString():'—';
  return <div>
      <Block title={t('光源と追跡条件','Emitter and sampling')}>
        <div className="po-tools">
          <Choice label={t('評価','Mode')} value={e.mode}
            items={[[ 'pupil',t('瞳・結像','Pupil imaging')],['illumination',t('照射分布','Illumination')],['projection',t('パターン投影','Projection')]]}
            set={mode=>emit({mode})}/>
          <Choice label={t('波長','Wavelength')} items={[['primary',t('主波長','Primary')],['source',t('全波長・重み','All, weighted')],['single',t('単色指定','Custom')]]}
            value={a.spectralMode} set={spectralMode=>set({spectralMode})}/>
          {pupil&&!!fieldItems.length&&<Choice label={t('視野','Field')} items={fieldItems} value={a.fieldNumber} set={x=>set({fieldNumber:+x})}/>}
        </div>
        {a.spectralMode==='single'&&<Fields values={a} update={set} fields={[[ 'wavelengthNm',t('指定波長','Wavelength'),'nm']]}/>}
        <Fields values={e} update={emit} fields={[['powerMw',t('全入射光束','Radiant flux'),'mW'],['samples',e.mode==='projection'?t('1点の光線数','Rays per point'):t('光線数','Rays')]]}/>
        {pupil?<p>{stop>0?'S'+stop+' · '+t('絞り面を照準','Aim at physical stop'):t('入射面の円形瞳をサンプリング','Sample the circular entrance pupil')}</p>:<>
          {led?<div className="po-tools">
            <Choice label={t('発光面','Emitter')} value={e.profile} set={profile=>emit({profile})}
              items={[['point',t('点光源','Point')],['disk',t('楕円・円','Ellipse / disk')],['rectangle',t('長方形','Rectangle')],['gaussian',t('ガウス','Gaussian')]]}/>
            <Choice label={t('配光','Distribution')} value={e.angular} set={angular=>emit({angular})}
              items={[['lambertian',t('ランバート','Lambertian')],['cone',t('立体角で一様','Uniform cone')],['parallel',t('平行','Parallel')],['gaussian',t('ガウス','Gaussian')],['tabulated',t('配光表','Table')]]}/>
          </div>:<>
            <Choice label={t('投影パターン','Pattern')} value={e.pattern} set={pattern=>emit({pattern})}
              items={[['dots',t('格子点','Dot grid')],['checker',t('市松','Checker')],['bars',t('縦縞','Vertical bars')],['custom',t('重み表','Weight table')]]}/>
            <Fields values={e} update={emit} fields={[['columns',t('列数','Columns')],['rows',t('行数','Rows')]]}/>
            {e.pattern==='custom'&&Number.isInteger(e.columns)&&e.columns>1&&e.columns<=128&&
              <Matrix label={t('各点の重み・上の行から','Power weights, top first')} columns={e.columns} max={128}
                rows={Array.from({length:Math.ceil(pattern.length/e.columns)},(_,i)=>pattern.slice(i*e.columns,(i+1)*e.columns))}
                set={rows=>emit({patternValues:rows.flat()})}/>}
          </>}
          <Fields values={e} update={emit} fields={[[ 'distanceMm',t('第1面まで','Distance to S1'),'mm'],
            ['xMm',t('光源 X','Source X'),'mm'],['yMm',t('光源 Y','Source Y'),'mm']]}/>
          {(!led||e.profile!=='point')&&<Fields values={e} update={emit} fields={[['widthMm',t('光源幅','Source width'),'mm'],['heightMm',t('光源高さ','Source height'),'mm']]}/>}
          {led&&e.angular==='tabulated'&&<>
            <Matrix label={t('配光表（角度 °, 相対放射強度）','Intensity table (deg, relative radiant intensity)')}
              columns={2} rows={e.intensityTable??[]} set={intensityTable=>emit({intensityTable})}/>
            <p>{t('軸対称。0°から最大90°まで昇順で入力します。表の範囲内で全光束に正規化します。','Axisymmetric. Start at 0°, then increase up to 90°. Power is normalized over the tabulated range.')}</p>
          </>}
          {led&&<Fields values={e} update={emit} fields={[
            ...(e.angular==='tabulated'?[]:[['halfAngleDeg',t('放射半角','Half angle'),'°'] as [string,string,string]]),
            ['tiltXDeg',t('方向 X','Aim X'),'°'],['tiltYDeg',t('方向 Y','Aim Y'),'°']]}/>}
          <Tick label={t('光学配置に光源の光線と受光枠を表示','Draw emitter rays and sensor in optical layout')}
            on={!!a.layoutRays} set={layoutRays=>set({layoutRays})}/>
          {a.layoutRays&&<p>{t('適用後は通常の視野光線に代えて代表光線を表示します。緑の枠はセンサーの実寸です。','After Apply, show representative rays in place of field rays. The green outline marks the active sensor.')}</p>}
          {led&&(e.profile==='gaussian'||e.angular==='gaussian')&&<p>{t('ガウス分布は強度 1/e² の全幅・発散半角です。','Gaussian widths and half-angles are specified at 1/e² intensity.')}</p>}
          {led&&e.angular==='parallel'&&e.profile==='gaussian'&&<p>{t('平行ガウスビームの追跡は半径2.5 wで打ち切り、指定光束に正規化します。物理光学伝搬では平面波として入射します。','Parallel Gaussian bundles truncate at 2.5 w and normalize to the input power. The field has a plane incident wavefront.')}</p>}
        </>}
        {open&&!led&&<><Tick label={t('入射範囲を指定','Override launch disk')} on={a.launchRadiusMm!=null}
          set={on=>change(d=>{if(on)d.settings.launchRadiusMm=Number(first)||1;else delete d.settings.launchRadiusMm;})}/>
          {a.launchRadiusMm!=null&&<Fields values={a} update={set} fields={[[ 'launchRadiusMm',t('入射半径','Launch radius'),'mm']]}/>}</>}
        {!pupil&&!led&&<p>{t('各点から第1面頂点の平面にある円内へ等光束で発射します。最大','Equal power per sample into a disk at the first vertex. At most ')} {total} {t('本 / 波長','rays per wavelength')}</p>}
      </Block>
      <Incident source={source} change={change}/>
  </div>;
}

export function SensorPanel({source,change}:PanelProps) {
  const t=useLabel(),s=source.config.physicalOptics.sensor;
  const sense=(p:Data)=>change(d=>Object.assign(d.settings.sensor,p));
  return <div>
      <Block title={t('センサー','Sensor')}>
        <Fields values={s} update={sense} fields={[
          ['widthMm',t('受光幅','Width'),'mm'],['heightMm',t('受光高さ','Height'),'mm'],['acceptanceDeg',t('受光半角','Acceptance'),'°'],
          ['pixelsX',t('画素数 X','Pixels X')],['pixelsY',t('画素数 Y','Pixels Y')],['fillFactor',t('開口率','Fill factor')],
          ['binsX',t('分割数 X','Bins X')],['binsY',t('分割数 Y','Bins Y')],['roi',t('中央の集計幅比','Central ROI')],
          ['frequencyLpMm',t('評価周波数','Frequency'),'lp/mm'],['exposureMs',t('露光時間','Exposure'),'ms'],['qe',t('量子効率','QE')]]}/>
        <p>{t('画素ピッチ','Pitch')} {fmt(1e3*s.widthMm/s.pixelsX)} × {fmt(1e3*s.heightMm/s.pixelsY)} µm
          {s.qeCurve.length>0&&' · '+t('波長別の量子効率を使用','Spectral QE overrides scalar QE')}</p>
        <Matrix label={t('波長別の量子効率（nm, QE）','Spectral response (nm, QE)')} columns={2} rows={s.qeCurve} set={qeCurve=>sense({qeCurve})}/>
      </Block>
      <Block title={t('像面からの位置と姿勢','Placement relative to image')}>
        <Fields values={s} update={sense} fields={[['shiftXMm',t('偏心 X','Shift X'),'mm'],['shiftYMm',t('偏心 Y','Shift Y'),'mm'],
          ['defocusMm',t('デフォーカス','Defocus'),'mm'],['tiltXDeg',t('傾き X','Tilt X'),'°'],['tiltYDeg',t('傾き Y','Tilt Y'),'°'],['rollDeg',t('回転','Roll'),'°']]}/>
      </Block>
      <Block title={t('読み出し・ノイズ','Readout and noise')}>
        <Fields values={s} update={sense} fields={[['fullWellE',t('飽和電荷量','Full well'),'e⁻'],['readNoiseE',t('読出し雑音','Read noise'),'e⁻'],
          ['darkES',t('暗電流','Dark current'),'e⁻/s'],['bits',t('階調','ADC'),'bit'],['gainDnE',t('ゲイン','Gain'),'DN/e⁻'],['biasDn',t('オフセット','Offset'),'DN']]}/>
      </Block>
  </div>;
}
