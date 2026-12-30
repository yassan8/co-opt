import {transportCases,compareResults} from '../surface-v1/transport-cases.mjs';
import {compareRequirements} from './requirement-cases.mjs';
import {compareMerit} from '../cross-tool/merit.mjs';
import assert from 'node:assert/strict';
import { verifyExecution } from './workspace-cases.mjs';
import { prepareWebPsfReferences } from './psf-web-reference.mjs';
import { verifyPhysicalMtf } from './physical-mtf-parity.mjs';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import { spotRequests, verifySpotKernels } from './spot-parity.mjs';
import { inputs, waveCases, verifyWave, verifyMtf, finiteClose } from './references.mjs';

const html = readFileSync('dist-desktop/index.html', 'utf8');
assert.doesNotMatch(html, /(?:src|href)=["'](?:https?:|\/co-opt\/)/i);
for (const asset of ['vendor/tabulator.min.js','vendor/tabulator.min.css','vendor/lz-string.min.js']) {
  assert.ok(html.includes('"/' + asset + '"') && readFileSync('dist-desktop/' + asset).length > 0, asset);
}
const dir = resolve('.tmp/desktop-verification');
mkdirSync(dir, { recursive: true });
const full = process.env.COOPT_DESKTOP_OPT_FULL === '1';
execFileSync(process.execPath,['--import','tsx','diagnostics/web-commands-fixture.mjs',dir],{windowsHide:true});
const workspaceCases = {
  f2: JSON.parse(readFileSync('Examples/Double Gauss F2 Reference Start.json','utf8')),
  afocal: JSON.parse(readFileSync('Examples/Afocal Telescope.json','utf8')),
  singlet: JSON.parse(readFileSync(dir+'/singlet.json','utf8')),
  interferometer: JSON.parse(readFileSync('Examples/Michelson_Interferometer.json','utf8')),
};
// Fixed n selects the path that used to return only separate curves on Desktop.
const constantIndex=structuredClone(workspaceCases.singlet);
const glass=constantIndex.configurations.configurations[0].opticalSubsystems[0].rows[1];
assert.equal(glass.material,'N-BK7');
glass.material='1.5168';
// The wide setting exercises a pupil edge at 18.38805 mm image height.
const mtfModels = {
  constantIndex,
  wide: JSON.parse(readFileSync('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json','utf8')),
};
const physicalModels=['Dielectric Mirror 12 Layers','Gaussian Laser Focus','Pattern Projection']
  .map(name=>JSON.parse(readFileSync('Examples/'+name+'.json','utf8')));
const probe = { ...inputs(), spotRequests, physicalModels, workspace:{...workspaceCases,mtfModels}, waves: waveCases.map(row => row.conditions), optimizer: {
  triplet: JSON.parse(readFileSync('Examples/Cooke Triplet Start.json', 'utf8')),
  iterations: full ? 10 : 2, grid: full ? 32 : 8, mac: process.platform === 'darwin',
} };
const surfaceFixture=name=>JSON.parse(readFileSync('tests/fixtures/surface-'+name+'.json','utf8'));
probe.surfaces=transportCases(surfaceFixture('e1'),surfaceFixture('v1').groups.nurbs);
// Freeze the independent WASM reference before compiling the WebView.
// A local build can take several minutes; do not reread test cases afterwards.
const surfaceReference=JSON.parse(execFileSync(process.execPath,['--import','tsx','diagnostics/surface-v1/replay.mjs'],
  {maxBuffer:8*1024**2,encoding:'utf8',windowsHide:true}));
assert.equal(surfaceReference.length,probe.surfaces.length);
probe.workspace.stopped = await prepareWebPsfReferences(dir,probe.optimizer.triplet,workspaceCases.singlet,full);
await build({
  stdin: {
    contents: "import { verify } from './diagnostics/ci/desktop-probe.mjs'; verify(" + JSON.stringify(probe) + ");",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'browser', target: 'es2020', outfile: dir + '/probe.js',
});

const requested = process.env.COOPT_GPU;
const expectedGpu = requested==='cufft' ? 'cuda-cufft' : requested==='cubecl' ? 'cubecl-cuda' : undefined;
const rayBackend = ['cubecl','cuda-oxide'].includes(requested) ? requested : 'cpu';
const gpuBuild = Boolean(expectedGpu || requested==='cuda-oxide' || process.env.COOPT_BUNDLE_GPU==='1');
const features = gpuBuild ? 'tauri/custom-protocol,cuda,cubecl-cuda,cuda-oxide' : 'tauri/custom-protocol';
const cargo = spawnSync('cargo', [
  'build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
  '--features', features, '--example', 'verify_desktop',
], { stdio: 'inherit', env: { ...process.env, COOPT_TAURI_TEST_MANIFEST: '1' } });
assert.ifError(cargo.error);
assert.equal(cargo.status, 0, 'Desktop verification build failed');
const win = process.platform === 'win32';
const program = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target',
  'release/examples/verify_desktop' + (win ? '.exe' : ''));
// Give each run its own settings, browser cache and local storage. A prior
// run or the user's Desktop profile must not affect timing or numerical tests.
function runWebView() {
  const profile = win ? mkdtempSync(resolve(dir,'webview-')) : undefined;
  try {
    return spawnSync(program, [], {
      stdio: ['ignore','pipe','inherit'], windowsHide: true, encoding: 'utf8',
      timeout: (full ? 640000 : 440000) + (process.platform === 'darwin' ? 300000 : 0),
      maxBuffer: 4 * 1024 ** 2,
      env: { ...process.env, ...(profile && {
        WEBVIEW2_USER_DATA_FOLDER: resolve(profile,'data'),
        APPDATA: resolve(profile,'roaming'), LOCALAPPDATA: resolve(profile,'local'),
      }) },
    });
  } finally {
    if (profile && dirname(profile) === dir && /^webview-[a-z0-9]+$/i.test(basename(profile))) {
      try {
        rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
      } catch (error) {
        // Windows may be waiting for WebView2 helper processes to release files.
        if (!['EBUSY','EPERM','ENOTEMPTY'].includes(error.code)) throw error;
        console.warn('Locked verification profile:',profile);
      }
    }
  }
}
const child = runWebView();
assert.ifError(child.error);
assert.equal(child.status, 0, 'WebView process failed');
const key = 'COOPT_DESKTOP_RESULT=';
const results = child.stdout.split(/\r?\n/).filter(line => line.startsWith(key));
assert.equal(results.length, 1, 'Expected one result from the bundled WebView');
const { error, native, mtf, waves, optimizer, spots, profiles, workspace, requirements, surfaceResults, physical } = JSON.parse(results[0].slice(key.length));
assert.ok(!error, error);
assert.ok(physical?.field?.backend,'Desktop physical optics probe missing');
console.log(JSON.stringify({physical}));
assert.equal(surfaceResults.length,probe.surfaces.length);
console.log(JSON.stringify({surfaces:probe.surfaces.map(({name},i)=>({
  name,...compareResults(surfaceResults[i],surfaceReference[i]),
}))}));
if (full) {
  assert.equal(requirements.mixed?.operands,70);
  assert.ok(requirements.formula?.pairResult?.skipped>0,'Unrelated probes were not skipped');
  console.log(JSON.stringify({mixed:requirements.mixed,formula:requirements.formula}));
}
console.log(JSON.stringify({requirements:compareRequirements(requirements,true),optiland:compareMerit(requirements)}));
assert.equal(profiles.length,full ? 81 : 6);
assert.ok(profiles.every(p=>p.pass));
for (const p of profiles) {
  assert.equal(p.accelerator, p.method==='coherent-fft' ? expectedGpu : undefined, 'Wrong FFT execution path: '+JSON.stringify(p));
}
assert.ok(profiles.some(p=>p.method==='coherent-fft') && profiles.some(p=>p.method==='hybrid-geometric'));
if (process.env.COOPT_VERIFY_SHARED_PSF==='1') {
  assert.ok(profiles.every(p=>p.transfer==='webview2'), 'Expected the Windows shared PSF transfer');
}
console.log(JSON.stringify({spectralPsf:{
  frames:profiles.length, accelerator:expectedGpu??'cpu', gpuFrames:profiles.filter(p=>p.accelerator).length,
  sharedFrames:profiles.filter(p=>p.transfer==='webview2').length,
  samples:profiles.reduce((sum,p)=>sum+p.samples,0),
  maxIntensityDelta:Math.max(...profiles.map(p=>p.maxPixel)),
  maxFwhmDeltaUm:Math.max(...profiles.map(p=>p.widthUm)),
  maxOpdRmsDeltaUm:Math.max(...profiles.map(p=>p.opdRmsUm)),
  maxWorkers:Math.max(...profiles.map(p=>p.workers)),
}}));
finiteClose(workspace.efl,49.2129957616001,1e-8,'Desktop singlet EFL (mm)');
const angular=workspace.angular;
for(const name of angular.backends) assert.match(name,/^native-rust/);
finiteClose(angular.rms,0.9737515623297952,1e-8,'Desktop afocal RMS in waves');
finiteClose(angular.normal[1],-0.07239565519092,1e-10,'Desktop primary chief');
assert.ok(angular.pitchMrad>.038 && angular.pitchMrad<.045);
for (const [i,target] of [1,.78085309177684,.58361106261809,.26912412812575,.06954644424921,.00552595943806,0].entries()) {
  finiteClose(angular.curve[i],target,expectedGpu?2e-5:1e-8,'Desktop angular MTF '+i);
}
assert.ok(workspace.checks.length>=23);
assert.equal(new Set(workspace.checks.map(check=>check.name)).size,workspace.checks.length);
const { physicalMtf, ...summary } = workspace;
const parity = await verifyPhysicalMtf({singlet:workspaceCases.singlet,...mtfModels},physicalMtf);
console.log(JSON.stringify({workspace:summary,physicalMtf:parity}));
console.log(JSON.stringify({ optimizer, spotKernels: verifySpotKernels(spots) }));
verifyExecution('optimize',{execution:optimizer.execution,text:optimizer.label});
assert.ok(optimizer.execution.nativeRust && optimizer.execution.rustWasm===false && optimizer.execution.rayon);
assert.ok(!optimizer.profile.engines.includes('WASM') && optimizer.profile.nativeSolves>0);
for(const check of workspace.checks) {
  assert.ok(check.execution.nativeRust && check.execution.rustWasm===false,
    check.name+' must complete with Native Rust and no WASM steps');
}
for(const check of workspace.checks.filter(c=>c.name==='psf' || c.name==='multi-field-psf')) {
  const stages=check.execution.steps.filter(s=>['PSF','Detector','Wavefront (OPD)'].includes(s.stage));
  assert.ok(stages.every(s=>s.engine==='native-rust' && s.rayonWorkersObserved>0),
    check.name+' did not use the native spectrum on Desktop');
}
assert.deepEqual(optimizer.before, ['main']);
assert.deepEqual(optimizer.after, optimizer.before, 'optimization opened a native window');
assert.equal(optimizer.renderFrames, 0);
assert.ok(optimizer.accepted > 0);
const hasGpuAim=optimizer.profile.gpuAimedRays>0 && optimizer.profile.gpuAimBatches>0;
assert.equal(optimizer.device, hasGpuAim?'CPU+GPU':'CPU');
assert.equal(optimizer.cuda, String(hasGpuAim));
assert.equal(optimizer.profile.device, optimizer.device);
assert.equal(optimizer.profile.cudaUsed, hasGpuAim);
assert.equal(optimizer.profile.cubeclUsed, hasGpuAim && rayBackend==='cubecl');
assert.equal(optimizer.profile.cudaOxideUsed, hasGpuAim && rayBackend==='cuda-oxide');
// Batches report the furthest stage that actually consumed GPU results.
const cudaStages = new Set(optimizer.execution.steps.filter(s=>s.accelerator===(rayBackend==='cuda-oxide' ? 'cuda-oxide' : 'cubecl-cuda')).map(s=>s.stage));
const {gpuAimedRays, gpuTracedRays, gpuDifferentiatedRays} = optimizer.profile;
assert.ok([gpuAimedRays,gpuTracedRays,gpuDifferentiatedRays].every(v=>Number.isSafeInteger(v) && v>=0));
assert.ok(gpuAimedRays>=gpuTracedRays && gpuTracedRays>=gpuDifferentiatedRays);
assert.equal(cudaStages.has('Spot derivatives'),gpuDifferentiatedRays>0);
assert.equal(cudaStages.has('Spot tracing') || cudaStages.has('Spot derivatives'),gpuTracedRays>0);
assert.equal(cudaStages.has('Pupil aiming') || gpuTracedRays>0,hasGpuAim);
if (win && gpuBuild) {
  assert.equal(optimizer.rayBackend,rayBackend);
  assert.deepEqual(optimizer.rayChoices,['cpu','cubecl','cuda-oxide']);
  assert.equal(optimizer.gpuCount, String(gpuAimedRays));
  assert.equal(optimizer.gpuTraced, String(gpuTracedRays));
  assert.equal(optimizer.gpuDifferentiated, String(gpuDifferentiatedRays));
} else {
  assert.equal(optimizer.rayBackend, null);
  assert.deepEqual(optimizer.rayChoices,[]);
  assert.equal(optimizer.gpuCount, null);
  assert.equal(optimizer.gpuTraced, null);
  assert.equal(optimizer.gpuDifferentiated, null);
}
if(rayBackend==='cpu')assert.equal(hasGpuAim,false);
if(full&&rayBackend!=='cpu') {
  assert.ok(hasGpuAim,'No stop launches were accepted from CUDA');
  assert.ok(gpuDifferentiatedRays>0,'No CUDA spot sensitivities were used by Cooke KKT-SQP');
}
assert.ok(optimizer.profile.adJacobianCalls > 0, 'Cooke KKT-SQP did not consume an AD Jacobian');
assert.ok(optimizer.profile.nativeSpotBatches > 0 && optimizer.profile.nativeRayonBatches > 0);
if (full) {
  const {adSpotRows, fdSpotRows, adJacobianCalls, mixedJacobians} = optimizer.profile;
  assert.equal(fdSpotRows, 0);
  assert.equal(mixedJacobians, 0);
  assert.equal(adSpotRows, 24 * adJacobianCalls);
  assert.equal(optimizer.profile.adFallbacks, 0);
}
assert.ok(optimizer.profile.rayonWorkers >= 1 && optimizer.profile.rayonWorkers <= 24);
assert.equal(optimizer.profile.workerSpotColumns, 0, 'Desktop unexpectedly ran spot FD jobs on Web workers');
assert.equal(native.backend, 'native-rust-mtf-map');
assert.deepEqual(native.sampledFrequenciesLpmm, [0, 25, 50]);
for (const [i, sag] of [1, Math.SQRT1_2, 0].entries()) {
  finiteClose(native.sampledMtfSagittal[i], sag, 1e-9, 'native sagittal MTF');
  finiteClose(native.sampledMtfTangential[i], 1, 1e-9, 'native tangential MTF');
}
assert.equal(waves.length, waveCases.length);
for (const [index, row] of waves.entries()) {
  assert.equal(row.rms.unit, 'waves');
  assert.equal(row.conditions.field, waveCases[index].conditions.field);
  assert.equal(row.conditions.referenceSphere.mode, 'exit-pupil');
  assert.deepEqual(row.conditions.removedTerms, []);
  verifyWave(row.rms.value, row.samples.valid, waveCases[index]);
}
console.log({ os: process.platform, arch: process.arch, nativeMtfValues: 6,
  desktopWavefrontCases: waves.length, desktopMtf: verifyMtf(mtf) });
