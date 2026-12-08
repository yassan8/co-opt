import { operandNamesJa } from '../shared/operand-names-ja.ts';
export const commandNamesJa: Record<string,string> = {
  "LEN": "レンズ",
  "TIT": "レンズ名",
  "S": "面",
  "LDE": "レンズデータ",
  "FLIP": "レンズ反転",
  "INS": "面挿入",
  "DEL": "面削除",
  "RDY": "曲率半径",
  "CUY": "曲率",
  "THI": "面間隔",
  "TIN": "面間隔加算",
  "GLA": "ガラス",
  "STO": "絞り",
  "CIR": "開口半径",
  "K": "円錐定数",
  "ASP": "偶数次非球面",
  "CON": "円錐面",
  "SPH": "球面",
  "A": "非球面4次",
  "B": "非球面6次",
  "C": "非球面8次",
  "D": "非球面10次",
  "E": "非球面12次",
  "F": "非球面14次",
  "G": "非球面16次",
  "H": "非球面18次",
  "J": "非球面20次",
  "RMD": "面作用",
  "REFL": "反射面",
  "REFR": "屈折面",
  "RDM": "半径入力",
  "SLB": "面コメント",
  "WL": "波長",
  "WTW": "波長重み",
  "REF": "基準波長",
  "YAN": "Y画角",
  "XAN": "X画角",
  "YOB": "Y物高",
  "XOB": "X物高",
  "YIM": "Y像高",
  "XIM": "X像高",
  "EPD": "入射瞳径",
  "FNO": "F値",
  "PIM": "近軸合焦",
  "EVAL": "評価",
  "ANALYSIS": "解析",
  "FIR": "一次光学量",
  "LIS": "一覧",
  "SUR": "面一覧",
  "VIE": "光学配置",
  "SPO": "スポット図",
  "MTF": "変調伝達関数",
  "PSF": "点像分布関数",
  "FAN": "横収差図",
  "GO": "実行",
  "OPTION": "設定",
  "DUP": "構成複製",
  "UNDO": "取り消し",
  "REDO": "やり直し",
  "CLS": "ログ消去",
  "HELP": "ヘルプ",
  "COMPAT": "互換範囲",
  "WAV": "波面診断",
  "OPD": "光路差診断",
  "WASM": "計算エンジン",
  "DDM": "寸法単位",
  "OFFSET": "測定鏡変位"
};


const reverse=(labels:Record<string,string>)=>new Map(Object.entries(labels).map(([id,label])=>[label,id]));
export const alternateCommandNames:Record<string,string[]> = {
  FLIP:['レンズフリップ'], LDE:['レンズデータエディタ'], EVAL:['設計要件評価'],
};
const commandIds=reverse(commandNamesJa);
for(const [id,names] of Object.entries(alternateCommandNames)) for(const name of names) commandIds.set(name,id);
const operandIds=reverse(operandNamesJa);
export function operandId(name:string) { return operandIds.get(name) ?? name; }

const ldeActions:Record<string,string> = {
  光学系:'SYSTEM', 面:'SURFACE', 表示:'SHOW', 反転:'FLIP', レンズ反転:'FLIP', 可変:'V', ソルブ:'S',
  固定:'FIX', 最適化:'OPTIMIZE', 共通:'COMMON', 上書き:'OVERRIDE', リセット:'RESET', 選択解除:'CLEAR',
};
const ldeFields:Record<string,string> = {
  曲率半径:'RADIUS', X曲率半径:'RADIUSX', Y曲率半径:'RADIUSY', 面間隔:'THICKNESS', 媒質:'MATERIAL', 円錐定数:'K',
  X偏心:'DECENTERX', Y偏心:'DECENTERY', Z偏心:'DECENTERZ', X傾斜:'TILTX', Y傾斜:'TILTY', Z傾斜:'TILTZ', 変換順序:'ORDER',
};
const syntaxArgs:Record<string,Record<string,string>> = {
  LEN:{新規:'NEW'}, LIS:{すべて:'ALL',コメント:'COM'}, RDM:{有効:'YES',無効:'NO'}, PIM:{有効:'YES',無効:'NO'},
  RMD:{反射:'REFL',屈折:'REFR'}, OPTION:{瞳:'PUPIL',自動:'AUTO'}, THI:{近軸像高:'HMY',無限大:'INF'},
  WASM:{再読込:'reload'}, DDM:{ミリメートル:'M'}, OFFSET:{測定鏡:'M1'},
};
const diagnosticKeys:Record<string,string> = {
  詳細:'detail', 主光線:'chief', 基準点:'point', 出口:'exit', 光線:'ray', 標本化:'sampling', 瞳:'pupil',
  参照球:'sphere', 基底:'basis', 直接:'direct', 相対位置:'rsi', 像側主光線:'imgchief', 当てはめ:'fit',
  格子:'grid', 除去項:'mode', デフォーカス:'defocus', 規格化:'norm', 波長:'wl', 重み:'wt',
};
const diagnosticValues:Record<string,string> = {
  絞り:'stop', 入射瞳:'entrance', 通過瞳:'transmitted', 主光線:'chief', 近軸:'paraxial', 指定点:'target', 中心:'center',
  実効:'effective', 公称:'nominal', 波長別公称:'per-wavelength-nominal', 画角別:'field', 全系:'global',
  球面:'sphere', 主波長:'primary', 波長別:'per-wavelength', なし:'raw', ピストン:'piston', ピストンチルト:'piston-tilt',
  参照球チルト:'reference-sphere-tilt', ピストンデフォーカス:'piston-defocus', ピストンチルトデフォーカス:'piston-tilt-defocus',
  波長別最良焦点:'per-wavelength-best-focus', 近軸固定球:'paraxial-fixed-sphere', 波長別最良焦点固定球:'per-wavelength-best-focus-fixed-sphere',
  固定:'fixed', 実行時:'runtime',
};
function surfaceToken(token:string) {
  if(token==='物面') return 'SO';
  if(token==='像面') return 'SI';
  return token.replace(/^面([0-9０-９]+)(?:(?:\.\.|〜|～)面?([0-9０-９]+))?$/,(_,first,last)=>
    'S'+first.normalize('NFKC')+(last?'..'+last.normalize('NFKC'):''));
}

