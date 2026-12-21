import { coefficientOrder, higherTermsKey, polynomialFamily, setPolynomialCoefficient } from '../../optical/asphere-polynomial.ts';
import { operandNamesJa } from '../shared/operand-names-ja.ts';
import { isCoordTransSurface } from '../../raytracing/core/ray-paraxial.ts';
import { WIN_ANALYSIS_ITEMS } from '../app/analysis-menu.ts';
import { parseOptimization, type OptimizationRequest } from './optimization-command.ts';
import { parsePupilSampling } from './pupil-sampling.ts';

export type CommandRow = Record<string, any>;
export interface LensDocument {
  title: string;
  rows: CommandRow[];
  source: CommandRow[];
  fields: CommandRow[];
  systemData: Record<string, any>;
}
export interface CommandSession {
  surface: number;
  radiusMode: boolean;
  pendingAnalysis?: string;
}
export interface CommandSpec {
  name: string;
  aliases?: string[];
  surfaceFirst?: boolean;
  usage: string;
  description: string;
  group: 'レンズ' | '面編集' | '条件' | '解析' | '操作';
  compatibility: '共通' | 'OpTaliX' | 'CODE V' | 'co-opt';
}
const spec = (name: string, usage: string, description: string, group: CommandSpec['group'], compatibility: CommandSpec['compatibility'] = '共通', aliases?: string[]): CommandSpec => ({ name, usage, description, group, compatibility, aliases: aliases ?? [] });
// The selector is the first argument in the execution form of these commands.
const surfaceSpec = (...args: Parameters<typeof spec>): CommandSpec => ({ ...spec(...args), surfaceFirst: true });
const legacyCoefficients = ['A','B','C','D','E','F','G','H','J'];
export const COMMANDS: CommandSpec[] = [
  spec('LEN', 'LEN NEW / LEN', '新しいレンズを別の構成として作成。以前の構成も保持。', 'レンズ'),
  spec('TIT', "TIT 'Lens title'", 'レンズ名を設定。引用符の中の空白や ; ! も保持。', 'レンズ', '共通', ['TITLE']),
  spec('S', 'S1 50 5 N-BK7 / S1 / S 50 5 N-BK7', 'Sn は面を選択・上書き。S は現在位置に面を挿入。', '面編集'),
  surfaceSpec('LDE', 'LDE SHOW / S1 LDE SHOW / LDE SYSTEM <name> / LDE SURFACE S1 / S2..S4 FLIP / S1 LDE V RDY / S2 LDE S RDY S1 -1 0 / S2 LDE S THI FOCUS / S1 LDE FIX RDY / LDE OPTIMIZE / LDE OPTIMIZE CONNECTED / S1 LDE COMMON A4 0.0001 / S1 LDE OVERRIDE THI 25 / S1 LDE RESET THI / LDE CLEAR',
    '光学系・面を選び、数値の編集、固定・可変・ソルブの設定、評価・制約に対する最適化を行います。', '面編集', 'co-opt'),
  surfaceSpec('FLIP', 'S2..S4 FLIP / S2 FLIP S4', '選択中の光学系の指定面範囲を前後反転します。', '面編集', 'co-opt'),
  surfaceSpec('INS', 'S2 INS / S2..4 INS', '指定面の直前に平面を挿入。', '面編集'),
  surfaceSpec('DEL', 'S2 DEL / S2..4 DEL', '指定した面を削除。物面と像面は保護。', '面編集'),
  surfaceSpec('RDY', 'S1 RDY 1000 / S1..3 RDY 50 / S1 RADIUS 50', 'Y曲率半径 [mm]。0・INF・1e11以上は平面。', '面編集', '共通', ['RADIUS']),
  surfaceSpec('CUY', 'S1 CUY 0.02', 'Y曲率 [1/mm]。0 は平面。', '面編集'),
  surfaceSpec('THI', 'S1 THI 5 / S1 THICKNESS 5', '面の後の間隔 [mm]。SO THI INF で無限遠物体。', '面編集', '共通', ['THICKNESS']),
  surfaceSpec('TIN', 'S1 TIN 0.5', '面間隔を指定量だけ加算 [mm]。', '面編集', 'OpTaliX'),
  surfaceSpec('GLA', 'S1 GLA N-BK7 / S2 GLA AIR / S1 GLASS N-BK7', '面の後の媒質。空の値は AIR。ガラス名を照合。', '面編集', '共通', ['GL1', 'GLASS']),
  surfaceSpec('STO', 'S1 STO', '開口絞りの面を指定。曲面と同一位置の絞りも可。', '面編集'),
  surfaceSpec('CIR', 'S1 CIR 10 / S1 APERTURE_RADIUS 10', '円形開口の半径 [mm]。', '面編集', 'CODE V', ['APERTURE_RADIUS']),
  surfaceSpec('K', 'S1 K -1', '選択した非球面の円錐定数。', '面編集'),
  surfaceSpec('ASP', 'S1..2 ASP', '偶数次非球面に設定。', '面編集'),
  surfaceSpec('CON', 'S1 CON', '円錐面に設定（偶数次非球面として保持）。', '面編集'),
  surfaceSpec('SPH', 'S1 SPH', '球面に変更。円錐定数・非球面係数をクリア。', '面編集'),
  ...Array.from({length:11}, (_, i) => {
    const order = 2 * (i + 1);
    const alias = legacyCoefficients[i - 1];
    return surfaceSpec('A'+order, `S1 A${order} 1e-8`, `${order}次の偶数次非球面係数。`, '面編集', 'co-opt', alias ? [alias] : []);
  }),
  ...Array.from({length:10}, (_, i) => {
    const order = coefficientOrder('odd', i + 1);
    return surfaceSpec('A'+order, `S1 A${order} 1e-6`, `${order}次の奇数次非球面係数。`, '面編集', 'co-opt');
  }),
  surfaceSpec('AODD', 'S1 AODD 5 2e-9 / S1 A23 1e-30', '3以上の奇数の次数と係数を指定。', '面編集', 'co-opt'),
  surfaceSpec('AEVEN', 'S1 AEVEN 4 1e-8 / S1 A24 1e-30', '次数と値を指定する偶数次非球面係数。', '面編集', 'co-opt'),
  surfaceSpec('RMD', 'S1 RMD REFL / S1 RMD REFR', '反射／屈折を設定。後続間隔の符号は入力値を使用。', '面編集'),
  surfaceSpec('REFL', 'S1 REFL', '反射面に変更。', '面編集', 'OpTaliX'),
  surfaceSpec('REFR', 'S1 REFR', '屈折面に変更。', '面編集', 'OpTaliX'),
  spec('RDM', 'RDM / RDM YES / RDM NO', '面の省略入力を半径／曲率モードに切替。', '面編集'),
  surfaceSpec('SLB', "S1 SLB 'Front surface'", '面のコメントを設定。', '面編集', 'CODE V'),
  spec('WL', 'WL 486.1327nm 587.5618nm 656.2725nm', '波長は nm / µm を明示可。単位なしは10未満をµm、100以上をnmとして共通解釈。', '条件'),
  spec('WTW', 'WTW 1 2 1', '波長の相対重み。波長数と同じ個数を指定。', '条件'),
  spec('REF', 'REF 2', '基準波長の番号（1から）。', '条件'),
  spec('YAN', 'YAN 0 5 10', 'Y方向の物体側画角 [deg]。', '条件'),
  spec('XAN', 'XAN 0 0 0', 'X方向の物体側画角 [deg]。', '条件'),
  spec('YOB', 'YOB 0 2 4', 'Y方向の物高 [mm]。', '条件'),
  spec('XOB', 'XOB 0 0 0', 'X方向の物高 [mm]。', '条件'),
  spec('YIM', 'YIM 0 2 4', 'Y方向の近軸像高 [mm]。', '条件'),
  spec('XIM', 'XIM 0 0 0', 'X方向の近軸像高 [mm]。', '条件'),
  spec('EPD', 'EPD 20', '入射瞳径 [mm]。近軸瞳倍率に合わせて絞り径を設定。', '条件'),
  spec('FNO', 'FNO 4', '無限遠結像で EFL / FNO から入射瞳径を設定。', '条件'),
  spec('PIM', 'PIM / PIM YES / PIM NO / S2 THI HMY 0', '近軸像位置に自動合焦。最後の間隔を数値指定すると解除。', '解析'),
  spec('EVAL', 'EVAL EFL param1=1 / EVAL SPOT_SIZE_ANNULAR param1=1 param2=1 param3=rms', '選択中の構成で評価項目を計算し、値を表示します。', '解析', 'co-opt'),
  spec('OPT', 'OPT 10 / OPT / OPT 10 METHOD SQP GRID 32 GLASS TOP5 / OPT 10 SLSQP / OPT 10 AL / OPT 5 GLOBAL-SEARCH ROUNDS 3 SEED 42 SPAN 15 / OPT STATUS / OPT STOP', '最適化を実行。METHOD は SQP、SLSQP、AL、LM、CD、GLOBAL-SEARCH、GLOBAL-SQP、GLOBAL-AL、GLOBAL-LM。先頭の整数は1回あたりの最大反復数、ROUNDS は探索回数、GRID は瞳の一辺の分割数（4以上）。GLOBAL-SEARCH は SEED と SPAN（%）も指定できます。SLSQP は連続変数を数値微分します。KKT-SQP・AL系は GLASS TOP5（学習で絞る）または GLASS ALL（全候補）に対応します。省略時は画面の設定を使います。', '解析', 'co-opt'),
  spec('ANALYSIS', 'ANALYSIS <id> / ANALYSIS opd-fan', '解析画面を開きます。HELP ANALYSIS で識別子を確認できます。', '解析', 'co-opt'),
  spec('FIR', 'FIR', '一次光学量（焦点距離・像距離・瞳径）を表示。', '解析'),
  spec('LIS', 'LIS / LIS ALL / LIS COM', 'レンズの条件・面データを表示。', '解析', '共通', ['LIST']),
  surfaceSpec('SUR', 'S1 SUR / S1..3 SUR / SUR', '面データを表示。物面は SO / S0、像面は SI。', '解析', 'CODE V'),
  spec('VIE', 'VIE; GO', '既存のレンズ描画画面を開く。', '解析'),
  spec('SPO', 'SPO; GO', '既存のスポット解析を開く。', '解析', 'OpTaliX', ['SPOT']),
  spec('MTF', 'MTF; GO', '既存のMTF解析を開く。', '解析'),
  spec('PSF', 'PSF; GO', '既存のPSF解析を開く。', '解析'),
  spec('FAN', 'FAN; GO', '既存の横収差解析を開く。', '解析', 'OpTaliX'),
  spec('GO', 'GO', '直前の解析を再表示。VIE などの解析名だけでも実行可。', '解析'),
  spec('OPTION', 'OPTION PUPIL / OPTION PUPIL 64 / OPTION PUPIL AUTO', '波面・PSF・MTF・像シミュレーションの共通瞳サンプリングを確認・設定。AUTO で解析別の初期値に戻す。', '解析', 'co-opt'),
  spec('DUP', 'DUP', '順次系を面単位で編集できる構成に複製。元の構成を保持。', '操作', 'co-opt'),
  spec('UNDO', 'UNDO', '直前の変更一組を取り消し。', '操作', 'co-opt'),
  spec('REDO', 'REDO', '取り消した変更をやり直し。', '操作', 'co-opt'),
  spec('CLS', 'CLS', '表示ログだけをクリア。', '操作', 'co-opt', ['CLEAR']),
  spec('HELP', 'HELP / HELP RDY', '対応構文と入力例を表示。', '操作', 'co-opt', ['?']),
  spec('COMPAT', 'COMPAT', '互換範囲と制限を表示。', '操作', 'co-opt'),
  spec('DDM', 'DDM M', '寸法単位をミリメートルに設定。', '条件'),
  spec('WASM', 'WASM reload', '光学計算エンジンを再読み込み。', '操作', 'co-opt'),
  spec('OFFSET', 'OFFSET M1 0.1', '測定鏡の変位を µm で指定。', '面編集', 'co-opt'),
  spec('WAV', 'WAV 65', '従来の波面診断。追加引数は HELP WAV を参照。', '解析', 'co-opt'),
  spec('OPD', 'OPD', '従来のOPD診断。追加引数は HELP OPD を参照。', '解析', 'co-opt'),
];
export const COMPATIBILITY_NOTES = [
  'CODE V / OpTaliX の基本的な順次系入力の部分互換です。完全なマクロ実行環境ではありません。',
  '入力方式は共通です。WL の単位なし値は 0<λ<10 を µm、λ>=100 を nm と解釈。10〜100未満は単位を明示してください。',
  '寸法は mm、角度は deg。物面 S0/SO、像面 SI、面範囲 S1..3。大小文字は不問。',
  'RADIUS / THICKNESS / GLASS / APERTURE_RADIUS は co-opt の長い別名です。短縮形は RDY / THI / GLA / CIR。',
  '解析名は co-opt の既存解析を開きます。計算法・既定値・数値結果の一致を保証するものではありません。',
  '式・変数・ループ・条件分岐・外部ファイル実行・ズーム指定・ピックアップ・独自ガラス定義は未対応です。',
  '対応外の命令・余分な引数はエラー。複数行は全件を検証してから一括反映し、エラー時は変更しません。',
  '座標変換行は SUR で表示できます。偏心・傾き・変換順序は 拡張データエディタで編集します。',
  'LEN NEW は新しい構成を作成。既存ブロック系の構造変更には DUP で面編集用コピーを作成してください。',
  'PIM は近軸像位置の自動合焦。反射後の間隔は符号付きで明示。単位変更 DDM は M（mm）のみ。',
];
export interface ParsedCommand { text: string; tokens: string[]; line: number; column: number }
export class CommandError extends Error {
  line: number;
  column: number;
  command: string;
  constructor(message: string, item?: Partial<ParsedCommand>) {
    super(message); this.name = 'CommandError'; this.line = item?.line ?? 1;
    this.column = item?.column ?? 1; this.command = item?.text ?? '';
  }
}
/** Quotes and comments are scanned once; semicolons inside strings never execute. */
export function parseCommands(input: string): ParsedCommand[] {
  const commands: ParsedCommand[] = [];
  let tokens: string[] = [], token = '', tokenStarted = false, text = '', quote = '', comment = false;
  let line = 1, column = 1, startLine = 1, startColumn = 1;
  const flushToken = () => { if (tokenStarted) tokens.push(token); token = ''; tokenStarted = false; };
  const flushCommand = () => {
    flushToken();
    if (tokens.length) {
      if (isSelector(tokens[0]) && tokens.length > 1) {
        const operation = tokens[1].toUpperCase();
        if (surfaceCommand(operation)) {
          const [selector, command, ...values] = tokens;
          tokens = [command, selector, ...values];
        }
      }
      if (tokens[0].toUpperCase() === 'LDE' && tokens[1]?.toUpperCase() === 'FLIP') tokens.shift();
      commands.push({ tokens, text: text.trim(), line: startLine, column: startColumn });
    }
    tokens = []; text = '';
  };
  const source = input.replace(/\r\n?/g, '\n');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\n') {
      if (quote) throw new CommandError('引用符を閉じてください。', { line: startLine, column: startColumn, text });
      flushCommand(); comment = false; line++; column = 1; startLine = line; startColumn = 1; continue;
    }
    if (comment) { column++; continue; }
    if (quote) {
      text += c;
      if (c === quote) {
        if (source[i + 1] === quote) { token += c; text += c; i++; column++; } else quote = '';
      } else token += c;
    } else if (c === '!' || (c === '#' && !tokenStarted)) {
      flushToken(); comment = true;
    } else if (c === ';') {
      flushCommand(); startLine = line; startColumn = column + 1;
    } else if (/\s/.test(c)) {
      text += c; flushToken();
    } else {
      if (!text.trim()) { startLine = line; startColumn = column; }
      text += c; tokenStarted = true;
      if (c === "'" || c === '"') quote = c; else token += c;
    }
    column++;
  }
  if (quote) throw new CommandError('引用符を閉じてください。', { line: startLine, column: startColumn, text });
  flushCommand();
  return commands;
}
export function readNumber(raw: string, allowInfinity = false): number | 'INF' {
  const value = String(raw ?? '').trim().replace(/[−–]/g, '-');
  if (allowInfinity && /^[+]?inf(?:inity)?$/i.test(value)) return 'INF';
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eEdD][+-]?\d+)?$/.test(value)) throw new Error(`数値が必要です: ${raw || '(空欄)'}。式は未対応です。`);
  const n = Number(value.replace(/[dD]/, 'e'));
  if (!Number.isFinite(n)) throw new Error(`有限の数値を指定してください: ${raw}`);
  return allowInfinity && Math.abs(n) > 1e10 ? 'INF' : n;
}
/** Accept the common nm and micrometre forms without a software mode switch. */
export function readWavelength(raw: string): number {
  const match = raw.trim().match(/^(.*?)(nm|um|µm|μm)?$/i)!;
  const n = readNumber(match[1]) as number;
  let unit = match[2]?.toLowerCase();
  if (!unit) {
    if (n > 0 && n < 10) unit = 'um';
    else if (n >= 100) unit = 'nm';
    else throw new Error('波長 ' + raw + ' は単位が曖昧です。例: 50nm / 50um のように明示してください。');
  }
  const value = unit === 'nm' ? n / 1000 : n;
  if (!(value > 0 && value < 1000)) throw new Error('波長が範囲外です: ' + raw + '。正の波長を nm / µm で指定してください。');
  // Keep equivalent nm and micrometre inputs identical after unit conversion.
  return Number(value.toPrecision(15));
}
export function blankSurface(): CommandRow {
  return { configurationSurfaceId: crypto.randomUUID(), 'object type': '', surfType: 'Spherical', radius: 'INF', thickness: 0, material: 'AIR', semidia: 10, conic: 0, comment: '' };
}
export function newLensDocument(): LensDocument {
  return {
    title: 'Untitled lens',
    rows: [{ ...blankSurface(), 'object type': 'Object', thickness: 'INF', semidia: '' }, { ...blankSurface(), __commandStop: true, semidia: 5 }, { ...blankSurface(), 'object type': 'Image', thickness: 0, material: '' }],
    source: [{ id: 1, wavelength: 0.5875618, weight: 1, primary: 'Primary Wavelength' }],
    fields: [{ id: 1, enabled: true, xHeightAngle: 0, yHeightAngle: 0, position: 'Angle', angle: 0 }],
    systemData: { entrancePupilDiameterMm: 10 },
  };
}
export function surfaceIndices(selector: string, document: LensDocument, current = 1, allowInsert = false): number[] {
  const s = String(selector ?? '').toUpperCase();
  if (!s) return [Math.min(Math.max(0, current), document.rows.length - 1)];
  const last = document.rows.length - 1;
  const single = (v: string) => {
    const text = v.replace(/^S/, '');
    if (text === 'O') return 0;
    if (text === 'I') return last;
    if (text === 'L') return last - 1;
    if (!/^\d+$/.test(text)) throw new Error(`面指定が不正です: ${selector}。例: S1、S1..3、SO、SI。`);
    return Number(text);
  };
  const parts = s.split('..');
  if (parts.length > 2) throw new Error(`面範囲が不正です: ${selector}`);
  const start = single(parts[0]), end = parts.length === 2 ? single(parts[1]) : start;
  if (start > end || start < 0 || (!allowInsert && end > last) || (allowInsert && (start > last || end > last + 499))) throw new Error(`面が範囲外です: ${selector}。現在は S0〜S${last}（SI）。`);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
const isSelector = (s: string) => /^S(?:\d+|O|I|L)(?:\.\.(?:S)?(?:\d+|O|I|L))?$/i.test(s ?? '');
function surfaceCommand(name: string) {
  return /^A\d+$/i.test(name) || COMMANDS.some(c => c.surfaceFirst && (c.name === name || c.aliases?.includes(name)));
}
export function surfaceInput(value: string) {
  const match = /^\s*(\S+)\s+(.*)$/.exec(value);
  return match && isSelector(match[1]) ? {selector:match[1], command:match[2].trimStart()} : undefined;
}
export function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—';
  if (value === Infinity || /^inf(?:inity)?$/i.test(String(value))) return 'INF';
  return typeof value === 'number' ? Number(value.toPrecision(9)).toString() : String(value);
}
export function surfaceLabel(index: number, count: number): string {
  return index === 0 ? 'SO' : index === count - 1 ? 'SI' : `S${index}`;
}

