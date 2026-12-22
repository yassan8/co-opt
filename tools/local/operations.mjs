import { z } from 'zod';
import { candidateRules, generateRequest } from '../../data/candidate-schema.ts';
import { savedOperations } from '../../src/analysis/operation-schema.mjs';
import { calculatorInput, configurationId } from '../../src/analysis/calculator-schema.mjs';
import { WIN_ANALYSIS_ITEMS } from '../../src/app/analysis-menu.ts';
import { ANALYSIS_PUPIL_SAMPLING_OPTIONS } from '../../src/commands/pupil-sampling.ts';

const analysis = z.enum(WIN_ANALYSIS_ITEMS.map(item => item.value));
const timeoutMs = z.int().min(1000).max(1800000).optional();
const pick = z.string().startsWith('/').max(1024).describe('JSON Pointer in this step result, before compaction.').optional();
const text = z.string().min(1).max(4096);
const index = z.int().min(0).max(100000).optional();
const target = z.union([text,z.strictObject({ css:text, index }),z.strictObject({ label:text, index })]);
const value = z.union([z.string(),z.number(),z.boolean()]);
const options = z.array(z.strictObject({ target, value })).max(100).optional();
const detail = z.enum(['summary','full']).default('summary').describe('Summary reduces large arrays. Use full to keep all samples.');
const id = configurationId.optional();
const dict = z.record(z.string(),z.unknown());
const view = z.enum(['main','settings','render','optimize','system-data',...analysis.options]);
const file = { name:text, base64:z.string().max(16777216) };
const analyze = { name:analysis, options };
const grid = options => z.union(options.map(n => z.literal(n)));
const discreteSearch=z.strictObject({
  strategy:z.enum(['sensitivity','exhaustive']).optional(),
  maxChanges:z.int().min(1).max(8).optional(), maxCandidates:z.int().min(1).max(512).optional(),
  probes:z.int().min(1).max(512).optional(), passes:z.int().min(1).max(8).optional(),
  iterations:z.int().min(0).max(1000).describe('Continuous iterations per candidate, 0 evaluates the rows as supplied.').optional(),
});
const optimizer = {
  discrete:discreteSearch.optional(),
  method:z.enum(['kkt-sqp','slsqp','kkt','lm','cd','global-search','global-sqp','global-al','global-lm']).optional(),
  maxIterations:z.int().min(1).max(100000).optional(), rounds:z.int().min(1).max(100000).optional(),
  searchSeed:z.int().min(0).max(4294967295).optional(), searchSpan:z.number().positive().max(100).optional(),
  grid:grid([4,8,16,32,64,128,256,512,1024]).optional(), autoDiff:z.boolean().optional(),
  inequalityConstraints:z.boolean().optional(), rankGlass:z.boolean().describe('Final SQP or AL glass and curvature search. True prioritizes the learned top five with aperture rechecks. False uses all eligible glasses.').optional(), options,
};

