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
  if (packaged) return fileURLToPath(new URL(process.platform === 'win32'
    ? '../../../runtime/co-opt-engine.exe' : '../../../runtime/co-opt-engine',import.meta.url));
  const build = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../../src-tauri/target/',import.meta.url));
  return resolve(build, 'release', process.platform === 'win32' ? 'co-opt-engine.exe' : 'co-opt-engine');
}

function openWorker(file, threads, backend) {
  const child = spawn(file, [String(threads),backend], {
    windowsHide:true, stdio:['pipe','pipe','inherit'],
    // Keep scalar reuse opt-in for the library and enable it for the native CLI.
    env:{...process.env, COOPT_OPD_MIRROR_X:process.env.COOPT_OPD_MIRROR_X ?? '1'},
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
  if (!['auto','wasm','native','cuda','cuda-oxide'].includes(requested)) throw Error('Use --engine auto, native, cuda, cuda-oxide or wasm.');
  if (workers!==undefined && !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/.test(workers)) throw Error('--threads must be an integer in 1..64.');
  if (requested==='wasm' && workers !== undefined) throw Error('Use --threads with a native engine.');
  if (!['optimize','workflow','wavefront-rms','spot-rms','surface'].includes(op)) {
    if (options.engine!==undefined || options.threads!==undefined) throw Error('Select an engine for wavefront-rms, spot-rms, surface, optimize or workflow.');
    return run();
  }
  const threads = workers ? Number(workers) : Math.min(64,availableParallelism());
  const gpu = requested === 'cuda' || requested === 'cuda-oxide';
  if (op==='surface' && gpu) throw Error('Use --engine native with waveMap.engine or angleMap.engine = gpu for wave images and coating maps (Metal or Vulkan).');
  const accelerator = requested === 'cuda-oxide' ? 'cuda-oxide' : 'cubecl-cuda';
  const report = {
    requested, threads:0, nativeRust:false, gpuCompiled:false, cuda:false, cubecl:false, cudaOxide:false,
    rayonWorkersObserved:0, rayonPeakActive:0,
    wavefront:{nativeFields:0, wasmFields:0, batches:0, maxBatch:0, cudaFields:0, cudaRays:0, cpuRetriedRays:0},
    spots:{batches:0, fields:0, cpuReferenceFields:0, cudaAimedRays:0, cudaTracedRays:0, cudaDifferentiatedRays:0},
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
        if (requested !== 'auto') throw Error('Native engine missing. Extract the complete native CLI kit or build co-opt-engine.');
        fallback('native-engine-unavailable');
      } else {
        child=openWorker(file,threads,gpu ? requested : 'cpu');
        const info=await child.send({op:'hello'});
        if (info.protocol!==1 || info.threads!==threads) throw Error('Native engine version mismatch.');
        report.threads=info.threads;
        if (requested==='cuda-oxide' && info.requestedBackend!=='cuda-oxide')
          throw Error('This worker does not support cuda-oxide. Install the matching native engine.');
        report.gpuCompiled=requested==='cuda-oxide' ? info.oxideCompiled : info.gpuCompiled;
        const usedGpu = receipt => {
          if (!receipt.accelerator) return false;
          if (!gpu || receipt.accelerator!==accelerator) throw Error('Unexpected GPU in native response');
          report.cuda=true;
          report.cubecl=accelerator==='cubecl-cuda';
          report.cudaOxide=accelerator==='cuda-oxide';
          return true;
        };
        invoke=async packet=>{
          if (packet.op==='fallback') {
            if (packet.kernel!=='opd') throw Error('Unknown fallback.');
            ++report.wavefront.wasmFields;
            fallback('wasm-opd-unsupported');
            return;
          }
          if (packet.op==='physical' && op==='surface'){
            const answer=await child.send(packet);
            report.nativeRust=true;
            const trace=answer?.result;
            const fields=trace?.angleMap?.engine?[trace.angleMap.engine]:(trace?.waveMap?.engines??[]);
            report.rayonWorkersObserved=Math.max(report.rayonWorkersObserved,trace?.rayonWorkers??0,trace?.angleMap?.rayonWorkers??0);
            report.physical={operation:packet.request.op,fields,accelerated:fields.some(f=>f.maxAuditError!=null)};
            for(const field of fields)if(field.fallback)fallback(field.fallback);
            return answer;
          }
          if (!['opd','spot','surface-spots','slsqp.direct','slsqp.start','slsqp.advance','slsqp.refine','slsqp.free'].includes(packet.op)) throw Error('Unknown numeric operation.');
          if (packet.op==='slsqp.direct' && (op!=='optimize' || requested!=='native' || !options['direct-slsqp']))
            throw Error('Direct SLSQP requires an explicit native optimization request.');
          const result = await child.send(packet);
          if (packet.op==='slsqp.direct') {
            if (requested !== 'native' || !result.receipt?.steps) throw Error('Missing native SLSQP receipt.');
            const {steps, workers, peak, fields, batches, maxBatch} = result.receipt;
            report.nativeRust = true;
            report.slsqpSteps += steps;
            report.rayonWorkersObserved = workers;
            report.rayonPeakActive = peak;
            Object.assign(report.wavefront, {nativeFields: fields, batches, maxBatch});
          } else if (packet.op==='opd') {
            const wf = report.wavefront;
            report.rayonWorkersObserved=Math.max(report.rayonWorkersObserved,result.workers);
            report.rayonPeakActive=Math.max(report.rayonPeakActive,result.peak);
            wf.batches++;
            wf.maxBatch=Math.max(wf.maxBatch,result.results.length);
            for (const row of result.results) {
              if (row.error) continue;
              report.nativeRust=true;
              wf.nativeFields++;
              if (usedGpu(row)) {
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
            report.spots.cpuReferenceFields+=result.cpuReferenceFields ?? 0;
            report.spots.fields+=result.jobs ?? result.answers.length;
            if (usedGpu(result)) {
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
    report.engine=report.nativeRust ? (report.cuda ? 'native-rust+'+accelerator : 'native-rust') : 'rust-wasm';
    if(report.physical?.accelerated) report.engine='native-rust+wgpu';
    return {...output,execution:report};
  } finally {
    if (child) await child.close();
  }
}
