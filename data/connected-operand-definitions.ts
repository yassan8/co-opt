const componentParameter = {key:'param1',label:'Component',description:'接続内の光学系の名前または ID。接続が一組なら省略可。'};
const gapParameter = {key:'param2',label:'Gap (µm)',description:'走査設定にある試料の谷幅 (µm)。'};
export const connectedOperandDefinitions = {
  CONNECTED_LENGTH: {name:'接続系の最長経路 (mm)', description:'面頂点を順につないだ幾何距離。分岐では最長経路を評価。',parameters:[componentParameter]},
  CONNECTED_EFL: {name:'接続系の有効焦点距離 (mm)', description:'同軸の透過レンズ列を接続順に追跡。',parameters:[componentParameter,
    {key:'param2',label:'Wavelength (nm)',description:'評価波長 (nm)。空欄で構成の主波長。'}]},
  FRINGE_RMS_DN: {name:'干渉信号の実効値 (DN)',description:'両腕の干渉項を波長・画素面積で積分し、全走査位置と画素で RMS を計算。8 bit フルスケール換算、量子化前。',parameters:[componentParameter,gapParameter]},
  PROFILE_RMS_UM: {name:'復元断面の形状誤差 RMS (µm)',description:'校正復元した全走査位置の高さと設計段差との RMS。欠測があれば評価不可。',parameters:[componentParameter,gapParameter]},
};
export const isConnectedOperand = (name:string) => Object.prototype.hasOwnProperty.call(connectedOperandDefinitions,name);