// Keep numeric values separate from labels, identifiers and user-authored text.
// The UI can change precision without executing a command a second time.
export type OutputPart = string | { raw: string; auto: string; width: number; coefficient: boolean };
export function outputNumber(value: unknown, width = 0, coefficient = false, auto = String(value)): OutputPart {
  const raw = String(value ?? '');
  return raw.trim() && Number.isFinite(Number(raw)) ? {raw, auto, width, coefficient} : auto.padEnd(width);
}
const cell = (value: unknown, width = 0) => outputNumber(value, width, false, displayValue(value));
export function renderOutput(parts: OutputPart[], format?: (raw: string, coefficient: boolean)=>string) {
  return parts.map(part => {
    if (typeof part === 'string') return part;
    const shown = format ? format(part.raw,part.coefficient) : part.auto;
    return shown.padEnd(part.width && format ? Math.max(part.width,shown.length+1) : part.width);
  }).join('');
}
const sequence = (values: unknown[]) => values.flatMap((v,i)=>[i ? ', ' : '',outputNumber(v)]);
function coordinateParts(row: CommandRow, text: (label:string)=>string): OutputPart[] | undefined {
  if (!isCoordTransSurface(row)) return;
  const axis = (key:string)=>cell(row[key] ?? row.parameters?.[key] ?? 0);
  const xyz = (prefix:string)=>[axis(prefix+'X'),', ',axis(prefix+'Y'),', ',axis(prefix+'Z')];
  const order = row.order ?? row.parameters?.order;
  const coordReturn = row.coordReturn ?? row.parameters?.coordReturn;
  const details: OutputPart[] = [text('偏心')+' XYZ (', ...xyz('decenter'), ') mm · '+text('傾き')+' XYZ (', ...xyz('tilt'), ') °'];
  if (order != null && order !== '') details.push(' · '+text('順序')+' '+order);
  if (coordReturn && coordReturn !== 'none') details.push(' · '+text('復帰')+' '+coordReturn+' ('+text('参照面')+' '+(row.toSurf ?? row.parameters?.toSurf ?? 0)+')');
  return details;
}
export function coordinateTransformSummary(row: CommandRow, text = (label: string) => label) {
  const parts = coordinateParts(row,text);
  return parts && renderOutput(parts);
}

