import { lastKernelEngine } from '../src/desktop/ipc/kernel-runtime';

/** Describe executed optimizer kernels. Graphics, installed drivers, preferences and failed probes do not count. */
export function optimizerCompute(route: 'native' | 'shared', counts: Record<string, unknown> = {}) {
  const hits = (name: string) => {
    const n = Number(counts[name]);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  };
  const nativeSpotBatches = hits('nativeSpotBatches');
  const wasmSpotBatches = hits('wasmSpotBatches');
  const workerSpotColumns = hits('kktParallelSpotColumns');
  const nativeBatches = hits('kktNativeBatchFdHits') + hits('kktNativeMtfBatchCalls') + nativeSpotBatches;
  // The source-compatible solver adapter serves both targets. Its original
  // counters are increments after a successful call, not a runtime ID.
  const solves = hits('wasmLinearSolveHits') + hits('wasmNormalEqHits') + hits('kktWasmPilotHits');
  const nativeSolves = lastKernelEngine()==='native-rust' ? solves : 0;
  const wasmSolves = solves - nativeSolves;
  const workerBatches = hits('kktMtfWorkerPoolCalls') + hits('workerSpotBatches');
  const adJacobianCalls = hits('kktAdJacobianCalls');
  const adFallbacks = hits('kktAdFallbacks');
  const fdJacobianCalls = hits('kktFiniteDiffJacobianCalls');
  const rayonWorkers = Math.max(hits('maxSpotRayonWorkers'), hits('maxMtfRayonWorkers'), hits('maxOptimizerRayonWorkers'));
  const nativeRayonBatches = hits('nativeSpotRayonCalls') + hits('kktMtfBatchRayonCalls');
  const engines = [route === 'native' ? 'Rust' : 'TypeScript'];
  if (route === 'shared' && (nativeBatches || nativeSolves)) engines.push('Rust');
  if (wasmSolves || wasmSpotBatches || workerSpotColumns || hits('kktAdWasmJobs') || hits('wasmTransferJobs')) engines.push('WASM');
  if (workerBatches || workerSpotColumns || hits('kktAdWasmJobs')) engines.push('Web Workers');
  // Both implemented routes execute on the CPU. Only a successful GPU
  // dispatch may change this, never the presence of a CUDA-capable device.
  return {
    device: 'CPU' as const, cudaUsed: false, cubeclUsed: false, engines, nativeBatches, nativeSolves, wasmSolves, workerBatches,
    nativeSpotBatches, wasmSpotBatches, workerSpotColumns,
    adJacobianCalls, adFallbacks, fdJacobianCalls, rayonWorkers, nativeRayonBatches,
    mixedJacobians: hits('kktMixedJacobianCalls'),
    adSpotRows: hits('kktAdSpotRows'), fdSpotRows: hits('kktFdSpotRows'),
  };
}
export type OptimizerCompute = ReturnType<typeof optimizerCompute>;

export function reportOptimizerCompute(options: any, report: OptimizerCompute) {
  try { options.onCompute?.(report); } catch { /* reporting must not affect convergence */ }
  return report;
}
