// Zone radii belong to the selected physical surface. Scalar powers do
// not sample a pupil and do not accept numerical annulus limits.
export const zoneMetrics={
  ZONE_POWER:{name:'Zone power',ja:'ゾーン屈折力',measure:'zoneDptr',reference:'absolute'},
  ZONE_ADD:{name:'Zone add relative to the axis',ja:'ゾーン加入度（近軸差）',measure:'meanDptr',reference:'paraxial'},
  ZONE_SPREAD:{name:'Zone power standard deviation',ja:'ゾーン内屈折力の標準偏差',measure:'spreadDptr',reference:'absolute'},
  LENS_DPTR:{name:'Lens equivalent power',ja:'単レンズの等価屈折力',measure:'equivalentDptr',mode:'equivalent',
    note:'選択した前面と次の後面の近軸等価屈折力。肉厚と前後の媒質を含みます。空気中では1000 / 有効焦点距離 (mm)。'},
  IMAGE_DPTR:{name:'Image plane vergence',ja:'像面位置の換算屈折力',measure:'imageDptr',mode:'image',
    note:'最終屈折面の頂点から実際の像面までの符号付き距離 s′ (mm) から 1000 n′ / s′ を求めます。'},
  DEFOCUS_DPTR:{name:'Image defocus from paraxial focus',ja:'近軸焦点からのデフォーカス',measure:'defocusDptr',mode:'defocus',
    note:'像面位置の換算屈折力から、軸上平行光の近軸後頂点屈折力を引いた値。正の実焦点より手前の実像面で正、合焦時は0 D。'},
} as const;
export type ZoneMetric=keyof typeof zoneMetrics;
export function isZoneMetric(value:unknown):value is ZoneMetric{
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(zoneMetrics,value);
}
export const zoneKeys=Object.keys(zoneMetrics) as ZoneMetric[];
const wavelength={key:'param1', label:'λ idx', description:'Source row or wavelength in µm (blank = primary)'};
export function isAnnulus(value:unknown) {
  return isZoneMetric(value) && 'reference' in zoneMetrics[value];
}
export const zoneDefinitions=Object.fromEntries(zoneKeys.map(key=>{
  const metric=zoneMetrics[key], name=metric.name+' (D)';
  if ('mode' in metric) return [key,{
    name, description:metric.name+' in diopters.',
    parameters:key==='LENS_DPTR'?[wavelength,
      {key:'param3',label:'Front surface',description:'First of two adjacent lens interfaces'}]:[wavelength],
    notes:metric.note,
  }];
  return [key,{
    name, description:key==='ZONE_POWER'
      ? 'Constrain power at every sampled radius. Current shows the most limiting value in diopters.'
      : metric.name+' weighted by physical annular area in mm². Values in diopters.',
    parameters:[wavelength,
      {key:'param2',label:'Power basis',description:'Single interface, isolated lens or complete system'},
      {key:'param3',label:'Height at',description:'1-based optical surface for the radial interval'},
      {key:'param4',label:'Inner radius (mm)',description:'Inner radius, inclusive, or zone:<id> to follow both radii'},
      {key:'param5',label:'Outer radius (mm)',description:'Outer radius, blank for full clear radius'},
    ],
    notes:(key==='ZONE_POWER'
      ? '各区間の65点すべてで目標を判定します。現在値は、＝では目標から最も離れた値、≦では最大値、≧では最小値です。球面収差の「屈折力」で確認できます。'
      : '指定半径の範囲を面積で重み付けします。')+
      '面単体は屈折率差×周方向曲率。レンズ単体と光学系全体は軸上平行光の後頂点屈折力。レンズは前面と次の後面を使用します。'
  }];
}));
