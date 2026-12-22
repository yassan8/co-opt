import { surfaceOperations } from '../analysis/surface-contract.mjs';
import { savedOperations } from '../analysis/operation-schema.mjs';
import { operandNamesJa } from '../shared/operand-names-ja.ts';
import { COMMANDS } from './command-engine.ts';
import { WIN_ANALYSIS_GROUPS } from '../app/analysis-menu.ts';

import { designRequirementsExample } from './design-brief.mjs';

export const operations = {
  'design-intent': {requirements:designRequirementsExample},
  'discrete-groups': {},
  catalog: {}, import: {name:'design.zmx',text:'…'}, export: {format:'zmx'}, command: {text:'LIS'}, configure: {id:1}, save: {},
  edit: {patch:[{op:'test',path:'/configurations/activeConfigId',value:1}]},
  operand: {name:'EFL',parameters:{param3:'Y'}}, compute: {name:'opd-rms',parameters:{objectIndex:0,wavelengthUm:0.55,gridSize:33}},
  analyze: {name:'spot-diagram',options:[]}, optimize: {options:[]},
  ...Object.fromEntries(Object.entries(savedOperations).map(([op, entry]) => [op, entry.example])),
  view: {name:'main'}, controls: {}, read: {},
  set: {target:{label:'…'},value:1}, click: {target:'#…'}, key: {target:'#…',key:'Enter'},
  pointer: {target:'canvas',event:'pointerdown',properties:{clientX:0,clientY:0}},
  file: {target:'input[type=file]',input:'design'}, wait: {target:'#…',enabled:true},
};
const operationNamesJa = {
  'design-intent':'非球面の評価・制約による最適化',
  'discrete-groups':'離散変数グループ',
  catalog:'コマンド一覧', import:'読み込み', export:'書き出し', command:'コマンド', configure:'構成切替', save:'保存',
  edit:'編集', operand:'評価', compute:'計算', analyze:'解析', optimize:'最適化',
  ...Object.fromEntries(Object.entries(savedOperations).map(([op, entry]) => [op, entry.label])),
  view:'画面', controls:'操作項目', read:'読み取り', set:'値設定', click:'クリック', key:'キー入力',
  pointer:'ポインター', file:'ファイル', wait:'待機',
};
export { calculators };
import { calculators } from '../analysis/calculator-schema.mjs';

export function catalog() {
  return structuredClone({version:1, surfaceV1:{version:1,operations:surfaceOperations,
    aliases:{analyze:{name:'spot-diagram',surfaceV1:{pupilRule:{rings:3}}},optimize:{surfaceV1:{}}},
    supported:['sequential','gaussDisk','stop','weightedSpot','opd','forwardAD','firstOrder','KKT-SQP','manufacturing'],
    unsupported:['FFT','nonsequential','ZMX/STL/FCStd']}, console:COMMANDS, analyses:WIN_ANALYSIS_GROUPS,
    operations, operationNamesJa, operandNamesJa, calculators:Object.keys(calculators), views:['main','settings','render','optimize','system-data']});
}
