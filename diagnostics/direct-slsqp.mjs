// Run with Node 24 and tsx from the source root. No production files required.
// A successful call may spawn only the compiled Rust worker.
import assert from 'node:assert/strict';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import childProcess from 'node:child_process';

const calls = [];
const spawn = childProcess.spawn;
childProcess.spawn = function (file,...rest) {
  assert.match(basename(file),/^co-opt-engine(?:\.exe)?$/);
  calls.push(basename(file));
  return spawn(file,...rest);
};
syncBuiltinESMExports();
registerHooks({resolve(name,context,next) {
  assert.doesNotMatch(name,/(?:playwright|puppeteer|workspace\.mjs)/);
  return next(name,context);
}});
const { runLocal } = await import('../tools/local/model.mjs');
const { withEngine } = await import('../tools/local/native-engine.mjs');
const { directExample } = await import('../scripts/release/direct-example.mjs');
const {model,options} = directExample();
const {systemRequirements} = model;
const dir = await mkdtemp(join(tmpdir(),'coopt-direct-'));
try {
  const file = join(dir,'model.json');
  const run = () => withEngine('optimize',{engine:'native',threads:'2','direct-slsqp':true},nativeCall =>
    runLocal('optimize',file,options,{nativeCall,directSlsqp:true}));
  await writeFile(file,JSON.stringify(model));
  const out = await run();
  assert.equal(calls.length,1);
  assert.deepEqual(out.session,{runtime:'native-rust',browser:null});
  assert.equal(out.execution.wavefront.wasmFields,0);
  assert.ok(out.execution.wavefront.nativeFields>1 && out.execution.slsqpSteps>1);
  assert.ok(Math.abs(out.optimizedModel.systemRequirements[2].current-28)<1e-5);
  assert.equal(await readFile(file,'utf8'),JSON.stringify(model));
  systemRequirements[0].target=15;
  await writeFile(file,JSON.stringify(model));
  await assert.rejects(run,/No feasible point/);
  systemRequirements[0].operand='UNSUPPORTED';
  await writeFile(file,JSON.stringify(model));
  await assert.rejects(run,/unsupported or inconsistent requirement/);
  process.stdout.write('Direct native run, infeasible constraints, unsupported input and read-only model passed.\n');
} finally {
  await rm(dir,{recursive:true,force:true});
}
