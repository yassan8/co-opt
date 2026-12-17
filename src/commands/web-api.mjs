import { catalog, operations } from './catalog.mjs';
import { validateDesignStep } from './design-brief.mjs';
export { catalog, calculators } from './catalog.mjs';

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
  const result = queue.then(execute, execute);
  queue = result.then(() => undefined, () => undefined);
  return result;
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
