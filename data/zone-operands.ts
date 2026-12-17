// Per-zone merit functions always use the actual radius at the selected
// intermediate surface. Field and image-plane coordinates do not enter it.
export const zoneMetrics={
  ZONE_POWER:{name:'Zone mean power',ja:'ゾーン平均屈折力',measure:'meanDptr',reference:'absolute'},
  ZONE_ADD:{name:'Zone add relative to the axis',ja:'ゾーン加入度（近軸差）',measure:'meanDptr',reference:'paraxial'},
  ZONE_SPREAD:{name:'Zone power standard deviation',ja:'ゾーン内屈折力の標準偏差',measure:'spreadDptr',reference:'absolute'},
} as const;
export type ZoneMetric=keyof typeof zoneMetrics;
export function isZoneMetric(value:unknown):value is ZoneMetric{
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(zoneMetrics,value);
}
export const zoneKeys=Object.keys(zoneMetrics) as ZoneMetric[];
export const zoneDefinitions=Object.fromEntries(zoneKeys.map(key=>[key,{
  name:zoneMetrics[key].name+' (D)',
  description:zoneMetrics[key].name+' weighted by physical annular area in mm². Values in diopters.',
  parameters:[
    {key:'param1',label:'λ idx',description:'Source row or wavelength in µm (blank = primary)'},
    {key:'param2',label:'Power basis',description:'Single interface or complete system at its back vertex'},
    {key:'param3',label:'Height at',description:'1-based optical surface for the radial interval'},
    {key:'param4',label:'Inner radius (mm)',description:'Inner radius, inclusive'},
    {key:'param5',label:'Outer radius (mm)',description:'Outer radius, blank for full clear radius'},
  ],
  notes:'選択面の実半径（mm）で輪帯を指定。面単体は屈折率差×周方向曲率、光学系全体は軸上平行光の後頂点屈折力。面積重みで平均し、指定面の境界で積分区間を分割します。遮光点があると未評価です。'
}]));
