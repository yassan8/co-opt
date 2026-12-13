import { savedOperations } from '../analysis/operation-schema.mjs';
import { operandNamesJa } from '../shared/operand-names-ja.ts';
import { COMMANDS } from './command-engine.ts';
import { WIN_ANALYSIS_GROUPS } from '../app/analysis-menu.ts';

import { designRequirementsExample, validateDesignStep } from './design-brief.mjs';

const operations = {
  'design-intent': {requirements:designRequirementsExample},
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
  'design-intent':'非球面の設計要件による最適化',
  catalog:'コマンド一覧', import:'読み込み', export:'書き出し', command:'コマンド', configure:'構成切替', save:'保存',
  edit:'編集', operand:'評価', compute:'計算', analyze:'解析', optimize:'最適化',
  ...Object.fromEntries(Object.entries(savedOperations).map(([op, entry]) => [op, entry.label])),
  view:'画面', controls:'操作項目', read:'読み取り', set:'値設定', click:'クリック', key:'キー入力',
  pointer:'ポインター', file:'ファイル', wait:'待機',
};
export const calculators = {
  'spot':'runNativeSpotRaytrace', 'spherical-aberration':'runNativeSphericalAberration',
  'chief-ray-angle':'runNativeChiefRayAngle', 'paraxial':'runNativeParaxialMetrics', 'seidel':'runNativeSeidel',
  'astigmatism':'runNativeAstigmatism', 'transverse':'runNativeTransverseAberration',
  'opd-map':'runNativeOpdMap', 'opd-rms':'runNativeOpdRmsWaves', 'psf':'runNativePsfMap',
  'mtf':'runNativeMtfMap', 'field-mtf':'runNativeFieldMtfMap','through-focus-mtf':'runNativeThroughFocusMtfMap',
  'distortion':'runNativeDistortion', 'grid-distortion':'runNativeGridDistortion',
  'lateral-color':'runNativeMagnificationChromaticAberration',
};

export function catalog() {
  return structuredClone({version:1, console:COMMANDS, analyses:WIN_ANALYSIS_GROUPS,
    operations, operationNamesJa, operandNamesJa, calculators:Object.keys(calculators), views:['main','settings','render','optimize','system-data']});
}

let queue = Promise.resolve();
export function run(request, options = {}) {
  let job;
  try {
    if (typeof request === 'string') request = {op:'command',text:request};
    job = structuredClone(request?.op ? {steps:[request]} : request);
    if (!Array.isArray(job?.steps) || !job.steps.length) throw Error('Expected a nonempty steps array');
    for (const step of job.steps) {
      if (!step || !Object.hasOwn(operations,step.op)) throw Error('Unknown Web operation: ' + step?.op);
      if (step.op === 'mtf') {
        if (Object.hasOwn(step, 'example')) throw Error('MTF no longer supports "example". Supply "conditions" for the current design or include "model".');
        if (!step.conditions || typeof step.conditions !== 'object' || Array.isArray(step.conditions)) {
          throw Error('MTF requires "conditions". See the mtf entry in the command catalog.');
        }
      }
      if (step.op === 'design-intent') validateDesignStep(step);
    }
  } catch (error) { return Promise.resolve({version:1,ok:false,error:String(error?.message ?? error)}); }
  const execute = async () => {
    try {
      const {runWorkflow} = await import('./workflow.mjs');
      return {version:1,ok:true,...await runWorkflow(job, options)};
    } catch (error) { return {version:1,ok:false,error:String(error?.message ?? error)}; }
  };
  queue = queue.then(execute,execute);
  return queue;
}

const submissions = new Map();
let nextId = 1;
function submit(request) {
  const id = String(nextId++);
  const entry = {state:'pending'};
  submissions.set(id,entry);
  run(request).then(response => {
    entry.state = response.ok ? 'complete' : 'failed';
    entry.response = response;
    const completed = [...submissions].filter(([,item]) => item.state !== 'pending');
    for (const [oldId] of completed.slice(0,-4)) submissions.delete(oldId);
  });
  return {id};
}
function status(id) {
  return {id,state:submissions.get(id)?.state ?? 'unknown'};
}
function take(id) {
  const entry = submissions.get(id);
  if (!entry?.response) return status(id);
  submissions.delete(id);
  return entry.response;
}

export const webCommands = Object.freeze({version:1,catalog,run,submit,status,take});
