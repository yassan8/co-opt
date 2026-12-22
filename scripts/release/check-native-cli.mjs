// Run via the extracted co-opt.cmd, so the test cannot silently fall back
// to a source checkout, system Node, or a local development engine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function checkNativeCli(cwd, launch) {
  const exe = readFileSync(join(cwd,'runtime/co-opt-engine.exe'));
  assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c)+4),0x8664);
  const legal = readFileSync(join(cwd,'legal/native-rust.txt'),'utf8');
  for (const text of ['co-opt CLI','rayon  ','cubecl-llvm  ','cudarc  ','LLVM 23.1.0']) {
    assert.ok(legal.includes(text),text);
  }
  const model = ['--model','examples/native-triplet.json'];
  const setup = JSON.parse(launch('inspect',...model)).configurations[0];
  assert.equal(setup.fieldCount,25);
  assert.ok(Math.abs(setup.wavelengthsNm[1]-587.5618)<1e-8);
  assert.equal(setup.opdReferenceMode,'real-exit-pupil');
  assert.equal(setup.savedReferenceSphereRadiusMm,null);
  const wave = ['wavefront-rms',...model,'--conditions','examples/native-wavefront.json'];
  const control = JSON.parse(launch(...wave,'--engine','wasm'));
  assert.equal(control.results.length,25);
  assert.equal(control.execution.nativeRust,false);
  assert.ok(Math.abs(control.results[24].rms.value-1.83953693440852)<1e-8);
  const cpu = ['--engine','native','--threads','2'];
  for (const engine of ['native','cuda']) {
    const {results,execution:e} = JSON.parse(launch(...wave,'--engine',engine,'--threads','2'));
    assert.equal(e.nativeRust,true);
    assert.equal(e.gpuCompiled,true);
    assert.equal(e.threads,2);
    assert.ok(e.rayonWorkersObserved>=1 && e.rayonWorkersObserved<=2);
    assert.ok(e.rayonPeakActive>=1 && e.rayonPeakActive<=e.rayonWorkersObserved);
    assert.equal(e.wavefront.nativeFields,25);
    assert.equal(e.wavefront.wasmFields,0);
    assert.ok(e.wavefront.maxBatch>1);
    assert.equal(e.cubecl,e.cuda);
    assert.equal(e.cuda,e.wavefront.cudaRays>0);
    if (engine==='native') assert.equal(e.cuda,false);
    if (engine==='cuda' && !e.cuda) {
      assert.equal(e.fallbacks['cuda-unavailable-or-failed'],25,
        'Hosted runners without a driver must compute the same fields on CPU.');
    }
    assert.equal(results.length,control.results.length);
    results.forEach((r,i)=>{
      const ref=control.results[i];
      assert.equal(r.conditions.field,i+1);
      assert.equal(r.conditions.backend,'native-rust:opd-rms');
      assert.deepEqual(r.samples,ref.samples);
      assert.ok(Math.abs(r.conditions.referenceSphere.radiusMm-ref.conditions.referenceSphere.radiusMm)<1e-8);
      assert.ok(Math.abs(r.rms.value-ref.rms.value)<1e-8);
    });
    console.log(engine,e.engine,e.wavefront,e.fallbacks);
  }
  const header = launch(...wave,...cpu,'--format','csv').split('\n')[0];
  assert.match(header,/rayonWorkersObserved,accelerator,cudaRays,cpuRetriedRays,fallback/);
  const optimized=JSON.parse(launch('optimize',...model,'--conditions','examples/native-optimize.json',...cpu));
  const row=optimized.result.responses[0].result;
  assert.equal(row.slsqp.engine,'native-rust');
  assert.equal(row.iterations,3);
  assert.equal(row.aborted,false);
  assert.ok(optimized.execution.slsqpSteps>0 && optimized.execution.wavefront.maxBatch>1);
  assert.ok(optimized.execution.wavefront.nativeFields>=25 && !optimized.execution.cuda);
  assert.ok(Number.isFinite(row.score) && Math.abs(row.score-18.04659541361)<1e-6,'SLSQP objective');
  const state = optimized.optimizedModel.configurations.configurations[0];
  assert.equal(state.object.length,25,'Keep set-only fields in the accepted model');
  assert.equal(state.fieldSets[0].rows.length,25);
  assert.ok(Math.abs(state.opticalSubsystems[0].rows[1].radius-22.8600148176)<1e-6);
  console.log('Windows x64 SLSQP and 25-field OPD RMS passed', row.score, optimized.execution);
}