// This is a closed list of the Web workflow operations. File inputs are in memory.
// No browser arguments, scripts, URLs, second model paths or destination paths.
const steps = {
  catalog:{}, ...Object.fromEntries(Object.entries(savedOperations).map(([name,op]) =>
    [name,op.conditions ? { conditions:op.conditions } : {}])),
  'design-intent':{ requirements:dict }, command:{ text }, configure:{ id:configurationId },
  import:{ name:text, text:z.string().max(16777216).optional(), base64:file.base64.optional() },
  export:{ format:z.enum(['json','zmx','surface-stl','solid-stl','fcstd']), configurationId:id },
  'discrete-groups':{
    search:discreteSearch.optional(), generator:generateRequest.optional(),
    groups:z.array(z.strictObject({
      id:text, enabled:z.boolean(), current:text, generator:candidateRules.optional(),
      columns:z.array(z.strictObject({groupId:text,surfaceId:text,field:text})).min(1).max(128),
      candidates:z.array(z.strictObject({id:text,values:z.array(z.union([z.number(),text])).min(1).max(128)})).min(1).max(4096),
    })).max(128).optional(),
    csv:z.strictObject({id:text,text:z.string().max(8388608),current:text.optional(),enabled:z.boolean().optional()}).optional(),
    generate:z.strictObject({
      id:text, base:z.enum(['current','all']).optional(),mode:z.enum(['append','replace']).optional(),
      blocks:z.array(z.union([
        z.strictObject({columns:z.array(text).min(1).max(128),
          rows:z.array(z.array(z.union([text,z.number()])).min(1).max(128)).min(1).max(4096)}),
        z.strictObject({columns:z.array(text).length(1),start:z.number(),step:z.number(),count:z.int().min(1).max(4096)}),
      ])).min(1).max(128),
    }).optional(),
    choose:z.record(text,text).optional(), exportCsv:text.optional(),
  },
  edit:{ patch:z.array(z.strictObject({ op:z.enum(['test','add','remove','replace']),
    path:z.string().startsWith('/'), value:z.unknown().optional() })).min(1).max(1000) },
  operand:{ name:text, parameters:dict.optional(), configurationId:id },
  compute:{ name:text, parameters:dict.optional(), configurationId:id },
  analyze:{...analyze,surfaceV1:dict.optional()}, optimize:{ options, surfaceV1:dict.optional() }, save:{}, view:{ name:view },
  controls:{}, read:{ images:z.boolean().optional() }, set:{ target, value }, click:{ target },
  key:{ target, key:text, modifiers:dict.optional() },
  pointer:{ target, event:z.enum(['pointerdown','pointermove','pointerup','pointercancel']),properties:dict.optional() },
  file:{ target, input:text }, wait:{ target, text:z.string().optional(), enabled:z.boolean().optional() },
};
const step = z.discriminatedUnion('op',Object.entries(steps).map(([op,fields]) =>
  z.strictObject({ op:z.literal(op),...fields,pick,output:text.optional() })));

export const localOperations = Object.freeze({
  ...savedOperations,
  catalog:{
    tool:'coopt_catalog', label:'コマンド一覧', example:{}, needsModel:false,
    description:'List available analyses, calculators, operations and commands. Pass conditions.calculator or conditions.step to retrieve one complete input schema.',
  },
  analyze:{
    tool:'coopt_analyze', label:'解析', workspace:true,
    conditions:z.strictObject({ ...analyze,surfaceV1:dict.optional(),configurationId:id,pupilGrid:grid(ANALYSIS_PUPIL_SAMPLING_OPTIONS).optional(),detail,pick,timeoutMs }),
    example:{ conditions:{ name:'psf',pupilGrid:32 } },
    description:'Run a full analysis from a saved lens in an isolated offline Web session. Use the menu ID from coopt_catalog. Use surfaceV1 with spot-diagram or opd for a full v1 calculation.',
  },
  optimize:{
    tool:'coopt_optimize', label:'最適化', workspace:true,
    conditions:z.strictObject({ ...optimizer,surfaceV1:dict.optional(),configurationId:id,includeModel:z.boolean().optional(),detail,pick,timeoutMs }),
    example:{ conditions:{ method:'kkt-sqp',maxIterations:10,grid:32,autoDiff:true } },
    description:'Optimize a disposable copy of a saved lens using its variables and requirements. includeModel returns the updated design. A surfaceV1 request returns a separate KKT-SQP candidate. Never writes the input.',
  },
  workflow:{
    tool:'coopt_workflow',label:'一連の操作',workspace:true,
    conditions:z.strictObject({ steps:z.array(step).min(1).max(100),
      inputs:z.record(text,z.strictObject({ ...file,type:text.optional() })).optional(),detail,timeoutMs }),
    example:{ conditions:{ steps:[{op:'operand',name:'EFL',parameters:{param3:'Y'}},{op:'analyze',name:'spot-diagram'}] } },
    description:'Run Web commands in sequence in a fresh offline workspace. Edits only affect this copy. Use full to retrieve complete arrays and exported data.',
  },
});

