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
  const nativeBatches = hits('nativeOpdBatches') + hits('kktNativeBatchFdHits') + hits('kktNativeMtfBatchCalls') + nativeSpotBatches;
  // The source-compatible solver adapter serves both targets. Its original
  // counters are increments after a successful call, not a runtime ID.
  const solves = hits('wasmLinearSolveHits') + hits('wasmNormalEqHits') + hits('kktWasmPilotHits');
  const nativeSolves = (lastKernelEngine()==='native-rust' ? solves : 0) + hits('nativeSlsqpSteps');
  const wasmSolves = lastKernelEngine()==='native-rust' ? 0 : solves;
  const workerBatches = hits('kktMtfWorkerPoolCalls') + hits('workerSpotBatches');
  const adJacobianCalls = hits('kktAdJacobianCalls');
  const adFallbacks = hits('kktAdFallbacks');
  const fdJacobianCalls = hits('kktFiniteDiffJacobianCalls');
  const rayonWorkers = Math.max(hits('maxOpdRayonWorkers'), hits('maxSpotRayonWorkers'), hits('maxMtfRayonWorkers'), hits('maxOptimizerRayonWorkers'));
  const nativeRayonBatches = hits('nativeOpdRayonCalls') + hits('nativeSpotRayonCalls') + hits('kktMtfBatchRayonCalls');
  const engines = [route === 'native' ? 'Rust' : 'TypeScript'];
  if (route === 'shared' && (nativeBatches || nativeSolves)) engines.push('Rust');
  if (wasmSolves || wasmSpotBatches || workerSpotColumns || hits('kktAdWasmJobs') || hits('wasmTransferJobs')) engines.push('WASM');
  if (workerBatches || workerSpotColumns || hits('kktAdWasmJobs')) engines.push('Web Workers');
  const gpuAimedRays = hits('cubeclAimedRays');
  const gpuAimBatches = hits('cubeclAimBatches');
  const gpu = (nativeSpotBatches > 0 && gpuAimBatches > 0 && gpuAimedRays > 0)
    || (hits('nativeOpdBatches')>0 && hits('cubeclOpdRays')>0);
  if (gpu) engines.push('CubeCL / CUDA');
  return {
    device: gpu ? 'CPU+GPU' as const : 'CPU' as const, cudaUsed: gpu, cubeclUsed: gpu, gpuAimedRays, gpuAimBatches,
    gpuTracedRays: gpu ? hits('cubeclTracedRays') + hits('cubeclOpdRays') : 0,
    gpuDifferentiatedRays: gpu ? hits('cubeclDifferentiatedRays') : 0,
    engines, nativeBatches, nativeSolves, wasmSolves, workerBatches,
    nativeSpotBatches, wasmSpotBatches, workerSpotColumns,
    adJacobianCalls, adFallbacks, fdJacobianCalls, rayonWorkers, nativeRayonBatches,
    glassRankedCandidates: hits('glassRankedCandidates'), glassRankedSelected: hits('glassRankedSelected'),
    glassRankingFallbacks: hits('glassRankingFallbacks'),
    glassMatchedExtras: hits('glassMatchedExtras'), glassBoundaryExtras: hits('glassBoundaryExtras'),
    glassReserveTrials: hits('glassReserveTrials'),
    glassApertureRetries: hits('glassApertureRetries'), glassApertureRecoveries: hits('glassApertureRecoveries'),
    mixedJacobians: hits('kktMixedJacobianCalls'),
    adSpotRows: hits('kktAdSpotRows'), fdSpotRows: hits('kktFdSpotRows'),
  };
}
export type OptimizerCompute = ReturnType<typeof optimizerCompute>;

export function reportOptimizerCompute(options: any, report: OptimizerCompute) {
  try { options.onCompute?.(report); } catch { /* reporting must not affect convergence */ }
  return report;
}
