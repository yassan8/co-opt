// Single source of labels, units and selectors for the inspector, merit
// function, optimizer and coverage checks. Values come from the Rust kernels.
// With the exception of distortion (explicitly %), fractions stay in 0..1.
type Kind = 'film' | 'order' | 'polarization' | 'receiver' | 'pattern' | 'wave';
function metric(kind:Kind,path:string,name:string,ja:string,unit=''){
  return {kind,path,name:name+(unit?' ('+unit+')':''),ja:ja+(unit?'（'+unit+'）':'')};
}
export const physicalMetrics={
  FILM_R:metric('film','r','Unpolarized reflectance','膜の反射率（無偏光）'),
  FILM_T:metric('film','t','Unpolarized transmittance','膜の透過率（無偏光）'),
  FILM_RS:metric('film','rs','s reflectance','膜のs反射率'),
  FILM_RP:metric('film','rp','p reflectance','膜のp反射率'),
  FILM_TS:metric('film','ts','s transmittance','膜のs透過率'),
  FILM_TP:metric('film','tp','p transmittance','膜のp透過率'),
  FILM_DELTA_R:metric('film','deltaRDeg','Reflection phase p − s','膜の反射位相差 p − s','°'),
  FILM_DELTA_T:metric('film','deltaTDeg','Transmission phase p − s','膜の透過位相差 p − s','°'),
  POL_DOP:metric('polarization','sensor.polarization.dop','Detected degree of polarization','受光偏光度'),
  POL_DOLP:metric('polarization','sensor.polarization.dolp','Detected degree of linear polarization','受光直線偏光度'),
  POL_Q:metric('polarization','sensor.polarization.normalized.0','Detected Q / I','受光 Q / I'),
  POL_U:metric('polarization','sensor.polarization.normalized.1','Detected U / I','受光 U / I'),
  POL_V:metric('polarization','sensor.polarization.normalized.2','Detected V / I','受光 V / I'),
  DOE_EFF:metric('order','efficiency','Selected order efficiency','選択次数の回折効率'),
  DOE_ANGLE:metric('order','angleDeg','Selected order angle to normal','回折角（法線からの絶対値）','°'),
  WAVE_FWHM_X:metric('wave','waveMap.fwhmUm.0','Diffraction FWHM X','回折像の半値全幅 X','µm'),
  WAVE_FWHM_Y:metric('wave','waveMap.fwhmUm.1','Diffraction FWHM Y','回折像の半値全幅 Y','µm'),
  WAVE_MTF_X:metric('wave','waveMap.mtf.0','Diffraction MTF X','回折像のMTF X'),
  WAVE_MTF_Y:metric('wave','waveMap.mtf.1','Diffraction MTF Y','回折像のMTF Y'),
  RAY_T:metric('receiver','transmission','Power reaching the detector plane / launched','受光面到達率（面外を含む）'),
  RX_EFF:metric('receiver','efficiency','Detected power / launched','受光効率'),
  RX_MW:metric('receiver','sensor.receivedMw','Detected power','受光パワー','mW'),
  RX_MEAN:metric('receiver','sensor.meanWm2','ROI mean irradiance','ROI平均放射照度','W/m²'),
  RX_UNIF:metric('receiver','sensor.uniformity','ROI minimum / mean','ROI均斉度（最小 / 平均）'),
  RX_CV:metric('receiver','sensor.coefficientOfVariation','ROI coefficient of variation','ROI放射照度の変動係数'),
  RX_RMS:metric('receiver','received.rmsUm','Detected RMS radius','受光RMS半径','µm'),
  RX_CENTER_X:metric('receiver','received.centerMm.0','Detected centroid X','受光重心 X','mm'),
  RX_CENTER_Y:metric('receiver','received.centerMm.1','Detected centroid Y','受光重心 Y','mm'),
  RX_SNR:metric('receiver','sensor.peakSnr','Peak signal-to-noise ratio','最大SNR'),
  RX_SAT:metric('receiver','sensor.saturatedFraction','Saturated bin fraction','飽和ビンの割合'),
  RX_MTF_X:metric('receiver','received.geometricMtf.0','Geometric MTF with pixels X','画素込み幾何MTF X'),
  RX_MTF_Y:metric('receiver','received.geometricMtf.1','Geometric MTF with pixels Y','画素込み幾何MTF Y'),
  PROJ_WIDTH:metric('pattern','projection.widthMm','Pattern width','投影幅','mm'),
  PROJ_HEIGHT:metric('pattern','projection.heightMm','Pattern height','投影高さ','mm'),
  PROJ_DIST:metric('pattern','projection.distortionPercent','Worst residual to affine fit','投影の最大アフィン残差','%'),
  PROJ_RMS:metric('pattern','projection.worstRmsUm','Worst projected point RMS radius','投影点の最大RMS半径','µm'),
  PROJ_MTF:metric('pattern','projection.minimumMtf','Lowest projected point MTF with pixels','投影点の最低MTF（画素込み）'),
};
export type PhysicalMetric=keyof typeof physicalMetrics;
export function isPhysicalMetric(value:unknown):value is PhysicalMetric {
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(physicalMetrics,value);
}
export const physicalKeys=Object.keys(physicalMetrics) as PhysicalMetric[];
const of=(...kinds:Kind[])=>physicalKeys.filter(k=>kinds.includes(physicalMetrics[k].kind));
export const physicalGroups=[
  {ja:'多層膜・偏光',en:'Coatings and polarization',keys:of('film','polarization')},
  {ja:'回折・物理光学伝搬',en:'Diffraction and propagation',keys:of('order','wave')},
  {ja:'投光・受光',en:'Illumination and sensor',keys:of('receiver')},
  {ja:'投影パターン',en:'Pattern projection',keys:of('pattern')},
];
export function isInterfaceMetric(key:unknown):key is PhysicalMetric {
  return isPhysicalMetric(key) && ['film','order'].includes(physicalMetrics[key].kind);
}
const guidance={
  film:'面の入射側から計算します。膜なしは裸面。反射面には基板を指定します。位相差は主値。 / Incident side, bare when uncoated. Set a backing for mirrors. Principal phase.',
  order:'面で選択した次数の局所値。溝に垂直な方向がXのとき入射は分散面内。 / Local XY. Incidence in the XZ plane. Scalar relief, before Fresnel losses.',
  polarization:'受光した光のStokes量を加算してから規格化します。 / Stokes components integrated over the active sensor before normalization.',
  receiver:'センサーの設定を使用。MTFは設定周波数での全受光点の幾何MTF。 / Saved sensor, ROI and frequency. Ratios use 0–1. MTF includes pixel aperture.',
  pattern:'パターン投影で全点の受光が必要です。 / Pattern projection requires all points to be detected. Distortion is relative to the fitted half-diagonal.',
  wave:'瞳では視野番号、投影では点番号（左上が1）、平行ビームでは空欄。保存済みの伝搬条件とセンサー周波数を使用。 / Pupil field or pattern point (one-based), blank for collimated beams. FP64, no pixel convolution.',
};
export const physicalDefinitions=Object.fromEntries(physicalKeys.map(key=>{
  const {name,kind}=physicalMetrics[key], local=isInterfaceMetric(key);
  const parameters=[{key:'param1',label:'λ (nm)',description:local?'Blank = primary wavelength':'Blank = physical optics spectrum'}];
  if(local){
    parameters.push({key:'param2',label:'Angle (°)',description:'Local angle from normal, XZ plane'},
      {key:'param3',label:'Surface',description:'Optical surface index, 1-based'});
    if(kind==='order')parameters.push({key:'param4',label:'X (mm)',description:'Local X'},
      {key:'param5',label:'Y (mm)',description:'Local Y'});
  } else {
    if(kind!=='pattern')parameters.push({key:'param2',label:kind==='wave'?'Field / point':'Pupil field',description:kind==='wave'?'One-based pupil field or pattern point, blank = saved.':'Pupil mode field number. Blank = saved field'});
    parameters.push({key:'param3',label:'Rays / point',description:'Blank = saved samples per source point'});
  }
  return [key,{name,description:name,parameters,notes:guidance[kind]}];
}));
