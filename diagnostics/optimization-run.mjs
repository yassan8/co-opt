// Run one local Web optimization with a deadline outside the renderer.
// Usage and score conventions: documentation/architecture/optimization-benchmarks.md
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { requirementTableScore } from '../optimization/requirement-score.ts';
import { OptimizationDiagnostics } from '../optimization/optimization-diagnostics.ts';

const string = {type: 'string'};
const {values: args} = parseArgs({options: {
  model:string, out:string, method:string, iterations:string, grid:string, seconds:string,
  build:string, channel:string, fd:{type:'boolean'},
}});
if (!args.model || !args.out) throw Error('Specify --model <co-opt JSON> and --out <new directory>');
const method = args.method ?? 'kkt-sqp';
if (!['kkt-sqp','slsqp','kkt','lm','cd','global-lm','global-al','global-sqp','global-search'].includes(method)) throw Error('Unknown method');
const rounds = method.startsWith('global-') ? 2 : 1;
const iterations = Number(args.iterations ?? 10 / rounds);
const grid = Number(args.grid ?? 32);
const seconds = Number(args.seconds ?? 300);
if (!Number.isSafeInteger(iterations) || iterations < 1) throw Error('Invalid iterations per round');
if (!Number.isSafeInteger(grid) || grid < 2 || grid > 1024) throw Error('Invalid grid side');
if (!(seconds > 0 && seconds <= 300)) throw Error('Time limit must be in (0,300] seconds');

const build = resolve(args.build ?? 'dist');
const input = readFileSync(args.model);
const model = JSON.parse(input.toString('utf8').replace(/^\uFEFF/,''));
const req = (model.project ?? model).systemRequirements;
if (!Array.isArray(req) || !req.length) throw Error('Expected a model with evaluation rows');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const limits = ['kkt-sqp','slsqp','kkt','global-al','global-sqp','global-search'].includes(method);
const settings = {
  method, maxIterations:iterations, escapeGlobalMaxRestarts:rounds, profile:true, profileConsole:false,
  kktUseAutoDiff:method!=='slsqp' && limits && !args.fd, kktRequirementsAsConstraints:limits,
  kktStrictRayGridSize:grid, spotRayCountFast:grid*grid, kktStrictMtfSamplingSize:grid,
  mtfSamplingSizeFast:grid, kktUseWasmPilotOptimizer:true,
};
const run = {name:basename(args.model), modelSha256:hash(input),
  indexSha256:hash(readFileSync(join(build,'index.html'))), seconds, settings};