/** Only translate syntax. Titles, comments, materials and system names belong to the design. */
export function commandTokens(tokens:string[]):string[] {
  const [head,...args]=tokens;
  const name=commandIds.get(head) ?? surfaceToken(head);
  const op=name.toUpperCase();
  if(op==='WAV' || op==='OPD') {
    return [name,...args.map(arg=>arg.replace(/^([^=]+)=(.+)$/,(_,key,value)=>
      (diagnosticKeys[key]??key)+'='+(diagnosticValues[value]??value)))];
  }
  if(op==='HELP' && args.length) args[0]=commandIds.get(args[0]) ?? args[0];
  if(op==='EVAL' && args.length) {
    args[0]=operandId(args[0]);
    for(let i=1;i<args.length;i++) args[i]=args[i].replace(/^引数([1-5])=/,'param$1=');
  }
  if(op==='LDE' && args.length) {
    const action=(ldeActions[args[0]] ?? args[0]).toUpperCase();
    args[0]=action;
    if(action==='FLIP') return ['FLIP',...args.slice(1).map(surfaceToken)];
    if(action==='SURFACE' && args[1]) args[1]=surfaceToken(args[1]);
    if(action==='OPTIMIZE' && args[1]==='接続系') args[1]='CONNECTED';
    if(['V','S','FIX','COMMON','OVERRIDE','RESET'].includes(action) && args[1]) {
      args[1]=ldeFields[args[1]] ?? args[1];
      if(action==='S' && args[2]) args[2]=args[2]==='合焦'?'FOCUS':surfaceToken(args[2]);
    }
  }
  if(['FLIP','INS','DEL','SUR','RDY','CUY','THI','TIN','GLA','CIR','K','ASP','CON','SPH','SLB','RMD','REFL','REFR','STO','A','B','C','D','E','F','G','H','J','RADIUS','THICKNESS','GLASS','GL1','APERTURE_RADIUS'].includes(op) && args.length) {
    if(!(['SLB','GLA','GLASS','GL1'].includes(op) && args.length===1)) args[0]=surfaceToken(args[0]);
    if(op==='FLIP' && args[1]) args[1]=surfaceToken(args[1]);
  }
  const keywords=syntaxArgs[op];
  return [name,...(keywords?args.map(arg=>Object.hasOwn(keywords,arg)?keywords[arg]:arg):args)];
}

const examples:Record<string,string>={
  LEN:'レンズ 新規', TIT:"レンズ名 '比較用の光学系'", S:'面1 50 5 N-BK7 / 面1 / 面 50 5 N-BK7',
  LDE:'レンズデータ 光学系 <名前> / レンズデータ 面 面1 / レンズデータ 表示 / レンズデータ 可変 曲率半径 / レンズデータ ソルブ 面間隔 合焦 / レンズデータ 固定 曲率半径 / レンズデータ 最適化 接続系',
  FLIP:'レンズ反転 面2 面4', RDY:'曲率半径 面1 50', THI:'面間隔 面1 5', GLA:'ガラス 面1 N-BK7', CIR:'開口半径 面1 10',
  SLB:"面コメント 面1 '前面'", RMD:'面作用 面1 反射 / 面作用 面1 屈折', RDM:'半径入力 有効 / 半径入力 無効',
  PIM:'近軸合焦 / 近軸合焦 無効', HELP:'ヘルプ / ヘルプ 波長', EVAL:'評価 有効焦点距離 引数1=1', ANALYSIS:'解析 光路差ファン',
  OPTION:'設定 瞳 / 設定 瞳 64 / 設定 瞳 自動', LIS:'一覧 / 一覧 すべて / 一覧 コメント',
  DDM:'寸法単位 ミリメートル', WASM:'計算エンジン 再読込', OFFSET:'測定鏡変位 測定鏡 0.1',
};
export function japaneseUsage(id:string,usage:string):string {
  return examples[id] ?? usage.replace(/^[A-Z]+|(?<= \/ )[A-Z]+|(?<=; )[A-Z]+/g,word=>commandNamesJa[word]??word)
    .replace(/\bS(?=\d)/g,'面');
}