// Keep discovery cheap. MCP advertises the discriminants plus an object,
// then runLocal applies exactly the same strict per-operation schema as CLI.
// A caller can request one complete input schema without loading the other 16.
const calculatorNames=z.enum(calculatorInput.options.map(option=>option.shape.name.value));
const workflowNames=z.enum(Object.keys(steps));
export const lookup=z.union([z.strictObject({calculator:calculatorNames}),z.strictObject({step:workflowNames})]);
export function describeInput(input) {
  const {calculator,step:name}=lookup.parse(input);
  const schema=calculator ? calculatorInput.options.find(option=>option.shape.name.value===calculator) :
    step.options.find(option=>option.shape.op.value===name);
  return { ...input, schema:z.toJSONSchema(schema) };
}

export const toolConditions={
  // Leave defaults to runLocal. The surface path always returns full data.
  analyze:localOperations.analyze.conditions.extend({detail:detail.removeDefault().optional()}),
  optimize:localOperations.optimize.conditions.extend({detail:detail.removeDefault().optional()}),
  surface:z.looseObject({op:savedOperations.surface.conditions.shape.op}).describe('See coopt_catalog with conditions.step=surface.'),
  calculate:z.strictObject({name:calculatorNames,configurationId:id,parameters:dict.optional()
    .describe('See coopt_catalog with conditions.calculator for the exact parameters.')}),
  workflow:localOperations.workflow.conditions.extend({
    steps:z.array(z.looseObject({op:workflowNames})).min(1).max(100)
      .describe('See coopt_catalog with conditions.step for the fields to pass.'),
  }),
};

export function workspaceJob(op, input) {
  if (op === 'workflow') {
    for (const step of input.steps) {
      if (step.op === 'compute') {
        const { name,configurationId,parameters } = step;
        calculatorInput.parse({ name,configurationId,parameters });
      }
      if (step.op === 'import' && (step.text == null) === (step.base64 == null)) {
        throw new Error('Provide exactly one of text or base64.');
      }
    }
    return { steps:input.steps, inputs:input.inputs };
  }
  const steps = [];
  if (input.configurationId != null) steps.push({ op:'configure',id:input.configurationId });
  if (input.pupilGrid) steps.push({ op:'command',text:'OPTION PUPIL ' + input.pupilGrid });
  if (op === 'analyze') {
    steps.push({ op,name:input.name,options:input.options,pick:input.pick });
  } else if (op === 'optimize') {
    if((input.searchSeed!==undefined || input.searchSpan!==undefined) && input.method!=='global-search') throw Error('searchSeed and searchSpan require global-search');
    if(input.method==='slsqp' && input.autoDiff===true) throw Error('SLSQP uses finite differences');
    if(input.rankGlass!==undefined && (['lm','global-lm','cd'].includes(input.method) || (input.method==='slsqp' && input.rankGlass)))
      throw Error('rankGlass requires an SQP or AL method');
    if (input.discrete) steps.push({op:'discrete-groups',search:input.discrete});
    const flags = { method:'method',maxIterations:'iterations',grid:'grid',rounds:'rounds',searchSeed:'seed',searchSpan:'span',autoDiff:'ad',inequalityConstraints:'constraints',rankGlass:'rank-glass' };
    const withoutHardToggle=['global-lm','lm','cd'].includes(input.method);
    // Mixed LM verifies hard rows after each round. Its continuous LM panel
    // has no constraints checkbox to set, even when the caller requests it.
    if (withoutHardToggle && input.inequalityConstraints && !(input.method==='global-lm' && input.discrete))
      throw Error('inequalityConstraints requires SQP, AL or an explicit mixed global-lm search');
    const controls = Object.entries(flags).filter(([key]) => input[key] !== undefined &&
      !(withoutHardToggle && key==='inequalityConstraints') &&
      !(input.method==='slsqp' && ['autoDiff','rankGlass'].includes(key))).map(([key,attribute]) =>
      ({ target:'[data-coopt-' + (key === 'autoDiff' ? '' : 'optimize-') + attribute + ']', value:input[key] }));
    steps.push({ op,options:[...controls,...(input.options ?? [])],pick:input.pick });
    if (input.includeModel) steps.push({ op:'save' });
  } else throw new Error('Unknown workspace operation.');
  return { steps };
}