const dir = resolve(args.out);
mkdirSync(dir); // Never overwrite an earlier measurement.
const write = (name,data) => writeFileSync(join(dir,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
write('conditions',run);
const journal = event => appendFileSync(join(dir,'progress.jsonl'),JSON.stringify(event)+'\n');

const trialsFile = join(dir,'evaluations.csv');
writeFileSync(trialsFile,'index,round,elapsed_ms,kind,status,table_score,feasible\n',{flag:'wx'});
// The score uses unrounded contributions. A failed evaluation has no valid sum.
async function table(page) {
  const rows = await page.evaluate(req=>window.__cooptEvaluateCommittedRequirements(req),req);
  const {score} = requirementTableScore(rows);
  return {score:Number.isFinite(score) ? score : null,
    rows:rows.map(({id,operand,current,status,_contribution})=>({id,operand,current,status,contribution:_contribution}))};
}

// Keep the event payload small. Never transfer an accepted prescription on
// every iteration. Per-round counters restart in each inner global solver.
async function optimize({req,settings}) {
  const sets = new Set();
  const pending = new Set();
  const count = () => [...sets].reduce((n,c)=>n+(c.evaluations??0)+(c.evalResidualsNowCalls??0)+(c.evalCompositeCalls??0),0);
  const t0 = performance.now();
  const deliver = event => {
    const sent = window.receiveStep({...event,round:sets.size,evaluations:count(),elapsedMs:performance.now()-t0});
    pending.add(sent);
    sent.then(()=>pending.delete(sent),()=>pending.delete(sent));
  };
  const result = await window.OptimizationMVP.run({...settings, systemRequirementsRows:req,
    observeCounters:c=>sets.add(c),
    observeEvaluation:event=>deliver({...event,phase:'trial'}),
    onProgress:e=>{
      if (!['start','evaluating','iter','accept','reject','candidate','escape-restart','done'].includes(e.phase)) return;
      const {phase,method,kind,iter,accepted,feasible,escapeLoop,escapeProgress,
        requirementScore,maxViolation,alpha,rho,dampingFactor,nativeStep} = e;
      // The constrained solvers signal accept before finalizing the step.
      // Save the table at the actual decision, including rejected-probe cases
      // where the optimizer later stops before another acceptance.
      const constrained=method==='slsqp' || method==='kkt' || method==='kkt-sqp';
      const confirmed=phase==='start' || (phase==='iter' && accepted===true && constrained)
        || (phase==='accept' && (!constrained || kind==='categorical' || nativeStep));
      const measurements=confirmed && Number.isFinite(requirementScore)
        ? e.requirementSnapshots?.map(({id,operand,configId,current,amount,contribution,result})=>({
            id,operand,configId,current,amount,contribution,
            conditions:result?.cells?.map(({field,wave,current,violation})=>({field,wave,current,violation})),
          })) : undefined;
      deliver({phase,method,kind,iter,accepted,feasible,escapeLoop,measurements,
        escapeProgress,requirementScore,maxViolation,alpha,rho,dampingFactor:dampingFactor??e.lambda,nativeStep});
    }});
  const elapsedMs = performance.now()-t0;
  await Promise.all(pending);
  const {ok,aborted,reason,termination,iterations,feasible,variables} = result;
  return {elapsedMs,ok,aborted,reason,termination,iterations,feasible,variables,slsqp:result.slsqp,converged:result.converged,
    evaluations:count(),roundCounters:[...sets]};
}

let server, browser, deadline, before, meter, last, report, expired = false;
const live = {evaluations:0};
let trials=0, measured=0, lastTrial=null, lastMeasured=null;
let startedUtc, lastConfirmed=null;
const finish = (status, reason, extra={}) => {
  meter?.finish(status,extra.after?.score,{reason,iterations:extra.result?.iterations,
    feasible:extra.result?.feasible,variables:extra.result?.variables});
  const summary = {status,reason,seconds,startedUtc,elapsedMs:extra.result?.elapsedMs ?? report?.elapsedMs,
    savedScore:before?.score, initial:report?.initial ?? null,
    retained:report?.score ?? null, best:report?.best ?? null,
    accepted:report?.accepted, rejected:report?.rejected, iterations:report?.iteration,
    evaluations:live.evaluations, trials, measured};
  const lastAccepted = report?.rows.findLast(row=>row.decision==='accept') ?? null;
  write('report',{...summary, ...extra, last, lastConfirmed, lastAccepted, lastTrial, lastMeasured,
    history:report?.rows, omitted:report?.omitted});
  journal({phase:'end', ...summary});
  console.log(JSON.stringify(summary));
};

try {
  server = await preview({configFile:false, base:'/co-opt/', logLevel:'error',
    build:{outDir:build}, preview:{host:'127.0.0.1',port:0,open:false}});
  const url = 'http://127.0.0.1:'+server.httpServer.address().port+'/co-opt/';
  browser = await chromium.launch({channel:args.channel ?? (process.platform==='win32' ? 'msedge' : undefined)});
  const page = await browser.newPage({serviceWorkers:'block',acceptDownloads:false});
  await page.route('**/*',route => route.request().url().startsWith(url) ? route.continue() : route.abort());
  await page.goto(url+'?coopt_analytics=off',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.OptimizationMVP?.run && window.getWASMSystem?.()?.isWASMReady &&
    window.__cooptMainReady,null,{timeout:60000});
  await page.evaluate(({model,name})=>window.__loadAllDataObjectIntoApp(model,{filename:name}),{model,name:run.name});
  await page.waitForFunction(()=>!window.__cooptFileLoadInProgress && !window.__cooptOptimizerIsRunning,
    null,{timeout:60000});
  before = await table(page);
  write('before',before);
  journal({phase:'saved', elapsedMs:0, score:before.score});
  if (before.score == null) throw Error('Initial score unavailable');
  await page.exposeFunction('receiveStep',event=>{
    if (expired) return;
    live.evaluations = event.evaluations;
    journal(event);
    if (event.phase==='trial') {
      lastTrial = event;
      trials++;
      if (Number.isFinite(event.score)) { lastMeasured=event; measured++; }
      appendFileSync(trialsFile,[trials,event.round,event.elapsedMs,event.kind,event.status,
        event.score,event.feasible].join(',')+'\n');
      return;
    }
    if (event.measurements?.length) lastConfirmed = event;
    last = event;
    meter.update(event);
  });
  meter = new OptimizationDiagnostics('benchmark',{method,grid,limit:iterations*rounds,
    hardLimits:limits,autoDiff:settings.kktUseAutoDiff},r=>{report=r;});
  meter.bind(live);
  startedUtc=new Date().toISOString();
  const stop = new Promise(resolve=>{
    deadline=setTimeout(()=>{
      expired=true;
      resolve(null);
    },seconds*1000);
  });
  const result=await Promise.race([stop,page.evaluate(optimize,{req,settings})]);
  clearTimeout(deadline);
  if (expired) {
    // Close only this run's disposable browser. This still works when the
    // renderer is busy in synchronous WASM and cannot handle a stop event.
    const closing = browser.close();
    finish('stopped','wall-time-limit');
    process.exitCode = 124;
    await closing;
  } else {
    live.evaluations=result.evaluations;
    const after=await table(page);
    const status = result.aborted ? 'stopped' : result.ok && after.score!=null ? 'done' : 'error';
    const reason=result.termination ?? result.reason ?? (after.score==null ? 'no-score'
      : result.iterations >= iterations*rounds ? 'iteration-limit' : status);
    finish(status,reason,{result,after});
    if (status!=='done') process.exitCode=1;
  }
} catch (error) {
  if (!expired && report?.status!=='done') finish('error',String(error.message));
  throw error;
} finally {
  clearTimeout(deadline);
  try { await browser?.close(); } finally { await server?.close(); }
}
