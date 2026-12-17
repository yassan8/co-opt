const componentParameter = {key:'param1',label:'Component',description:'接続内の光学系の名前または ID。接続が一組なら省略可。'};
const gapParameter = {key:'param2',label:'Gap (µm)',description:'走査設定にある試料の谷幅 (µm)。'};
const measurement={key:'param1',label:'Positive arm',description:'測定側の枝を選ぶ。省略時は分岐の第1経路を測定側とする。'};
const yDetector={key:'param5',label:'Detector Y (mm)',description:'両光路が到達する検出面のY座標。既定は0。'};
const band=[measurement,{key:'param2',label:'From (nm)'},{key:'param3',label:'To (nm)'},
  {key:'param4',label:'Wavelength samples',description:'両端を含む等間隔の波長点数。2〜2049、既定は101。'},yDetector];
export const isPhaseOperand=(key:string)=>['PHASE_DIFF','PHASE_PV','PHASE_RMS'].includes(key);
export const connectedOperandDefinitions = {
  PHASE_DIFF:{name:'Phase difference (cycles)',description:'同じ検出位置で測定光−参照光。指定波長の位相差から基準波長での値を引く。基準を空欄にすると指定波長の位相差。',parameters:[
    measurement,{key:'param2',label:'Evaluate at (nm)'},{key:'param3',label:'Subtract at (nm)'},{key:'param4',label:'Detector X (mm)'},yDetector]},
  PHASE_PV:{name:'Peak-to-valley phase (cycles)',description:'検出面X=0で、波長帯域内の位相差の最大−最小。周期の折返しなし。',parameters:band},
  PHASE_RMS:{name:'Spectral phase RMS (cycles)',description:'検出面X=0での帯域平均からの偏差RMS。取込済み分光強度で重み付け。未取込時は等分光強度。',parameters:band},
  CONNECTED_LENGTH: {name:'接続系の最長経路 (mm)', description:'面頂点を順につないだ幾何距離。分岐では最長経路を評価。',parameters:[componentParameter]},
  CONNECTED_EFL: {name:'接続系の有効焦点距離 (mm)', description:'同軸の透過レンズ列を接続順に追跡。',parameters:[componentParameter,
    {key:'param2',label:'Wavelength (nm)',description:'評価波長 (nm)。空欄で構成の主波長。'}]},
  FRINGE_RMS_DN: {name:'干渉信号の実効値 (DN)',description:'両腕の干渉項を波長・画素面積で積分し、全走査位置と画素で RMS を計算。8 bit フルスケール換算、量子化前。',parameters:[componentParameter,gapParameter]},
  PROFILE_RMS_UM: {name:'復元断面の形状誤差 RMS (µm)',description:'校正復元した全走査位置の高さと設計段差との RMS。欠測があれば評価不可。',parameters:[componentParameter,gapParameter]},
};
export const isConnectedOperand = (name:string) => Object.prototype.hasOwnProperty.call(connectedOperandDefinitions,name);