function requireOpticalSurface(row: CommandRow) {
  if (isCoordTransSurface(row)) throw new Error('座標変換の編集は 拡張データエディタを使用してください。');
}
function listingParts(document: LensDocument, indices: number[]|undefined, text:(label:string)=>string): OutputPart[][] {
  return [
    [document.title+'   |   '+(document.rows.length - 2)+' '+text('surfaces')+'   |   mm'],
    [text('SUR    RADIUS           THICKNESS        MEDIUM          SEMI-DIA     TYPE')],
    ...(indices ?? document.rows.map((_, i) => i)).map(i => {
      const row = document.rows[i];
      const label = surfaceLabel(i, document.rows.length);
      const transform = coordinateParts(row, text);
      if (transform) return [label.padEnd(7)+text('座標変換')+' · ', ...transform];
      const summary = [(label + (row.__commandStop || row['object type'] === 'Stop' ? '*' : '')).padEnd(7),
        cell(row.radius,17), cell(row.thickness,17), String(row.material || 'AIR').padEnd(16),
        cell(row.semidia,13), text(row.surfType || 'Spherical')];
      const family = polynomialFamily(row);
      if (!indices || !family) return summary;
      const first = family === 'even' ? 0 : 1;
      const terms = Array.from({length:11-first}, (_, i) => [coefficientOrder(family,i+first), row['coef'+(i+first)]])
        .concat(Object.entries(row[higherTermsKey(family)] ?? {}).map(([order,value]) => [Number(order),value]));
      summary.push('  K=',outputNumber(Number(row.conic || 0),0,true));
      for (const [order,value] of terms) if (Number(value)) summary.push('  A'+order+'=',outputNumber(value,0,true));
      return summary;
    }),
    [text('* aperture stop')],
  ];
}
export function lensListing(document: LensDocument, indices?: number[], text = (label: string) => label) {
  return listingParts(document,indices,text).map(parts=>renderOutput(parts));
}
export interface ParaxialResult { focalLength: number; imageDistance: number; backFocalLength: number; entrancePupilDiameter: number; exitPupilDiameter: number }
export interface CommandServices {
  onNumericLine?: (index:number, parts:OutputPart[])=>void;
  text?: (label: string) => string;
  operandParameters?: (operand: string) => string[] | undefined;
  resolveGlass: (name: string) => string;
  paraxial: (document: LensDocument) => ParaxialResult | null;
}
export type CommandAction = { kind: 'optimize'; request: OptimizationRequest } | { kind: 'flip'; first: number; last: number } | { kind: 'evaluate'; operand: string; parameters: Record<string, string> } | { kind: 'analysis' | 'legacy' | 'undo' | 'redo' | 'clear' | 'pupilSampling'; value?: string }
export interface CommandPlan {
  document: LensDocument;
  session: CommandSession;
  messages: string[];
  actions: CommandAction[];
  changed: boolean;
  newLens: boolean;
  duplicate: boolean;
  commands: ParsedCommand[];
}
const clone = <T>(value: T): T => structuredClone(value);
const analysisNames: Record<string, string> = { VIE: 'render', SPO: 'spot-diagram', SPOT: 'spot-diagram', MTF: 'mtf', PSF: 'psf', FAN: 'transverse-aberration' };
export function planCommands(input: string | ParsedCommand[], original: LensDocument, previousSession: CommandSession, services: CommandServices): CommandPlan {
  const commands = typeof input==='string' ? parseCommands(input) : input;
  let document = clone(original);
  const session: CommandSession = { surface: previousSession.surface, radiusMode: previousSession.radiusMode, pendingAnalysis: previousSession.pendingAnalysis };
  const plan: CommandPlan = { document, session, messages: [], actions: [], changed: false, newLens: false, duplicate: false, commands };
  const text = services.text ?? ((label: string) => label);
  const message = (s: string) => plan.messages.push(text(s));
  const result = (...parts: OutputPart[]) => {
    if (parts.some(p=>typeof p !== 'string')) services.onNumericLine?.(plan.messages.length,parts);
    message(renderOutput(parts));
  };
  const mutate = () => { plan.changed = true; };
  const argsCount = (args: string[], min: number, max = min) => { if (args.length < min || args.length > max) throw new Error(`引数の数が違います。${min === max ? min : `${min}〜${max}`}個指定してください。HELP で構文を確認できます。`); };
  const numeric = (s: string) => readNumber(s) as number;
  const primary = () => document.source.find(row => !!row.primary)?.wavelength ?? document.source[0]?.wavelength;
  const focus = () => {
    requireOpticalSurface(document.rows[document.rows.length - 2]);
    const result = services.paraxial(document);
    if (!result || !Number.isFinite(result.imageDistance)) throw new Error('近軸像位置を求められません。半径・媒質・物体距離を確認してください。');
    const row = document.rows[document.rows.length - 2];
    row.thickness = result.imageDistance;
  };
  const calibratePupil = () => {
    const epd = Number(document.systemData.entrancePupilDiameterMm);
    if (!(epd > 0)) return;
    const stop = document.rows.find(row => row.__commandStop || row['object type'] === 'Stop');
    if (!stop) throw new Error('絞り面がありません。STO S1 などで指定してください。');
    const result = services.paraxial(document);
    const actual = Number(result?.entrancePupilDiameter);
    if (!(actual > 0) || !Number.isFinite(actual)) throw new Error('入射瞳倍率を求められません。絞り位置・レンズの条件を確認してください。');
    const previousRadius = Number(stop.__commandStopSemidia ?? stop.semidia) || 5;
    const nextRadius = previousRadius * epd / actual;
    if (Math.abs(Number(stop.semidia) - previousRadius) < 1e-9) stop.semidia = nextRadius;
    stop.__commandStopSemidia = nextRadius;
  };
  for (const item of commands) {
    try {
      const [rawName, ...args] = item.tokens;
      let name = rawName.toUpperCase();
      const definition = COMMANDS.find(c => c.name === name || c.aliases?.includes(name));
      if (definition) name = definition.name;
      if (commands.length > 1 && ['UNDO', 'REDO', 'CLS', 'FLIP', 'OPT'].includes(name)) throw new Error(`${name} は単独で実行してください。`);
      if (name === 'HELP') {
        argsCount(args, 0, 1);
        const match = args[0] ? COMMANDS.find(c => c.name === args[0].toUpperCase() || c.aliases?.includes(args[0].toUpperCase())) ?? (/^A\d+$/i.test(args[0]) ? COMMANDS.find(c => c.name === (Number(args[0].slice(1)) % 2 ? 'AODD' : 'AEVEN')) : null) : null;
        if (args[0] && !match) throw new Error(`ヘルプが見つかりません: ${args[0]}。COMPAT で対応範囲を確認できます。`);
        if (match) {
          message(`${match.usage}\n${text(match.description)}  [${text(match.compatibility)}]`);
          if (match.name === 'EVAL') message(Object.entries(operandNamesJa)
            .filter(([id])=>id!=='REQMATH' && services.operandParameters?.(id)).map(([id,label])=>id+' · '+label).join('\n'));
          if (match.name === 'ANALYSIS') message(WIN_ANALYSIS_ITEMS.map(item => item.value+' · '+text(item.label)).join('\n'));
          if (match.name === 'WAV' || match.name === 'OPD') message('例: WAV 65 mode=piston-tilt detail=1 / OPD chief=stop detail=1。従来診断のオプション: detail=1 / chief=stop|entrance|transmitted / point=chief|paraxial|target。WAV: grid、mode=raw|piston|piston-tilt、wl=µm,...、wt=weight,...。');
        } else message(COMMANDS.map(c => `${c.name.padEnd(6)} ${text(c.description)}`).join('\n'));
      } else if (name === 'OPT') {
        plan.actions.push({ kind: 'optimize', request: parseOptimization(args) });
      } else if (name === 'FLIP') {
        const range = /^S(\d+)(?:\s+S|\.\.S?)(\d+)$/i.exec(args.join(' '));
        if (!range) throw Error('S2..S4 FLIP / S2 FLIP S4');
        plan.actions.push({kind:'flip', first:Number(range[1]), last:Number(range[2])});
      } else if (name === 'COMPAT') { argsCount(args, 0); plan.messages.push(...COMPATIBILITY_NOTES.map(text)); }
      else if (name === 'MODE') {
        throw new Error('入力方式は統一されています。MODE 行を削除し、波長には nm / µm を明示できます。');
      } else if (name === 'LEN') {
        argsCount(args, 0, 1); if (args.length && args[0].toUpperCase() !== 'NEW') throw new Error('対応構文は LEN NEW または LEN です。');
        document = newLensDocument(); plan.document = document; session.surface = 1; session.radiusMode = true; session.pendingAnalysis = undefined;
        plan.newLens = true; mutate(); message('新しいレンズを作成。以前の構成は保持します。');
      } else if (name === 'DUP') {
        argsCount(args, 0); plan.duplicate = true; mutate(); document.title += ' · surface copy'; message('面編集用の構成に複製。元の構成は保持します。');
      } else if (name === 'TIT') {
        argsCount(args, 1); if (!args[0].trim()) throw new Error('レンズ名は空にできません。'); document.title = args[0]; mutate(); message(`TIT = ${document.title}`);
      } else if (name === 'RDM') {
        argsCount(args, 0, 1); if (args[0] && !/^(YES|NO)$/i.test(args[0])) throw new Error('RDM YES / RDM NO を使用してください。');
        session.radiusMode = args[0]?.toUpperCase() !== 'NO'; message(`省略入力: ${session.radiusMode ? '半径 [mm]' : '曲率 [1/mm]'}`);
      } else if (name === 'DDM') {
        argsCount(args, 1); if (args[0].toUpperCase() !== 'M') throw new Error('現在の寸法単位は mm のみです。DDM M を使用してください。'); message('寸法単位: mm');
      } else if (name === 'INS' || name === 'DEL') {
        argsCount(args, 1); const indices = surfaceIndices(args[0], document, session.surface, name === 'INS');
        if (indices.some(i => i === 0 || (name === 'DEL' && i === document.rows.length - 1))) throw new Error('物面・像面は削除できず、物面の前への挿入もできません。');
        if (name === 'INS') { document.rows.splice(indices[0], 0, ...indices.map(() => blankSurface())); session.surface = indices[0]; }
        else { if (document.rows.length - indices.length < 3) throw new Error('最低1つの面を残してください。'); document.rows.splice(indices[0], indices.length); session.surface = Math.min(indices[0], document.rows.length - 2); }
        mutate(); message(`${name} ${args[0].toUpperCase()} · ${indices.length}面`);
      } else if (name === 'S' || /^S(?:\d+|O|I|L)$/.test(name)) {
        let indices: number[];
        if (name === 'S') {
          if (!args.length) { session.surface = Math.min(session.surface + 1, document.rows.length - 2); message(`現在面: S${session.surface}`); continue; }
          argsCount(args, 2, 3); const at = Math.max(1, Math.min(session.surface, document.rows.length - 1)); document.rows.splice(at, 0, blankSurface()); indices = [at]; session.surface = at + 1;
        } else { indices = surfaceIndices(name, document); argsCount(args, 0, 3); session.surface = indices[0]; if (!args.length) { message(`現在面: ${name}`); continue; } if (args.length < 2) throw new Error('面の省略入力は 半径 間隔 [媒質] を指定してください。'); }
        const row = document.rows[indices[0]];
        requireOpticalSurface(row);
        const value = readNumber(args[0], true); row.radius = value === 'INF' || value === 0 ? 'INF' : session.radiusMode ? value : 1 / value;
        row.thickness = readNumber(args[1], true);
        if (indices[0] !== 0 && row.thickness === 'INF') throw new Error('無限の間隔は物面にのみ指定できます。');
        if (args.length === 3) row.material = services.resolveGlass(args[2]);
        if (indices[0] === document.rows.length - 2) delete row.__commandParaxialFocus;
        mutate(); result(name+': R=',cell(row.radius),' T=',cell(row.thickness),' '+(row.material || 'AIR'));
      } else if (name === 'AEVEN' || name === 'AODD' || /^A\d+$/.test(name) || ['RDY', 'CUY', 'THI', 'TIN', 'GLA', 'CIR', 'K', 'ASP', 'CON', 'SPH', 'SLB', 'RMD', 'REFL', 'REFR'].includes(name)) {
        const remaining = [...args]; const selector = isSelector(remaining[0]) ? remaining.shift()! : '';
        let order: number | undefined;
        if (name === 'AEVEN' || name === 'AODD' || /^A\d+$/.test(name)) {
          const raw = name === 'AEVEN' || name === 'AODD' ? remaining.shift() ?? '' : name.slice(1);
          order = Number(raw);
          if (!/^\d+$/.test(raw) || !Number.isSafeInteger(order) || order < 2) throw Error('非球面係数の次数は2以上の整数で指定してください。');
          if (name === 'AEVEN' && order % 2) throw Error('AEVEN には2以上の偶数を指定してください。');
          if (name === 'AODD' && order % 2 !== 1) throw Error('AODD には3以上の奇数を指定してください。');
        }
        const indices = surfaceIndices(selector, document, session.surface);
        indices.forEach(index => requireOpticalSurface(document.rows[index]));
        const typed = ['ASP', 'CON', 'SPH', 'REFL', 'REFR'].includes(name);
        if (typed) argsCount(remaining, 0); else if (name === 'THI' && remaining[0]?.toUpperCase() === 'HMY') { argsCount(remaining, 2); if (numeric(remaining[1]) !== 0 || indices.length !== 1 || indices[0] !== document.rows.length - 2) throw new Error('THI Sn HMY 0 は像面直前の面にのみ対応します。'); document.rows[indices[0]].__commandParaxialFocus = true; focus(); mutate(); message('近軸自動合焦を設定。'); continue; }
        else argsCount(remaining, name === 'GLA' ? 0 : 1, 1);
        for (const index of indices) {
          const row = document.rows[index];
          if (row['object type'] === 'Stop' && (order !== undefined || ['RDY', 'CUY', 'GLA', 'K', 'ASP', 'CON'].includes(name))) {
            row['object type'] = ''; row.__commandStop = true;
            const before = document.rows.slice(0, index).filter(r => r['object type'] !== 'Stop' && !isCoordTransSurface(r) && !/^mirror$/i.test(String(r.material))).pop();
            row.material = before?.material || 'AIR'; row.rindex = before?.rindex || ''; row.abbe = before?.abbe || '';
          }
          if (!typed && !remaining.length && name !== 'GLA') { result(name+' S'+index+' = ',cell(row[name === 'THI' ? 'thickness' : 'radius'])); continue; }
          if (name === 'RDY' || name === 'CUY') { const n = readNumber(remaining[0], true); row.radius = n === 'INF' || n === 0 ? 'INF' : name === 'CUY' ? 1 / n : n; }
          else if (name === 'THI' || name === 'TIN') {
            const n = readNumber(remaining[0], name === 'THI');
            if (index !== 0 && n === 'INF') throw new Error('無限の間隔は物面にのみ指定できます。');
            if (name === 'TIN' && !Number.isFinite(Number(row.thickness))) throw new Error('無限の間隔には加算できません。');
            row.thickness = name === 'TIN' ? Number(row.thickness) + Number(n) : n; delete row.__commandParaxialFocus;
          } else if (name === 'GLA') { if (index === document.rows.length - 1) throw new Error('像面の後の媒質は設定できません。'); row.material = services.resolveGlass(remaining[0] || 'AIR'); row.rindex = ''; row.abbe = ''; }
          else if (name === 'CIR') { const n = numeric(remaining[0]); if (!(n > 0)) throw new Error('開口半径は正の値にしてください。'); row.semidia = n; delete row.__commandStopSemidia; if (row.__commandStop || row['object type'] === 'Stop') delete document.systemData.entrancePupilDiameterMm; }
          else if (name === 'SLB') row.comment = remaining[0];
          else if (name === 'RMD' || name === 'REFL' || name === 'REFR') {
            const value = name === 'RMD' ? remaining[0].toUpperCase() : name;
            if (!['REFL', 'REFR'].includes(value)) throw new Error('対応する反射モードは REFL / REFR です。');
            if (index === 0 || index === document.rows.length - 1) throw new Error('反射モードは内部の面に指定してください。');
            if (value === 'REFL') { row.__commandPreviousMaterial = row.material; row.material = 'MIRROR'; } else { row.material = row.__commandPreviousMaterial || 'AIR'; delete row.__commandPreviousMaterial; }
          } else if (name === 'SPH') { row.surfType = 'Spherical'; row.conic = 0; delete row.higherEven; delete row.higherOdd; for (let i = 0; i <= 10; i++) row[`coef${i}`] = 0; }
          else {
            const previous = polynomialFamily(row);
            const family = name === 'K' ? previous ?? 'even' : order !== undefined && order % 2 ? 'odd' : 'even';
            if (previous && family !== previous) {
              const populated = Array.from({length:11}, (_, slot) => Number(row['coef'+slot]) || 0).some(Boolean)
                || Object.keys(row[higherTermsKey(previous)] ?? {}).length > 0;
              if (populated) throw Error(`S${index} の係数を別の次数に読み替えることはできません。面種を変更するには S${index} SPH で係数をクリアしてください。`);
            }
            row.surfType = 'Aspheric '+family;
            if (name === 'K') row.conic = numeric(remaining[0]);
            if (order !== undefined) setPolynomialCoefficient(row, order, numeric(remaining[0]));
          }
        }
        mutate();
        const label = (selector || 'S'+session.surface)+' '+(order === undefined ? name : 'A'+order);
        if (remaining.length && (order !== undefined || ['K','RDY','CUY','THI','TIN','CIR'].includes(name))) {
          result(label+' ', outputNumber(remaining[0],0,order !== undefined || name==='K'));
        } else message((label+' '+remaining.join(' ')).trim());
      } else if (name === 'STO') {
        argsCount(args, 1); const indices = surfaceIndices(/^\d+$/.test(args[0]) ? `S${args[0]}` : args[0], document);
        if (indices.length !== 1 || indices[0] === 0 || indices[0] === document.rows.length - 1) throw new Error('絞りは内部の1面に指定してください。');
        requireOpticalSurface(document.rows[indices[0]]);
        let medium: CommandRow = { material: 'AIR' };
        for (const row of document.rows) {
          delete row.__commandStop; delete row.__commandStopSemidia;
          if (row['object type'] === 'Stop') { row['object type'] = ''; row.material = medium.material || 'AIR'; row.rindex = medium.rindex || ''; row.abbe = medium.abbe || ''; }
          else if (!isCoordTransSurface(row) && !/^mirror$/i.test(String(row.material))) medium = row;
        }
        const row = document.rows[indices[0]]; row.__commandStop = true; if (!(Number(row.semidia) > 0)) row.semidia = 5;
        mutate(); message(`絞り: S${indices[0]}`);
      } else if (name === 'WL') {
        argsCount(args, 1, 100); const values = args.map(readWavelength);
        document.source = values.map((wavelength, i) => ({ id: i + 1, wavelength, weight: 1, primary: i === 0 ? 'Primary Wavelength' : '' })); mutate(); result('波長 [µm]: ',...sequence(values));
      } else if (name === 'WTW') {
        argsCount(args, document.source.length); const weights = args.map(numeric); if (weights.some(n => n < 0) || !weights.some(n => n > 0)) throw new Error('波長重みは0以上で、少なくとも1つを正の値にしてください。');
        document.source.forEach((row, i) => row.weight = weights[i]); mutate(); result('波長重み: ',...sequence(weights));
      } else if (name === 'REF') {
        argsCount(args, 1); const n = numeric(args[0]); if (!Number.isInteger(n) || n < 1 || n > document.source.length) throw new Error(`基準波長は 1〜${document.source.length} の整数です。`);
        document.source.forEach((row, i) => row.primary = i === n - 1 ? 'Primary Wavelength' : ''); mutate(); result('基準波長: W'+n+' = ',outputNumber(primary()),' µm');
      } else if (['YAN', 'XAN', 'YOB', 'XOB', 'YIM', 'XIM'].includes(name)) {
        argsCount(args, 1, 100); const values = args.map(numeric); const position = name.endsWith('AN') ? 'Angle' : name.endsWith('IM') ? 'ImageHeight' : 'Rectangle';
        const key = name[0] === 'X' ? 'xHeightAngle' : 'yHeightAngle';
        document.fields = values.map((value, i) => ({ id: i + 1, enabled: true, xHeightAngle: document.fields[i]?.position === position ? document.fields[i].xHeightAngle : 0, yHeightAngle: document.fields[i]?.position === position ? document.fields[i].yHeightAngle : 0, position, [key]: value, angle: key === 'yHeightAngle' ? value : document.fields[i]?.yHeightAngle || 0 }));
        mutate(); result(name+': ',...sequence(values),position === 'Angle' ? ' deg' : ' mm');
      } else if (name === 'EPD' || name === 'FNO') {
        argsCount(args, 1); const value = numeric(args[0]); if (!(value > 0)) throw new Error(`${name} は正の値にしてください。`);
        if (name === 'FNO') { if (document.rows[0].thickness !== 'INF') throw new Error('FNO は無限遠物体に対応します。有限共役は EPD で指定してください。'); const f = services.paraxial(document)?.focalLength; if (!Number.isFinite(f) || f === 0) throw new Error('FNO の設定に必要な焦点距離を求められません。'); document.systemData.entrancePupilDiameterMm = Math.abs(f!) / value; }
        else document.systemData.entrancePupilDiameterMm = value;
        calibratePupil(); mutate(); result(name+" = ",outputNumber(value)," · EPD = ",cell(document.systemData.entrancePupilDiameterMm)," mm");
      } else if (name === 'PIM') {
        argsCount(args, 0, 1);
        if (args[0] && !/^(YES|NO|Y|N)$/i.test(args[0])) throw new Error('PIM / PIM YES / PIM NO を使用してください。');
        if (/^(NO|N)$/i.test(args[0] || '')) { delete document.rows[document.rows.length - 2].__commandParaxialFocus; mutate(); message('近軸自動合焦を解除。現在の像距離を保持。'); continue; }
        document.rows[document.rows.length - 2].__commandParaxialFocus = true; focus(); mutate(); result("近軸自動合焦: THI S"+(document.rows.length-2)+" = ",cell(document.rows[document.rows.length-2].thickness)," mm");
      } else if (name === 'FIR') {
        argsCount(args, 0); if (document.rows[document.rows.length - 2].__commandParaxialFocus) focus(); const paraxial = services.paraxial(document);
        if (!paraxial) throw new Error('一次光学量を計算できません。');
        result('FIRST ORDER · λ = ',outputNumber(primary()),' µm\nEFL          ',cell(paraxial.focalLength),
          ' mm\nBFL          ',cell(paraxial.backFocalLength),' mm\nImage dist.  ',cell(paraxial.imageDistance),
          ' mm\nEntrance Ø   ',cell(paraxial.entrancePupilDiameter),' mm\nExit Ø       ',cell(paraxial.exitPupilDiameter),' mm');
      } else if (name === 'LIS' || name === 'SUR') {
        argsCount(args, 0, 1);
        if (name === 'LIS' && args[0] && !['ALL', 'COM'].includes(args[0].toUpperCase())) throw new Error('対応構文: LIS / LIS ALL / LIS COM');
        if (name === 'LIS' && args[0]?.toUpperCase() === 'COM') message(document.rows.map((row, i) => `S${i}: ${row.comment || ''}`).join('\n'));
        else {
          const indices = name === 'SUR' && args[0] ? surfaceIndices(args[0], document) : undefined;
          for (const parts of listingParts(document,indices,text)) result(...parts);
          if (name === 'LIS') result('WL [µm]: ',...sequence(document.source.map(row=>row.wavelength)),
            '\n'+text('Fields')+': ',...document.fields.flatMap((row,i)=>[i?'; (':'(',outputNumber(row.xHeightAngle),
              ', ',outputNumber(row.yHeightAngle),') '+text(row.position)]));
        }
      } else if (name === 'OPTION') {
        argsCount(args, 1, 2);
        if (args[0].toUpperCase() !== 'PUPIL') throw new Error('HELP OPTION で対応する設定を確認してください。');
        if (args[1] !== undefined) parsePupilSampling(args[1]);
        plan.actions.push({ kind: 'pupilSampling', value: args[1] });
      } else if (name === 'EVAL') {
        argsCount(args, 1, 6);
        const operand = args[0].toUpperCase();
        if (operand === 'REQMATH') throw new Error(text('Evaluate REQMATH in the Requirements table with its referenced rows.'));
        const keys = services.operandParameters?.(operand);
        if (!keys) throw new Error(text('Unknown operand') + ': ' + operand);
        const parameters: Record<string, string> = {};
        for (const argument of args.slice(1)) {
          const pair = /^(param[1-5])=(.+)$/i.exec(argument);
          const key = pair?.[1].toLowerCase();
          if (!pair || !key || !keys.includes(key) || key in parameters) {
            throw new Error(text('Invalid or repeated parameter') + ': ' + argument + ' (' + operand + ': ' + keys.join(', ') + ')');
          }
          parameters[key] = pair[2];
        }
        plan.actions.push({ kind: 'evaluate', operand, parameters });
      } else if (name === 'ANALYSIS') {
        argsCount(args, 1);
        const id = args[0].toLowerCase();
        if (!WIN_ANALYSIS_ITEMS.some(item => item.value === id)) throw new Error(text('Unknown analysis. Use HELP ANALYSIS.') + ' ' + id);
        session.pendingAnalysis = id;
        plan.actions.push({ kind: 'analysis', value: id });
      } else if (analysisNames[name]) {
        argsCount(args, 0); session.pendingAnalysis = analysisNames[name];
        plan.actions.push({ kind: 'analysis', value: session.pendingAnalysis });
      } else if (name === 'GO') {
        argsCount(args, 0); plan.actions.push({ kind: 'analysis', value: session.pendingAnalysis || 'render' });
      } else if (name === 'WAV' || name === 'OPD' || (name === 'WASM' && args.join(' ').toLowerCase() === 'reload')) {
        plan.actions.push({ kind: 'legacy', value: [name,...args].join(' ') });
      } else if (['UNDO', 'REDO', 'CLS'].includes(name)) {
        argsCount(args, 0); plan.actions.push({ kind: name === 'CLS' ? 'clear' : name.toLowerCase() as 'undo' | 'redo' });
      } else {
        const suggestions = COMMANDS.filter(c => c.name.startsWith(name.slice(0, 2)) || c.name.slice(0, 2) === name.slice(0, 2)).slice(0, 3).map(c => c.name);
        throw new Error(`未対応のコマンド: ${rawName}${suggestions.length ? `。候補: ${suggestions.join(', ')}` : '。HELP / COMPAT で対応範囲を確認できます。'}`);
      }
    } catch (error) { if (error instanceof CommandError) throw error; throw new CommandError(error instanceof Error ? error.message : String(error), item); }
  }
  try {
    if (plan.changed && document.rows[document.rows.length - 2].__commandParaxialFocus) focus();
    if (plan.changed && Number(document.systemData.entrancePupilDiameterMm) > 0) calibratePupil();
  } catch (error) { throw new CommandError(error instanceof Error ? error.message : String(error), commands[commands.length - 1]); }
  plan.actions = plan.actions.filter((action, i, all) => action.kind !== 'analysis' || all.findIndex(other => other.kind === 'analysis' && other.value === action.value) === i);
  return plan;
}
export function getCommandCompletions(value: string): CommandSpec[] {
  const scoped = surfaceInput(value);
  const token = (scoped?.command ?? value).trim().toUpperCase();
  if ((!token && !scoped) || /\s/.test(token)) return [];
  return COMMANDS.filter(c => (!scoped || c.surfaceFirst) && (c.name.startsWith(token) || c.aliases?.some(a => a.startsWith(token)))).slice(0, 9);
}
export function singletExample(): string {
  return `! Singlet · mm / deg\nLEN NEW\nTIT 'BK7 singlet'\nS2 INS\nS1 RDY 50\nS1 THI 5\nS1 GLA N-BK7\nS2 RDY -50\nS2 GLA AIR\nS1 STO\nEPD 20\nWL 486.1327nm 587.5618nm 656.2725nm\nREF 2\nYAN 0 5 10\nPIM\nFIR\nVIE; GO`;
}
