// Run via the extracted launcher, so the test cannot silently fall back
// to a source checkout, system Node, or a local development engine.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function checkNativeCli(cwd, launch) {
  const win = process.platform === 'win32';
  const exe = readFileSync(join(cwd,'runtime',win ? 'co-opt-engine.exe' : 'co-opt-engine'));
  if (win) assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c)+4),0x8664);
  else assert.equal(exe.readUInt32LE(4),0x0100000c);
  const legal = readFileSync(join(cwd,'legal/native-rust.txt'),'utf8');
  const gpu = win ? ['cubecl-llvm  ','cudarc  ','LLVM 23.1.0','NVIDIA CUDA Rust','cuda-oxide','THIRD PARTY NOTICES'] : [];
  for (const text of ['co-opt CLI','rayon  ','rustfft  ',...gpu]) {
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
  // Same real reference sphere, launch grid and piston/tilt fit on every field.
  const trace = mode => {
    const previous = process.env.COOPT_OPD_MIRROR_X;
    try {
      process.env.COOPT_OPD_MIRROR_X = mode;
      return JSON.parse(launch(...wave,...cpu)).results;
    } finally {
      if (previous === undefined) delete process.env.COOPT_OPD_MIRROR_X;
      else process.env.COOPT_OPD_MIRROR_X = previous;
    }
  };
  const full = trace('0'), mirrored = trace('1');
  assert.equal(full.length,25);
  assert.equal(mirrored.length,25);
  full.forEach((r,i) => {
    assert.deepEqual(mirrored[i].samples,r.samples);
    assert.equal(mirrored[i].conditions.referenceSphere.radiusMm,r.conditions.referenceSphere.radiusMm);
    assert.ok(Math.abs(mirrored[i].rms.value-r.rms.value)<1e-12);
  });
  const ready = new Set();
  for (const engine of win ? ['native','cuda','cuda-oxide'] : ['native']) {
    const {results,execution:e} = JSON.parse(launch(...wave,'--engine',engine,'--threads','2'));
    assert.equal(e.nativeRust,true);
    assert.equal(e.gpuCompiled,win);
    assert.equal(e.threads,2);
    assert.ok(e.rayonWorkersObserved>=1 && e.rayonWorkersObserved<=2);
    assert.ok(e.rayonPeakActive>=1 && e.rayonPeakActive<=e.rayonWorkersObserved);
    assert.equal(e.wavefront.nativeFields,25);
    assert.equal(e.wavefront.wasmFields,0);
    assert.ok(e.wavefront.maxBatch>1);
    assert.equal(e.cubecl,e.cuda && engine==='cuda');
    assert.equal(e.cudaOxide,e.cuda && engine==='cuda-oxide');
    assert.equal(e.cuda,e.wavefront.cudaRays>0);
    if (engine==='native') assert.equal(e.cuda,false);
    if (e.cuda) ready.add(engine);
    if (engine!=='native' && !e.cuda) {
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
  if (win) {
    checkLongRadiusWavefront(cwd, launch, ready);
    checkNativeSpots(launch,model,ready);
  }
  const direct = ['optimize','--model','examples/direct-singlet.json',
    '--conditions','examples/direct-slsqp.json','--direct-slsqp',...cpu];
  const original = readFileSync(join(cwd,'examples/direct-singlet.json'));
  const singlet = JSON.parse(original).configurations.configurations[0].opticalSubsystems[0];
  assert.equal(singlet.id,'sequential');
  assert.deepEqual(singlet.rotationDeg,[0,0,0]);
  assert.deepEqual(singlet.positionMm,[0,0,0]);
  const result = JSON.parse(launch(...direct));
  assert.deepEqual(result.session,{runtime:'native-rust',browser:null});
  assert.equal(result.execution.nativeRust,true);
  assert.equal(result.execution.wavefront.wasmFields,0);
  assert.ok(result.execution.wavefront.nativeFields>1 && result.execution.slsqpSteps>1);
  assert.ok(result.execution.derivatives.probeBatches>0);
  assert.ok(result.execution.derivatives.maxProbes>0);
  assert.deepEqual(result.execution.fallbacks,{});
  assert.ok(Math.abs(result.optimizedModel.systemRequirements[2].current-28)<1e-5);
  assert.deepEqual(readFileSync(join(cwd,'examples/direct-singlet.json')),original);
  console.log('Browser-free native optimization passed on',process.platform,process.arch);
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
  console.log('SLSQP and 25-field OPD RMS passed', row.score, optimized.execution);
}

// Independent regression for cancellation in the sphere intersection seed.
// Weakly curved plates stress R² subtraction even with a short optical path.
// Construct the model in the extracted test folder. No user designs required.
function checkLongRadiusWavefront(cwd, launch, ready) {
  const design = JSON.parse(readFileSync(join(cwd, 'examples/native-triplet.json'), 'utf8'));
  const config = design.configurations.configurations[0];
  config.name = 'Long-radius regression';
  config.systemData.entrancePupilDiameterMm = 8;
  config.systemData.paraxialWorkingFNumber = '';
  config.fieldSets[0].rows = Array.from({length: 5}, (_, i) => ({
    id: i + 1, enabled: true, position: 'Angle', xHeightAngle: 0, yHeightAngle: 1.5 * i,
  }));
  design.systemRequirements = [];
  const lens = config.opticalSubsystems[0];
  lens.name = 'Weakly curved plates and singlet';
  const rows = [];
  lens.rows = rows;
  function add(type, radius, thickness, material, semidia) {
    const id = rows.length;
    rows.push({id, 'object type': type, surfType: 'Spherical', radius, thickness, material,
      semidia, apertureShape: 'Circular', configurationSurfaceId: 'stack-' + id, conic: 0});
  }
  add('Object', 'INF', 'INF', 'AIR', 20);
  add('Stop', 'INF', 8, 'AIR', 4);
  for (let i = 0; i < 32; i++) {
    const side = i % 3 === 2 ? 1 : -1;
    const radius = 75000 + i * 47;
    add('', side * radius, 2.4, 'N-BK7', 36);
    add('', side * (radius + 210), 2, 'AIR', 36);
  }
  add('', 98, 9, 'N-BK7', 36);
  add('', -104, 95, 'AIR', 36);
  add('Image', 'INF', 0, 'AIR', 36);
  const wave = config.fieldSets[0].rows.map(({id: field}) => ({
    configurationId: 1, field, wavelengthNm: 587.5618, gridSize: 65, pupilRadiusMm: 4,
    referenceMode: 'real-exit-pupil', opdDisplayMode: 'pistonTiltRemoved',
  }));
  const model = 'weak-plates.json', conditions = 'weak-plates-wave.json';
  writeFileSync(join(cwd, model), JSON.stringify(design), {flag: 'wx'});
  writeFileSync(join(cwd, conditions), JSON.stringify(wave), {flag: 'wx'});
  const info = JSON.parse(launch('inspect', '--model', model)).configurations[0];
  assert.equal(info.surfaceCount, 69);
  assert.equal(info.fieldCount, 5);
  assert.equal(info.savedReferenceSphereRadiusMm, null);
  const cmd = ['wavefront-rms', '--model', model, '--conditions', conditions];
  const reference = JSON.parse(launch(...cmd, '--engine', 'wasm')).results;
  assert.deepEqual(reference.map(x => x.samples.valid), [3209, 3207, 3207, 3203, 3199]);
  assert.ok(Math.abs(reference[4].rms.value - 1.5238429332561374) < 1e-8);
  for (const engine of ['cuda','cuda-oxide']) {
    const {results, execution} = JSON.parse(launch(...cmd, '--engine', engine, '--threads', '2'));
    assert.equal(results.length, wave.length);
    assert.equal(execution.wavefront.nativeFields, wave.length);
    assert.equal(execution.fallbacks['cuda-cpu-check-failed'], undefined,
      'CPU rejected GPU samples on a long-radius spherical stack');
    if (ready.has(engine) || execution.cuda || process.env.COOPT_TEST_REQUIRE_CUDA === '1') {
      assert.equal(execution.wavefront.cudaFields, wave.length);
      assert.ok(execution.wavefront.cudaRays > 15000, 'Expected the bundle to reach CUDA');
      assert.equal(execution.wavefront.cudaRays + execution.wavefront.cpuRetriedRays,
        reference.reduce((sum, r) => sum + r.samples.requested, 0));
      assert.deepEqual(execution.fallbacks, {});
    } else {
      assert.equal(execution.fallbacks['cuda-unavailable-or-failed'], wave.length);
    }
    results.forEach((r, i) => {
      assert.equal(r.conditions.field, i + 1);
      assert.deepEqual(r.samples, reference[i].samples);
      assert.ok(Math.abs(r.rms.value - reference[i].rms.value) < 1e-8);
      assert.ok(Math.abs(r.conditions.referenceSphere.radiusMm -
        reference[i].conditions.referenceSphere.radiusMm) < 1e-8);
    });
    console.log('Long-radius spherical stack passed',engine, execution.wavefront, execution.fallbacks);
  }
}

function checkNativeSpots(launch, model, ready) {
  const args=['spot-rms',...model,'--conditions','examples/native-spot.json'];
  const baseline=JSON.parse(launch(...args,'--engine','wasm')).results;
  assert.equal(baseline.length,4);
  for(const engine of ['native','cuda','cuda-oxide']) {
    const {results,execution:e}=JSON.parse(launch(...args,'--engine',engine,'--threads','2'));
    assert.equal(e.nativeRust,true);
    assert.equal(e.spots.fields,baseline.length);
    assert.equal(e.cudaOxide,e.cuda && engine==='cuda-oxide');
    assert.equal(e.cubecl,e.cuda && engine==='cuda');
    if(ready.has(engine) || (engine!=='native' && process.env.COOPT_TEST_REQUIRE_CUDA==='1')) {
      assert.ok(e.spots.cudaTracedRays>0,'Expected spot traces on '+engine);
    } else if (!e.cuda && engine!=='native') assert.ok(e.fallbacks['spot-cpu']>0);
    assert.equal(results.length,baseline.length);
    results.forEach((r,i)=>{
      assert.equal(r.rms.unit,'µm');
      assert.deepEqual(r.samples,baseline[i].samples);
      assert.ok(r.samples.valid>0 && Math.abs(r.rms.value-baseline[i].rms.value)<1e-6);
    });
  }
  assert.match(launch(...args,'--format','csv'),/rmsUm,validSamples,totalSamples/);
}
