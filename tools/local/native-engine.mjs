// A single private child per CLI job. No listening socket, user-provided
// executable, working-directory lookup, shell command or model path.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const packaged = typeof __COOPT_PACKAGED__ !== 'undefined' && __COOPT_PACKAGED__;
function executable() {
  if (packaged) return fileURLToPath(new URL('../../../runtime/co-opt-engine.exe',import.meta.url));
  const build = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../../src-tauri/target/',import.meta.url));
  return resolve(build, 'release', process.platform === 'win32' ? 'co-opt-engine.exe' : 'co-opt-engine');
}

function openWorker(file, threads, gpu) {
  const child = spawn(file, [String(threads),gpu?'cuda':'cpu'], {
    windowsHide:true, stdio:['pipe','pipe','inherit'],
  });
  const queue = [];
  let failed;
  function abort(reason) {
    failed ??= reason;
    for (const {reject} of queue.splice(0)) reject(failed);
    if (child.exitCode===null && !child.killed) child.kill();
  }
  const closed = new Promise(resolve=>child.once('close',code=>{
    abort(new Error('Co-opt native engine stopped (exit '+code+').'));
    resolve();
  }));
  child.on('error',abort);
  child.stdin.on('error',abort);
  child.stdout.on('error',abort);
  const lines = createInterface({input:child.stdout, crlfDelay:Infinity});
  lines.on('line',line=>{
    try {
      const response = JSON.parse(line), pending = queue.shift();
      if (!pending) throw Error('Unexpected native engine output.');
      if (response.ok === true) pending.resolve(response.value);
      else pending.reject(Error(response.error || 'Native kernel failed.'));
    } catch(error) {abort(error);}
  });
  return {
    send(packet) {
      return new Promise((resolve,reject)=>{
        if (failed) return reject(failed);
        const text = JSON.stringify(packet)+'\n';
        if (Buffer.byteLength(text)>32*1024*1024 || queue.length>=128) throw Error('Native CLI request limit exceeded.');
        queue.push({resolve,reject});
        child.stdin.write(text);
      });
    },
    async close() {
      if (!child.stdin.destroyed) child.stdin.end();
      if (queue.length) abort(Error('Job cancelled.'));
      await closed;
    },
  };
}

export async function withEngine(op, options, run) {
  const workers = options.threads ?? process.env.COOPT_CLI_THREADS;
  const requested = options.engine ?? process.env.COOPT_CLI_ENGINE ?? (workers ? 'auto' : undefined);
  // Preserve the CLI/MCP contract for scripts that have not selected a backend.
  if (requested === undefined) return run();
  if (!['auto','wasm','native','cuda'].includes(requested)) throw Error('Use --engine auto, native, cuda or wasm.');
  if (workers!==undefined && !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/.test(workers)) throw Error('--threads must be an integer in 1..64.');
  if (requested==='wasm' && workers !== undefined) throw Error('Use --threads with a native engine.');
  if (!['optimize','workflow','wavefront-rms'].includes(op)) {
    if (options.engine!==undefined || options.threads!==undefined) throw Error('Select an engine for wavefront-rms, optimize or workflow.');
    return run();
  }
  const threads = workers ? Number(workers) : Math.min(64,availableParallelism());
  const gpu = requested === 'cuda';
  const report = {
    requested, threads:0, nativeRust:false, gpuCompiled:false, cuda:false, cubecl:false,
    rayonWorkersObserved:0, rayonPeakActive:0,
    wavefront:{nativeFields:0, wasmFields:0, batches:0, maxBatch:0, cudaFields:0, cudaRays:0, cpuRetriedRays:0},
    spots:{batches:0, fields:0, cudaAimedRays:0, cudaTracedRays:0, cudaDifferentiatedRays:0},
    slsqpSteps:0, fallbacks:{},
  };
  const fallback = reason => {
    report.fallbacks[reason] = (report.fallbacks[reason] ?? 0)+1;
  };
  let child, invoke;
  try {
    if (requested !== 'wasm') {
      const file=executable();
      if (!existsSync(file)) {
        if (requested !== 'auto') throw Error('Native engine missing. Extract the complete Windows x64 kit or build co-opt-engine.');
        fallback('native-engine-unavailable');
      } else {
        child=openWorker(file,threads,gpu);
        const info=await child.send({op:'hello'});
        if (info.protocol!==1 || info.threads!==threads) throw Error('Native engine version mismatch.');
        report.threads=info.threads;
        report.gpuCompiled=info.gpuCompiled;
        invoke=async packet=>{
          if (packet.op==='fallback') {
            if (packet.kernel!=='opd') throw Error('Unknown fallback.');
            ++report.wavefront.wasmFields;
            fallback('wasm-opd-unsupported');
            return;
          }
          if (!['opd','spot','surface-spots','slsqp.start','slsqp.advance','slsqp.refine','slsqp.free'].includes(packet.op)) throw Error('Unknown numeric operation.');
          const result = await child.send(packet);
          if (packet.op==='opd') {
            const wf = report.wavefront;
            report.rayonWorkersObserved=Math.max(report.rayonWorkersObserved,result.workers);
            report.rayonPeakActive=Math.max(report.rayonPeakActive,result.peak);
            wf.batches++;
            wf.maxBatch=Math.max(wf.maxBatch,result.results.length);
            for (const row of result.results) {
              if (row.error) continue;
              report.nativeRust=true;
              wf.nativeFields++;
              if (row.accelerator==='cubecl-cuda') {
                report.cuda=report.cubecl=true;
                wf.cudaFields++;
                wf.cudaRays+=row.cudaRays;
                wf.cpuRetriedRays+=row.cpuRetriedRays ?? 0;
              }
              if (gpu && row.fallback) fallback(row.fallback);
            }
          } else if (packet.op==='spot' || packet.op==='surface-spots') {
            report.nativeRust=true;
            report.rayonWorkersObserved=Math.max(report.rayonWorkersObserved,result.rayonWorkersObserved);
            report.spots.batches++;
            report.spots.fields+=result.jobs ?? result.answers.length;
            if (result.accelerator==='cubecl-cuda') {
              report.cuda=report.cubecl=true;
              report.spots.cudaAimedRays+=result.gpuAimedRays;
              report.spots.cudaTracedRays+=result.gpuTracedRays ?? 0;
              report.spots.cudaDifferentiatedRays+=result.gpuDifferentiatedRays ?? 0;
            } else if (gpu) fallback('spot-cpu');
          } else if (packet.op==='slsqp.advance') {
            report.nativeRust=true;
            report.slsqpSteps++;
          }
          return result;
        };
      }
    }
    const output = await run(invoke);
    if (!invoke && op!=='wavefront-rms') report.wavefront.wasmFields=null;
    if (!invoke && op==='wavefront-rms') report.wavefront.wasmFields=output.results.length;
    if (invoke && !report.nativeRust && report.wavefront.wasmFields===0) fallback('no-eligible-kernel');
    report.engine=report.nativeRust ? (report.cuda ? 'native-rust+cubecl-cuda' : 'native-rust') : 'rust-wasm';
    return {...output,execution:report};
  } finally {
    if (child) await child.close();
  }
}
