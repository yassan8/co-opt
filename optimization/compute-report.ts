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
  const used = (id:string) => (nativeSpotBatches>0 && hits(id+'AimBatches')>0 && hits(id+'AimedRays')>0)
    || (hits('nativeOpdBatches')>0 && hits(id+'OpdRays')>0);
  const cubeclUsed = used('cubecl'), cudaOxideUsed = used('oxide');
  const gpu = cubeclUsed || cudaOxideUsed;
  const count = (name:string) => (cubeclUsed?hits('cubecl'+name):0) + (cudaOxideUsed?hits('oxide'+name):0);
  if (cubeclUsed) engines.push('CubeCL / CUDA');
  if (cudaOxideUsed) engines.push('cuda-oxide / CUDA');
  return {
    device: gpu ? 'CPU+GPU' as const : 'CPU' as const, cudaUsed: gpu, cubeclUsed, cudaOxideUsed,
    gpuAimedRays: count('AimedRays'), gpuAimBatches: count('AimBatches'),
    gpuTracedRays: count('TracedRays') + count('OpdRays'),
    gpuDifferentiatedRays: count('DifferentiatedRays'),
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
