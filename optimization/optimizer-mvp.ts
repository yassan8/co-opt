// @ts-nocheck
import { lensLimitsError, intersectLensLimits } from '../data/lens-constraints';
import { discreteDomain, hasAllowedLensValues } from './discrete-values';
import { groupSearchInProgress, runDiscreteSearch, storeGroupTrial, withTrialModel } from './discrete-run';
import { checkSavedScore, rejectFit } from './saved-fit';
import { runSlsqp, slsqpMessage, slsqpSample } from './slsqp';
import {isZoneMetric,zoneKeys} from '../data/zone-operands';
import {isPhysicalMetric,physicalKeys} from '../data/physical-operands';
import {isConnectedOperand} from '../data/connected-operand-definitions';
import { GLASS_SHORTLIST, guardGlassShortlist, recheckGlass, shortlistGlass } from './glass-selection';
import { GlobalStarts } from './global-starts';
import { withMeritContext } from './merit-context';
import { storageGetItem } from '../utils/local-storage-gateway.ts';
import { diagramMetrics } from '../data/curve-operand-definitions';
import { optimizerCompute, reportOptimizerCompute } from './compute-report.ts';
import { currentExecution } from '../src/shared/execution';
/**
 * Optimize prescription fields, placements, and connections against optical requirements.
 * - Objective is derived from System Requirements (hard/soft, all-scenarios)
 *
 * Supports constrained and unconstrained optimization methods:
 *   - 'cd': Coordinate Descent
 *   - 'lm': Levenberg-Marquardt
 *   - 'kkt': Augmented Lagrangian + Gauss-Newton (legacy value)
 *   - 'kkt-sqp': active-set KKT Sequential Quadratic Programming
 *
 * No UI is added; the entrypoint is exposed as window.OptimizationMVP.
 */

import { iterations, factors, updateColumns, rustBoxStep } from './optimizer-control.ts';
import { usesSurfaceTrace } from '../src/analysis/surface-contract.mjs';
import { usesSurfaceSpot } from '../src/analysis/surface-spot.mjs';
import { primaryTraceRows, surfaceIdentity } from '../data/optical-subsystems';
import { resolvePickups } from '../data/lens-cell-controls';
import { hasAutoRadii, resolveAutoRadii, stageAutoRadii } from '../data/auto-aperture';
import {
  getAssemblyDesignVariableValue,
  getAssemblyVariableEntry,
  listAssemblyDesignVariables,
  listDesignVariables, designVariableOptions, getDesignVariableValue, findPrescriptionParameter, prescriptionRowOwner,
  setAssemblyDesignVariableValue,
  setDesignVariableValue,
} from './design-variables.ts';
import { traceableGlassSeed, violatesGlassPower, glassCandidates, glassRadiusSeed, glassExists, isAirMaterialName, isMaterialKey } from './glass-candidates';
import { glassRevision } from '../data/glass';
import { loadSystemConfigurations, saveSystemConfigurations } from '../data/table-configuration.ts';
import { tryLoadPersistedTableData as tryLoadPersistedOpticalSystemTableData } from '../data/table-optical-system.ts';
import { loadTableData as loadSystemRequirementsTableData } from '../data/table-system-requirements.ts';
import { getWindowDebugBagValue, setWindowDebugBagValue } from '../utils/window-debug-bag.ts';
import { runKKTOptimization } from './kkt-optimizer.ts';
import { calculateParaxialData, calculateImageSpaceDiffractionParams } from '../raytracing/core/ray-paraxial.ts';
import {
  getEscapeSearch,
  getOptimizerLoop,
  preloadOptimizerWasmBridge,
  solveLinearSystemWithOptimizerWasm,
  buildNormalEquationsWithOptimizerWasm,
  normalEqMatvecFlatWasm,
  normalEqMatvecWasm,
  getOptimizerWasmBridgeDebugInfo,
  optimizeSystemOneIterationWasm,
  backtrackingLineSearchArmijoWasm,
  updateTrustRegionRadiusWasm,
  solveQpSubproblemKktEqualityWasm,
  solveQpSubproblemUnconstrainedWasm
} from '../rust-wasm/ts/optimization/optimizer-wasm-bridge.ts';
import { cliKernel } from '../src/analysis/cli-engine';
import { hasOpticalHost } from '../src/desktop/ipc/optical-invoke.ts';
import { rustScore, primaryMetricKeys, dimensionOperations, requirementWasm, limitCode } from '../rust-wasm/ts/requirement-kernels.ts';
import { OptimizerSpotPool, rejectedSpotTrial } from './optimizer-spot-pool.ts';
import {type ApertureLimit,followsAperture,restoreTracedEdges} from './auto-edge-limits';
import { prepareTrialLimits, stopRadiusHint } from './trial-limits';
import { prepareSpotLimits, type TrialLimits } from './trial-spot-limits';
import { isRmsSpot, spotJacobian, zoneProfileModel } from './spot-jacobian.ts';
import { curvatureStart } from './sqp-curvature-start.ts';
import { runOptimizerSpotKernel } from '../src/desktop/ipc/client.ts';
import { nativeSurfaceSpots } from '../src/desktop/ipc/surface-spots.ts';
import { opticalWorkersEnabled } from '../src/shared/optical-worker-mode.ts';
import { evaluateOptimizerCandidates, evaluateOptimizerCandidatesMultiScenario, runMtfBatchViaWasm, runMtfBatchViaWasmWorkerPool, runNativeOptimizerMtfBatch, runOptimizerStep, requestOptimizerStop, dropOptimizerSession, clearOptimizerStop } from '../src/desktop/ipc/client.ts';
import { expandConditions } from '../ui/editors/requirement-scope.ts';
import { requirementProgress } from './requirement-snapshot.ts';
import { requirementTableScore } from './requirement-score.ts';
import { postUiTask as yieldViaMessageChannel } from '../src/shared/analysis-task.ts';
import { referencePass } from './requirement-references.ts';
import { loadOptimizeRayGridSize, optimizeRayCountFromGridSize } from '../ui/optimization-settings-storage.ts';
import {
  adaptiveSpotIterationsUntilNextTransition,
  adaptiveSpotRayCountAtIteration,
  createAdaptiveSpotSamplingPlan,
} from './adaptive-spot-sampling.ts';
import {
  buildSqpModelGradientFallbackDirection,
  isBetterSqpLookaheadCandidate,
} from './sqp-step-lookahead.ts';
import { equalityTolerance } from '../data/requirement-comparison.ts';
import { boundedAlStep } from './al-gauss-newton.ts';
import { displayRms, interiorStart, requirementRole, spotRmsWeight } from './sqp-spot-objective.ts';
import { constraintInputs, stabilizeProjectedDirection, boundedDifferenceStep, probeDifference, needsSqpRelinearization, requirementConstraintResiduals, restoreSqpFeasibility as restoreFeasibility, solveBoxSqpStep } from './sqp-feasibility.ts';
import {
  initializeAdaptiveSqpDamping,
  withColumnDamping,
  shouldRollbackRejectedSqpState,
  sqpHessianDiagonalScale,
  updateAdaptiveSqpDamping,
} from './adaptive-sqp-damping.ts';

export const OPTIMIZER_POLICY_ID = 'bf3760cb-july28-recovery-runtime-batching';

let __optimizerStopRequested = false;

function shouldProfileNativeOptimizer(): boolean {
  try {
    const g = (typeof window !== 'undefined') ? (window as any) : null;
    return !!(g && (g.__COOPT_PROFILE_OPTIMIZER === true || g.__OPD_DEBUG === true));
  } catch (_) {
    return false;
  }
}

function logNativeOptimizerProfile(resp: any, context: { method: string; iterStart: number; iterDone: number }): void {
  const profile = resp?.profile;
  const entries = Array.isArray(profile?.operandEntries) ? profile.operandEntries : [];
  if (!profile || entries.length === 0) return;
  const topEntries = entries.slice(0, 8).map((entry: any) => ({
    key: entry?.key,
    operand: entry?.operand,
    count: Number(entry?.count) || 0,
    cacheHits: Number(entry?.cacheHits) || 0,
    cacheMisses: Number(entry?.cacheMisses) || 0,
    totalMs: Number(entry?.totalMs) || 0,
    avgMs: Number(entry?.avgMs) || 0,
    maxMs: Number(entry?.maxMs) || 0,
  }));
  console.info('[OptimizerProfile]', {
    method: context.method,
    iterStart: context.iterStart,
    iterDone: context.iterDone,
    evaluateStateCalls: Number(profile?.evaluateStateCalls) || 0,
    requirementPasses: Number(profile?.requirementPasses) || 0,
    topOperands: topEntries,
  });
}

async function runOptimizationMvpnative(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;
  const userShouldStop = (typeof opts.shouldStop === 'function') ? opts.shouldStop : null;
  const enableOptimizerProfiling = shouldProfileNativeOptimizer();

  try { await clearOptimizerStop(); } catch (_) {}

  let shouldRestorePreviousOpticalRowsOverride = true;
  const shouldStopNow = () => {
    if (__optimizerStopRequested) return true;
    try {
      return !!(userShouldStop && userShouldStop());
    } catch (_) {
      return false;
    }
  };

  if (__optimizerStopRequested) {
    return { ok: true, aborted: true, reason: 'stopped-before-start' };
  }

  const opticalSystemRows = (() => {
    if (Array.isArray(opts.opticalSystemRows) && opts.opticalSystemRows.length > 0) {
      return opts.opticalSystemRows;
    }
    try {
      if (typeof window !== 'undefined' && typeof (window as any).getOpticalSystemRows === 'function') {
        return (window as any).getOpticalSystemRows((window as any).tableOpticalSystem);
      }
    } catch (_) {}
    return [];
  })();

  if (!Array.isArray(opticalSystemRows) || opticalSystemRows.length === 0) {
    return { ok: false, reason: 'No opticalSystemRows for native optimization' };
  }

  const systemRequirementsRows = applyOptimizerRequirementSampling((() => {
    if (Array.isArray(opts.systemRequirementsRows) && opts.systemRequirementsRows.length > 0) {
      return opts.systemRequirementsRows;
    }
    try {
      const w = window as any;
        const cfg = (typeof w.loadSystemConfigurationsFromTableConfig === 'function')
          ? w.loadSystemConfigurationsFromTableConfig()
          : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
        if (Array.isArray(cfg?.systemRequirements) && cfg.systemRequirements.length > 0) {
          return cfg.systemRequirements;
        }
      } catch (_) {}
      try {
        const sre = (window as any).systemRequirementsEditor;
        if (sre && typeof sre.getData === 'function') {
          const rows = sre.getData();
          if (Array.isArray(rows)) return rows;
        }
      } catch (_) {}
      return [];
    })(), opts.spotRayCountFast, opts.mtfSamplingSizeFast);

  const sourceRows = (() => {
    if (Array.isArray(opts.sourceRows) && opts.sourceRows.length > 0) {
      return opts.sourceRows;
    }
    try {
      const table = (window as any).tableSource;
      if (table && typeof table.getData === 'function') {
        const rows = table.getData();
        if (Array.isArray(rows)) return rows;
      }
    } catch (_) {}
    return [];
  })();

  const objectRows = (() => {
    if (Array.isArray(opts.objectRows) && opts.objectRows.length > 0) {
      return opts.objectRows;
    }
    try {
      const table = (window as any).tableObject;
      if (table && typeof table.getData === 'function') {
        const rows = table.getData();
        if (Array.isArray(rows)) return rows;
      }
    } catch (_) {}
    return [];
  })();

  const activeConfigId = (() => {
    if (opts.activeConfigId !== undefined && opts.activeConfigId !== null) {
      return String(opts.activeConfigId).trim();
    }
    try {
      const w = window as any;
      const cfg = (typeof w.loadSystemConfigurationsFromTableConfig === 'function')
        ? w.loadSystemConfigurationsFromTableConfig()
        : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
      if (cfg && cfg.activeConfigId !== undefined && cfg.activeConfigId !== null) {
        return String(cfg.activeConfigId).trim();
      }
    } catch (_) {}
    return '';
  })();

  const methodRaw = String(opts.method || 'kkt').trim().toLowerCase();
  const normalizedMethod = methodRaw === 'global' || methodRaw === 'escape' || methodRaw === 'escapefunction' ? 'global-al' : methodRaw;
  const method = (normalizedMethod === 'cd' || normalizedMethod === 'lm' || normalizedMethod === 'kkt' || normalizedMethod === 'kkt-sqp' || normalizedMethod === 'global-al' || normalizedMethod === 'global-search' || normalizedMethod === 'global-sqp' || normalizedMethod === 'global-lm') ? normalizedMethod : 'kkt';

  const systemConfigSnapshot = (() => {
    if (opts.systemConfigSnapshot && typeof opts.systemConfigSnapshot === 'object') {
      try { return JSON.parse(JSON.stringify(opts.systemConfigSnapshot)); } catch (_) {}
      return opts.systemConfigSnapshot;
    }
    try {
      const w = window as any;
      const cfg = (typeof w.loadSystemConfigurationsFromTableConfig === 'function')
        ? w.loadSystemConfigurationsFromTableConfig()
        : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
      if (cfg && typeof cfg === 'object') {
        try { return JSON.parse(JSON.stringify(cfg)); } catch (_) { return cfg; }
      }
    } catch (_) {}
    return null;
  })();
  const scopedSystemRequirementsRows = expandRequirementScopesForOptimizer(
    systemRequirementsRows,
    systemConfigSnapshot,
    activeConfigId,
    sourceRows
  );
  const maxIterations = Number.isFinite(Number(opts.maxIterations))
    ? Math.max(1, Math.floor(Number(opts.maxIterations)))
    : 20;
  const adaptiveSpotSamplingPlan = createAdaptiveSpotSamplingPlan(
    opts.spotRayCountFast,
    maxIterations,
    opts.adaptiveSpotSampling !== false,
    opts.adaptiveSpotFinalFraction,
  );
  const shouldSkipLiveTableSync = (() => {
    try {
      return hasOpticalHost();
    } catch (_) {
      return false;
    }
  })();
  // Smaller chunks (5) for more responsive Stop button, avoiding UI freeze
  const chunkIterations = Number.isFinite(Number(opts.nativeChunkIterations))
    ? Math.max(1, Math.floor(Number(opts.nativeChunkIterations)))
    : Math.min(5, maxIterations);

  // Keep the exact order of collect_requirements in the native optimizer.
  // Each accepted event already contains all active, expanded measurements.
  const nativeItems = scopedSystemRequirementsRows
    .map(row => ({req: {...normalizeRequirementRow(row, systemConfigSnapshot, activeConfigId),
      conditionIndex: row.conditionIndex}}))
    .filter(({req}) => req.enabled && req.weight > 0 && req.operand
      && (!activeConfigId || !req.configId || req.configId === activeConfigId));
  const nativeProgress = (values?: (number | null)[]) => {
    if (!values || values.length !== nativeItems.length) return {};
    const readings = new Float64Array(2 * values.length).fill(NaN);
    nativeItems.forEach(({req}, i) => {
      if (values[i] == null) return;
      const evaluated = computeAmountOrPenalty(req.op, values[i], req.target, req.tol);
      if (!evaluated.ok) return;
      readings[2*i] = evaluated.current;
      readings[2*i+1] = evaluated.amount;
    });
    return requirementProgress(nativeItems, readings);
  };
  let initialDisplayScore = Number.NaN;
  try {
    initialDisplayScore = requirementTableScore((window as any).systemRequirementsEditor?.getData?.()).score;
  } catch (_) {}

  const sessionId = `native-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  let consumedIterations = 0;
  let rowsWorking = opticalSystemRows;
  let lastResp: any = null;
  let aborted = false;
  let errorMessage: string | null = null;
  let lastNativeSpotRayCount = Number.NaN;
  let forceFinalSpotSampling = false;

  try {
    while (consumedIterations < maxIterations) {
      if (shouldStopNow()) {
        aborted = true;
        try { await requestOptimizerStop(); } catch (_) {}
        break;
      }

      const nativeSpotRayCount = adaptiveSpotRayCountAtIteration(
        adaptiveSpotSamplingPlan,
        consumedIterations,
        forceFinalSpotSampling,
      );
      const samplingStageChanged = nativeSpotRayCount !== lastNativeSpotRayCount;
      const iterationsUntilSamplingTransition = adaptiveSpotIterationsUntilNextTransition(
        adaptiveSpotSamplingPlan,
        consumedIterations,
        forceFinalSpotSampling,
      );
      const iterBudget = Math.max(1, Math.min(
        chunkIterations,
        maxIterations - consumedIterations,
        iterationsUntilSamplingTransition,
      ));
      const chunkRequirementRows = applyOptimizerRequirementSampling(
        scopedSystemRequirementsRows,
        nativeSpotRayCount,
        opts.mtfSamplingSizeFast,
      );
      let resp: any = null;
      
      try {
        resp = await runOptimizerStep({
          opticalSystemRows: rowsWorking,
          sourceRows,
          objectRows,
          activeConfigId,
          systemConfigSnapshot,
          systemRequirementsRows: chunkRequirementRows,
          sessionId,
          resetSession: consumedIterations === 0 || samplingStageChanged,
          maxIterations: iterBudget,
          method,
          emitProgress: true,
          profile: enableOptimizerProfiling,
          penaltyParameter: 1.0,
          penaltyIncreaseFactor: 1.5,
          lineSearchC: 1e-4,
          lineSearchRho: 0.5,
          lineSearchMaxBacktrack: 20,
        });
      } catch (err: any) {
        const errMsg = String(err?.message || err || 'Unknown optimizer error');
        console.error('[Optimizer Native Error]', errMsg);
        errorMessage = errMsg;
        if (onProgress) {
          try {
            onProgress({
              phase: 'error',
              iter: consumedIterations,
              current: Number.NaN,
              best: Number.NaN,
              accepted: false,
              variableId: undefined,
              method: method,
              violationScore: Number.NaN,
            });
          } catch (_) {}
        }
        aborted = true;
        break;
      }

      lastResp = resp;
      lastNativeSpotRayCount = nativeSpotRayCount;
      reportOptimizerCompute(opts, optimizerCompute('native', { maxOptimizerRayonWorkers: resp?.rayonWorkersObserved }));
      const iterDone = Number.isFinite(Number(resp?.iterations))
        ? Math.max(0, Math.floor(Number(resp.iterations)))
        : iterBudget;

      if (enableOptimizerProfiling) {
        logNativeOptimizerProfile(resp, {
          method: String(resp?.modeUsed || method),
          iterStart: consumedIterations,
          iterDone,
        });
      }

      if (Array.isArray(resp?.optimizedRows) && resp.optimizedRows.length > 0) {
        rowsWorking = resp.optimizedRows;
        if (!shouldSkipLiveTableSync) {
          try {
            const table = (window as any).tableOpticalSystem;
            if (table && typeof table.setData === 'function') {
              await table.setData(rowsWorking);
            }
          } catch (_) {}
        }
      }

      if (onProgress && Array.isArray(resp?.progressEvents)) {
        for (const ev of resp.progressEvents) {
          const localIter = Number.isFinite(Number(ev?.iter)) ? Math.max(0, Number(ev.iter)) : 0;
          const globalIter = Math.min(maxIterations, consumedIterations + localIter);
          const isInitialStart = consumedIterations === 0
            && localIter === 0
            && String(ev?.phase || '').trim().toLowerCase() === 'start';
          const measured = nativeProgress(ev.requirementCurrents);
          if (isInitialStart && Number.isFinite(measured.requirementScore)) {
            initialDisplayScore = measured.requirementScore;
          }
          try {
            onProgress({
              phase: ev?.phase,
              iter: globalIter,
              ...measured,
              nativeStep: true,
              current: ev.current,
              best: ev.best,
              accepted: ev?.accepted,
              rows: ev?.accepted ? rowsWorking : undefined,
              variableId: ev?.variableId,
              method: resp?.modeUsed || method,
              violationScore: ev?.violationScore,
              equalViolation: ev?.equalViolation,
              inequalViolation: ev?.inequalViolation,
              dampingFactor: ev?.dampingFactor,
              rho: ev?.rho,
              alpha: ev?.alpha,
              feasible: ev?.feasible,
              softPenalty: ev?.softPenalty,
            });
            if (ev.phase === 'accept' && measured.requirementSnapshots) await nextFrame();
          } catch (_) {}
        }
      }

      consumedIterations += iterDone;

      const respMessage = String(resp?.message || '').toLowerCase();
      const stoppedByRust = respMessage.includes('stopped');
      if (stoppedByRust) {
        aborted = true;
        break;
      }
      if (!!resp?.converged || iterDone <= 0) {
        if (adaptiveSpotSamplingPlan.enabled && nativeSpotRayCount !== adaptiveSpotSamplingPlan.finalRayCount) {
          forceFinalSpotSampling = true;
          continue;
        }
        break;
      }
    }
  } finally {
    try { await dropOptimizerSession(sessionId); } catch (_) {}
  }

  const resp = lastResp || {
    iterations: 0,
    variableCount: 0,
    meritBefore: 0,
    meritAfter: 0,
    converged: false,
    modeUsed: method,
    requirementScoreAfter: Number.NaN,
    optimizedRows: rowsWorking,
    progressEvents: [],
    message: errorMessage || (aborted ? 'optimizer stopped by user' : 'no native optimizer response'),
  };

  const nativeFailure = !!errorMessage;
  if (!nativeFailure && resp.optimizedRows?.length && systemConfigSnapshot) {
    const config = getActiveConfigRef(systemConfigSnapshot);
    const traced = new Map(resp.optimizedRows.filter(r => r.configurationSurfaceId)
      .map(r => [r.configurationSurfaceId, r]));
    for (const variable of listDesignVariables(config)) {
      const parameter = findPrescriptionParameter(config, variable.id);
      const result = parameter?.row && traced.get(surfaceIdentity(parameter.row));
      if (result) setDesignVariableValue(config, variable.id, result[parameter.field]);
    }
    saveSystemConfigurationsRaw(systemConfigSnapshot);
  }

  try {
    if (Array.isArray(resp.optimizedRows) && resp.optimizedRows.length > 0) {
      const table = (window as any).tableOpticalSystem;
      if (table && typeof table.setData === 'function') {
        await table.setData(resp.optimizedRows);
      }
    }
  } catch (_) {}

  return {
    ok: !nativeFailure,
    systemConfigSnapshot: nativeFailure ? undefined : systemConfigSnapshot,
    opticalSystemRowsSnapshot: resp.optimizedRows,
    aborted,
    before: Number(resp?.meritBefore) || 0,
    best: Number(resp?.meritAfter) || 0,
    requirementScoreBefore: Number.isFinite(initialDisplayScore)
      ? initialDisplayScore
      : Number(resp?.requirementScoreBefore ?? resp?.meritBefore) || 0,
    iterations: consumedIterations > 0 ? consumedIterations : (Number(resp?.iterations) || 0),
    variables: Number(resp?.variableCount) || 0,
    method: String(resp?.modeUsed || method),
    feasible: (Number(resp?.requirementScoreAfter) || 0) <= 1e-9,
    violationScore: Number(resp?.requirementScoreAfter) || 0,
    softPenalty: 0,
    hardViolations: [],
    softViolations: [],
    reason: nativeFailure ? String(errorMessage || 'native optimization failed') : undefined,
    nativeMessage: String(resp?.message || ''),
  };
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function getActiveRequirementRowsForOptimizer(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  if (Array.isArray(opts.systemRequirementsRows) && opts.systemRequirementsRows.length > 0) {
    return opts.systemRequirementsRows;
  }
  try {
    const w = window as any;
    const cfg = (typeof w.loadSystemConfigurationsFromTableConfig === 'function')
      ? w.loadSystemConfigurationsFromTableConfig()
      : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
    if (Array.isArray(cfg?.systemRequirements) && cfg.systemRequirements.length > 0) {
      return cfg.systemRequirements;
    }
  } catch (_) {}
  try {
    const sre = (window as any).systemRequirementsEditor;
    if (sre && typeof sre.getData === 'function') {
      const rows = sre.getData();
      if (Array.isArray(rows)) return rows;
    }
  } catch (_) {}
  return [];
}

function applyOptimizerRequirementSampling(requirementRows, rayCount, mtfSamplingSize) {
  if (!Array.isArray(requirementRows)) return [];
  const count = Math.max(1, Math.floor(Number(rayCount) || 1));
  const mtfSampling = Math.max(16, Math.min(4096, Math.floor(Number(mtfSamplingSize) || 16)));
  return requirementRows.map((row) => {
    const operand = String(row?.operand ?? '').trim().toUpperCase();
    if (operand === 'SPOT_SIZE_ANNULAR' || operand === 'SPOT_SIZE_RECT' || operand === 'SPOT_SIZE_CURRENT') {
      return { ...row, param4: String(count) };
    }
    if (operand === 'MTFT' || operand === 'MTFS' || operand === 'MTFA' || operand === 'MTF') {
      return { ...row, param5: String(mtfSampling) };
    }
    return row;
  });
}

const NATIVE_OPTIMIZER_REQUIREMENT_OPERANDS = new Set([
    'OBJD', 'TSL', 'CTCT', 'SDIST',
    'IMD',
    'BEXP', 'EXPD', 'EXPP', 'ENPD', 'ENPP', 'ENPM',
    'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK', 'NA_OBJ', 'NA_IMG',
    'EDGE',
    'SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT',
    'TA_RMS_UM',
    'TOT3_SPH', 'TOT3_COMA', 'TOT3_ASTI', 'TOT3_FCUR', 'TOT3_DIST', 'TOT_LCA', 'TOT_TCA',
  // Evaluate REAY and ENPD_REAL through the shared physical-stop adapter on every trial.
  'RSCE', 'TRAC'
]);

function usesWavefrontReference(operand:unknown) {
  return ['OPD_RMS_WAVES','OPD_RMS_UM','ZERN_COEFF'].includes(String(operand??'').trim().toUpperCase());
}

function isNativeOptimizerRequirementOperand(operand) {
  return NATIVE_OPTIMIZER_REQUIREMENT_OPERANDS.has(String(operand ?? '').trim().toUpperCase());
}

function findUnsupportedNativeRequirementOperands(requirementRows = []) {

  const unsupported = new Set();
  for (const row of Array.isArray(requirementRows) ? requirementRows : []) {
    if (!row || typeof row !== 'object') continue;
    const enabled = (row.enabled === undefined || row.enabled === null) ? true : !!row.enabled;
    const operand = String(row.operand ?? '').trim();
    const weight = Number(row.weight ?? 1);
    if (!enabled || !operand || !(Number.isFinite(weight) && weight > 0)) continue;
    if (!isNativeOptimizerRequirementOperand(operand)) unsupported.add(operand);
  }
  return Array.from(unsupported);
}

function hasAsyncPreferredRequirementOperands(requirementRows = []) {
  const asyncPreferredOperands = new Set([
    ...diagramMetrics, ...physicalKeys, ...zoneKeys, 'DIST',
    'TOT3_SPH',
    'TOT3_COMA',
    'TOT3_ASTI',
    'TOT3_FCUR',
    'TOT3_DIST',
    'TOT3_PETZ',
    'TOT_LCA',
    'TOT_TCA',
    'FL',
    'EFL',
    'BFL',
    'IMD',
    'OBJD',
    'TSL',
    'BEXP',
    'EXPD',
    'EXPP',
    'ENPD',
    'ENPP',
    'ENPM',
    'PMAG',
    'FNO_OBJ',
    'FNO_IMG',
    'FNO_WRK',
    'NA_OBJ',
    'NA_IMG',
    'SPOT_SIZE_ANNULAR',
    'SPOT_SIZE_RECT',
    'SPOT_SIZE_CURRENT',
    'CRA_DEG',
    'LA_RMS_UM',
    'LCA_RMS_UM',
    'TA_RMS_UM',
    'OPD_RMS_WAVES',
    'OPD_RMS_UM',
    'ZERN_COEFF',
    'SA',
    'MTFT',
    'MTFS',
    'MTFA',
    'ROUTE_OPL',
    'ROUTE_OPD',
    'ROUTE_CX',
    'ROUTE_CY',
    'ROUTE_POWER',
    'ROUTE_SPOT',
    'ROUTE_PSF_RMS',
    'ROUTE_WFE',
    'ROUTE_STREHL',
    'ROUTE_MTF',
    'ROUTE_VIS',
  ]);
  for (const row of Array.isArray(requirementRows) ? requirementRows : []) {
    if (!row || typeof row !== 'object') continue;
    const enabled = (row.enabled === undefined || row.enabled === null) ? true : !!row.enabled;
    const operand = String(row.operand ?? '').trim();
    const weight = Number(row.weight ?? 1);
    if (!enabled || !operand || !(Number.isFinite(weight) && weight > 0)) continue;
    if (asyncPreferredOperands.has(operand) || isConnectedOperand(operand)) {
      return true;
    }
  }
  return false;
}

function nowMs() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
}

function getScenarioOverrideGlobal() {
  try {
    return (typeof window !== 'undefined') ? (window as any).__cooptScenarioOverride : null;
  } catch (_) {
    return null;
  }
}

function setScenarioOverrideGlobal(value) {
  try {
    if (typeof window === 'undefined') return;
    if (value && typeof value === 'object') {
      (window as any)['__cooptScenarioOverride'] = value;
      return;
    }
    try { delete (window as any).__cooptScenarioOverride; } catch (_) {}
  } catch (_) {
    // ignore
  }
}

function optimizerOperandCacheKey(item) {
  const requirement = item?.req || {};
  return [
    String(item?.configId ?? ''),
    String(item?.scenarioId ?? ''),
    String(requirement?.operand ?? ''),
    String(requirement?.param1 ?? ''),
    String(requirement?.param2 ?? ''),
    String(requirement?.param3 ?? ''),
    String(requirement?.param4 ?? ''),
    String(requirement?.param5 ?? ''),
    String(requirement?.routeFieldIndex ?? ''),
    String(requirement?.routeSpectrumIndex ?? ''),
    // The limiting height depends on the target and on which side is bounded.
    ...(requirement.operand==='ZONE_POWER' ? [requirement.op,requirement.target] : []),
  ].join('|');
}

function optimizerSpotGroups(items, operandValueCache) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const requirement = item?.req;
    const operand = String(requirement?.operand ?? '').trim().toUpperCase();
    if (!requirement?.enabled || !['SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT'].includes(operand)) continue;
    const cacheKey = optimizerOperandCacheKey(item);
    if (operandValueCache.has(cacheKey)) continue;
    const pattern = operand === 'SPOT_SIZE_RECT' ? 'grid' : 'annular';
    const groupKey = [
      String(item?.configId ?? ''),
      String(item?.scenarioId ?? ''),
      pattern,
      String(requirement?.param1 ?? ''),
      String(requirement?.param4 ?? ''),
      String(requirement?.param5 ?? '')
    ].join('|');
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push({ item, cacheKey });
  }
  return groups;
}

async function prefetchOptimizerSpotRequirementGroups(editor, items, operandValueCache, checkpoint, spotPool?: OptimizerSpotPool) {
  if (!editor || typeof editor.calculateSpotSizeBatchViaNativeAsync !== 'function') return;
  if (typeof window !== 'undefined' && (window as any).__cooptDisableRequirementRustFirst === true) return;
  const groups = optimizerSpotGroups(items, operandValueCache);
  const previousOverride = getScenarioOverrideGlobal();
  const overrideMap = previousOverride && typeof previousOverride === 'object' ? { ...previousOverride } : {};
  try {
    for (const group of groups.values()) {
      if (!Array.isArray(group) || group.length < 2) continue;
      await checkpoint();
      const firstItem = group[0]?.item;
      const configId = String(firstItem?.configId ?? '');
      if (firstItem?.scenarioId) overrideMap[configId] = String(firstItem.scenarioId);
      else delete overrideMap[configId];
      setScenarioOverrideGlobal(overrideMap);
      const spotBatchStartedAt = nowMs();
      let values: Array<number | null> | null = null;
      try {
        values = await editor.calculateSpotSizeBatchViaNativeAsync(group.map(entry => ({
          ...entry.item.req,
          configId,
        })), {
          spotPool,
          uiYieldIntervalMs: 16,
          onBatchBackend(backend, result) {
            currentExecution()?.response('Spot tracing', result);
            if (backend === 'native-rust-raytrace') {
              bumpOptimizerProfileCount('nativeSpotBatches');
              if (result?.rayonWorkersObserved > 0) {
                bumpOptimizerProfileCount('nativeSpotRayonCalls');
                const counts = (globalThis as any).__cooptOptimizerProfileContext?.counts;
                if (counts) counts.maxSpotRayonWorkers = Math.max(Number(counts.maxSpotRayonWorkers) || 0, result.rayonWorkersObserved);
              }
            }
            if (backend.startsWith('web-rust-wasm')) {
              bumpOptimizerProfileCount('wasmSpotBatches');
              if (backend.includes('worker')) bumpOptimizerProfileCount('workerSpotBatches');
            }
          },
        });
      } finally {
        const elapsedMs = Math.max(0, nowMs() - spotBatchStartedAt);
        addOptimizerProfileSectionMs('spotRequirementBatch', elapsedMs);
        bumpOptimizerProfileCount('spotRequirementBatchMs', elapsedMs);
        bumpOptimizerProfileCount('spotBatchTimings');
      }
      if (!Array.isArray(values) || values.length !== group.length) continue;
      if (spotPool && !spotPool.closed && Array.isArray(values) && values.every(Number.isFinite)) {
        if (!spotPool.native) bumpOptimizerProfileCount('workerSpotBatches');
      }
      for (let index = 0; index < group.length; index++) {
        // Leave missing spots uncached for individual evaluation. Number(null)
        // would otherwise reward a failed batch with a zero RMS radius.
        const value = values[index];
        if (!Number.isFinite(value)) continue;
        operandValueCache.set(group[index].cacheKey, value);
        bumpOptimizerProfileCount('operandValueCacheHits', 1);
        bumpOptimizerProfileCount('spotRequirementBatchValues', 1);
      }
      bumpOptimizerProfileCount('spotRequirementBatchCalls', 1);
    }
  } finally {
    setScenarioOverrideGlobal(previousOverride && typeof previousOverride === 'object' ? previousOverride : null);
  }
}

async function prefetchOptimizerAsyncRequirementGroups(editor, items, operandValueCache, taPool: OptimizerSpotPool | undefined, checkpoint, attachTrialPupil) {
  if (!editor || typeof editor.calculateOperandValueAsync !== 'function') return;
  const asyncPrefetchOperands = new Set([
    ...diagramMetrics, ...physicalKeys, ...zoneKeys, 'DIST',
    'TA_RMS_UM',
    'OPD_RMS_WAVES',
    'OPD_RMS_UM',
    'CRA_DEG',
    'LA_RMS_UM',
    'LCA_RMS_UM',
    'SA',
    'ZERN_COEFF',
    'ROUTE_OPL',
    'ROUTE_OPD',
    'ROUTE_CX',
    'ROUTE_CY',
    'ROUTE_POWER',
    'ROUTE_SPOT',
    'ROUTE_PSF_RMS',
    'ROUTE_WFE',
    'ROUTE_STREHL',
    'ROUTE_MTF',
    'ROUTE_VIS',
  ]);
  const groups = new Map<string, Array<any>>();
  const taGroups = new Map<string, Array<any>>();
  const scheduledDistortion = new Set<string>();
  for (const item of Array.isArray(items) ? items : []) {
    const requirement = item?.req;
    const operand = String(requirement?.operand ?? '').trim().toUpperCase();
    const weight = Math.max(0, toFiniteNumber(requirement?.weight, 1)) * Math.max(0, toFiniteNumber(item?.scenarioWeight, 1));
    if (!requirement?.enabled || !asyncPrefetchOperands.has(operand) || !(weight > 0)) continue;
    const cacheKey = optimizerOperandCacheKey(item);
    if (operandValueCache.has(cacheKey)) continue;
    // A lower and upper DIST bound measure the same ray fan. Reserve
    // the measurement before workers start, then score both signed rows.
    if (operand === 'DIST') {
      if (scheduledDistortion.has(cacheKey)) {
        bumpOptimizerProfileCount('sharedDistortionRows');
        continue;
      }
      scheduledDistortion.add(cacheKey);
    }
    const configId = String(item?.configId ?? requirement?.configId ?? '');
    const scenarioId = item?.scenarioId ? String(item.scenarioId) : '';
    const groupKey = `${configId}|${scenarioId}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey)?.push({
      cacheKey,
      opObj: {
        operand: requirement.operand,
        configId,
        param1: requirement.param1,
        param2: requirement.param2,
        param3: requirement.param3,
        param4: requirement.param4,
        param5: requirement.param5,
        routeFieldIndex: requirement.routeFieldIndex,
        routeSpectrumIndex: requirement.routeSpectrumIndex,
        target: requirement.target,
        __reqOp: requirement.op,
        weight: requirement.weight,
      },
    });
    if (operand === 'TA_RMS_UM') {
      if (!taGroups.has(groupKey)) taGroups.set(groupKey, []);
      taGroups.get(groupKey)?.push({
        cacheKey,
        opObj: {
          operand: requirement.operand,
          configId,
          param1: requirement.param1,
          param2: requirement.param2,
          param3: requirement.param3,
          param4: requirement.param4,
          param5: requirement.param5,
          target: requirement.target,
          weight: requirement.weight,
        },
      });
    }
  }
  if (groups.size === 0) return;

  const previousOverride = getScenarioOverrideGlobal();
  const overrideMap = previousOverride && typeof previousOverride === 'object' ? { ...previousOverride } : {};
  let prefetchedValues = 0;
  let prefetchFailures = 0;
  try {
    for (const [groupKey, entries] of groups.entries()) {
      if (!Array.isArray(entries) || entries.length === 0) continue;
      const sep = groupKey.indexOf('|');
      const configId = sep >= 0 ? groupKey.slice(0, sep) : groupKey;
      const scenarioId = sep >= 0 ? groupKey.slice(sep + 1) : '';
      if (scenarioId) overrideMap[configId] = scenarioId;
      else delete overrideMap[configId];
      setScenarioOverrideGlobal(overrideMap);

      const taEntries = taGroups.get(groupKey) || [];
      if (taEntries.length > 1 && typeof editor.calculateTransverseAberrationRmsBatchViaNativeAsync === 'function') {
        try {
          const batchStarted = nowMs();
          const taValues = await editor.calculateTransverseAberrationRmsBatchViaNativeAsync(
            taEntries.map((entry) => entry.opObj), taPool, checkpoint);
          bumpOptimizerProfileCount('kktTaBatchPrefetchMs', nowMs() - batchStarted);
          await checkpoint();
          if (Array.isArray(taValues) && taValues.length === taEntries.length) {
            for (let index = 0; index < taEntries.length; index++) {
              const value = taValues[index];
              if (!Number.isFinite(value)) continue;
              operandValueCache.set(taEntries[index].cacheKey, value);
              bumpOptimizerProfileCount('operandValueCacheHits', 1);
              prefetchedValues += 1;
            }
            bumpOptimizerProfileCount('kktTaBatchPrefetchCalls', 1);
            bumpOptimizerProfileCount('kktTaBatchPrefetchSeededValues', taEntries.length);
          }
        } catch (error) {
          if (error?.__cooptStop) throw error;
          prefetchFailures += taEntries.length;
          bumpOptimizerProfileCount('kktTaBatchPrefetchFailures', 1);
        }
      }

      const routeOperandNames = new Set(['ROUTE_OPL', 'ROUTE_OPD', 'ROUTE_CX', 'ROUTE_CY', 'ROUTE_POWER', 'ROUTE_SPOT', 'ROUTE_PSF_RMS', 'ROUTE_WFE', 'ROUTE_STREHL', 'ROUTE_MTF', 'ROUTE_VIS']);
      const routeEntriesBySampling = new Map<string, Array<any>>();
      for (const entry of entries) {
        if (!routeOperandNames.has(String(entry?.opObj?.operand ?? '').trim().toUpperCase())) continue;
        const samplingKey = `${String(entry?.opObj?.param4 ?? '')}|${String(entry?.opObj?.param5 ?? '')}|${String(entry?.opObj?.routeFieldIndex ?? '')}|${String(entry?.opObj?.routeSpectrumIndex ?? '')}`;
        if (!routeEntriesBySampling.has(samplingKey)) routeEntriesBySampling.set(samplingKey, []);
        routeEntriesBySampling.get(samplingKey)?.push(entry);
      }
      if (typeof editor.calculatePortRouteOperandsBatchAsync === 'function') {
        for (const routeEntries of routeEntriesBySampling.values()) {
          try {
            const routeValues = await editor.calculatePortRouteOperandsBatchAsync(routeEntries.map((entry) => entry.opObj));
            if (!Array.isArray(routeValues) || routeValues.length !== routeEntries.length) continue;
            for (let index = 0; index < routeEntries.length; index++) {
              const value = routeValues[index];
              if (!Number.isFinite(value)) continue;
              operandValueCache.set(routeEntries[index].cacheKey, value);
              prefetchedValues += 1;
            }
            bumpOptimizerProfileCount('portRouteBatchPrefetchCalls', 1);
          } catch (_) {
            prefetchFailures += routeEntries.length;
            bumpOptimizerProfileCount('portRouteBatchPrefetchFailures', 1);
          }
        }
      }

      const prefetch = async (batch, width) => {
        const concurrency = Math.min(width, batch.length);
        let cursor = 0;
        const workers = new Array(concurrency).fill(null).map(async () => {
          for (;;) {
            const nextIndex = cursor;
            cursor += 1;
            if (nextIndex >= batch.length) break;
            const entry = batch[nextIndex];
            if (operandValueCache.has(entry.cacheKey)) continue;
            try {
              attachTrialPupil?.(entry.opObj, scenarioId);
              const value = await editor.calculateOperandValueAsync(entry.opObj);
              if (value == null) continue;
              const n = Number(value);
              if (!Number.isFinite(n)) continue;
              operandValueCache.set(entry.cacheKey, n);
              bumpOptimizerProfileCount('operandValueCacheHits', 1);
              prefetchedValues += 1;
            } catch (_) {
              prefetchFailures += 1;
            }
          }
        });
        await Promise.all(workers);
      };
      if (cliKernel()) {
        // A distortion or route operand should not limit adjacent wavefront
        // fields to the four slots used for unrelated async calculations.
        const rms = e => /^OPD_RMS_(?:WAVES|UM)$/.test(String(e.opObj.operand));
        for (let i=0; i<entries.length;) {
          const same = rms(entries[i]);
          let end=i+1;
          while (end<entries.length && rms(entries[end])===same) end++;
          await prefetch(entries.slice(i,end),same ? 64 : 4);
          i=end;
        }
      } else await prefetch(entries,4);
      bumpOptimizerProfileCount('kktAsyncPrefetchGroups', 1);
    }
  } finally {
    setScenarioOverrideGlobal(previousOverride && typeof previousOverride === 'object' ? previousOverride : null);
  }

  bumpOptimizerProfileCount('kktAsyncPrefetchCalls', 1);
  if (prefetchedValues > 0) bumpOptimizerProfileCount('kktAsyncPrefetchSeededValues', prefetchedValues);
  if (prefetchFailures > 0) bumpOptimizerProfileCount('kktAsyncPrefetchFailures', prefetchFailures);
}

function setPrescriptionOverrideGlobal(value) {
  try {
    if (typeof window === 'undefined') return;
    if (value !== undefined) {
      (window as any)['__cooptPrescriptionOverride'] = value;
      return;
    }
    try { delete (window as any).__cooptPrescriptionOverride; } catch (_) {}
  } catch (_) {
    // ignore
  }
}

function getSpotSizeDebugFastByKeyMap() {
  const fromBag = getWindowDebugBagValue('optimizerMvp', 'spotSizeDebugFastByKey', null);
  if (fromBag && typeof fromBag === 'object') return fromBag;
  try {
    if (typeof window === 'undefined') return null;
    const legacy = (window as any).__cooptSpotSizeDebugFastByKey;
    return (legacy && typeof legacy === 'object') ? legacy : null;
  } catch (_) {
    return null;
  }
}

function getLastOptimizerResidualDebug() {
  const fromBag = getWindowDebugBagValue('optimizerMvp', 'lastOptimizerResidualDebug', null);
  if (fromBag && typeof fromBag === 'object') return fromBag;
  try {
    if (typeof window === 'undefined') return null;
    const legacy = (window as any).__cooptLastOptimizerResidualDebug;
    return (legacy && typeof legacy === 'object') ? legacy : null;
  } catch (_) {
    return null;
  }
}

function setLastOptimizerResidualDebug(value) {
  setWindowDebugBagValue('optimizerMvp', 'lastOptimizerResidualDebug', value && typeof value === 'object' ? value : null);
}

function setLastOptimizeProfile(value) {
  setWindowDebugBagValue('optimizerMvp', 'lastOptimizeProfile', value && typeof value === 'object' ? value : null);
}

function getLastOptimizeProfile() {
  const p = getWindowDebugBagValue('optimizerMvp', 'lastOptimizeProfile', null);
  return (p && typeof p === 'object') ? p : null;
}

function pickTimingMetricsFromProfile(profile) {
  const objectiveMs = Number(profile?.time_objective_eval) || 0;
  const wasmMs = Number(profile?.time_wasm_call) || 0;
  const jsMs = Number(profile?.time_js_overhead) || 0;
  const totalMeasured = Math.max(1e-9, objectiveMs + wasmMs + jsMs);
  const pilotCalls = Number(profile?.kktWasmPilotCalls ?? profile?.counts?.kktWasmPilotCalls) || 0;
  const pilotHits = Number(profile?.kktWasmPilotHits ?? profile?.counts?.kktWasmPilotHits) || 0;
  const pilotFallbacks = Number(profile?.kktWasmPilotFallbacks ?? profile?.counts?.kktWasmPilotFallbacks) || 0;
  const bufferCalls = Number(profile?.kktWasmBufferCalls ?? profile?.counts?.kktWasmBufferCalls) || 0;
  const bufferHits = Number(profile?.kktWasmBufferHits ?? profile?.counts?.kktWasmBufferHits) || 0;
  const bufferFallbacks = Number(profile?.kktWasmBufferFallbacks ?? profile?.counts?.kktWasmBufferFallbacks) || 0;
  const matrixFreeCalls = Number(profile?.kktMatrixFreeCalls ?? profile?.counts?.kktMatrixFreeCalls) || 0;
  const matrixFreeHits = Number(profile?.kktMatrixFreeHits ?? profile?.counts?.kktMatrixFreeHits) || 0;
  const matrixFreeFallbacks = Number(profile?.kktMatrixFreeFallbacks ?? profile?.counts?.kktMatrixFreeFallbacks) || 0;
  const matrixFreeCgIters = Number(profile?.kktMatrixFreeCgIters ?? profile?.counts?.kktMatrixFreeCgIters) || 0;
  const matrixFreeSolverIters = Number(profile?.kktMatrixFreeSolverIters ?? profile?.counts?.kktMatrixFreeSolverIters) || 0;
  const matrixFreeResidualNorm = Number(profile?.kktMatrixFreeResidualNorm ?? profile?.counts?.kktMatrixFreeResidualNorm);
  const matrixFreeMs = Number(profile?.kktMatrixFreeMs ?? profile?.counts?.kktMatrixFreeMs) || 0;

  return {
    objectiveMs,
    wasmMs,
    jsMs,
    totalMeasured,
    objectivePct: (objectiveMs / totalMeasured) * 100,
    wasmPct: (wasmMs / totalMeasured) * 100,
    jsPct: (jsMs / totalMeasured) * 100,
    wasmToObjectiveRatio: objectiveMs > 0 ? (wasmMs / objectiveMs) : null,
    objectiveToWasmRatio: wasmMs > 0 ? (objectiveMs / wasmMs) : null,
    pilotCalls,
    pilotHits,
    pilotFallbacks,
    pilotHitRatePct: pilotCalls > 0 ? (100 * pilotHits / pilotCalls) : 0,
    bufferCalls,
    bufferHits,
    bufferFallbacks,
    bufferHitRatePct: bufferCalls > 0 ? (100 * bufferHits / bufferCalls) : 0,
    matrixFreeCalls,
    matrixFreeHits,
    matrixFreeFallbacks,
    matrixFreeHitRatePct: matrixFreeCalls > 0 ? (100 * matrixFreeHits / matrixFreeCalls) : 0,
    matrixFreeCgIters,
    matrixFreeSolverIters,
    matrixFreeResidualNorm: Number.isFinite(matrixFreeResidualNorm) ? matrixFreeResidualNorm : null,
    matrixFreeMs
  };
}

function pickKktFdMetricsFromProfile(profile) {
  const pick = (k, fallback = 0) => Number(profile?.[k] ?? profile?.counts?.[k] ?? fallback) || 0;
  const rawCols = pick('kktFiniteDiffColumnsRaw');
  const effectiveCols = pick('kktFiniteDiffColumnsEffective');
  const groups = pick('kktFiniteDiffGroups');
  const residualEvals = pick('kktFiniteDiffResidualEvals');
  const analyticConstraintRows = pick('kktAnalyticConstraintRows');
  const analyticEqualityCandidateRows = pick('kktAnalyticEqualityCandidateRows');
  const analyticEqualityRows = pick('kktAnalyticEqualityRows');
  const analyticEqualityCalibratedRows = pick('kktAnalyticEqualityCalibratedRows');
  return {
    rawCols,
    effectiveCols,
    groups,
    residualEvals,
    analyticConstraintRows,
    analyticEqualityCandidateRows,
    analyticEqualityRows,
    analyticEqualityCalibratedRows,
    effectiveRatioPct: rawCols > 0 ? (100 * effectiveCols / rawCols) : 0,
    reductionPct: rawCols > 0 ? (100 * (rawCols - effectiveCols) / rawCols) : 0
  };
}

export async function profileOptimizationRun(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const methodRaw = String(source.method || 'kkt').trim().toLowerCase();
  const method = methodRaw === 'cd' || methodRaw === 'coordinatedescent'
    ? 'cd'
    : methodRaw === 'kkt-sqp' || methodRaw === 'sqp' || methodRaw === 'sqp-kkt'
      ? 'kkt-sqp'
    : methodRaw === 'global' || methodRaw === 'escape' || methodRaw === 'escapefunction' || methodRaw === 'global-al'
      ? 'global-al'
    : methodRaw === 'global-lm' || methodRaw === 'global-sqp' || methodRaw === 'global-search'
      ? methodRaw
    : methodRaw === 'lm'
      ? 'lm'
      : 'kkt';
  const common = { ...source, method, profile: true };

  const deepClone = (value) => {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return null;
    }
  };

  const originalSystemConfig = loadSystemConfigurationsRaw();
  const baselineSystemConfig = deepClone(originalSystemConfig);
  const restoreBaselineConfig = () => {
    if (!baselineSystemConfig) return;
    try {
      saveSystemConfigurationsRaw(deepClone(baselineSystemConfig));
    } catch (_) {}
  };

  let runError = null;
  let result = null;
  let elapsedMs = 0;
  let profile = null;
  try {
    restoreBaselineConfig();
    const t0 = nowMs();
    result = await runOptimizationMVP(common);
    elapsedMs = nowMs() - t0;
    profile = getLastOptimizeProfile();
  } catch (error) {
    runError = error;
    profile = getLastOptimizeProfile();
  } finally {
    restoreBaselineConfig();
  }

  const timing = pickTimingMetricsFromProfile(profile);
  const kkt = (method === 'kkt' || method === 'kkt-sqp') ? pickKktFdMetricsFromProfile(profile) : null;
  const analyticCandidates = pickAnalyticDerivativeCandidates(profile, {
    limit: Number(source.analyticCandidateLimit ?? 3) || 3,
    minCalls: Number(source.analyticCandidateMinCalls ?? 5) || 5,
    minMs: Number(source.analyticCandidateMinMs ?? 1) || 1,
    hotPct: Number(source.analyticCandidateHotPct ?? 2) || 2
  });
  const counts = profile?.counts && typeof profile.counts === 'object'
    ? {
        kktFiniteDiffJacobianMs: Number(profile.counts.kktFiniteDiffJacobianMs) || 0,
        kktCandidateEvalCount: Number(profile.counts.kktCandidateEvalCount) || 0,
        kktMtfBatchCalls: Number(profile.counts.kktMtfBatchCalls) || 0,
        kktMtfBatchJobs: Number(profile.counts.kktMtfBatchJobs) || 0,
        kktMtfBatchMs: Number(profile.counts.kktMtfBatchMs) || 0,
        kktMtfBatchRayonCalls: Number(profile.counts.kktMtfBatchRayonCalls) || 0,
        kktMtfBatchFailures: Number(profile.counts.kktMtfBatchFailures) || 0,
        kktMtfPrefetchCalls: Number(profile.counts.kktMtfPrefetchCalls) || 0,
        kktMtfPrefetchSeededValues: Number(profile.counts.kktMtfPrefetchSeededValues) || 0,
        kktMtfPrefetchFailures: Number(profile.counts.kktMtfPrefetchFailures) || 0,
        kktAsyncPrefetchCalls: Number(profile.counts.kktAsyncPrefetchCalls) || 0,
        kktAsyncPrefetchGroups: Number(profile.counts.kktAsyncPrefetchGroups) || 0,
        kktAsyncPrefetchSeededValues: Number(profile.counts.kktAsyncPrefetchSeededValues) || 0,
        kktAsyncPrefetchFailures: Number(profile.counts.kktAsyncPrefetchFailures) || 0,
        kktTaBatchPrefetchCalls: Number(profile.counts.kktTaBatchPrefetchCalls) || 0,
        kktTaBatchPrefetchSeededValues: Number(profile.counts.kktTaBatchPrefetchSeededValues) || 0,
        kktTaBatchPrefetchFailures: Number(profile.counts.kktTaBatchPrefetchFailures) || 0,
        kktNativeBatchFdParityPassed: Number(profile.counts.kktNativeBatchFdParityPassed) || 0,
        kktNativeBatchFdParityFailed: Number(profile.counts.kktNativeBatchFdParityFailed) || 0,
        kktAcceptedSteps: Number(profile.counts.kktAcceptedSteps) || 0,
        kktRejectedSteps: Number(profile.counts.kktRejectedSteps) || 0,
        kktLineSearchBacktracks: Number(profile.counts.kktLineSearchBacktracks) || 0,
        kktSqpScoreProbeRecoveries: Number(profile.counts.kktSqpScoreProbeRecoveries) || 0,
        kktSqpScoreProbeEvaluations: Number(profile.counts.kktSqpScoreProbeEvaluations) || 0,
        kktSqpCoordinateProbeAccepts: Number(profile.counts.kktSqpCoordinateProbeAccepts) || 0,
        calculateOperandValueCalls: Number(profile.counts.calculateOperandValueCalls) || 0,
        operandValueCacheHits: Number(profile.counts.operandValueCacheHits) || 0,
        operandValueCacheMisses: Number(profile.counts.operandValueCacheMisses) || 0
      }
    : {};
  const summary = {
    method,
    elapsedMs,
    result: result
      ? {
          ok: !!result.ok,
          aborted: !!result.aborted,
          iterations: Number(result.iterations) || 0,
          best: Number.isFinite(Number(result.best)) ? Number(result.best) : null,
          feasible: result.feasible === undefined ? null : !!result.feasible,
          violationScore: Number.isFinite(Number(result.violationScore)) ? Number(result.violationScore) : null,
          softPenalty: Number.isFinite(Number(result.softPenalty)) ? Number(result.softPenalty) : null,
          reason: result.reason || null
        }
      : null,
    timing,
    kkt,
    counts,
    dominantSection: Array.isArray(profile?.sectionRows) ? (profile.sectionRows[0] || null) : null,
    dominantOperand: profile?.dominantOperand || null,
    dominantOperandCfg: profile?.dominantOperandCfg || null,
    analyticCandidates,
    error: runError ? String(runError instanceof Error ? runError.message : runError) : null
  };

  try {
    console.groupCollapsed('[OptimizerMVP] single-run profile', {
      method,
      ok: result ? !!result.ok : null,
      elapsedMs: Math.round(elapsedMs)
    });
    console.log('summary', summary);
    console.groupEnd();
  } catch (_) {}

  return {
    options: common,
    result,
    elapsedMs,
    profile,
    summary,
    timing,
    kkt,
    analyticCandidates,
    error: runError
  };
}

export async function compareKktAnalyticEqBenchmark(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const common = { ...source };
  const repeatRaw = Number(source.repeat ?? source.benchmarkRepeat ?? 1);
  const repeat = Number.isFinite(repeatRaw) ? Math.max(1, Math.floor(repeatRaw)) : 1;
  try { delete common.repeat; } catch (_) {}
  try { delete common.benchmarkRepeat; } catch (_) {}
  try { delete common.kktUseAnalyticEqualityCtctJacobian; } catch (_) {}

  const deepClone = (v) => {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (_) {
      return null;
    }
  };

  const originalSystemConfig = loadSystemConfigurationsRaw();
  const baselineSystemConfig = deepClone(originalSystemConfig);

  const restoreBaselineConfig = () => {
    if (!baselineSystemConfig) return;
    try {
      saveSystemConfigurationsRaw(deepClone(baselineSystemConfig));
    } catch (_) {}
  };

  const runOne = async (enableAnalyticEq) => {
    restoreBaselineConfig();
    const options = {
      ...common,
      method: 'kkt',
      profile: true,
      kktUseAnalyticEqualityCtctJacobian: !!enableAnalyticEq
    };
    const t0 = nowMs();
    const result = await runOptimizationMVP(options);
    const elapsedMs = nowMs() - t0;
    const profile = getLastOptimizeProfile();
    const timing = pickTimingMetricsFromProfile(profile);
    const kkt = pickKktFdMetricsFromProfile(profile);
    return { enableAnalyticEq: !!enableAnalyticEq, options, result, elapsedMs, profile, timing, kkt };
  };

  const offRuns = [];
  const onRuns = [];
  try {
    for (let i = 0; i < repeat; i++) {
      offRuns.push(await runOne(false));
      onRuns.push(await runOne(true));
    }
  } finally {
    try {
      if (originalSystemConfig) saveSystemConfigurationsRaw(originalSystemConfig);
    } catch (_) {}
  }

  const summarize = (runs) => {
    const values = (path) => runs.map((r) => {
      try {
        const parts = path.split('.');
        let cur = r;
        for (const p of parts) cur = cur?.[p];
        const n = Number(cur);
        return Number.isFinite(n) ? n : 0;
      } catch (_) {
        return 0;
      }
    });
    const avgOf = (path) => {
      const arr = values(path);
      if (arr.length === 0) return 0;
      return arr.reduce((a, b) => a + b, 0) / arr.length;
    };
    return {
      repeat: runs.length,
      elapsedMs: avgOf('elapsedMs'),
      objectiveMs: avgOf('timing.objectiveMs'),
      wasmMs: avgOf('timing.wasmMs'),
      jsMs: avgOf('timing.jsMs'),
      fdRawCols: avgOf('kkt.rawCols'),
      fdEffectiveCols: avgOf('kkt.effectiveCols'),
      fdGroups: avgOf('kkt.groups'),
      fdResidualEvals: avgOf('kkt.residualEvals'),
      analyticConstraintRows: avgOf('kkt.analyticConstraintRows'),
      analyticEqualityCandidateRows: avgOf('kkt.analyticEqualityCandidateRows'),
      analyticEqualityRows: avgOf('kkt.analyticEqualityRows'),
      analyticEqualityCalibratedRows: avgOf('kkt.analyticEqualityCalibratedRows'),
      fdEffectiveRatioPct: avgOf('kkt.effectiveRatioPct'),
      fdReductionPct: avgOf('kkt.reductionPct'),
      okRatePct: avgOf('result.ok') * 100
    };
  };

  const off = summarize(offRuns);
  const on = summarize(onRuns);
  const delta = {
    elapsedMs: on.elapsedMs - off.elapsedMs,
    fdEffectiveCols: on.fdEffectiveCols - off.fdEffectiveCols,
    fdReductionPct: on.fdReductionPct - off.fdReductionPct,
    analyticEqualityCandidateRows: on.analyticEqualityCandidateRows - off.analyticEqualityCandidateRows,
    analyticEqualityRows: on.analyticEqualityRows - off.analyticEqualityRows,
    analyticEqualityCalibratedRows: on.analyticEqualityCalibratedRows - off.analyticEqualityCalibratedRows
  };

  try {
    console.groupCollapsed('[OptimizerMVP] KKT analytic-equality benchmark');
    console.log('off(kktUseAnalyticEqualityCtctJacobian=false)', {
      repeat: off.repeat,
      elapsedMs: Math.round(off.elapsedMs),
      fdRawCols: Math.round(off.fdRawCols),
      fdEffectiveCols: Math.round(off.fdEffectiveCols),
      fdReductionPct: Math.round(off.fdReductionPct * 10) / 10,
      analyticEqualityCandidateRows: Math.round(off.analyticEqualityCandidateRows),
      analyticEqualityRows: Math.round(off.analyticEqualityRows),
      analyticEqualityCalibratedRows: Math.round(off.analyticEqualityCalibratedRows),
      okRatePct: Math.round(off.okRatePct * 10) / 10
    });
    console.log('on(kktUseAnalyticEqualityCtctJacobian=true)', {
      repeat: on.repeat,
      elapsedMs: Math.round(on.elapsedMs),
      fdRawCols: Math.round(on.fdRawCols),
      fdEffectiveCols: Math.round(on.fdEffectiveCols),
      fdReductionPct: Math.round(on.fdReductionPct * 10) / 10,
      analyticEqualityCandidateRows: Math.round(on.analyticEqualityCandidateRows),
      analyticEqualityRows: Math.round(on.analyticEqualityRows),
      analyticEqualityCalibratedRows: Math.round(on.analyticEqualityCalibratedRows),
      okRatePct: Math.round(on.okRatePct * 10) / 10
    });
    console.log('delta(on - off)', {
      elapsedMs: Math.round(delta.elapsedMs),
      fdEffectiveCols: Math.round(delta.fdEffectiveCols),
      fdReductionPct: Math.round(delta.fdReductionPct * 10) / 10,
      analyticEqualityCandidateRows: Math.round(delta.analyticEqualityCandidateRows),
      analyticEqualityRows: Math.round(delta.analyticEqualityRows),
      analyticEqualityCalibratedRows: Math.round(delta.analyticEqualityCalibratedRows)
    });
    console.groupEnd();
  } catch (_) {}

  return {
    off,
    on,
    delta,
    offRuns,
    onRuns
  };
}

export function pickAnalyticDerivativeCandidates(profileOrOptions = {}, maybeOptions = {}) {
  const fromOptions = (obj, key, fallback) => {
    try {
      const value = obj?.[key];
      return Number.isFinite(Number(value)) ? Number(value) : fallback;
    } catch (_) {
      return fallback;
    }
  };

  const hasProfileShape = profileOrOptions && typeof profileOrOptions === 'object' && (
    typeof profileOrOptions.operandMs === 'object'
    || typeof profileOrOptions.operandCfgMs === 'object'
    || typeof profileOrOptions.counts === 'object'
  );

  const profile = hasProfileShape ? profileOrOptions : (getLastOptimizeProfile() || {});
  const options = hasProfileShape ? maybeOptions : profileOrOptions;

  const limitRaw = fromOptions(options, 'limit', 3);
  const limit = Math.max(1, Math.floor(limitRaw));
  const minCalls = Math.max(1, Math.floor(fromOptions(options, 'minCalls', 5)));
  const minMs = Math.max(0, fromOptions(options, 'minMs', 1));
  const hotPct = Math.max(0, fromOptions(options, 'hotPct', 2));

  const byOperand = profile?.operandMs && typeof profile.operandMs === 'object'
    ? profile.operandMs
    : {};
  const byOperandCfg = profile?.operandCfgMs && typeof profile.operandCfgMs === 'object'
    ? profile.operandCfgMs
    : {};
  const totalOperandMs = Object.values(byOperand).reduce((acc, entry: any) => {
    const ms = Number(entry?.ms) || 0;
    return acc + (Number.isFinite(ms) ? Math.max(0, ms) : 0);
  }, 0);

  const candidates = Object.entries(byOperand)
    .map(([operand, entry]: [string, any]) => {
      const ms = Number(entry?.ms) || 0;
      const calls = Number(entry?.calls) || 0;
      const msPerCall = calls > 0 ? (ms / calls) : 0;
      const pctOperand = totalOperandMs > 0 ? (100 * ms / totalOperandMs) : 0;
      const cfgRows = Object.entries(byOperandCfg)
        .filter(([key]) => String(key).startsWith(`${operand}|cfg:`))
        .map(([key, cfgEntry]: [string, any]) => ({
          key,
          ms: Number(cfgEntry?.ms) || 0,
          calls: Number(cfgEntry?.calls) || 0
        }))
        .sort((a, b) => (Number(b.ms) || 0) - (Number(a.ms) || 0));

      const dominantCfg = cfgRows[0] || null;
      return {
        operand,
        ms,
        calls,
        msPerCall,
        pctOperand,
        dominantCfgKey: dominantCfg?.key || null,
        dominantCfgMs: Number(dominantCfg?.ms) || 0,
        dominantCfgCalls: Number(dominantCfg?.calls) || 0,
        score: (ms * Math.log2(calls + 2))
      };
    })
    .filter((row) => row.calls >= minCalls && row.ms >= minMs && row.pctOperand >= hotPct)
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .slice(0, limit);

  return {
    generatedAt: new Date().toISOString(),
    limit,
    minCalls,
    minMs,
    hotPct,
    totalOperandMs,
    candidates
  };
}

export async function compareWasmPilotBenchmark(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const common = { ...source };
  const repeatRaw = Number(source.repeat ?? source.benchmarkRepeat ?? 1);
  const repeat = Number.isFinite(repeatRaw) ? Math.max(1, Math.floor(repeatRaw)) : 1;
  const warmupDiscardRaw = Number(source.warmupDiscard ?? source.discardWarmup ?? (repeat > 1 ? 1 : 0));
  const warmupDiscard = Number.isFinite(warmupDiscardRaw) ? Math.max(0, Math.floor(warmupDiscardRaw)) : 0;
  const useOutlierFilter = source.filterOutliers !== false;
  try { delete common.kktUseWasmPilotOptimizer; } catch (_) {}
  try { delete common.repeat; } catch (_) {}
  try { delete common.benchmarkRepeat; } catch (_) {}
  try { delete common.warmupDiscard; } catch (_) {}
  try { delete common.discardWarmup; } catch (_) {}
  try { delete common.filterOutliers; } catch (_) {}

  const runOne = async (usePilot) => {
    const options = {
      ...common,
      profile: true,
      kktUseWasmPilotOptimizer: !!usePilot
    };
    const t0 = nowMs();
    const result = await runOptimizationMVP(options);
    const elapsedMs = nowMs() - t0;
    const profile = getLastOptimizeProfile();
    const metrics = pickTimingMetricsFromProfile(profile);
    return { usePilot: !!usePilot, options, result, elapsedMs, profile, metrics };
  };

  const summarizeRuns = (runs) => {
    const pick = (path, fallback = 0) => {
      const values = runs.map((run) => {
        try {
          const parts = path.split('.');
          let cur = run;
          for (const p of parts) cur = cur?.[p];
          const n = Number(cur);
          return Number.isFinite(n) ? n : fallback;
        } catch (_) {
          return fallback;
        }
      });
      const sum = values.reduce((acc, v) => acc + v, 0);
      const avg = values.length > 0 ? (sum / values.length) : fallback;
      const min = values.length > 0 ? Math.min(...values) : fallback;
      const max = values.length > 0 ? Math.max(...values) : fallback;
      return { avg, min, max };
    };

    const elapsed = pick('elapsedMs');
    const objectiveMs = pick('metrics.objectiveMs');
    const wasmMs = pick('metrics.wasmMs');
    const jsMs = pick('metrics.jsMs');
    const objectivePct = pick('metrics.objectivePct');
    const wasmPct = pick('metrics.wasmPct');
    const jsPct = pick('metrics.jsPct');
    const pilotHitRatePct = pick('metrics.pilotHitRatePct');
    const bufferHitRatePct = pick('metrics.bufferHitRatePct');
    const okRatePct = pick('result.ok');

    return {
      repeat: runs.length,
      elapsed,
      objectiveMs,
      wasmMs,
      jsMs,
      objectivePct,
      wasmPct,
      jsPct,
      pilotHitRatePct,
      bufferHitRatePct,
      okRatePct: okRatePct.avg * 100
    };
  };

  const medianOf = (arr) => {
    const nums = (Array.isArray(arr) ? arr : [])
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v))
      .sort((a, b) => a - b);
    const n = nums.length;
    if (n === 0) return null;
    const mid = Math.floor(n / 2);
    return (n % 2 === 1) ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  };

  const robustFilterRuns = (runs) => {
    const afterWarmup = Array.isArray(runs) ? runs.slice(Math.min(warmupDiscard, runs.length)) : [];
    if (!useOutlierFilter || afterWarmup.length < 5) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const elapsed = afterWarmup.map((r) => Number(r?.elapsedMs) || 0);
    const med = medianOf(elapsed);
    if (!(Number.isFinite(med))) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const absDev = elapsed.map((v) => Math.abs(v - med));
    const mad = medianOf(absDev);
    if (!(Number.isFinite(mad)) || mad <= 0) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const threshold = med + 6 * mad;
    const filtered = afterWarmup.filter((r) => (Number(r?.elapsedMs) || 0) <= threshold);
    const droppedOutliers = Math.max(0, afterWarmup.length - filtered.length);
    return { filtered: (filtered.length > 0 ? filtered : afterWarmup), droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers };
  };

  const baselineRuns = [];
  const pilotRuns = [];
  for (let i = 0; i < repeat; i++) {
    baselineRuns.push(await runOne(false));
    pilotRuns.push(await runOne(true));
  }

  const baselineFiltered = robustFilterRuns(baselineRuns);
  const pilotFiltered = robustFilterRuns(pilotRuns);

  const baseline = summarizeRuns(baselineFiltered.filtered);
  const pilot = summarizeRuns(pilotFiltered.filtered);

  const delta = {
    elapsedMs: pilot.elapsed.avg - baseline.elapsed.avg,
    objectiveMs: pilot.objectiveMs.avg - baseline.objectiveMs.avg,
    wasmMs: pilot.wasmMs.avg - baseline.wasmMs.avg,
    jsMs: pilot.jsMs.avg - baseline.jsMs.avg,
    objectivePct: pilot.objectivePct.avg - baseline.objectivePct.avg,
    wasmPct: pilot.wasmPct.avg - baseline.wasmPct.avg,
    jsPct: pilot.jsPct.avg - baseline.jsPct.avg,
    pilotHitRatePct: pilot.pilotHitRatePct.avg - baseline.pilotHitRatePct.avg,
    bufferHitRatePct: pilot.bufferHitRatePct.avg - baseline.bufferHitRatePct.avg
  };

  try {
    console.groupCollapsed('[OptimizerMVP] WASM pilot benchmark');
    console.log('baseline(kktUseWasmPilotOptimizer=false)', {
      repeat,
      droppedWarmup: baselineFiltered.droppedWarmup,
      droppedOutliers: baselineFiltered.droppedOutliers,
      usedRuns: baseline.repeat,
      elapsedAvgMs: Math.round(baseline.elapsed.avg),
      elapsedMinMs: Math.round(baseline.elapsed.min),
      elapsedMaxMs: Math.round(baseline.elapsed.max),
      objectiveAvgMs: Math.round(baseline.objectiveMs.avg),
      wasmAvgMs: Math.round(baseline.wasmMs.avg),
      jsAvgMs: Math.round(baseline.jsMs.avg),
      objectivePctAvg: Math.round(baseline.objectivePct.avg * 10) / 10,
      wasmPctAvg: Math.round(baseline.wasmPct.avg * 10) / 10,
      jsPctAvg: Math.round(baseline.jsPct.avg * 10) / 10,
      bufferHitRatePctAvg: Math.round(baseline.bufferHitRatePct.avg * 10) / 10,
      okRatePct: Math.round(baseline.okRatePct * 10) / 10
    });
    console.log('pilot(kktUseWasmPilotOptimizer=true)', {
      repeat,
      droppedWarmup: pilotFiltered.droppedWarmup,
      droppedOutliers: pilotFiltered.droppedOutliers,
      usedRuns: pilot.repeat,
      elapsedAvgMs: Math.round(pilot.elapsed.avg),
      elapsedMinMs: Math.round(pilot.elapsed.min),
      elapsedMaxMs: Math.round(pilot.elapsed.max),
      objectiveAvgMs: Math.round(pilot.objectiveMs.avg),
      wasmAvgMs: Math.round(pilot.wasmMs.avg),
      jsAvgMs: Math.round(pilot.jsMs.avg),
      objectivePctAvg: Math.round(pilot.objectivePct.avg * 10) / 10,
      wasmPctAvg: Math.round(pilot.wasmPct.avg * 10) / 10,
      jsPctAvg: Math.round(pilot.jsPct.avg * 10) / 10,
      pilotHitRatePctAvg: Math.round(pilot.pilotHitRatePct.avg * 10) / 10,
      bufferHitRatePctAvg: Math.round(pilot.bufferHitRatePct.avg * 10) / 10,
      okRatePct: Math.round(pilot.okRatePct * 10) / 10
    });
    console.log('delta(pilot - baseline)', {
      elapsedMs: Math.round(delta.elapsedMs),
      objectiveMs: Math.round(delta.objectiveMs),
      wasmMs: Math.round(delta.wasmMs),
      jsMs: Math.round(delta.jsMs),
      objectivePct: Math.round(delta.objectivePct * 10) / 10,
      wasmPct: Math.round(delta.wasmPct * 10) / 10,
      jsPct: Math.round(delta.jsPct * 10) / 10,
      pilotHitRatePct: Math.round(delta.pilotHitRatePct * 10) / 10,
      bufferHitRatePct: Math.round(delta.bufferHitRatePct * 10) / 10
    });
    console.groupEnd();
  } catch (_) {}

  return {
    baseline,
    pilot,
    delta,
    filtering: {
      warmupDiscard,
      filterOutliers: useOutlierFilter,
      baselineDroppedWarmup: baselineFiltered.droppedWarmup,
      baselineDroppedOutliers: baselineFiltered.droppedOutliers,
      pilotDroppedWarmup: pilotFiltered.droppedWarmup,
      pilotDroppedOutliers: pilotFiltered.droppedOutliers
    },
    baselineRuns,
    pilotRuns,
    baselineRunsUsed: baselineFiltered.filtered,
    pilotRunsUsed: pilotFiltered.filtered
  };
}

export async function compareMatrixFreeBenchmark(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const common = { ...source };
  const matchBaselineBestStop = source.matchBaselineBestStop !== false;
  const matchBaselineBestRelTolRaw = Number(source.matchBaselineBestRelTol ?? 0);
  const matchBaselineBestRelTol = Number.isFinite(matchBaselineBestRelTolRaw)
    ? Math.max(0, matchBaselineBestRelTolRaw)
    : 0;
  const matchBaselineBestAbsTolRaw = Number(source.matchBaselineBestAbsTol ?? 0);
  const matchBaselineBestAbsTol = Number.isFinite(matchBaselineBestAbsTolRaw)
    ? Math.max(0, matchBaselineBestAbsTolRaw)
    : 0;
  const matchBaselineBestMinIterRaw = Number(source.matchBaselineBestMinIter ?? 8);
  const matchBaselineBestMinIter = Number.isFinite(matchBaselineBestMinIterRaw)
    ? Math.max(0, Math.floor(matchBaselineBestMinIterRaw))
    : 8;
  const repeatRaw = Number(source.repeat ?? source.benchmarkRepeat ?? 1);
  const repeat = Number.isFinite(repeatRaw) ? Math.max(1, Math.floor(repeatRaw)) : 1;
  const warmupDiscardRaw = Number(source.warmupDiscard ?? source.discardWarmup ?? (repeat > 1 ? 1 : 0));
  const warmupDiscard = Number.isFinite(warmupDiscardRaw) ? Math.max(0, Math.floor(warmupDiscardRaw)) : 0;
  const useOutlierFilter = source.filterOutliers !== false;
  try { delete common.kktUseMatrixFreeCore; } catch (_) {}
  try { delete common.kktMatrixFreePriority; } catch (_) {}
  try { delete common.repeat; } catch (_) {}
  try { delete common.benchmarkRepeat; } catch (_) {}
  try { delete common.warmupDiscard; } catch (_) {}
  try { delete common.discardWarmup; } catch (_) {}
  try { delete common.filterOutliers; } catch (_) {}
  try { delete common.matchBaselineBestStop; } catch (_) {}
  try { delete common.matchBaselineBestRelTol; } catch (_) {}
  try { delete common.matchBaselineBestAbsTol; } catch (_) {}
  try { delete common.matchBaselineBestMinIter; } catch (_) {}

  const deepClone = (v) => {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (_) {
      return null;
    }
  };

  const originalSystemConfig = loadSystemConfigurationsRaw();
  const baselineSystemConfig = deepClone(originalSystemConfig);

  const restoreBaselineConfig = () => {
    if (!baselineSystemConfig) return;
    try {
      saveSystemConfigurationsRaw(deepClone(baselineSystemConfig));
    } catch (_) {}
  };

  const runOne = async (useMatrixFree, useMatrixFreePriority = false, stopBestTarget = null) => {
    restoreBaselineConfig();
    const targetBestRaw = Number(stopBestTarget);
    const hasTargetBest = Number.isFinite(targetBestRaw);
    const targetBestTol = hasTargetBest
      ? Math.max(matchBaselineBestAbsTol, Math.abs(targetBestRaw) * matchBaselineBestRelTol)
      : 0;
    const options = {
      ...common,
      profile: true,
      method: 'kkt',
      kktUseMatrixFreeCore: !!useMatrixFree,
      kktMatrixFreePriority: !!useMatrixFree && !!useMatrixFreePriority
    };
    if (useMatrixFree && hasTargetBest) {
      options.kktStopWhenBestLeq = targetBestRaw + targetBestTol;
      options.kktStopWhenBestLeqMinIter = matchBaselineBestMinIter;
    }
    const t0 = nowMs();
    const result = await runOptimizationMVP(options);
    const elapsedMs = nowMs() - t0;
    const profile = getLastOptimizeProfile();
    const metrics = pickTimingMetricsFromProfile(profile);
    return {
      useMatrixFree: !!useMatrixFree,
      useMatrixFreePriority: !!useMatrixFree && !!useMatrixFreePriority,
      options,
      result,
      elapsedMs,
      profile,
      metrics
    };
  };

  const summarizeRuns = (runs) => {
    const pick = (path, fallback = 0) => {
      const values = runs.map((run) => {
        try {
          const parts = path.split('.');
          let cur = run;
          for (const p of parts) cur = cur?.[p];
          const n = Number(cur);
          return Number.isFinite(n) ? n : fallback;
        } catch (_) {
          return fallback;
        }
      });
      const sum = values.reduce((acc, v) => acc + v, 0);
      const avg = values.length > 0 ? (sum / values.length) : fallback;
      const min = values.length > 0 ? Math.min(...values) : fallback;
      const max = values.length > 0 ? Math.max(...values) : fallback;
      return { avg, min, max };
    };

    const elapsed = pick('elapsedMs');
    const objectiveMs = pick('metrics.objectiveMs');
    const wasmMs = pick('metrics.wasmMs');
    const jsMs = pick('metrics.jsMs');
    const objectivePct = pick('metrics.objectivePct');
    const wasmPct = pick('metrics.wasmPct');
    const jsPct = pick('metrics.jsPct');
    const matrixFreeHitRatePct = pick('metrics.matrixFreeHitRatePct');
    const matrixFreeCalls = pick('metrics.matrixFreeCalls');
    const matrixFreeCgIters = pick('metrics.matrixFreeCgIters');
    const matrixFreeSolverIters = pick('metrics.matrixFreeSolverIters');
    const matrixFreeMs = pick('metrics.matrixFreeMs');
    const okRatePct = pick('result.ok');

    return {
      repeat: runs.length,
      elapsed,
      objectiveMs,
      wasmMs,
      jsMs,
      objectivePct,
      wasmPct,
      jsPct,
      matrixFreeHitRatePct,
      matrixFreeCalls,
      matrixFreeCgIters,
      matrixFreeSolverIters,
      matrixFreeMs,
      okRatePct: okRatePct.avg * 100
    };
  };

  const medianOf = (arr) => {
    const nums = (Array.isArray(arr) ? arr : [])
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v))
      .sort((a, b) => a - b);
    const n = nums.length;
    if (n === 0) return null;
    const mid = Math.floor(n / 2);
    return (n % 2 === 1) ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  };

  const robustFilterRuns = (runs) => {
    const afterWarmup = Array.isArray(runs) ? runs.slice(Math.min(warmupDiscard, runs.length)) : [];
    if (!useOutlierFilter || afterWarmup.length < 5) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const elapsed = afterWarmup.map((r) => Number(r?.elapsedMs) || 0);
    const med = medianOf(elapsed);
    if (!(Number.isFinite(med))) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const absDev = elapsed.map((v) => Math.abs(v - med));
    const mad = medianOf(absDev);
    if (!(Number.isFinite(mad)) || mad <= 0) {
      return { filtered: afterWarmup, droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers: 0 };
    }

    const threshold = med + 6 * mad;
    const filtered = afterWarmup.filter((r) => (Number(r?.elapsedMs) || 0) <= threshold);
    const droppedOutliers = Math.max(0, afterWarmup.length - filtered.length);
    return { filtered: (filtered.length > 0 ? filtered : afterWarmup), droppedWarmup: Math.min(warmupDiscard, runs.length), droppedOutliers };
  };

  const baselineRuns = [];
  const matrixFreeRuns = [];
  const matrixFreePriorityRuns = [];
  try {
    for (let i = 0; i < repeat; i++) {
      const baselineRun = await runOne(false, false);
      baselineRuns.push(baselineRun);

      let matrixFreeStopBestTarget = null;
      if (matchBaselineBestStop) {
        const baselineBest = Number(baselineRun?.result?.best);
        if (Number.isFinite(baselineBest)) matrixFreeStopBestTarget = baselineBest;
      }
      matrixFreeRuns.push(await runOne(true, false, matrixFreeStopBestTarget));
      matrixFreePriorityRuns.push(await runOne(true, true, matrixFreeStopBestTarget));
    }
  } finally {
    try {
      if (originalSystemConfig) saveSystemConfigurationsRaw(originalSystemConfig);
    } catch (_) {}
  }

  const baselineFiltered = robustFilterRuns(baselineRuns);
  const matrixFreeFiltered = robustFilterRuns(matrixFreeRuns);
  const matrixFreePriorityFiltered = robustFilterRuns(matrixFreePriorityRuns);

  const baseline = summarizeRuns(baselineFiltered.filtered);
  const matrixFree = summarizeRuns(matrixFreeFiltered.filtered);
  const matrixFreePriority = summarizeRuns(matrixFreePriorityFiltered.filtered);

  const delta = {
    elapsedMs: matrixFree.elapsed.avg - baseline.elapsed.avg,
    objectiveMs: matrixFree.objectiveMs.avg - baseline.objectiveMs.avg,
    wasmMs: matrixFree.wasmMs.avg - baseline.wasmMs.avg,
    jsMs: matrixFree.jsMs.avg - baseline.jsMs.avg,
    objectivePct: matrixFree.objectivePct.avg - baseline.objectivePct.avg,
    wasmPct: matrixFree.wasmPct.avg - baseline.wasmPct.avg,
    jsPct: matrixFree.jsPct.avg - baseline.jsPct.avg,
    matrixFreeHitRatePct: matrixFree.matrixFreeHitRatePct.avg - baseline.matrixFreeHitRatePct.avg,
    matrixFreeCalls: matrixFree.matrixFreeCalls.avg - baseline.matrixFreeCalls.avg,
    matrixFreeCgIters: matrixFree.matrixFreeCgIters.avg - baseline.matrixFreeCgIters.avg,
    matrixFreeSolverIters: matrixFree.matrixFreeSolverIters.avg - baseline.matrixFreeSolverIters.avg,
    matrixFreeMs: matrixFree.matrixFreeMs.avg - baseline.matrixFreeMs.avg
  };

  const deltaPriority = {
    elapsedMs: matrixFreePriority.elapsed.avg - baseline.elapsed.avg,
    objectiveMs: matrixFreePriority.objectiveMs.avg - baseline.objectiveMs.avg,
    wasmMs: matrixFreePriority.wasmMs.avg - baseline.wasmMs.avg,
    jsMs: matrixFreePriority.jsMs.avg - baseline.jsMs.avg,
    objectivePct: matrixFreePriority.objectivePct.avg - baseline.objectivePct.avg,
    wasmPct: matrixFreePriority.wasmPct.avg - baseline.wasmPct.avg,
    jsPct: matrixFreePriority.jsPct.avg - baseline.jsPct.avg,
    matrixFreeHitRatePct: matrixFreePriority.matrixFreeHitRatePct.avg - baseline.matrixFreeHitRatePct.avg,
    matrixFreeCalls: matrixFreePriority.matrixFreeCalls.avg - baseline.matrixFreeCalls.avg,
    matrixFreeCgIters: matrixFreePriority.matrixFreeCgIters.avg - baseline.matrixFreeCgIters.avg,
    matrixFreeSolverIters: matrixFreePriority.matrixFreeSolverIters.avg - baseline.matrixFreeSolverIters.avg,
    matrixFreeMs: matrixFreePriority.matrixFreeMs.avg - baseline.matrixFreeMs.avg
  };

  try {
    console.groupCollapsed('[OptimizerMVP] Matrix-free benchmark');
    console.log('benchmark options', {
      repeat,
      warmupDiscard,
      filterOutliers: useOutlierFilter,
      matchBaselineBestStop,
      matchBaselineBestRelTol,
      matchBaselineBestAbsTol,
      matchBaselineBestMinIter
    });
    console.log('baseline(kktUseMatrixFreeCore=false)', {
      repeat,
      droppedWarmup: baselineFiltered.droppedWarmup,
      droppedOutliers: baselineFiltered.droppedOutliers,
      usedRuns: baseline.repeat,
      elapsedAvgMs: Math.round(baseline.elapsed.avg),
      elapsedMinMs: Math.round(baseline.elapsed.min),
      elapsedMaxMs: Math.round(baseline.elapsed.max),
      objectiveAvgMs: Math.round(baseline.objectiveMs.avg),
      wasmAvgMs: Math.round(baseline.wasmMs.avg),
      jsAvgMs: Math.round(baseline.jsMs.avg),
      objectivePctAvg: Math.round(baseline.objectivePct.avg * 10) / 10,
      wasmPctAvg: Math.round(baseline.wasmPct.avg * 10) / 10,
      jsPctAvg: Math.round(baseline.jsPct.avg * 10) / 10,
      matrixFreeHitRatePctAvg: Math.round(baseline.matrixFreeHitRatePct.avg * 10) / 10,
      matrixFreeCallsAvg: Math.round(baseline.matrixFreeCalls.avg * 10) / 10,
      matrixFreeCgItersAvg: Math.round(baseline.matrixFreeCgIters.avg * 10) / 10,
      matrixFreeSolverItersAvg: Math.round(baseline.matrixFreeSolverIters.avg * 10) / 10,
      matrixFreeMsAvg: Math.round(baseline.matrixFreeMs.avg * 10) / 10,
      okRatePct: Math.round(baseline.okRatePct * 10) / 10
    });
    console.log('matrixFree(kktUseMatrixFreeCore=true)', {
      repeat,
      droppedWarmup: matrixFreeFiltered.droppedWarmup,
      droppedOutliers: matrixFreeFiltered.droppedOutliers,
      usedRuns: matrixFree.repeat,
      elapsedAvgMs: Math.round(matrixFree.elapsed.avg),
      elapsedMinMs: Math.round(matrixFree.elapsed.min),
      elapsedMaxMs: Math.round(matrixFree.elapsed.max),
      objectiveAvgMs: Math.round(matrixFree.objectiveMs.avg),
      wasmAvgMs: Math.round(matrixFree.wasmMs.avg),
      jsAvgMs: Math.round(matrixFree.jsMs.avg),
      objectivePctAvg: Math.round(matrixFree.objectivePct.avg * 10) / 10,
      wasmPctAvg: Math.round(matrixFree.wasmPct.avg * 10) / 10,
      jsPctAvg: Math.round(matrixFree.jsPct.avg * 10) / 10,
      matrixFreeHitRatePctAvg: Math.round(matrixFree.matrixFreeHitRatePct.avg * 10) / 10,
      matrixFreeCallsAvg: Math.round(matrixFree.matrixFreeCalls.avg * 10) / 10,
      matrixFreeCgItersAvg: Math.round(matrixFree.matrixFreeCgIters.avg * 10) / 10,
      matrixFreeSolverItersAvg: Math.round(matrixFree.matrixFreeSolverIters.avg * 10) / 10,
      matrixFreeMsAvg: Math.round(matrixFree.matrixFreeMs.avg * 10) / 10,
      okRatePct: Math.round(matrixFree.okRatePct * 10) / 10
    });
    console.log('matrixFreePriority(kktUseMatrixFreeCore=true,kktMatrixFreePriority=true)', {
      repeat,
      droppedWarmup: matrixFreePriorityFiltered.droppedWarmup,
      droppedOutliers: matrixFreePriorityFiltered.droppedOutliers,
      usedRuns: matrixFreePriority.repeat,
      elapsedAvgMs: Math.round(matrixFreePriority.elapsed.avg),
      elapsedMinMs: Math.round(matrixFreePriority.elapsed.min),
      elapsedMaxMs: Math.round(matrixFreePriority.elapsed.max),
      objectiveAvgMs: Math.round(matrixFreePriority.objectiveMs.avg),
      wasmAvgMs: Math.round(matrixFreePriority.wasmMs.avg),
      jsAvgMs: Math.round(matrixFreePriority.jsMs.avg),
      objectivePctAvg: Math.round(matrixFreePriority.objectivePct.avg * 10) / 10,
      wasmPctAvg: Math.round(matrixFreePriority.wasmPct.avg * 10) / 10,
      jsPctAvg: Math.round(matrixFreePriority.jsPct.avg * 10) / 10,
      matrixFreeHitRatePctAvg: Math.round(matrixFreePriority.matrixFreeHitRatePct.avg * 10) / 10,
      matrixFreeCallsAvg: Math.round(matrixFreePriority.matrixFreeCalls.avg * 10) / 10,
      matrixFreeCgItersAvg: Math.round(matrixFreePriority.matrixFreeCgIters.avg * 10) / 10,
      matrixFreeSolverItersAvg: Math.round(matrixFreePriority.matrixFreeSolverIters.avg * 10) / 10,
      matrixFreeMsAvg: Math.round(matrixFreePriority.matrixFreeMs.avg * 10) / 10,
      okRatePct: Math.round(matrixFreePriority.okRatePct * 10) / 10
    });
    console.log('delta(matrixFree - baseline)', {
      elapsedMs: Math.round(delta.elapsedMs),
      objectiveMs: Math.round(delta.objectiveMs),
      wasmMs: Math.round(delta.wasmMs),
      jsMs: Math.round(delta.jsMs),
      objectivePct: Math.round(delta.objectivePct * 10) / 10,
      wasmPct: Math.round(delta.wasmPct * 10) / 10,
      jsPct: Math.round(delta.jsPct * 10) / 10,
      matrixFreeHitRatePct: Math.round(delta.matrixFreeHitRatePct * 10) / 10,
      matrixFreeCalls: Math.round(delta.matrixFreeCalls * 10) / 10,
      matrixFreeCgIters: Math.round(delta.matrixFreeCgIters * 10) / 10,
      matrixFreeSolverIters: Math.round(delta.matrixFreeSolverIters * 10) / 10,
      matrixFreeMs: Math.round(delta.matrixFreeMs * 10) / 10
    });
    console.log('delta(matrixFreePriority - baseline)', {
      elapsedMs: Math.round(deltaPriority.elapsedMs),
      objectiveMs: Math.round(deltaPriority.objectiveMs),
      wasmMs: Math.round(deltaPriority.wasmMs),
      jsMs: Math.round(deltaPriority.jsMs),
      objectivePct: Math.round(deltaPriority.objectivePct * 10) / 10,
      wasmPct: Math.round(deltaPriority.wasmPct * 10) / 10,
      jsPct: Math.round(deltaPriority.jsPct * 10) / 10,
      matrixFreeHitRatePct: Math.round(deltaPriority.matrixFreeHitRatePct * 10) / 10,
      matrixFreeCalls: Math.round(deltaPriority.matrixFreeCalls * 10) / 10,
      matrixFreeCgIters: Math.round(deltaPriority.matrixFreeCgIters * 10) / 10,
      matrixFreeSolverIters: Math.round(deltaPriority.matrixFreeSolverIters * 10) / 10,
      matrixFreeMs: Math.round(deltaPriority.matrixFreeMs * 10) / 10
    });
    console.groupEnd();
  } catch (_) {}

  return {
    baseline,
    matrixFree,
    matrixFreePriority,
    delta,
    deltaPriority,
    filtering: {
      warmupDiscard,
      filterOutliers: useOutlierFilter,
      matchBaselineBestStop,
      matchBaselineBestRelTol,
      matchBaselineBestAbsTol,
      matchBaselineBestMinIter,
      baselineDroppedWarmup: baselineFiltered.droppedWarmup,
      baselineDroppedOutliers: baselineFiltered.droppedOutliers,
      matrixFreeDroppedWarmup: matrixFreeFiltered.droppedWarmup,
      matrixFreeDroppedOutliers: matrixFreeFiltered.droppedOutliers,
      matrixFreePriorityDroppedWarmup: matrixFreePriorityFiltered.droppedWarmup,
      matrixFreePriorityDroppedOutliers: matrixFreePriorityFiltered.droppedOutliers
    },
    baselineRuns,
    matrixFreeRuns,
    matrixFreePriorityRuns,
    baselineRunsUsed: baselineFiltered.filtered,
    matrixFreeRunsUsed: matrixFreeFiltered.filtered,
    matrixFreePriorityRunsUsed: matrixFreePriorityFiltered.filtered
  };
}

export async function compareTsVsNativeOptimizerBenchmark(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const common = { ...source };
  const repeatRaw = Number(source.repeat ?? source.benchmarkRepeat ?? 1);
  const repeat = Number.isFinite(repeatRaw) ? Math.max(1, Math.floor(repeatRaw)) : 1;
  try { delete common.repeat; } catch (_) {}
  try { delete common.benchmarkRepeat; } catch (_) {}
  try { delete common.forceTs; } catch (_) {}

  const deepClone = (v) => {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (_) {
      return null;
    }
  };

  const originalSystemConfig = loadSystemConfigurationsRaw();
  const baselineSystemConfig = deepClone(originalSystemConfig);

  const restoreBaselineConfig = () => {
    if (!baselineSystemConfig) return;
    try {
      saveSystemConfigurationsRaw(deepClone(baselineSystemConfig));
    } catch (_) {}
  };

  const runOne = async (route: 'ts' | 'native') => {
    restoreBaselineConfig();
    const options = {
      ...common,
      profile: true,
      forceTs: route === 'ts',
      forceNative: route === 'native'
    };
    const t0 = nowMs();
    const result = await runOptimizationMVP(options);
    const elapsedMs = nowMs() - t0;
    const profile = getLastOptimizeProfile();
    const metrics = pickTimingMetricsFromProfile(profile);
    return { route, options, result, elapsedMs, profile, metrics };
  };

  const tsRuns: any[] = [];
  const nativeRuns: any[] = [];
  try {
    for (let i = 0; i < repeat; i++) {
      tsRuns.push(await runOne('ts'));
      nativeRuns.push(await runOne('native'));
    }
  } finally {
    try {
      if (originalSystemConfig) saveSystemConfigurationsRaw(originalSystemConfig);
    } catch (_) {}
  }

  const summarizeRuns = (runs: any[]) => {
    const nums = (path: string, fallback = 0) => {
      return (Array.isArray(runs) ? runs : []).map((run: any) => {
        try {
          const parts = path.split('.');
          let cur: any = run;
          for (const p of parts) cur = cur?.[p];
          const n = Number(cur);
          return Number.isFinite(n) ? n : fallback;
        } catch (_) {
          return fallback;
        }
      });
    };
    const avg = (values: number[]) => {
      if (!Array.isArray(values) || values.length === 0) return 0;
      return values.reduce((a, b) => a + b, 0) / values.length;
    };
    const countTrue = (path: string) => {
      let c = 0;
      for (const run of (Array.isArray(runs) ? runs : [])) {
        try {
          const parts = path.split('.');
          let cur: any = run;
          for (const p of parts) cur = cur?.[p];
          if (cur === true) c += 1;
        } catch (_) {}
      }
      return c;
    };

    const elapsed = nums('elapsedMs');
    const iterations = nums('result.iterations');
    const best = nums('result.best', Number.NaN).filter((v: number) => Number.isFinite(v));
    const violation = nums('result.violationScore', Number.NaN).filter((v: number) => Number.isFinite(v));
    const objectiveMs = nums('metrics.objectiveMs');
    const wasmMs = nums('metrics.wasmMs');
    const jsMs = nums('metrics.jsMs');

    return {
      repeat: (Array.isArray(runs) ? runs.length : 0),
      okCount: countTrue('result.ok'),
      abortedCount: countTrue('result.aborted'),
      elapsedAvgMs: avg(elapsed),
      iterationsAvg: avg(iterations),
      bestAvg: avg(best),
      violationAvg: avg(violation),
      objectiveAvgMs: avg(objectiveMs),
      wasmAvgMs: avg(wasmMs),
      jsAvgMs: avg(jsMs)
    };
  };

  const ts = summarizeRuns(tsRuns);
  const native = summarizeRuns(nativeRuns);
  const delta = {
    elapsedAvgMs: ts.elapsedAvgMs - native.elapsedAvgMs,
    iterationsAvg: ts.iterationsAvg - native.iterationsAvg,
    bestAvg: ts.bestAvg - native.bestAvg,
    violationAvg: ts.violationAvg - native.violationAvg,
    objectiveAvgMs: ts.objectiveAvgMs - native.objectiveAvgMs,
    wasmAvgMs: ts.wasmAvgMs - native.wasmAvgMs,
    jsAvgMs: ts.jsAvgMs - native.jsAvgMs
  };

  try {
    console.groupCollapsed('[OptimizerMVP] TS(forceTs) vs Native benchmark');
    console.log('ts(forceTs=true)', {
      repeat: ts.repeat,
      okCount: ts.okCount,
      abortedCount: ts.abortedCount,
      elapsedAvgMs: Math.round(ts.elapsedAvgMs),
      iterationsAvg: Math.round(ts.iterationsAvg * 10) / 10,
      bestAvg: Number.isFinite(ts.bestAvg) ? Number(ts.bestAvg.toFixed(6)) : null,
      violationAvg: Number.isFinite(ts.violationAvg) ? Number(ts.violationAvg.toFixed(6)) : null,
      objectiveAvgMs: Math.round(ts.objectiveAvgMs),
      wasmAvgMs: Math.round(ts.wasmAvgMs),
      jsAvgMs: Math.round(ts.jsAvgMs)
    });
    console.log('native(forceTs=false)', {
      repeat: native.repeat,
      okCount: native.okCount,
      abortedCount: native.abortedCount,
      elapsedAvgMs: Math.round(native.elapsedAvgMs),
      iterationsAvg: Math.round(native.iterationsAvg * 10) / 10,
      bestAvg: Number.isFinite(native.bestAvg) ? Number(native.bestAvg.toFixed(6)) : null,
      violationAvg: Number.isFinite(native.violationAvg) ? Number(native.violationAvg.toFixed(6)) : null,
      objectiveAvgMs: Math.round(native.objectiveAvgMs),
      wasmAvgMs: Math.round(native.wasmAvgMs),
      jsAvgMs: Math.round(native.jsAvgMs)
    });
    console.log('delta(ts - native)', {
      elapsedAvgMs: Math.round(delta.elapsedAvgMs),
      iterationsAvg: Math.round(delta.iterationsAvg * 10) / 10,
      bestAvg: Number.isFinite(delta.bestAvg) ? Number(delta.bestAvg.toFixed(6)) : null,
      violationAvg: Number.isFinite(delta.violationAvg) ? Number(delta.violationAvg.toFixed(6)) : null,
      objectiveAvgMs: Math.round(delta.objectiveAvgMs),
      wasmAvgMs: Math.round(delta.wasmAvgMs),
      jsAvgMs: Math.round(delta.jsAvgMs)
    });
    console.groupEnd();
  } catch (_) {}

  return {
    ts,
    native,
    delta,
    tsRuns,
    nativeRuns
  };
}

export async function exportWasmPilotBenchmarkCsv(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const benchmark = source.benchmarkResult && typeof source.benchmarkResult === 'object'
    ? source.benchmarkResult
    : await compareWasmPilotBenchmark(source);

  const baselineRuns = Array.isArray(benchmark?.baselineRuns) ? benchmark.baselineRuns : [];
  const pilotRuns = Array.isArray(benchmark?.pilotRuns) ? benchmark.pilotRuns : [];

  const csvEscape = (value) => {
    const s = String(value ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const rows = [];
  rows.push([
    'mode',
    'runIndex',
    'elapsedMs',
    'objectiveMs',
    'wasmMs',
    'jsMs',
    'objectivePct',
    'wasmPct',
    'jsPct',
    'pilotCalls',
    'pilotHits',
    'pilotFallbacks',
    'pilotHitRatePct',
    'bufferCalls',
    'bufferHits',
    'bufferFallbacks',
    'bufferHitRatePct',
    'ok',
    'best'
  ]);

  const pushRuns = (mode, runs) => {
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i] || {};
      const metrics = run.metrics || {};
      const result = run.result || {};
      rows.push([
        mode,
        i + 1,
        Number(run.elapsedMs) || 0,
        Number(metrics.objectiveMs) || 0,
        Number(metrics.wasmMs) || 0,
        Number(metrics.jsMs) || 0,
        Number(metrics.objectivePct) || 0,
        Number(metrics.wasmPct) || 0,
        Number(metrics.jsPct) || 0,
        Number(metrics.pilotCalls) || 0,
        Number(metrics.pilotHits) || 0,
        Number(metrics.pilotFallbacks) || 0,
        Number(metrics.pilotHitRatePct) || 0,
        Number(metrics.bufferCalls) || 0,
        Number(metrics.bufferHits) || 0,
        Number(metrics.bufferFallbacks) || 0,
        Number(metrics.bufferHitRatePct) || 0,
        !!result.ok,
        Number(result.best)
      ]);
    }
  };

  pushRuns('baseline', baselineRuns);
  pushRuns('pilot', pilotRuns);

  const csv = rows
    .map((row) => row.map(csvEscape).join(','))
    .join('\n');

  const shouldDownload = source.download !== false;
  if (shouldDownload && typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = String(source.fileName || `wasm-pilot-benchmark-${stamp}.csv`);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }

  return {
    csv,
    benchmark
  };
}

export async function exportMatrixFreeBenchmarkCsv(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const benchmark = source.benchmarkResult && typeof source.benchmarkResult === 'object'
    ? source.benchmarkResult
    : await compareMatrixFreeBenchmark(source);

  const baselineRuns = Array.isArray(benchmark?.baselineRuns) ? benchmark.baselineRuns : [];
  const matrixFreeRuns = Array.isArray(benchmark?.matrixFreeRuns) ? benchmark.matrixFreeRuns : [];
  const matrixFreePriorityRuns = Array.isArray(benchmark?.matrixFreePriorityRuns) ? benchmark.matrixFreePriorityRuns : [];

  const csvEscape = (value) => {
    const s = String(value ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const rows = [];
  rows.push([
    'mode',
    'runIndex',
    'elapsedMs',
    'objectiveMs',
    'wasmMs',
    'jsMs',
    'objectivePct',
    'wasmPct',
    'jsPct',
    'matrixFreeCalls',
    'matrixFreeHits',
    'matrixFreeFallbacks',
    'matrixFreeHitRatePct',
    'matrixFreeCgIters',
    'matrixFreeSolverIters',
    'matrixFreeMs',
    'matrixFreeResidualNorm',
    'ok',
    'best'
  ]);

  const pushRuns = (mode, runs) => {
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i] || {};
      const metrics = run.metrics || {};
      const result = run.result || {};
      rows.push([
        mode,
        i + 1,
        Number(run.elapsedMs) || 0,
        Number(metrics.objectiveMs) || 0,
        Number(metrics.wasmMs) || 0,
        Number(metrics.jsMs) || 0,
        Number(metrics.objectivePct) || 0,
        Number(metrics.wasmPct) || 0,
        Number(metrics.jsPct) || 0,
        Number(metrics.matrixFreeCalls) || 0,
        Number(metrics.matrixFreeHits) || 0,
        Number(metrics.matrixFreeFallbacks) || 0,
        Number(metrics.matrixFreeHitRatePct) || 0,
        Number(metrics.matrixFreeCgIters) || 0,
        Number(metrics.matrixFreeSolverIters) || 0,
        Number(metrics.matrixFreeMs) || 0,
        Number(metrics.matrixFreeResidualNorm),
        !!result.ok,
        Number(result.best)
      ]);
    }
  };

  pushRuns('baseline', baselineRuns);
  pushRuns('matrixFree', matrixFreeRuns);
  pushRuns('matrixFreePriority', matrixFreePriorityRuns);

  const csv = rows
    .map((row) => row.map(csvEscape).join(','))
    .join('\n');

  const shouldDownload = source.download !== false;
  if (shouldDownload && typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = String(source.fileName || `matrix-free-benchmark-${stamp}.csv`);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }

  return {
    csv,
    benchmark
  };
}

function aggregateMatrixFreeRunMetrics(runs = []) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const fallbackReasons = {};
  let okCount = 0;
  let totalCalls = 0;
  let totalHits = 0;
  let totalFallbacks = 0;
  let totalCgIters = 0;
  let totalSolverIters = 0;
  let totalMatrixFreeMs = 0;
  let residualNormSum = 0;
  let residualNormCount = 0;

  for (let i = 0; i < safeRuns.length; i++) {
    const run = safeRuns[i] || {};
    const metrics = run.metrics || {};
    const profileCounts = run.profile?.counts || {};

    if (run.result?.ok === true) okCount += 1;
    totalCalls += Number(metrics.matrixFreeCalls) || 0;
    totalHits += Number(metrics.matrixFreeHits) || 0;
    totalFallbacks += Number(metrics.matrixFreeFallbacks) || 0;
    totalCgIters += Number(metrics.matrixFreeCgIters) || 0;
    totalSolverIters += Number(metrics.matrixFreeSolverIters) || 0;
    totalMatrixFreeMs += Number(metrics.matrixFreeMs) || 0;

    const residualNorm = Number(metrics.matrixFreeResidualNorm);
    if (Number.isFinite(residualNorm)) {
      residualNormSum += residualNorm;
      residualNormCount += 1;
    }

    const histogram = (profileCounts.kktMatrixFreeFallbackReasons && typeof profileCounts.kktMatrixFreeFallbackReasons === 'object')
      ? profileCounts.kktMatrixFreeFallbackReasons
      : null;
    if (!histogram) continue;
    for (const [reason, count] of Object.entries(histogram)) {
      const n = Number(count) || 0;
      if (n <= 0) continue;
      fallbackReasons[reason] = (Number(fallbackReasons[reason]) || 0) + n;
    }
  }

  const runCount = safeRuns.length;
  const unknownFallbacks = Number(fallbackReasons.unknown) || 0;
  return {
    runCount,
    okRatePct: runCount > 0 ? (100 * okCount / runCount) : 0,
    matrixFreeCalls: totalCalls,
    matrixFreeHits: totalHits,
    matrixFreeFallbacks: totalFallbacks,
    matrixFreeHitRatePct: totalCalls > 0 ? (100 * totalHits / totalCalls) : 0,
    matrixFreeFallbackRate: totalCalls > 0 ? (totalFallbacks / totalCalls) : null,
    matrixFreeUnknownFallbackRate: totalFallbacks > 0 ? (unknownFallbacks / totalFallbacks) : null,
    matrixFreeCgItersAvg: runCount > 0 ? (totalCgIters / runCount) : 0,
    matrixFreeSolverItersAvg: runCount > 0 ? (totalSolverIters / runCount) : 0,
    matrixFreeResidualNormAvg: residualNormCount > 0 ? (residualNormSum / residualNormCount) : null,
    matrixFreeMsAvg: runCount > 0 ? (totalMatrixFreeMs / runCount) : 0,
    matrixFreeFallbackReasons: fallbackReasons
  };
}

function buildMatrixFreeBenchmarkJsonSummary(benchmark, options = {}) {
  const safeBenchmark = (benchmark && typeof benchmark === 'object') ? benchmark : {};
  const baselineRunsUsed = Array.isArray(safeBenchmark.baselineRunsUsed) ? safeBenchmark.baselineRunsUsed : [];
  const matrixFreeRunsUsed = Array.isArray(safeBenchmark.matrixFreeRunsUsed) ? safeBenchmark.matrixFreeRunsUsed : [];
  const matrixFreePriorityRunsUsed = Array.isArray(safeBenchmark.matrixFreePriorityRunsUsed) ? safeBenchmark.matrixFreePriorityRunsUsed : [];

  const matrixFreePhaseC = aggregateMatrixFreeRunMetrics(matrixFreeRunsUsed);
  const matrixFreePriorityPhaseC = aggregateMatrixFreeRunMetrics(matrixFreePriorityRunsUsed);
  const baselineElapsedAvg = Number(safeBenchmark?.baseline?.elapsed?.avg) || 0;
  const matrixFreeElapsedAvg = Number(safeBenchmark?.matrixFree?.elapsed?.avg) || 0;
  const matrixFreePriorityElapsedAvg = Number(safeBenchmark?.matrixFreePriority?.elapsed?.avg) || 0;
  const matrixFreeSpeedup = (baselineElapsedAvg > 0 && matrixFreeElapsedAvg > 0)
    ? (baselineElapsedAvg / matrixFreeElapsedAvg)
    : null;
  const matrixFreePrioritySpeedup = (baselineElapsedAvg > 0 && matrixFreePriorityElapsedAvg > 0)
    ? (baselineElapsedAvg / matrixFreePriorityElapsedAvg)
    : null;

  const hasPriorityPhaseC = matrixFreePriorityPhaseC.matrixFreeCalls > 0 || matrixFreePriorityPhaseC.matrixFreeFallbacks > 0;
  const selectedMode = hasPriorityPhaseC ? 'matrixFreePriority' : 'matrixFree';
  const selectedPhaseC = hasPriorityPhaseC ? matrixFreePriorityPhaseC : matrixFreePhaseC;
  const selectedSpeedup = hasPriorityPhaseC ? matrixFreePrioritySpeedup : matrixFreeSpeedup;
  const baselineOkRatePct = Number(safeBenchmark?.baseline?.okRatePct) || 0;

  return {
    timestamp: new Date().toISOString(),
    config: {
      repeat: Number(options.repeat ?? options.benchmarkRepeat ?? 1) || 1,
      warmupDiscard: Number(options.warmupDiscard ?? options.discardWarmup ?? 0) || 0,
      filterOutliers: options.filterOutliers !== false,
      matchBaselineBestStop: options.matchBaselineBestStop !== false,
      matchBaselineBestRelTol: Number(options.matchBaselineBestRelTol ?? 0) || 0,
      matchBaselineBestAbsTol: Number(options.matchBaselineBestAbsTol ?? 0) || 0,
      matchBaselineBestMinIter: Number(options.matchBaselineBestMinIter ?? 8) || 8
    },
    filtering: safeBenchmark.filtering || {},
    baseline: safeBenchmark.baseline || {},
    matrixFree: {
      ...(safeBenchmark.matrixFree || {}),
      phaseC: matrixFreePhaseC,
      elapsedSpeedup: matrixFreeSpeedup
    },
    matrixFreePriority: {
      ...(safeBenchmark.matrixFreePriority || {}),
      phaseC: matrixFreePriorityPhaseC,
      elapsedSpeedup: matrixFreePrioritySpeedup
    },
    speedups: {
      matrixFreeElapsed: matrixFreeSpeedup,
      matrixFreePriorityElapsed: matrixFreePrioritySpeedup
    },
    phaseC: {
      selectedMode,
      elapsedSpeedup: selectedSpeedup,
      baselineOkRatePct,
      okRatePct: selectedPhaseC.okRatePct,
      okRateDeltaPct: selectedPhaseC.okRatePct - baselineOkRatePct,
      matrixFreeCalls: selectedPhaseC.matrixFreeCalls,
      matrixFreeHits: selectedPhaseC.matrixFreeHits,
      matrixFreeFallbacks: selectedPhaseC.matrixFreeFallbacks,
      matrixFreeHitRatePct: selectedPhaseC.matrixFreeHitRatePct,
      matrixFreeFallbackRate: selectedPhaseC.matrixFreeFallbackRate,
      matrixFreeUnknownFallbackRate: selectedPhaseC.matrixFreeUnknownFallbackRate,
      matrixFreeCgItersAvg: selectedPhaseC.matrixFreeCgItersAvg,
      matrixFreeSolverItersAvg: selectedPhaseC.matrixFreeSolverItersAvg,
      matrixFreeResidualNormAvg: selectedPhaseC.matrixFreeResidualNormAvg,
      matrixFreeMsAvg: selectedPhaseC.matrixFreeMsAvg,
      matrixFreeFallbackReasons: selectedPhaseC.matrixFreeFallbackReasons
    }
  };
}

export async function exportMatrixFreeBenchmarkJson(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const benchmark = source.benchmarkResult && typeof source.benchmarkResult === 'object'
    ? source.benchmarkResult
    : await compareMatrixFreeBenchmark(source);
  const summary = buildMatrixFreeBenchmarkJsonSummary(benchmark, source);
  const json = JSON.stringify(summary, null, 2);

  const shouldDownload = source.download !== false;
  if (shouldDownload && typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = String(source.fileName || `phase-c-benchmark-${stamp}.json`);
      const blob = new Blob([`${json}\n`], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }

  return {
    json,
    summary,
    benchmark
  };
}

function summarizeGlobalVsKktRuns(runs = []) {
  const validRuns = Array.isArray(runs) ? runs : [];
  const count = validRuns.length;
  const avg = (selector) => {
    if (count <= 0) return 0;
    return validRuns.reduce((sum, run) => sum + selector(run), 0) / count;
  };
  const bestFinite = validRuns
    .map((run) => Number(run?.best))
    .filter((value) => Number.isFinite(value));
  return {
    runs: count,
    avgElapsedMs: avg((run) => Number(run?.elapsedMs) || 0),
    avgIterations: avg((run) => Number(run?.iterations) || 0),
    avgBest: avg((run) => {
      const value = Number(run?.best);
      return Number.isFinite(value) ? value : 0;
    }),
    okRatePct: count > 0 ? (100 * validRuns.filter((run) => !!run?.ok).length / count) : 0,
    feasibleRatePct: count > 0 ? (100 * validRuns.filter((run) => !!run?.feasible).length / count) : 0,
    bestMin: bestFinite.length > 0 ? Math.min(...bestFinite) : null,
    bestMax: bestFinite.length > 0 ? Math.max(...bestFinite) : null
  };
}

function filterBenchmarkRuns(runs = [], warmupDiscard = 0, filterOutliers = true) {
  const discard = Math.max(0, Math.floor(Number(warmupDiscard) || 0));
  const source = Array.isArray(runs) ? runs.slice(discard) : [];
  if (!filterOutliers || source.length < 5) {
    return {
      filtered: source,
      droppedWarmup: discard,
      droppedOutliers: 0
    };
  }

  const elapsed = source
    .map((run) => Number(run?.elapsedMs) || 0)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (elapsed.length === 0) {
    return { filtered: source, droppedWarmup: discard, droppedOutliers: 0 };
  }
  const median = elapsed.length % 2 === 1
    ? elapsed[Math.floor(elapsed.length / 2)]
    : (elapsed[(elapsed.length / 2) - 1] + elapsed[elapsed.length / 2]) / 2;
  const deviations = elapsed.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  const mad = deviations.length % 2 === 1
    ? deviations[Math.floor(deviations.length / 2)]
    : (deviations[(deviations.length / 2) - 1] + deviations[deviations.length / 2]) / 2;
  if (!Number.isFinite(mad) || mad <= 0) {
    return { filtered: source, droppedWarmup: discard, droppedOutliers: 0 };
  }
  const cutoff = median + (6 * mad);
  const filtered = source.filter((run) => (Number(run?.elapsedMs) || 0) <= cutoff);
  return {
    filtered: filtered.length > 0 ? filtered : source,
    droppedWarmup: discard,
    droppedOutliers: Math.max(0, source.length - filtered.length)
  };
}

export async function compareGlobalVsKktBenchmark(baseOptions = {}) {
  const source = isPlainObject(baseOptions) ? baseOptions : {};
  const common = { ...source };
  const repeatRaw = Number(source.repeat ?? source.benchmarkRepeat ?? 1);
  const repeat = Number.isFinite(repeatRaw) ? Math.max(1, Math.floor(repeatRaw)) : 1;
  const warmupDiscardRaw = Number(source.warmupDiscard ?? source.discardWarmup ?? (repeat > 1 ? 1 : 0));
  const warmupDiscard = Number.isFinite(warmupDiscardRaw) ? Math.max(0, Math.floor(warmupDiscardRaw)) : 0;
  const filterOutliers = source.filterOutliers !== false;
  try { delete common.repeat; } catch (_) {}
  try { delete common.benchmarkRepeat; } catch (_) {}
  try { delete common.warmupDiscard; } catch (_) {}
  try { delete common.discardWarmup; } catch (_) {}
  try { delete common.filterOutliers; } catch (_) {}
  try { delete common.download; } catch (_) {}
  try { delete common.fileName; } catch (_) {}

  const deepClone = (value) => {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return null;
    }
  };

  const originalSystemConfig = loadSystemConfigurationsRaw();
  const baselineSystemConfig = deepClone(originalSystemConfig);
  const restoreBaselineConfig = () => {
    if (!baselineSystemConfig) return;
    try {
      saveSystemConfigurationsRaw(deepClone(baselineSystemConfig));
    } catch (_) {}
  };

  const runOne = async (method) => {
    restoreBaselineConfig();
    const options = { ...common, method, profile: true, forceTs: true };
    const t0 = nowMs();
    const result = await runOptimizationMVP(options);
    const elapsedMs = nowMs() - t0;
    const profile = getLastOptimizeProfile();
    const timing = pickTimingMetricsFromProfile(profile);
    return {
      method,
      elapsedMs,
      result,
      best: Number(result?.objectiveScore ?? result?.best ?? Number.NaN),
      feasible: result?.feasible === undefined ? null : !!result.feasible,
      ok: !!result?.ok,
      iterations: Number(result?.iterations) || 0,
      timing,
      profile
    };
  };

  const kktRuns = [];
  const globalRuns = [];
  try {
    for (let index = 0; index < repeat; index++) {
      kktRuns.push(await runOne('kkt'));
      globalRuns.push(await runOne('global'));
    }
  } finally {
    restoreBaselineConfig();
  }

  const filteredKkt = filterBenchmarkRuns(kktRuns, warmupDiscard, filterOutliers);
  const filteredGlobal = filterBenchmarkRuns(globalRuns, warmupDiscard, filterOutliers);
  const kktSummary = summarizeGlobalVsKktRuns(filteredKkt.filtered);
  const globalSummary = summarizeGlobalVsKktRuns(filteredGlobal.filtered);
  const elapsedSpeedup = (kktSummary.avgElapsedMs > 0 && globalSummary.avgElapsedMs > 0)
    ? (kktSummary.avgElapsedMs / globalSummary.avgElapsedMs)
    : null;
  const bestRatio = (Number.isFinite(globalSummary.avgBest) && Number.isFinite(kktSummary.avgBest) && globalSummary.avgBest > 0)
    ? (kktSummary.avgBest / globalSummary.avgBest)
    : null;

  try {
    console.groupCollapsed('[OptimizerMVP] global vs kkt benchmark');
    console.log('kkt', kktSummary);
    console.log('global', globalSummary);
    console.log('delta', {
      elapsedSpeedup,
      bestRatio,
      filteredKkt,
      filteredGlobal
    });
    console.groupEnd();
  } catch (_) {}

  return {
    timestamp: new Date().toISOString(),
    config: {
      repeat,
      warmupDiscard,
      filterOutliers,
      maxIterations: Number(source.maxIterations ?? common.maxIterations ?? 20) || 20,
      escapeGlobalMaxRestarts: Number(source.escapeGlobalMaxRestarts ?? common.escapeGlobalMaxRestarts ?? 1) || 1,
      escapeGlobalLocalIterations: Number(
        source.escapeGlobalLocalIterations
          ?? common.escapeGlobalLocalIterations
          ?? Math.max(
            1,
            Math.min(
              40,
              Math.ceil(
                Number(source.maxIterations ?? common.maxIterations ?? 20)
                / Math.max(1, Number(source.escapeGlobalMaxRestarts ?? common.escapeGlobalMaxRestarts ?? 1))
              )
            )
          )
      )
    },
    filtering: {
      kkt: {
        droppedWarmup: filteredKkt.droppedWarmup,
        droppedOutliers: filteredKkt.droppedOutliers,
        usedRuns: filteredKkt.filtered.length
      },
      global: {
        droppedWarmup: filteredGlobal.droppedWarmup,
        droppedOutliers: filteredGlobal.droppedOutliers,
        usedRuns: filteredGlobal.filtered.length
      }
    },
    kkt: kktSummary,
    global: globalSummary,
    speedups: {
      elapsed: elapsedSpeedup,
      bestScoreRatio: bestRatio
    },
    detail: {
      kktRuns,
      globalRuns,
      kktRunsUsed: filteredKkt.filtered,
      globalRunsUsed: filteredGlobal.filtered
    }
  };
}

export async function exportGlobalVsKktBenchmarkJson(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const benchmark = source.benchmarkResult && typeof source.benchmarkResult === 'object'
    ? source.benchmarkResult
    : await compareGlobalVsKktBenchmark(source);
  const json = JSON.stringify(benchmark, null, 2);

  const shouldDownload = source.download !== false;
  if (shouldDownload && typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = String(source.fileName || `global-vs-kkt-benchmark-${stamp}.json`);
      const blob = new Blob([`${json}\n`], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }

  return {
    json,
    summary: benchmark,
    benchmark
  };
}

function bumpOptimizerProfileCount(name, delta = 1) {
  try {
    const g = (typeof globalThis !== 'undefined') ? globalThis : null;
    const p = g ? g.__cooptOptimizerProfileContext : null;
    const counts = p && typeof p === 'object' ? p.counts : null;
    if (!counts || typeof counts !== 'object') return;
    const key = String(name || '').trim();
    if (!key) return;
    const d = Number(delta);
    const add = Number.isFinite(d) ? d : 1;
    counts[key] = (Number(counts[key]) || 0) + add;
  } catch (_) {
    // ignore
  }
}

function addOptimizerProfileSectionMs(name, elapsedMs) {
  try {
    const g = (typeof globalThis !== 'undefined') ? globalThis : null;
    const p = g ? g.__cooptOptimizerProfileContext : null;
    if (!p || typeof p !== 'object') return;
    const key = String(name || '').trim();
    const elapsed = Number(elapsedMs);
    if (!key || !Number.isFinite(elapsed) || elapsed < 0) return;
    const sections = p.sectionsMs && typeof p.sectionsMs === 'object'
      ? p.sectionsMs
      : (p.sectionsMs = {});
    sections[key] = (Number(sections[key]) || 0) + elapsed;
  } catch (_) {
    // ignore
  }
}



let __cooptLastOptimizerUiYieldAt = 0;
let lastNativeSpotResponseAt = -Infinity;
const COOPT_OPTIMIZER_UI_YIELD_MIN_INTERVAL_MS = 32;

function nextFrame() {
  const prof = (() => {
    try {
      const g = (typeof globalThis !== 'undefined') ? globalThis : null;
      const p = g ? g.__cooptOptimizerProfileContext : null;
      return (p && typeof p === 'object') ? p : null;
    } catch (_) {
      return null;
    }
  })();

  const now = nowMs();
  if ((now - __cooptLastOptimizerUiYieldAt) < COOPT_OPTIMIZER_UI_YIELD_MIN_INTERVAL_MS) {
    return Promise.resolve();
  }
  // A posted task can run repeatedly before the browser processes input.
  // Leave a short input slot after a heavy batch in a visible window.
  // A native batch already yielded to the event loop during spawn_blocking.
  // Still post a turn for paint/cancellation. Only synchronous work needs
  // the additional timer when it has kept the UI busy for a long time.
  const interactive = now - lastNativeSpotResponseAt >= COOPT_OPTIMIZER_UI_YIELD_MIN_INTERVAL_MS
    && __cooptLastOptimizerUiYieldAt > 0 && now - __cooptLastOptimizerUiYieldAt >= 80
    && typeof document !== 'undefined' && !document.hidden;
  __cooptLastOptimizerUiYieldAt = now;
  const resume = (done: () => void) => {
    if (interactive) setTimeout(done, 8);
    else yieldViaMessageChannel(done);
  };

  // Progress and cancellation must also run when an embedded view stops painting.
  if (!prof) return new Promise<void>(resolve => resume(resolve));

  const t = nowMs();
  return new Promise((resolve) => {
    const done = () => {
      try {
        const dt = nowMs() - t;
        if (prof.counts) {
          prof.counts.nextFrameCalls = (Number(prof.counts.nextFrameCalls) || 0) + 1;
          prof.counts.nextFrameMs = (Number(prof.counts.nextFrameMs) || 0) + dt;
        }
        if (prof.sectionsMs) {
          prof.sectionsMs.nextFrame = (Number(prof.sectionsMs.nextFrame) || 0) + dt;
        }
      } catch (_) {}
      resolve();
    };

    resume(done);
  });
}

function getMeritEvaluator() {
  const editor = (typeof window !== 'undefined') ? window.meritFunctionEditor : null;
  if (editor && typeof editor.calculateMeritValueOnly === 'function') {
    return () => editor.calculateMeritValueOnly();
  }
  if (editor && typeof editor.calculateMerit === 'function') {
    return () => {
      editor.calculateMerit();
      try {
        if (typeof window !== 'undefined' && window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
          window.systemRequirementsEditor.evaluateAndUpdateNow();
        }
      } catch (_) {}
      const el = document.getElementById('total-merit-value');
      const n = el ? Number(el.textContent) : NaN;
      return Number.isFinite(n) ? n : Infinity;
    };
  }
  return null;
}

function getMeritBreakdownEvaluator() {
  const editor = (typeof window !== 'undefined') ? window.meritFunctionEditor : null;
  if (editor && typeof editor.calculateMeritBreakdownOnly === 'function') {
    return () => editor.calculateMeritBreakdownOnly();
  }
  return null;
}

function dot(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

function norm2Squared(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    s += x * x;
  }
  return s;
}

function solveSymmetricPositiveDefinite(A, b) {
  // Cholesky decomposition: A = L L^T.
  const n = b.length;
  /** @type {number[][]} */
  const L = Array.from({ length: n }, () => Array(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i][j];
      for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k];
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) return null;
        L[i][j] = Math.sqrt(sum);
      } else {
        const denom = L[j][j];
        if (!Number.isFinite(denom) || denom === 0) return null;
        L[i][j] = sum / denom;
      }
    }
  }

  // Solve L y = b
  const y = Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= L[i][k] * y[k];
    const denom = L[i][i];
    if (!Number.isFinite(denom) || denom === 0) return null;
    y[i] = sum / denom;
  }

  // Solve L^T x = y
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= L[k][i] * x[k];
    const denom = L[i][i];
    if (!Number.isFinite(denom) || denom === 0) return null;
    x[i] = sum / denom;
  }

  return x;
}

function solveLinearSystemFallback(A, b) {
  // Gaussian elimination with partial pivoting.
  const n = b.length;
  const M = A.map((row) => row.slice());
  const x = b.slice();

  for (let k = 0; k < n; k++) {
    // pivot
    let pivotRow = k;
    let pivotVal = Math.abs(M[k][k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i][k]);
      if (v > pivotVal) {
        pivotVal = v;
        pivotRow = i;
      }
    }
    if (!Number.isFinite(pivotVal) || pivotVal === 0) return null;
    if (pivotRow !== k) {
      const tmp = M[k];
      M[k] = M[pivotRow];
      M[pivotRow] = tmp;
      const t = x[k];
      x[k] = x[pivotRow];
      x[pivotRow] = t;
    }

    // eliminate
    const pivot = M[k][k];
    for (let i = k + 1; i < n; i++) {
      const f = M[i][k] / pivot;
      if (!Number.isFinite(f)) return null;
      M[i][k] = 0;
      for (let j = k + 1; j < n; j++) {
        M[i][j] -= f * M[k][j];
      }
      x[i] -= f * x[k];
    }
  }

  // back substitute
  const out = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = i + 1; j < n; j++) sum -= M[i][j] * out[j];
    const denom = M[i][i];
    if (!Number.isFinite(denom) || denom === 0) return null;
    out[i] = sum / denom;
  }
  return out;
}

function buildResidualVectorFromBreakdown(breakdown) {
  const terms = Array.isArray(breakdown?.terms) ? breakdown.terms : [];
  const residuals = [];
  for (const t of terms) {
    const r = Number(t?.weightedResidual);
    if (!Number.isFinite(r)) continue;
    residuals.push(r);
  }
  return residuals;
}

function evalResidualsAllScenarios(activeCfg, evalBreakdown, configId) {
  const scenarios = Array.isArray(activeCfg?.scenarios) ? activeCfg.scenarios : null;
  if (!scenarios || scenarios.length === 0) {
    const br = evalBreakdown();
    const r = buildResidualVectorFromBreakdown(br);
    return { cost: norm2Squared(r), residuals: r, breakdown: br };
  }

  const key = String(configId);
  const prev = getScenarioOverrideGlobal();
  const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};

  const stacked = [];
  let cost = 0;
  try {
    for (const scn of scenarios) {
      if (!scn || scn.id === undefined || scn.id === null) continue;
      const w = Number(scn.weight);
      const weight = Number.isFinite(w) ? w : 1;
      const sqrtW = (weight >= 0) ? Math.sqrt(weight) : NaN;

      overrideMap[key] = String(scn.id);
      setScenarioOverrideGlobal(overrideMap);

      const br = evalBreakdown();
      const r0 = buildResidualVectorFromBreakdown(br);
      for (const ri of r0) {
        const v = Number.isFinite(sqrtW) ? (sqrtW * ri) : ri;
        stacked.push(v);
        cost += v * v;
      }
    }
    return { cost, residuals: stacked, breakdown: null };
  } finally {
    setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
  }
}

function evalMeritAllScenarios(activeCfg, evalMerit, configId) {
  const scenarios = Array.isArray(activeCfg?.scenarios) ? activeCfg.scenarios : null;
  if (!scenarios || scenarios.length === 0) return evalMerit();

  // Non-persistent override hook consumed by merit-function-editor.
  const key = String(configId);
  const prev = getScenarioOverrideGlobal();
  const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};

  let total = 0;
  try {
    for (const scn of scenarios) {
      if (!scn || scn.id === undefined || scn.id === null) continue;
      const w = Number(scn.weight);
      const weight = Number.isFinite(w) ? w : 1;
      overrideMap[key] = String(scn.id);
      setScenarioOverrideGlobal(overrideMap);
      const m = evalMerit();
      total += weight * m;
    }
    return total;
  } finally {
    setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
  }
}

function loadSystemConfigurationsRaw() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return loadSystemConfigurations();
  } catch {
    return null;
  }
}

function saveSystemConfigurationsRaw(systemConfig) {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (!storeGroupTrial(systemConfig)) saveSystemConfigurations(systemConfig);
    return true;
  } catch {
    return false;
  }
}

function getActiveConfigRef(systemConfig) {
  if (!systemConfig || !Array.isArray(systemConfig.configurations)) return null;
  const activeId = systemConfig.activeConfigId;
  return systemConfig.configurations.find(c => c && c.id === activeId) || systemConfig.configurations[0] || null;
}

function getPrimaryWavelengthForOptimization() {
  try {
    if (typeof window !== 'undefined' && typeof window.getPrimaryWavelength === 'function') {
      const wl = Number(window.getPrimaryWavelength());
      if (Number.isFinite(wl) && wl > 0) return wl;
    }
  } catch (_) {}
  return 0.5875618;
}

function projectedPrescription(groups, source = undefined) {
  const config = { opticalSubsystems: groups, source };
  resolvePickups(config);
  return { rows: primaryTraceRows(config) ?? [], issues: [] };
}

function updateExpandedOpticalSystemInConfig(config) {
  resolvePickups(config);
  resolveAutoRadii(config);
  const rows = primaryTraceRows(config);
  if (rows) config.opticalSystem = rows;
}

function coerceInfiniteRadiusVariableValue(key, rawValue) {
  const s = String(rawValue ?? '').trim();
  if (!/^inf(inity)?$/i.test(s)) return null;
  if (!(/^(front|back)radius$/i.test(String(key ?? '').trim()) || /^radius$/i.test(String(key ?? '').trim()) || /^surf\d+radius$/i.test(String(key ?? '').trim()))) {
    return null;
  }
  // Approximate a flat surface with a very large finite radius so numeric optimizers
  // can start moving from an INF design-intent seed.
  return 1e6;
}

function getNumericVariables(activeCfg) {
  const all = [
    ...listDesignVariables(activeCfg),
    ...listAssemblyDesignVariables(activeCfg),
  ];
  const coerceBlankToZero = (v) => {
    if (!v || typeof v !== 'object') return v;
    if (typeof v.value === 'number' && Number.isFinite(v.value)) return v;

    const key = String(v.key ?? '').trim();
    const raw = v.value;
    const s = String(raw ?? '').trim();

    // Treat empty asphere terms as 0 so they can be optimized from a "blank" UI state.
    // Supports Lens (front/back), cemented elements (surfN*), and standard optical notation (a4, a6, ...).
    if (s === '') {
      if (
        /^(front|back)coef\d+$/i.test(key) ||
        /^coef\d+$/i.test(key) ||
        /^surf\d+coef\d+$/i.test(key) ||
        /^(front|back)?a\d+$/i.test(key) ||
        /^surf\d+a\d+$/i.test(key)
      ) {
        return { ...v, value: 0 };
      }
      if (
        /^(front|back)conic$/i.test(key) ||
        /^conic$/i.test(key) ||
        /^surf\d+conic$/i.test(key)
      ) {
        return { ...v, value: 0 };
      }
    }

    const infRadiusValue = coerceInfiniteRadiusVariableValue(key, raw);
    if (infRadiusValue !== null) {
      return { ...v, value: infRadiusValue };
    }

    // Numeric string → number
    if (s !== '') {
      const n = Number(s);
      if (Number.isFinite(n)) return { ...v, value: n };
    }

    return v;
  };

  return all
    .map(coerceBlankToZero)
    .filter(v => v && !isMaterialKey(v.key) && typeof v.value === 'number' && Number.isFinite(v.value));
}

function parseJointVariableId(variableId) {
  const s = String(variableId ?? '').trim();
  if (!s) return { configId: null, baseId: '' };
  if (/^(connection|group):/.test(s)) return { configId: null, baseId: s };
  const idx = s.indexOf(':');
  if (idx > 0) {
    const configId = s.slice(0, idx).trim();
    const baseId = s.slice(idx + 1).trim();
    return { configId: configId || null, baseId };
  }
  return { configId: null, baseId: s };
}

function snapshotGroupsByConfigId(groupsByConfigId) {
  const out = {};
  for (const [k, v] of Object.entries(groupsByConfigId || {})) {
    try {
      out[String(k)] = JSON.parse(JSON.stringify(v));
    } catch {
      out[String(k)] = null;
    }
  }
  return out;
}

function setAssemblyOverrideGlobal(value) {
  try {
    if (typeof window === 'undefined') return;
    if (value !== undefined) {
      (window as any).__cooptAssemblyOverride = value;
      return;
    }
    try { delete (window as any).__cooptAssemblyOverride; } catch (_) {}
  } catch (_) {
    // ignore
  }
}

function snapshotAssemblyByConfigId(assemblyByConfigId) {
  const out = {};
  for (const [key, value] of Object.entries(assemblyByConfigId || {})) {
    try {
      out[String(key)] = JSON.parse(JSON.stringify(value));
    } catch {
      out[String(key)] = null;
    }
  }
  return out;
}

function restoreAssemblyByConfigId(assemblyByConfigId, snapshot) {
  if (!assemblyByConfigId || typeof assemblyByConfigId !== 'object' || !snapshot || typeof snapshot !== 'object') return false;
  try {
    for (const [key, value] of Object.entries(snapshot)) {
      if (!Object.prototype.hasOwnProperty.call(assemblyByConfigId, key)) continue;
      assemblyByConfigId[key] = JSON.parse(JSON.stringify(value));
    }
    return true;
  } catch {
    return false;
  }
}

function restoreGroupsByConfigId(groupsByConfigId, snapshot) {
  if (!groupsByConfigId || typeof groupsByConfigId !== 'object' || !snapshot || typeof snapshot !== 'object') return false;
  try {
    for (const [k, v] of Object.entries(snapshot)) {
      if (!Object.prototype.hasOwnProperty.call(groupsByConfigId, k)) continue;
      groupsByConfigId[k] = Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : groupsByConfigId[k];
    }
    return true;
  } catch {
    return false;
  }
}

function persistGroupsByConfigIdToSystemConfig({ systemConfig, configsById, targetConfigIds, groupsByConfigId, assemblyByConfigId }) {
  try {
    const ids = Array.isArray(targetConfigIds) ? targetConfigIds.map(id => String(id)) : [];
    for (const cid of ids) {
      const cfg = configsById ? configsById[String(cid)] : null;
      const blocks = groupsByConfigId ? groupsByConfigId[String(cid)] : null;
      if (!cfg || !Array.isArray(blocks)) continue;
      cfg.opticalSubsystems = structuredClone(blocks);
      const assembly = assemblyByConfigId ? assemblyByConfigId[String(cid)] : null;
      if (assembly && typeof assembly === 'object') {
        cfg.designConnections = JSON.parse(JSON.stringify(assembly.designConnections ?? []));
        cfg.opticalSurfaces = structuredClone(assembly.opticalSurfaces ?? []);
        cfg.portRoutes = JSON.parse(JSON.stringify(assembly.portRoutes ?? []));
        cfg.routeSets = JSON.parse(JSON.stringify(assembly.routeSets ?? []));
      }

      updateExpandedOpticalSystemInConfig(cfg);
      syncDerivedSystemDataFromOpticalSystem(cfg);
    }
    return saveSystemConfigurationsRaw(systemConfig);
  } catch {
    return false;
  }
}

function syncDerivedSystemDataFromOpticalSystem(cfg) {
  try {
    if (!cfg || typeof cfg !== 'object') return;
    const rows = Array.isArray(cfg.opticalSystem) ? cfg.opticalSystem : null;
    if (!rows || rows.length === 0) return;

    const primaryWavelength = getPrimaryWavelengthForOptimization();
    const diffParams = calculateImageSpaceDiffractionParams(rows, primaryWavelength);
    const workingFNumber = Number(diffParams?.fNumberWorking);
    const entrancePupilDiameterMm = Number(diffParams?.entrancePupilDiameterMm);

    const nextSystemData = {
      ...(cfg.systemData && typeof cfg.systemData === 'object' ? cfg.systemData : {})
    };

    if (Number.isFinite(workingFNumber) && workingFNumber > 0) {
      nextSystemData.paraxialWorkingFNumber = workingFNumber;
    } else {
      delete nextSystemData.paraxialWorkingFNumber;
    }

    if (Number.isFinite(entrancePupilDiameterMm) && entrancePupilDiameterMm > 0) {
      nextSystemData.entrancePupilDiameterMm = entrancePupilDiameterMm;
    } else {
      delete nextSystemData.entrancePupilDiameterMm;
    }

    cfg.systemData = nextSystemData;
  } catch (_) {}
}

function restoreBestSnapshotAndPersist({
  finalEval,
  jointState,
  systemConfig,
  configsById,
  targetConfigIds
}) {
  try {
    if (!finalEval || !finalEval.blocksSnapshot) return false;
    const restoredGroupsByConfigId = snapshotGroupsByConfigId(finalEval.blocksSnapshot);
    const okRestore = restoreGroupsByConfigId(jointState?.groupsByConfigId, restoredGroupsByConfigId);
    if (!okRestore) return false;
    if (finalEval.assemblySnapshot) {
      restoreAssemblyByConfigId(jointState?.assemblyByConfigId, finalEval.assemblySnapshot);
    }

    // Keep the active-config evaluator consistent with the restored blocks.
    try {
      const activeId = String(jointState?.activeConfigId ?? '').trim();
      if (activeId) {
        const ab = restoredGroupsByConfigId ? restoredGroupsByConfigId[activeId] : null;
        if (Array.isArray(ab)) updateActivePrescriptionOverride(ab,configsById?.[activeId]?.source);
      }
    } catch (_) {}

    return persistGroupsByConfigIdToSystemConfig({
      systemConfig,
      configsById,
      targetConfigIds,
      groupsByConfigId: restoredGroupsByConfigId,
      assemblyByConfigId: jointState?.assemblyByConfigId,
      baselineGroupsByConfigId: jointState?.baselineGroupsByConfigId
    });
  } catch {
    return false;
  }
}

function formatFatalExpandIssues(configs) {
  const issues = [];
  for (const cfg of configs) {
    try { resolvePickups(cfg); } catch (error) { issues.push(cfg.name + ' · ' + error.message); }
  }
  return issues;
}

function getScopeFromVariableEntry(entry) {
  try {
    const s = String(entry?.optimize?.scope ?? '').trim();
    if (s === 'global' || s === 'shared') return 'global';
    if (s === 'perConfig' || s === 'local' || s === 'per-config') return 'perConfig';
  } catch (_) {}
  return 'perConfig';
}

function getVariableEntryById(config, id) {
  return /^(connection|group):/.test(id) ? getAssemblyVariableEntry(config,id) : designVariableOptions(config,id);
}
function groupVariableOptions(groups, id) {
  return designVariableOptions({opticalSubsystems:groups},id);
}
function getCurrentDesignValueByVariableId(config,id) {
  return /^(connection|group):/.test(id) ? getAssemblyDesignVariableValue(config,id) : getDesignVariableValue(config,id);
}
function getMaterialIssueForSurface(config,owner) {
  const material = getDesignVariableValue(config,owner+'.material');
  return material && !isAirMaterialName(material) && !glassExists(material) ? 'Unknown glass '+material : null;
}

function getCategoricalMaterialVariables(activeCfg) {
  const all = listDesignVariables(activeCfg);
  return all.filter(v => {
    if (!v || !isMaterialKey(v.key)) return false;
    const s = String(v.value ?? '').trim();
    return s !== '';
  });
}

function coerceBlankAsphereToZero(v) {
  if (!v || typeof v !== 'object') return v;
  if (typeof v.value === 'number' && Number.isFinite(v.value)) return v;

  const key = String(v.key ?? '').trim();
  const raw = v.value;
  const s = String(raw ?? '').trim();

  if (s === '') {
    // Lens opticalSubsystems: support both coef notation and standard optical notation (a4, a6, ...)
    if (/^(front|back)coef\d+$/i.test(key) || /^coef\d+$/i.test(key) || 
        /^(front|back)?a\d+$/i.test(key)) return { ...v, value: 0 };
    if (/^(front|back)conic$/i.test(key) || /^conic$/i.test(key)) return { ...v, value: 0 };

    // Multi-surface blocks (Doublet/Triplet): surf1Coef1, surf2Conic, surf1A4, surf2A6, ...
    if (/^surf\d+coef\d+$/i.test(key) || /^surf\d+a\d+$/i.test(key)) return { ...v, value: 0 };
    if (/^surf\d+conic$/i.test(key)) return { ...v, value: 0 };
  }

  const infRadiusValue = coerceInfiniteRadiusVariableValue(key, raw);
  if (infRadiusValue !== null) return { ...v, value: infRadiusValue };

  if (s !== '') {
    const n = Number(s);
    if (Number.isFinite(n)) return { ...v, value: n };
  }

  return v;
}

function enumerateJointVariables({
  targetConfigIds,
  groupsByConfigId,
  assemblyByConfigId,
  activeConfigId
}) {
  const ids = Array.isArray(targetConfigIds) ? targetConfigIds.map(id => String(id)) : [];
  const activeId = String(activeConfigId ?? '').trim();

  /** @type {Array<{id:string, key:string, value:any, blockId:string, blockType:string, scope:'global'|'perConfig'}>} */
  const numeric = [];
  /** @type {Array<{id:string, key:string, value:any, blockId:string, blockType:string, scope:'global'|'perConfig'}>} */
  const categoricalMaterial = [];

  /** @type {Map<string, {base:any, seen:Set<string>}>} */
  const globalMap = new Map();
  const sharedLimits = new Map();
  /** @type {Array<string>} */
  const errors = [];

  for (const cfgId of ids) {
    const blocks = groupsByConfigId ? groupsByConfigId[cfgId] : null;
    if (!Array.isArray(blocks)) {
      errors.push(`Config ${cfgId} has no blocks.`);
      continue;
    }
    const cfgView = { ...(assemblyByConfigId?.[cfgId] ?? {}), opticalSubsystems: blocks };
    const all = [...listDesignVariables(cfgView, true), ...listAssemblyDesignVariables(cfgView)];
    for (const v0 of all) {
      const entry = getVariableEntryById(cfgView, v0.id);
      const scope = getScopeFromVariableEntry(entry);
      const v = coerceBlankAsphereToZero(v0);
      // One shared value has to satisfy all participating configurations.
      // Clamping its copies independently would silently split a common lens.
      if (!isMaterialKey(v.key) && findPrescriptionParameter(cfgView,v.id)?.row) {
        const bounds = entry?.optimize ?? {};
        const issue = lensLimitsError(v.key,bounds);
        if (issue) errors.push(cfgId+' / '+v.id+': '+issue);
        else if (bounds.allowedValues!==undefined && !Number.isFinite(v.value)) {
          errors.push(cfgId+' / '+v.id+': Enter a finite start for an allowed list. / 許容値リストの初期値に有限の数値を指定してください。');
        }
        else if (scope==='global' && ids.length>1) {
          const overlap = intersectLensLimits(sharedLimits.get(v.id),bounds);
          if (!overlap) errors.push(v.id+': Shared variable limits do not overlap. / 共通値の変数の範囲が重なりません。');
          else sharedLimits.set(v.id,overlap);
        }
      }

      if (scope === 'global') {
        const baseId = String(v.id);
        if (!globalMap.has(baseId)) {
          globalMap.set(baseId, { base: { ...v, id: baseId, scope: 'global' }, seen: new Set([cfgId]) });
        } else {
          globalMap.get(baseId).seen.add(cfgId);
        }

        // Prefer the active config's current value as the representative starting point.
        if (cfgId === activeId) {
          const cur = globalMap.get(baseId);
          if (cur && cur.base) cur.base.value = v.value;
        }
        continue;
      }

      const jointId = `${cfgId}:${String(v.id)}`;
      const out = { ...v, id: jointId, scope: 'perConfig' };
      if (isMaterialKey(out.key)) {
        const s = String(out.value ?? '').trim();
        if (s !== '') categoricalMaterial.push(out);
      } else if (typeof out.value === 'number' && Number.isFinite(out.value)) {
        numeric.push(out);
      }
    }
  }

  // Validate global vars exist in all target configs.
  for (const [baseId, info] of globalMap.entries()) {
    const seen = info.seen;
    if (seen.size !== ids.length) {
      const missing = ids.filter(id => !seen.has(id));
      errors.push(`Global variable ${baseId} is missing in config(s): ${missing.join(', ')}`);
    }
  }

  // Append global vars, split numeric vs material.
  for (const [baseId, info] of globalMap.entries()) {
    const out = info.base;
    if (!out) continue;
    if (isMaterialKey(out.key)) {
      const s = String(out.value ?? '').trim();
      if (s !== '') categoricalMaterial.push(out);
    } else if (typeof out.value === 'number' && Number.isFinite(out.value)) {
      numeric.push(out);
    }
  }

  return { numeric, categoricalMaterial, errors, sharedLimits };
}

function updateActivePrescriptionOverride(activeBlocks, source = undefined) {
  try {
    const expanded = projectedPrescription(activeBlocks, source);
    const rows = (expanded && Array.isArray(expanded.rows)) ? expanded.rows : null;
    if (typeof globalThis !== 'undefined') {
      globalThis.__cooptOpticalSystemRowsOverride = rows;
    }
  } catch (_) {
    try {
      if (typeof globalThis !== 'undefined') globalThis.__cooptOpticalSystemRowsOverride = null;
    } catch (_) {}
  }
}
function setJointDesignVariableValue({ groupsByConfigId, assemblyByConfigId, targetConfigIds, activeConfigId, configsById = undefined, sharedLimits = undefined }, jointVariableId, newValue) {
  const { configId, baseId } = parseJointVariableId(jointVariableId);
  const activeId = String(activeConfigId ?? '').trim();
  const ids = Array.isArray(targetConfigIds) ? targetConfigIds.map(id => String(id)) : [];

  const shared = !configId && sharedLimits?.get(baseId);
  const applyTo = configId ? [String(configId)] : ids;
  let okAny = false;
  for (const cid of applyTo) {
    const blocks = groupsByConfigId ? groupsByConfigId[cid] : null;
    if (!Array.isArray(blocks)) continue;
    const cfgView = { ...(assemblyByConfigId?.[cid] ?? {}), opticalSubsystems: blocks };
    const opt = getVariableEntryById(cfgView, baseId)?.optimize;
    const n = Number(newValue);
    const lo = Math.max(opt?.min ?? -Infinity, shared?.min ?? -Infinity);
    const hi = Math.min(opt?.max ?? Infinity, shared?.max ?? Infinity);
    const v2 = Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : newValue;
    const ok = /^(connection|group):/.test(baseId)
      ? setAssemblyDesignVariableValue(cfgView, baseId, v2)
      : setDesignVariableValue(cfgView, baseId, v2);

    if (ok) okAny = true;
    if (cid === activeId) {
      updateActivePrescriptionOverride(blocks,configsById?.[cid]?.source);
    }
  }
  return okAny;
}

function getJointCurrentValue({ groupsByConfigId, assemblyByConfigId, activeConfigId }, jointVariableId) {
  const { configId, baseId } = parseJointVariableId(jointVariableId);
  const activeId = String(activeConfigId ?? '').trim();
  const cid = configId ? String(configId) : activeId;
  const blocks = groupsByConfigId ? groupsByConfigId[cid] : null;
  return /^(connection|group):/.test(baseId)
    ? getAssemblyDesignVariableValue({ ...(assemblyByConfigId?.[cid] ?? {}), opticalSubsystems: blocks }, baseId)
    : getDesignVariableValue({ ...(assemblyByConfigId?.[cid] ?? {}), opticalSubsystems: blocks },baseId);
}

function getJointVariableEntry({ groupsByConfigId, assemblyByConfigId, activeConfigId }, jointVariableId) {
  const { configId, baseId } = parseJointVariableId(jointVariableId);
  const activeId = String(activeConfigId ?? '').trim();
  const cid = configId ? String(configId) : activeId;
  const blocks = groupsByConfigId ? groupsByConfigId[cid] : null;
  return /^(connection|group):/.test(baseId)
    ? getAssemblyVariableEntry({ ...(assemblyByConfigId?.[cid] ?? {}), opticalSubsystems: blocks }, baseId)
    : designVariableOptions({ ...(assemblyByConfigId?.[cid] ?? {}), opticalSubsystems: blocks },baseId);
}

function getMaterialCandidatesForVar(activeCfg, variableId, currentValue) {
  return glassCandidates(activeCfg, String(currentValue ?? '').trim(),
    findPrescriptionParameter(activeCfg, variableId)?.row, getVariableEntryById(activeCfg,variableId));
}

function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '') return fallback;
    const n = Number(s);
    return Number.isFinite(n) ? n : fallback;
  }

  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeRequirementRow(raw, systemConfig, activeConfigId) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const configIdRaw = String(r.configId ?? '').trim();
  // NOTE: blank configId means "apply to all configs" in multi-config optimization.
  // (The Requirements UI may still treat blank as "current"; optimizer expands it.)
  let enabled = true;
  if (r.enabled !== undefined && r.enabled !== null) {
    if (typeof r.enabled === 'string') {
      const s = r.enabled.trim().toLowerCase();
      if (s === '') enabled = true;
      else if (s === 'false' || s === '0' || s === 'no' || s === 'off') enabled = false;
      else if (s === 'true' || s === '1' || s === 'yes' || s === 'on') enabled = true;
      else enabled = true;
    } else {
      enabled = !!r.enabled;
    }
  }
  const op0 = String(r.op || '').trim();
  const op = (op0 === '<=' || op0 === '>=' || op0 === '=') ? op0 : '=';
  const tol = toFiniteNumber(r.tol, 0);
  const target = toFiniteNumber(r.target, 0);
  const weight = toFiniteNumber(r.weight, 1);

  // Migration: SPOT_SIZE was replaced by explicit sampling variants.
  // Default to Annular to preserve a deterministic behavior.
  const operand = String(r.operand || '').trim();

  return {
    id: r.id,
    enabled,
    operand,
    configId: configIdRaw,
    param1: r.param1,
    param2: r.param2,
    param3: r.param3,
    param4: r.param4,
    param5: r.param5,
    routeFieldIndex: r.routeFieldIndex,
    routeSpectrumIndex: r.routeSpectrumIndex,
    fieldScope: r.fieldScope,
    wavelengthScope: r.wavelengthScope,
    sqpRole: r.sqpRole,
    op,
    tol,
    target,
    weight,
    rationale: r.rationale
  };
}

// Grouping changes the visible row count, never the number of contributions.
// Preserve the existing worst-scenario reduction separately for each condition.
function conditionKey(row, configId) {
  const key = String(row.id ?? `${configId}|${row.operand}`);
  return row.conditionIndex == null ? key : key + '/' + row.conditionIndex;
}

function expandRequirementScopesForOptimizer(rows, systemConfig, fallbackConfigId, sourceRowsOverride = null) {
  const configs = Array.isArray(systemConfig?.configurations) ? systemConfig.configurations : [];
  const expanded = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const configId = String(row.configId || fallbackConfigId || '').trim();
    const config = configs.find((entry) => String(entry?.id ?? '') === configId) || configs[0] || null;
    const objectRows = Array.isArray(config?.object) ? config.object : [];
    const sourceRows = configId === String(fallbackConfigId) && Array.isArray(sourceRowsOverride) && sourceRowsOverride.length > 0
      ? sourceRowsOverride
      : (Array.isArray(config?.source) && config.source.length > 0
        ? config.source
        : (Array.isArray(systemConfig?.source) ? systemConfig.source : []));
    const conditions = expandConditions(row, row, objectRows.filter(r => r && r.enabled !== false).length, sourceRows.length);
    conditions.forEach((item, i) => {
      if (conditions.length > 1) item.conditionIndex = i;
      expanded.push(item);
    });
  }
  return expanded;
}

function getSystemRequirementsRaw(systemConfig, overrideRows = null) {
  if (Array.isArray(overrideRows) && overrideRows.length > 0) {
    return overrideRows;
  }
  try {
    if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.getData === 'function') {
      const d = window.systemRequirementsEditor.getData();
      if (Array.isArray(d)) return d;
    }
  } catch (_) {}
  try {
    const d = loadSystemRequirementsTableData();
    return Array.isArray(d) ? d : [];
  } catch (_) {
    // ignore
  }

  // Fallback: legacy embedding inside systemConfigurations
  if (systemConfig && Array.isArray(systemConfig.systemRequirements)) {
    return systemConfig.systemRequirements;
  }
  return [];
}

function computeViolationAmount(op, current, target, tol) {
  const c = toFiniteNumber(current, NaN);
  const t = toFiniteNumber(target, NaN);
  const z = Math.max(0, toFiniteNumber(tol, 0));
  if (!Number.isFinite(c) || !Number.isFinite(t)) return NaN;

  const computed = rustScore(c, op, t, z);
  if (computed) return computed.amount;
  if (op === '<=') return Math.max(0, c - (t + z));
  if (op === '>=') return Math.max(0, (t - z) - c);
  // '='
  return Math.max(0, Math.abs(c - t) - equalityTolerance(t, z));
}

function updatePowellDampedBfgs(hessian, step, gradientDelta) {
  const size = Array.isArray(step) ? step.length : 0;
  if (!size || !Array.isArray(hessian) || hessian.length !== size || !Array.isArray(gradientDelta) || gradientDelta.length !== size) {
    return null;
  }

  const hessianStep = new Array(size).fill(0);
  for (let row = 0; row < size; row++) {
    if (!Array.isArray(hessian[row]) || hessian[row].length !== size) return null;
    for (let col = 0; col < size; col++) {
      hessianStep[row] += Number(hessian[row][col]) * Number(step[col]);
    }
  }

  let stepHessianStep = 0;
  let stepGradientDelta = 0;
  for (let index = 0; index < size; index++) {
    stepHessianStep += Number(step[index]) * hessianStep[index];
    stepGradientDelta += Number(step[index]) * Number(gradientDelta[index]);
  }
  if (!Number.isFinite(stepHessianStep) || stepHessianStep <= 1e-18 || !Number.isFinite(stepGradientDelta)) return null;

  const theta = stepGradientDelta >= 0.2 * stepHessianStep
    ? 1
    : (0.8 * stepHessianStep) / (stepHessianStep - stepGradientDelta);
  const dampedGradientDelta = gradientDelta.map((value, index) => (
    theta * Number(value) + (1 - theta) * hessianStep[index]
  ));
  let stepDampedGradientDelta = 0;
  for (let index = 0; index < size; index++) {
    stepDampedGradientDelta += Number(step[index]) * dampedGradientDelta[index];
  }
  if (!Number.isFinite(stepDampedGradientDelta) || stepDampedGradientDelta <= 1e-18) return null;

  const updated = Array.from({ length: size }, () => Array(size).fill(0));
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      updated[row][col] = Number(hessian[row][col])
        - (hessianStep[row] * hessianStep[col]) / stepHessianStep
        + (dampedGradientDelta[row] * dampedGradientDelta[col]) / stepDampedGradientDelta;
      if (!Number.isFinite(updated[row][col])) return null;
    }
  }
  return updated;
}

// Keep scoring semantics consistent with the System Requirements UI:
// many operands historically return ~1e9 on ray-trace failure.
// We treat those values as invalid measurements and apply a stable penalty
// so the optimizer doesn't explode to ~1e11 due to sentinel magnitudes.
const __INVALID_OPERAND_ABS_LIMIT = 1e8;
const __INVALID_OPERAND_PENALTY_AMOUNT = 1e3;  // Reduced from 1e4 to prevent residuals explosion

function sanitizeOperandCurrentForScore(rawCurrent) {
  if (rawCurrent == null || rawCurrent === '') return { ok: false, current: NaN };
  const v = Number(rawCurrent);
  if (!Number.isFinite(v)) return { ok: false, current: NaN };
  if (Math.abs(v) >= __INVALID_OPERAND_ABS_LIMIT) return { ok: false, current: NaN };
  return { ok: true, current: v };
}

function computeAmountOrPenalty(op, rawCurrent, target, tol) {
  const s = sanitizeOperandCurrentForScore(rawCurrent);
  if (!s.ok) {
    return { ok: false, current: s.current, amount: __INVALID_OPERAND_PENALTY_AMOUNT, reason: 'invalid-current' };
  }
  const amount = computeViolationAmount(op, s.current, target, tol);
  if (!Number.isFinite(amount)) {
    return { ok: false, current: s.current, amount: __INVALID_OPERAND_PENALTY_AMOUNT, reason: 'non-finite-amount' };
  }
  return { ok: true, current: s.current, amount, reason: amount > 0 ? 'violation' : 'ok' };
}

function compareEval(a, b) {
  // Return true if a is strictly better than b.
  if (!b) return true;
  if (!a) return false;
  const core = getOptimizerLoop();
  if (core) return core.prefer(!!a.feasible, toFiniteNumber(a.violationScore, Infinity), toFiniteNumber(a.score, Infinity),
    !!b.feasible, toFiniteNumber(b.violationScore, Infinity), toFiniteNumber(b.score, Infinity));

  const aFeas = !!a.feasible;
  const bFeas = !!b.feasible;
  if (aFeas && !bFeas) return true;
  if (!aFeas && bFeas) return false;

  const aV = toFiniteNumber(a.violationScore, Infinity);
  const bV = toFiniteNumber(b.violationScore, Infinity);
  if (!aFeas && !bFeas) {
    if (aV < bV - 1e-12) return true;
    if (aV > bV + 1e-12) return false;
  }

  const aS = toFiniteNumber(a.score, Infinity);
  const bS = toFiniteNumber(b.score, Infinity);
  return aS < bS - 1e-12;
}

function isEvalTie(a, b) {
  if (!a || !b) return false;
  if (!!a.feasible !== !!b.feasible) return false;

  const aV = toFiniteNumber(a.violationScore, Infinity);
  const bV = toFiniteNumber(b.violationScore, Infinity);
  if (Math.abs(aV - bV) > 1e-12) return false;

  const aS = toFiniteNumber(a.score, Infinity);
  const bS = toFiniteNumber(b.score, Infinity);
  return Math.abs(aS - bS) <= 1e-12;
}

function snapshotBlocks(activeCfg) {
  try {
    return JSON.parse(JSON.stringify(activeCfg.opticalSubsystems));
  } catch {
    return null;
  }
}

function restoreBlocks(activeCfg, blocksSnapshot) {
  if (!activeCfg || !Array.isArray(blocksSnapshot)) return false;
  try {
    activeCfg.opticalSubsystems = JSON.parse(JSON.stringify(blocksSnapshot));
    return true;
  } catch {
    return false;
  }
}

function evaluateRequirementsAllScenarios({
  activeCfg,
  activeConfigId,
  requirements,
  multiScenario
}) {
  const editor = (typeof window !== 'undefined') ? window.meritFunctionEditor : null;
  if (!editor || typeof editor.calculateOperandValue !== 'function') {
    return { feasible: true, violationScore: 0, softPenalty: 0, hardViolations: [], softViolations: [] };
  }

  const scenarios = (multiScenario && Array.isArray(activeCfg?.scenarios) && activeCfg.scenarios.length > 0)
    ? activeCfg.scenarios
    : null;

  const rows = Array.isArray(requirements) ? requirements : [];
  if (rows.length === 0) {
    return { feasible: true, violationScore: 0, softPenalty: 0, hardViolations: [], softViolations: [] };
  }

  const key = String(activeConfigId);
  const prev = getScenarioOverrideGlobal();
  const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};

  let feasible = true;
  let violationScore = 0;
  let softPenalty = 0;
  const hardViolations = [];
  const softViolations = [];

  const evalOnce = (scenarioId, scenarioWeight) => {
    const refs = referencePass(rows);
    for (const r of rows) {
      if (!r || !r.enabled) continue;
      if (!r.operand) continue;
      // Only enforce requirements for the active configuration being optimized.
      if (String(r.configId).trim() !== String(activeConfigId).trim()) continue;

      const w = Math.max(0, toFiniteNumber(r.weight, 1)) * Math.max(0, toFiniteNumber(scenarioWeight, 1));
      if (!(w > 0)) continue; // Treat weight<=0 as disabled.

      const opObj = {
        operand: r.operand,
        configId: String(r.configId),
        param1: r.param1,
        param2: r.param2,
        param3: r.param3,
        param4: r.param4,
        param5: r.param5,
        routeFieldIndex: r.routeFieldIndex,
        routeSpectrumIndex: r.routeSpectrumIndex,
        __reqOp: r.op,
        target: r.target,
        weight: r.weight
      };

      refs?.bind(r, opObj, scenarioId);
      const evaluated = computeAmountOrPenalty(r.op, editor.calculateOperandValue(opObj), r.target, r.tol);
      refs?.record(r, scenarioId, evaluated.current, evaluated.ok ? evaluated.amount : null);
      const current = evaluated.current;
      const amount = evaluated.amount;
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const entry = {
        id: r.id,
        operand: r.operand,
        configId: r.configId,
        scenarioId: scenarioId ? String(scenarioId) : null,
        op: r.op,
        target: r.target,
        tol: r.tol,
        weight: w,
        current,
        amount,
        reason: evaluated.reason
      };

      feasible = false;
      violationScore += w * amount; // linear
      hardViolations.push(entry);
    }
  };

  try {
    if (!scenarios) {
      // Respect whatever activeScenarioId is set to (or none).
      evalOnce(null, 1);
    } else {
      for (const scn of scenarios) {
        if (!scn || scn.id === undefined || scn.id === null) continue;
        const w = toFiniteNumber(scn.weight, 1);
        const scenarioWeight = Number.isFinite(w) ? w : 1;
        overrideMap[key] = String(scn.id);
        setScenarioOverrideGlobal(overrideMap);
        evalOnce(scn.id, scenarioWeight);
      }
    }

    return { feasible, violationScore, softPenalty, hardViolations, softViolations };
  } finally {
    setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
  }
}

function expandRequirementsForTargetConfigs(requirements, targetConfigIds, activeConfigId) {
  const ids = Array.isArray(targetConfigIds) ? targetConfigIds.map(id => String(id)) : [];
  const idSet = new Set(ids);
  const activeId = (activeConfigId === undefined || activeConfigId === null) ? '' : String(activeConfigId).trim();
  const rows = Array.isArray(requirements) ? requirements : [];
  /** @type {any[]} */
  const out = [];

  for (const r of rows) {
    if (!r || !r.enabled) continue;
    if (!r.operand) continue;
    const cfg = String(r.configId ?? '').trim();
    if (!cfg) {
      // Keep "Current" scoped to the active configuration instead of expanding it to every target config.
      if (activeId && idSet.has(activeId)) out.push({ ...r, configId: activeId });
      continue;
    }
    if (!idSet.has(cfg)) continue;
    out.push(r);
  }

  return out;
}

function buildResidualItemsForConfigs(expandedRequirements, configsById, multiScenario) {
  const reqs = Array.isArray(expandedRequirements) ? expandedRequirements : [];
  /** @type {Array<{configId:string, scenarioId:string|null, scenarioWeight:number, req:any}>} */
  const items = [];
  for (const r of reqs) {
    const configId = String(r?.configId ?? '').trim();
    if (!configId) continue;
    const cfg = configsById && Object.prototype.hasOwnProperty.call(configsById, configId) ? configsById[configId] : null;
    const scenarios = (multiScenario && cfg && Array.isArray(cfg.scenarios) && cfg.scenarios.length > 0) ? cfg.scenarios : null;

    if (!scenarios) {
      items.push({ configId, scenarioId: null, scenarioWeight: 1, req: r });
      continue;
    }

    for (const scn of scenarios) {
      if (!scn || scn.id === undefined || scn.id === null) continue;
      const sid = String(scn.id);
      const sw = toFiniteNumber(scn.weight, 1);
      items.push({ configId, scenarioId: sid, scenarioWeight: Number.isFinite(sw) ? sw : 1, req: r });
    }
  }
  return items;
}

function evaluateRequirementsAllConfigsAllScenarios({
  expandedRequirements,
  residualItems,
  multiScenario,
  collectReadings = false
}) {
  const editor = (typeof window !== 'undefined') ? window.meritFunctionEditor : null;
  if (!editor || typeof editor.calculateOperandValue !== 'function') {
    return { feasible: true, violationScore: 0, softPenalty: 0, hardViolations: [], softViolations: [] };
  }

  const rows = Array.isArray(expandedRequirements) ? expandedRequirements : [];
  if (rows.length === 0) {
    return { feasible: true, violationScore: 0, softPenalty: 0, hardViolations: [], softViolations: [] };
  }

  const items = Array.isArray(residualItems) ? residualItems : buildResidualItemsForConfigs(rows, {}, !!multiScenario);
  const prev = getScenarioOverrideGlobal();
  const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};
  const operandValueCache = new Map();

  let feasible = true;
  let violationScore = 0;
  let softPenalty = 0;
  const hardViolations = [];
  const softViolations = [];
  const readings = collectReadings ? new Float64Array(2 * items.length).fill(NaN) : undefined;
  const byCondition = new Map<string, number>();
  const refs = referencePass(rows);

  try {
    for (const [index, it] of items.entries()) {
      const r = it.req;
      if (!r || !r.enabled) continue;
      if (!r.operand) continue;
      const w = Math.max(0, toFiniteNumber(r.weight, 1)) * Math.max(0, toFiniteNumber(it.scenarioWeight, 1));
      if (!(w > 0)) continue;

      const cfgId = String(it.configId);
      if (it.scenarioId) {
        overrideMap[cfgId] = String(it.scenarioId);
      } else {
        delete overrideMap[cfgId];
      }
      setScenarioOverrideGlobal(overrideMap);

      const opObj = {
        operand: r.operand,
        configId: cfgId,
        param1: r.param1,
        param2: r.param2,
        param3: r.param3,
        param4: r.param4,
        param5: r.param5,
        routeFieldIndex: r.routeFieldIndex,
        routeSpectrumIndex: r.routeSpectrumIndex,
        __reqOp: r.op,
        target: r.target,
        weight: r.weight
      };
      refs?.bind(r, opObj, it.scenarioId);

      const opCacheKey = [
        String(cfgId),
        String(it.scenarioId ?? ''),
        String(r.operand ?? ''),
        String(r.param1 ?? ''),
        String(r.param2 ?? ''),
        String(r.param3 ?? ''),
        String(r.param4 ?? ''),
        String(r.param5 ?? ''),
        ...(r.operand==='ZONE_POWER' ? [r.op,r.target] : []),
      ].join('|');

      let rawValue;
      if (operandValueCache.has(opCacheKey)) {
        bumpOptimizerProfileCount('operandValueCacheHits', 1);
        rawValue = operandValueCache.get(opCacheKey);
      } else {
        bumpOptimizerProfileCount('operandValueCacheMisses', 1);
        rawValue = editor.calculateOperandValue(opObj);
        operandValueCache.set(opCacheKey, rawValue);
      }

      const evaluated = computeAmountOrPenalty(r.op, rawValue, r.target, r.tol);
      refs?.record(r, it.scenarioId, evaluated.current, evaluated.ok ? evaluated.amount : null);
      const current = evaluated.current;
      const amount = evaluated.amount;
      if (readings && evaluated.ok) {
        readings[2*index] = current;
        readings[2*index+1] = amount;
      }
      const key = conditionKey(r, cfgId);
      const contribution = Number.isFinite(amount) ? w * Math.max(0, amount) : 0;
      byCondition.set(key, Math.max(byCondition.get(key) ?? 0, contribution));
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const entry = {
        id: r.id,
        operand: r.operand,
        configId: cfgId,
        scenarioId: it.scenarioId ? String(it.scenarioId) : null,
        op: r.op,
        target: r.target,
        tol: r.tol,
        weight: w,
        current,
        amount,
        reason: evaluated.reason
      };

      feasible = false;
      hardViolations.push(entry);
    }

    for (const contribution of byCondition.values()) violationScore += contribution;

    return {
      feasible,
      violationScore,
      softPenalty,
      hardViolations,
      softViolations,
      readings
    };
  } finally {
    setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
  }
}

async function sanitizeAirMaterialsInDesignIntent({
  activeCfg,
  systemConfig,
  jointState,
  categoricalVars,
  evalState,
  onProgress,
  shouldStop,
  multiScenario,
  method
}) {
  const catVars = Array.isArray(categoricalVars) ? categoricalVars : getCategoricalMaterialVariables(activeCfg);
  if (!Array.isArray(catVars) || catVars.length === 0) {
    return { changed: false, changedCount: 0 };
  }

  let changedCount = 0;

  for (const v of catVars) {
    if (shouldStop && shouldStop()) break;

    const baseValue = String(v.value ?? '').trim();
    if (!isAirMaterialName(baseValue)) continue;

    const js = jointState || { groupsByConfigId: null, targetConfigIds: null, activeConfigId: activeCfg?.id };
    const { configId, baseId } = parseJointVariableId(v.id);
    const cidForCandidates = configId ? String(configId) : String(js.activeConfigId ?? '');
    const cfgViewForCandidates = { opticalSubsystems: (js.groupsByConfigId && js.groupsByConfigId[cidForCandidates]) || activeCfg?.opticalSubsystems };
    const candidates = getMaterialCandidatesForVar(cfgViewForCandidates, baseId, baseValue)
      .filter(m => !isAirMaterialName(m));
    if (candidates.length === 0) continue;

    let bestLocalValue = candidates[0];
    let bestLocalEval = null;

    for (const cand of candidates) {
      if (shouldStop && shouldStop()) break;

      const okSet = jointState
        ? setJointDesignVariableValue(jointState, v.id, cand)
        : setDesignVariableValue(activeCfg, v.id, cand);
      if (!okSet) continue;

      const e = evalState ? await evalState() : null;
      const c = e ? e.score : NaN;

      let materialIssue = null;
      try {
        const cidForIssue = configId ? String(configId) : String(js.activeConfigId ?? '');
        const cfgViewForIssue = jointState
          ? { opticalSubsystems: js.groupsByConfigId ? js.groupsByConfigId[cidForIssue] : null }
          : activeCfg;
        materialIssue = getMaterialIssueForSurface(cfgViewForIssue, v.blockId);
      } catch (_) {}

      if (onProgress) {
        try {
          onProgress({
            phase: 'sanitize-material',
            iter: 0,
            variableId: v.id,
            baseValue,
            candidateValue: cand,
            effectiveValue: jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg, v.id),
            materialIssue,
            current: c,
            best: c,
            method,
            multiScenario,
            kind: 'categorical'
          });
        } catch (_) {}
        await nextFrame();
      }

      if (e && compareEval(e, bestLocalEval)) {
        bestLocalEval = e;
        bestLocalValue = cand;
      }
    }

    if (shouldStop && shouldStop()) break;

    // Force a non-AIR material even if it worsens cost, because AIR is invalid for Lens materials.
  if (jointState) setJointDesignVariableValue(jointState, v.id, bestLocalValue);
  else setDesignVariableValue(activeCfg, v.id, bestLocalValue);
    changedCount++;

    if (onProgress) {
      try {
        onProgress({
          phase: 'sanitize-material-accept',
          iter: 0,
          variableId: v.id,
          acceptedValue: bestLocalValue,
          effectiveValue: jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg, v.id),
          materialIssue: (() => {
            try {
              const js2 = jointState || { groupsByConfigId: null, targetConfigIds: null, activeConfigId: activeCfg?.id };
              const { configId: c2 } = parseJointVariableId(v.id);
              const cidForIssue = c2 ? String(c2) : String(js2.activeConfigId ?? '');
              const cfgViewForIssue = jointState
                ? { opticalSubsystems: js2.groupsByConfigId ? js2.groupsByConfigId[cidForIssue] : null }
                : activeCfg;
              return getMaterialIssueForSurface(cfgViewForIssue, v.blockId);
            } catch (_) {
              return null;
            }
          })(),
          current: bestLocalEval ? bestLocalEval.score : NaN,
          best: bestLocalEval ? bestLocalEval.score : NaN,
          method,
          multiScenario,
          kind: 'categorical'
        });
      } catch (_) {}
      await nextFrame();
    }
  }

  return { changed: changedCount > 0, changedCount };
}

async function runCategoricalMaterialSweep({
  commitTrial = null,
  stageApertures,
  requireFeasibleEdges,
  rankGlass,
  canRankGlass,
  glassGeometry,
  acceptedSnapshot,
  progressMeasurements,
  rejectGlassTrial,
  activeCfg,
  systemConfig,
  jointState,
  categoricalVars,
  evalState,
  onProgress,
  shouldStop,
  iter,
  multiScenario,
  bestEval
}) {
  const catVars = Array.isArray(categoricalVars) ? categoricalVars : getCategoricalMaterialVariables(activeCfg);
  if (!Array.isArray(catVars) || catVars.length === 0) {
    return { changed: false, bestEval };
  }

  let best = bestEval;
  let changed = false;
  const snapshotCurrentSweepBlocks = () => {
    try {
      if (jointState?.groupsByConfigId) return snapshotGroupsByConfigId(jointState.groupsByConfigId);
      const cid = String(jointState?.activeConfigId ?? activeCfg?.id ?? 'active').trim() || 'active';
      return { [cid]: JSON.parse(JSON.stringify(activeCfg?.opticalSubsystems || [])) };
    } catch (_) {
      return null;
    }
  };
  const withCurrentSweepSnapshot = (evalResult) => {
    if (!evalResult || typeof evalResult !== 'object') return evalResult;
    const snap = snapshotCurrentSweepBlocks();
    return snap ? { ...evalResult, blocksSnapshot: snap } : evalResult;
  };

  for (const v of catVars) {
    if (shouldStop && shouldStop()) break;

    const liveValue = jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg,v.id);
    const baseValue = String(liveValue ?? v.value ?? '').trim();
    const forceReplaceNonGlassBase = baseValue !== '' && !isAirMaterialName(baseValue) && !glassExists(baseValue);
  const js = jointState || { groupsByConfigId: null, targetConfigIds: null, activeConfigId: activeCfg?.id };
  const { configId, baseId } = parseJointVariableId(v.id);
  const cidForCandidates = configId ? String(configId) : String(js.activeConfigId ?? '');
  const cfgViewForCandidates = { opticalSubsystems: (js.groupsByConfigId && js.groupsByConfigId[cidForCandidates]) || activeCfg?.opticalSubsystems };
  const candidates = getMaterialCandidatesForVar(cfgViewForCandidates, baseId, baseValue);
    const replacementCandidates = candidates.filter(c => {
      const materialName = String(c ?? '').trim();
      return materialName !== '' && materialName !== baseValue && !isAirMaterialName(materialName);
    });
    if (replacementCandidates.length === 0) continue;

    bumpOptimizerProfileCount('glassSurfaceSweeps');
    let bestLocalValue = forceReplaceNonGlassBase ? '' : baseValue;
    let bestLocalEval = forceReplaceNonGlassBase ? null : best;

    // Rank once per variable, before mutating the design. Fixed-shape
    // iterations and repairs of invalid starting materials are exhaustive.
    const coupled = glassGeometry && commitTrial && !forceReplaceNonGlassBase;
    let selected = replacementCandidates;
    if (rankGlass && coupled && replacementCandidates.length > GLASS_SHORTLIST) {
      const param = findPrescriptionParameter(cfgViewForCandidates,baseId);
      const shortlist = canRankGlass && shortlistGlass(getOptimizerLoop(),param?.group?.rows,param?.row,baseValue,replacementCandidates);
      if (shortlist) {
        const guarded = guardGlassShortlist(param.group.rows,param.row,replacementCandidates,shortlist);
        selected = guarded.selected;
        bumpOptimizerProfileCount('glassMatchedExtras',guarded.matched);
        bumpOptimizerProfileCount('glassBoundaryExtras',guarded.boundary);
        bumpOptimizerProfileCount('glassRankedSurfaces');
        bumpOptimizerProfileCount('glassRankedCandidates',replacementCandidates.length);
        bumpOptimizerProfileCount('glassRankedSelected',shortlist.length);
      } else bumpOptimizerProfileCount('glassRankingFallbacks');
    }
    const setMaterial = name => jointState
      ? setJointDesignVariableValue(jointState, v.id, name)
      : setDesignVariableValue(activeCfg, v.id, name);
    // Automatic radii can change feasibility even with fixed curvatures.
    // Keep all improvements for rechecking, independent of the ranking switch.
    const improving = stageApertures && !forceReplaceNonGlassBase ? [] : null;
    const evaluateCandidate = async cand => {
      if (shouldStop?.()) return;

      if (!setMaterial(cand)) return;

      const glassStarted = nowMs();
      bumpOptimizerProfileCount('glassCandidateTrials');
      let e;
      try {
        // With automatic apertures a runner-up must beat the incumbent,
        // not a speculative winner that may still fail the aperture check.
        const trial = await evalState?.(v.id, baseValue, cand, forceReplaceNonGlassBase ? null : improving ? best : bestLocalEval);
        // SQP trial geometry is temporary. Only snapshot the winning pair after applying both parts.
        e = commitTrial ? trial : withCurrentSweepSnapshot(trial);
      } catch (error) {
        setMaterial(baseValue);
        // Restore the incumbent before skipping an unaimable *trial* glass.
        // Missing input glass, cancellation, invalid data and worker errors
        // still abort the sweep. Only evaluated candidates may be committed.
        if (!forceReplaceNonGlassBase && rejectGlassTrial(error, v.id, baseValue, cand)) return;
        throw error;
      } finally {
        bumpOptimizerProfileCount('glassEvaluationMs', nowMs() - glassStarted);
      }

      let materialIssue = null;
      try {
        const cidForIssue = configId ? String(configId) : String(js.activeConfigId ?? '');
        const cfgViewForIssue = jointState
          ? { opticalSubsystems: js.groupsByConfigId ? js.groupsByConfigId[cidForIssue] : null }
          : activeCfg;
        materialIssue = getMaterialIssueForSurface(cfgViewForIssue, v.blockId);
      } catch (_) {}

      if (onProgress) {
        try {
          onProgress({
            phase: 'candidate',
            iter,
            variableId: v.id,
            baseValue,
            candidateValue: cand,
            effectiveValue: jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg, v.id),
            materialIssue,
            current: e ? e.score : NaN,
            best: best ? best.score : NaN,
            multiScenario,
            kind: 'categorical',
            feasible: e ? e.feasible : undefined,
            violationScore: e ? e.violationScore : undefined
          });
        } catch (_) {}
        await nextFrame();
      }

      if (improving) {
        if (e && compareEval(e,best)) improving.push({name:cand,evaluation:e});
      } else if (e && (bestLocalEval === null || compareEval(e, bestLocalEval))) {
        bestLocalEval = e;
        bestLocalValue = cand;
      }
    };
    for (const cand of selected) {
      if (shouldStop?.()) break;
      await evaluateCandidate(cand);
    }
    if (shouldStop?.()) {
      setMaterial(baseValue);
      glassGeometry?.restore();
      break;
    }

    let acceptGlass = improving ? improving.length>0 : bestLocalEval && (forceReplaceNonGlassBase || compareEval(bestLocalEval, best));
    if (acceptGlass && stageApertures) {
      let retried = false;
      const winner = await recheckGlass(improving ?? [{name:bestLocalValue,evaluation:bestLocalEval}], {
        better: compareEval,
        // Only widen if an improving trial was lost to aperture rechecking.
        // A barren prediction alone must not turn every shortlist into a full sweep.
        reserve: coupled && selected.length < replacementCandidates.length ? async () => {
          const start=improving.length;
          try {
            for (const name of replacementCandidates) {
              if (shouldStop?.()) break;
              if (selected.includes(name)) continue;
              bumpOptimizerProfileCount('glassReserveTrials');
              await evaluateCandidate(name);
            }
            return improving.slice(start);
          } finally {
            setMaterial(baseValue);
            glassGeometry.restore();
          }
        } : undefined,
        stopped: () => !!shouldStop?.(),
        apply: ({name,evaluation}) => {
          if (!setMaterial(name)) throw Error('Cannot apply trial glass: '+name);
          glassGeometry?.apply(evaluation);
        },
        stage: stageApertures,
        measure: async trial => {
          const actual = glassGeometry ? await glassGeometry.measure(trial) : await evalState();
          return actual && (commitTrial ? actual : withCurrentSweepSnapshot(actual));
        },
        acceptable: actual => (forceReplaceNonGlassBase || compareEval(actual,best))
          && (!requireFeasibleEdges || actual.feasible),
        restore: () => {
          setMaterial(baseValue);
          glassGeometry?.restore();
        },
        reject: (error,name) => rejectGlassTrial(error,v.id,baseValue,name),
        onRetry: () => {
          retried = true;
          bumpOptimizerProfileCount('glassApertureRetries');
        },
      });
      if (shouldStop?.() && !winner) { setMaterial(baseValue); break; }
      if (!winner && forceReplaceNonGlassBase) throw Error('Unable to trace the replacement glass with automatic apertures.');
      acceptGlass = !!winner;
      if (winner) {
        bestLocalValue = winner.name;
        bestLocalEval = winner.evaluation;
        if (retried) bumpOptimizerProfileCount('glassApertureRecoveries');
      }
    } else if (acceptGlass) {
      setMaterial(bestLocalValue);
    }
    if (acceptGlass) {
      bumpOptimizerProfileCount('glassAcceptedChanges');
      best = commitTrial ? commitTrial(bestLocalEval) : bestLocalEval;
      changed = true;

      if (onProgress) {
        try {
          // Only the winner is installed here, including any adjusted radii.
          // Freeze it before testing the next glass mutates the working rows.
          const snapshot = acceptedSnapshot();
          await onProgress({
            phase: 'accept',
            ...progressMeasurements(best),
            iter,
            variableId: v.id,
            baseValue,
            acceptedValue: bestLocalValue,
            acceptedSystemConfig: snapshot?.systemConfigSnapshot,
            rows: snapshot?.opticalSystemRowsSnapshot ?? [],
            effectiveValue: jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg, v.id),
            materialIssue: (() => {
              try {
                const cidForIssue = configId ? String(configId) : String(js.activeConfigId ?? '');
                const cfgViewForIssue = jointState
                  ? { opticalSubsystems: js.groupsByConfigId ? js.groupsByConfigId[cidForIssue] : null }
                  : activeCfg;
                return getMaterialIssueForSurface(cfgViewForIssue, v.blockId);
              } catch (_) {
                return null;
              }
            })(),
            current: best ? best.score : NaN,
            best: best ? best.score : NaN,
            multiScenario,
            kind: 'categorical',
            feasible: best ? best.feasible : undefined,
            violationScore: best ? best.violationScore : undefined
          });
        } catch (_) {}
        await nextFrame();
      }
    } else {
      // Restore
      if (!forceReplaceNonGlassBase) {
        if (jointState) setJointDesignVariableValue(jointState, v.id, baseValue);
        else setDesignVariableValue(activeCfg, v.id, baseValue);
      }

      if (onProgress) {
        try {
          onProgress({
            phase: 'reject',
            iter,
            variableId: v.id,
            effectiveValue: jointState ? getJointCurrentValue(jointState, v.id) : getCurrentDesignValueByVariableId(activeCfg, v.id),
            materialIssue: (() => {
              try {
                const cidForIssue = configId ? String(configId) : String(js.activeConfigId ?? '');
                const cfgViewForIssue = jointState
                  ? { opticalSubsystems: js.groupsByConfigId ? js.groupsByConfigId[cidForIssue] : null }
                  : activeCfg;
                return getMaterialIssueForSurface(cfgViewForIssue, v.blockId);
              } catch (_) {
                return null;
              }
            })(),
            current: best ? best.score : NaN,
            best: best ? best.score : NaN,
            multiScenario,
            kind: 'categorical',
            feasible: best ? best.feasible : undefined,
            violationScore: best ? best.violationScore : undefined
          });
        } catch (_) {}
        await nextFrame();
      }
    }
  }

  return { changed, bestEval: best };
}

function formatNoVariableReason(activeCfg) {
  try {
    const allMarked = listDesignVariables(activeCfg);
    if (!Array.isArray(allMarked) || allMarked.length === 0) {
      return 'No design variables are marked as variable (V). Open a Block in “Design Intent” and check “Optimize” for numeric parameters (e.g. frontRadius/backRadius/centerThickness or Gap.thickness).';
    }

    if (!listDesignVariables(activeCfg, true).length) {
      return 'NURBS XYZ の平面で Z がすべて固定されています。Z または別の設計値に V を付けてください。 / All Z coordinates are fixed on a flat NURBS patch. Vary Z or another design variable.';
    }
    const nonNumeric = allMarked.filter(v => !(v && typeof v.value === 'number' && Number.isFinite(v.value)));
    if (nonNumeric.length > 0) {
      const sample = nonNumeric.slice(0, 6).map(v => `${String(v?.id ?? '')}=${String(v?.value ?? '')}`).filter(Boolean).join(', ');
      return `No numeric design variables are marked as variable (V). Currently marked V but non-numeric/empty: ${sample}${nonNumeric.length > 6 ? ', ...' : ''}. Mark numeric parameters as “Optimize” to enable Optimize.`;
    }

    return 'No numeric design variables are marked as variable (V).';
  } catch (_) {
    return 'No numeric design variables are marked as variable (V).';
  }
}

function initialStepForValue(value, stepFraction, minStep) {
  const v = Math.abs(Number(value));
  const s = Math.max(minStep, v * stepFraction);
  // If value is very small, ensure a non-trivial step.
  return Math.max(s, minStep);
}

function parseCoefIndexFromKey(key) {
  const s = String(key ?? '').trim();
  if (!s) return null;
  
  // Support multiple naming conventions for aspheric coefficients:
  // - coef1, coef2, ... (legacy)
  // - a4, a6, a8, a10, ... (standard optical notation, r^4, r^6, r^8, r^10)
  // - A4, A6, A8, A10, ... (uppercase variant)
  // - frontCoef1, backCoef1, surf1Coef1, etc.
  
  // Try standard optical notation: a4, a6, a8, a10, ...
  let m = s.match(/a(\d+)$/i);
  if (m) {
    const power = Number(m[1]);
    if (!Number.isFinite(power) || power % 2 !== 0) return null; // Must be even power
    // Convert power to coefficient index: a4 → idx=2, a6 → idx=3, a8 → idx=4, ...
    return power / 2;
  }
  
  // Try legacy notation: coef1, coef2, ...
  m = s.match(/coef(\d+)$/i);
  if (m) {
    const idx = Number(m[1]);
    if (!Number.isFinite(idx)) return null;
    return idx;
  }
  
  return null;
}

function isAsphereCoefKey(key) {
  return parseCoefIndexFromKey(key) !== null;
}

function getSurfaceTypeKeyForCoefficient(key) {
  const value = String(key ?? '').trim();
  if (!isAsphereCoefKey(value)) return null;
  if (/^front(?:coef\d+|a\d+)$/i.test(value)) return 'frontSurfType';
  if (/^back(?:coef\d+|a\d+)$/i.test(value)) return 'backSurfType';
  const surfaceMatch = value.match(/^surf(\d+)(?:coef\d+|a\d+)$/i);
  if (surfaceMatch) return `surf${surfaceMatch[1]}SurfType`;
  if (/^(?:coef\d+|a\d+)$/i.test(value)) return 'surfType';
  return null;
}

function isQconCoefficientVariable(block, key) {
  const surfaceTypeKey = getSurfaceTypeKeyForCoefficient(key);
  if (!surfaceTypeKey || !isPlainObject(block)) return false;
  const surfaceType = String(block?.[surfaceTypeKey] ?? '')
    .trim()
    .replace(/[\s_-]+/g, '')
    .toLowerCase();
  return surfaceType === 'qcon' || surfaceType === 'qconic' || surfaceType === 'qtype';
}

function defaultScaleForKey(key) {
  const s = String(key ?? '').trim();
  if (!s) return 1;
  if (/bending$/i.test(s)) return 0.25;
  if (isAsphereCoefKey(s)) {
    const idx = parseCoefIndexFromKey(s);
    // Heuristic scale for polynomial coefficients used in aspheric surfaces.
    // 
    // EVEN ASPHERE (default):
    //   coef1→A4(r⁴), coef2→A6(r⁶), coef3→A8(r⁸), ..., coef10→A22(r²²)
    //   Formula: r^(2*idx+2)
    //   Typical values: A4~1e-4, A6~1e-6, A8~1e-8, A10~1e-10, ...
    // 
    // ODD ASPHERE:
    //   coef1→A3(r³), coef2→A5(r⁵), coef3→A7(r⁷), ..., coef10→A21(r²¹)
    //   Formula: r^(2*idx+1)
    //   Typical values: A3~1e-3, A5~1e-5, A7~1e-7, A9~1e-9, ...
    // 
    // Note: Optimizer doesn't know even/odd mode at this point,
    // so we use even asphere scaling as default (more common).
    // For odd asphere, scales will be slightly off but still reasonable.
    // 
    // Scaling strategy: match typical coefficient magnitudes to make scaled values ~1.0.
    // Relax higher-order exponents further so A12+ terms do not become effectively frozen
    // by tiny trust-region and finite-difference scales.
    if (idx === null) return 1e-12;

    const power = 2 * (idx + 1);
    let exp = -power;
    if (power >= 20) exp += 6;
    else if (power >= 16) exp += 5;
    else if (power >= 12) exp += 4;
    else if (power >= 8) exp += 2;

    const sc = Math.pow(10, exp);
    return (Number.isFinite(sc) && sc > 0) ? sc : 1e-18;
  }
  if (/conic$/i.test(s)) return 1;
  if (/^rindex\d*$/i.test(s) || /^nd\d*$/i.test(s)) return 0.05;
  if (/^(abbe|vd)\d*$/i.test(s)) return 5;
  if (/radius$/i.test(s) || /^radius\d+$/i.test(s)) return 100;
  if (/thickness$/i.test(s) || /^thickness\d+$/i.test(s)) return 10;
  if (/semidiameter$/i.test(s) || /semidia$/i.test(s) || /^s\d+$/i.test(s)) return 10;
  return 1;
}

function defaultScaleForSurfaceField(block, key) {
  // Qcon coefficients multiply normalized Jacobi terms directly and are
  // commonly order 1. They do not use even-asphere coefficient scaling.
  if (isQconCoefficientVariable(block, key)) return 1;
  return defaultScaleForKey(key);
}

function buildStagedCoefMaxList(opts) {
  if (opts && Array.isArray(opts.stageMaxCoef)) {
    const arr = opts.stageMaxCoef
      .map(v => Number(v))
      .filter(v => Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b);
    if (arr.length > 0) return arr;
  }
  // Default continuation schedule for aspheric coefficients: unlock higher orders progressively.
  // Current system uses coef1=A4(r^4), coef2=A6(r^6), coef3=A8(r^8), ...
  // REVISED schedule: more gradual progression to improve convergence for higher-order terms
  // ALL stages optimize: conic, radius, thickness, and other non-coefficient parameters
  // Stage 0: idx ≤ 0 → conic + radius + thickness + etc. (NO aspheric coefficients)
  //          Quick base curvature optimization
  // Stage 1: idx ≤ 2 → above + coef1-2 (A4, A6) - most important low-order terms
  // Stage 2: idx ≤ 4 → above + coef3-4 (A8, A10) - mid-low order
  // Stage 3: idx ≤ 6 → above + coef5-6 (A12, A14) - mid-high order
  // Stage 4: idx ≤ 10 → above + coef7-10 (A16-A22) - highest order terms
  return [0, 2, 4, 6, 10];
}

function stageAllowsVariable(varKey, maxCoefIndex) {
  const idx = parseCoefIndexFromKey(varKey);
  // null means non-coefficient variable (conic, radius, thickness, etc.)
  // These are always enabled in all stages to ensure proper optimization
  // Stage 0 will optimize: conic + radius + thickness + other non-coef params
  // Stage 1+ will additionally optimize: aspheric coefficients up to maxCoefIndex
  if (idx === null) return true; // conic and other non-coef always enabled
  const maxIdx = Number.isFinite(Number(maxCoefIndex)) ? Number(maxCoefIndex) : 10;
  return idx <= maxIdx;
}

/**
 * Initialize aspheric coefficients to zero to avoid local minima.
 * This is called at the start of optimization if resetAsphericCoefficients option is enabled.
 * @param {object} params - {configsById, targetConfigIds}
 * @returns {number} - count of coefficients reset
 */
function resetAsphericCoefficientsToZero({ configsById, targetConfigIds }) {
  let resetCount = 0;
  const targetIds = Array.isArray(targetConfigIds) ? targetConfigIds : [];
  
  for (const [configId, cfg] of Object.entries(configsById || {})) {
    if (targetIds.length > 0 && !targetIds.includes(Number(configId))) continue;
    const blocks = cfg?.opticalSubsystems || [];
    
    for (const blk of blocks) {
      // Reset aspheric coefficients in block parameters
      if (blk.parameters) {
        for (let i = 1; i <= 10; i++) {
          const key = `frontCoef${i}`;
          if (key in blk.parameters) {
            blk.parameters[key] = 0;
            resetCount++;
          }
        }
        for (let i = 1; i <= 10; i++) {
          const key = `backCoef${i}`;
          if (key in blk.parameters) {
            blk.parameters[key] = 0;
            resetCount++;
          }
        }
      }
      
      // Reset aspheric coefficients in block variables
      if (blk.variables) {
        for (let i = 1; i <= 10; i++) {
          const key = `frontCoef${i}`;
          if (blk.variables[key]) {
            blk.variables[key].value = 0;
            resetCount++;
          }
        }
        for (let i = 1; i <= 10; i++) {
          const key = `backCoef${i}`;
          if (blk.variables[key]) {
            blk.variables[key].value = 0;
            resetCount++;
          }
        }
      }
    }
  }
  return resetCount;
}

function clampEscapePositive(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

function normalizeEscapeMinima(rawMinima) {
  if (!Array.isArray(rawMinima)) return [];
  const minima = [];
  for (const raw of rawMinima) {
    if (!raw || typeof raw !== 'object') continue;
    const center = Array.isArray(raw.center)
      ? raw.center.map((value) => Number(value)).filter((value) => Number.isFinite(value))
      : [];
    if (center.length === 0) continue;
    const scales = Array.isArray(raw.scales)
      ? raw.scales.map((value) => clampEscapePositive(value, 1))
      : [];
    minima.push({
      center,
      scales: center.map((_, index) => clampEscapePositive(scales[index], 1)),
      width: clampEscapePositive(raw.width, 0.75),
      height: clampEscapePositive(raw.height, 1),
      label: String(raw.label || '').trim()
    });
  }
  return minima;
}

async function readCurrentRequirementScoreForEscapeSearch() {
  try {
    const editor = (typeof window !== 'undefined') ? window.systemRequirementsEditor : null;
    if (editor && typeof editor.evaluateAndUpdateNow === 'function') {
      const maybePromise = editor.evaluateAndUpdateNow({
        reason: 'escape-global-score',
        forceSilent: true,
        silent: true
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        await maybePromise;
      }
    }
  } catch (_) {}

  try {
    const editor = (typeof window !== 'undefined') ? window.systemRequirementsEditor : null;
    if (editor && typeof editor.getData === 'function') {
      const rows = editor.getData();
      if (Array.isArray(rows)) {
        let total = 0;
        let count = 0;
        for (const row of rows) {
          const enabled = row?.enabled === undefined || row?.enabled === null ? true : !!row.enabled;
          const operand = String(row?.operand ?? '').trim();
          const weight = Number(row?.weight ?? 1);
          if (!enabled || !operand || !(Number.isFinite(weight) && weight > 0)) continue;
          const contribution = Number.isFinite(Number(row?._contribution))
            ? Number(row._contribution)
            : Number(row?.score);
          if (!Number.isFinite(contribution)) continue;
          total += Math.max(0, contribution);
          count += 1;
        }
        if (count > 0 && Number.isFinite(total)) return total;
      }
    }
  } catch (_) {}

  return Number.NaN;
}

function captureEscapeVariableState(activeCfg) {
  const allMarked = listDesignVariables(activeCfg || {}, true);
  const numericVars = Array.isArray(allMarked)
    ? allMarked.filter((entry) => Number.isFinite(Number(entry?.value)))
    : [];
  return numericVars.map((entry) => {
    const value = Number(entry.value);
    const block = findPrescriptionParameter(activeCfg,entry.id)?.row;
    const baseScale = defaultScaleForSurfaceField(block, entry?.key);
    return {
      id: String(entry.id),
      key: String(entry.key ?? ''),
      value,
      scale: Math.max(baseScale, Math.abs(value) || 0)
    };
  });
}

function getEscapeSnapshotBaseFileName() {
  let loadedName = '';
  try {
    const fromStorageApi = (typeof window !== 'undefined' && window.__cooptLoadedFileStorage && typeof window.__cooptLoadedFileStorage.getLoadedFileName === 'function')
      ? window.__cooptLoadedFileStorage.getLoadedFileName()
      : null;
    loadedName = String(fromStorageApi || '').trim();
  } catch (_) {}

  if (!loadedName) {
    try {
      loadedName = String(storageGetItem('loadedFileName') || '').trim();
    } catch (_) {}
  }

  if (!loadedName) {
    try {
      loadedName = String(window.__cooptLoadedFileNameRuntime || '').trim();
    } catch (_) {}
  }

  if (!loadedName) {
    return 'coopt';
  }

  const normalized = loadedName.replace(/\\/g, '/');
  const leaf = normalized.split('/').pop() || normalized;
  const noExt = leaf.replace(/\.[^.]+$/g, '');
  const safe = noExt.replace(/[^0-9A-Za-z._-]/g, '_').replace(/_+/g, '_').trim();
  return safe || 'coopt';
}

function formatEscapeSnapshotScoreToken(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) return 'NaN';
  const formatted = Number.isInteger(numeric)
    ? String(numeric)
    : Number(numeric.toFixed(6)).toString();
  return formatted.replace(/[^0-9A-Za-z._-]/g, '_');
}

function buildEscapeSnapshotFileName(loopIndex, score) {
  const base = getEscapeSnapshotBaseFileName();
  const loopNum = String(Math.max(1, Number(loopIndex) || 1)).padStart(3, '0');
  const scoreToken = formatEscapeSnapshotScoreToken(score);
  return `${base}_${loopNum}_score_${scoreToken}.json`;
}

async function saveEscapeSnapshotToOpfs(payload, fileName) {
  try {
    if (typeof navigator === 'undefined') return false;
    const storage = navigator?.storage;
    if (!storage || typeof storage.getDirectory !== 'function') return false;

    const root = await storage.getDirectory();
    const dir = await root.getDirectoryHandle('coopt-escape-snapshots', { create: true });
    const handle = await dir.getFileHandle(String(fileName || 'escape-snapshot.json'), { create: true });
    const writable = await handle.createWritable();
    const json = JSON.stringify(payload, null, 2);
    await writable.write(`${json}\n`);
    await writable.close();

    try {
      const key = 'coopt.escapeSnapshotsIndex';
      const existing = JSON.parse(localStorage.getItem(key) || '[]');
      const list = Array.isArray(existing) ? existing : [];
      list.push({
        fileName: String(fileName || ''),
        savedAt: String(payload?.savedAt || new Date().toISOString()),
        loopScore: Number(payload?.loopScore),
        escapeLoop: Number(payload?.escapeLoop),
      });
      localStorage.setItem(key, JSON.stringify(list.slice(-2000)));
    } catch (_) {}

    return true;
  } catch (_) {
    return false;
  }
}

function downloadEscapeSnapshotJson(payload, fileName) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([`${json}\n`], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = String(fileName || 'escape-snapshot.json');
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (_) {}
}

async function persistEscapeSnapshotJson(payload, fileName, mode = 'auto') {
  const normalizedMode = String(mode || 'auto').trim().toLowerCase();

  // In Chrome, OPFS enables prompt-free automatic file updates.
  if (normalizedMode !== 'download') {
    const savedToOpfs = await saveEscapeSnapshotToOpfs(payload, fileName);
    if (savedToOpfs) return;
    if (normalizedMode === 'opfs') return;
  }

  downloadEscapeSnapshotJson(payload, fileName);
}

async function clearEscapeSnapshotsInOpfs() {
  const out = { ok: false, deleted: 0 };
  try {
    if (typeof navigator === 'undefined') {
      try { localStorage.removeItem('coopt.escapeSnapshotsIndex'); } catch (_) {}
      return out;
    }
    const storage = (navigator as any)?.storage;
    if (!storage || typeof storage.getDirectory !== 'function') {
      try { localStorage.removeItem('coopt.escapeSnapshotsIndex'); } catch (_) {}
      return out;
    }

    const root = await storage.getDirectory();
    const dir = await root.getDirectoryHandle('coopt-escape-snapshots', { create: true });
    const names: string[] = [];
    for await (const [name] of dir.entries()) {
      names.push(String(name || ''));
    }
    for (const name of names) {
      if (!name) continue;
      try {
        await dir.removeEntry(name, { recursive: true } as any);
        out.deleted += 1;
      } catch (_) {}
    }

    try { localStorage.removeItem('coopt.escapeSnapshotsIndex'); } catch (_) {}
    out.ok = true;
    return out;
  } catch (_) {
    try { localStorage.removeItem('coopt.escapeSnapshotsIndex'); } catch (_) {}
    return out;
  }
}

async function readAllEscapeSnapshotsFromOpfs() {
  const result = {
    ok: false,
    source: 'none',
    count: 0,
    snapshots: [] as any[],
  };

  try {
    if (typeof navigator === 'undefined') return result;
    const storage = (navigator as any)?.storage;
    if (!storage || typeof storage.getDirectory !== 'function') return result;

    const root = await storage.getDirectory();
    const dir = await root.getDirectoryHandle('coopt-escape-snapshots', { create: true });
    const entries: Array<{ name: string; handle: any }> = [];
    for await (const [name, handle] of dir.entries()) {
      entries.push({ name: String(name || ''), handle });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const snapshots: any[] = [];
    for (const entry of entries) {
      try {
        if (!entry?.handle || entry.handle.kind !== 'file') continue;
        const file = await entry.handle.getFile();
        const text = await file.text();
        let payload: any = null;
        try {
          payload = JSON.parse(text);
        } catch (_) {
          payload = null;
        }
        snapshots.push({
          fileName: entry.name,
          size: Number(file?.size) || 0,
          lastModified: Number(file?.lastModified) || 0,
          payload,
          raw: payload == null ? text : undefined,
        });
      } catch (_) {}
    }

    return {
      ok: true,
      source: 'opfs',
      count: snapshots.length,
      snapshots,
    };
  } catch (_) {
    return result;
  }
}

function normalizeZipFileName(fileName) {
  const raw = String(fileName || 'escape-snapshots-archive.zip').trim();
  if (!raw) return 'escape-snapshots-archive.zip';
  return raw.toLowerCase().endsWith('.zip') ? raw : `${raw}.zip`;
}

function sanitizeZipEntryFileName(name, fallback = 'snapshot') {
  const base = String(name || fallback)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return base || String(fallback || 'snapshot');
}

function getEscapeSnapshotZipEntryName(entry, index) {
  const payload = entry && typeof entry === 'object' ? entry.payload : null;
  const escapeLoop = Math.max(1, Number(payload?.escapeLoop) || Number(index) || 1);
  const bestScore = Number(payload?.bestScoreAtSave);
  if (Number.isFinite(bestScore)) {
    return buildEscapeSnapshotFileName(escapeLoop, bestScore);
  }
  return String(entry?.fileName || `snapshot_${String(Math.max(1, Number(index) || 1)).padStart(3, '0')}.json`);
}

function getEscapeSnapshotZipEntryDate(entry) {
  const payloadSavedAt = String(entry?.payload?.savedAt || '').trim();
  if (payloadSavedAt) {
    const parsed = new Date(payloadSavedAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const lastModified = Number(entry?.lastModified);
  if (Number.isFinite(lastModified) && lastModified > 0) {
    const parsed = new Date(lastModified);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

async function buildEscapeSnapshotsZipBlob(archive) {
  const mod = await import('jszip');
  const JSZipCtor = (mod as any)?.default || mod;
  const zip = new JSZipCtor();
  zip.file('archive-metadata.json', `${JSON.stringify({
    exportedAt: archive?.exportedAt,
    format: archive?.format,
    source: archive?.source,
    count: archive?.count,
  }, null, 2)}\n`);

  const snapshots = Array.isArray(archive?.snapshots) ? archive.snapshots : [];
  const snapshotsDir = zip.folder('snapshots');
  for (let i = 0; i < snapshots.length; i++) {
    const entry = snapshots[i] || {};
    const sourceName = sanitizeZipEntryFileName(getEscapeSnapshotZipEntryName(entry, i + 1));
    const zipName = sourceName.toLowerCase().endsWith('.json') ? sourceName : `${sourceName}.json`;
    const zipDate = getEscapeSnapshotZipEntryDate(entry);
    const text = entry?.payload == null
      ? String(entry?.raw ?? '')
      : JSON.stringify(entry.payload, null, 2);
    if (snapshotsDir && typeof snapshotsDir.file === 'function') {
      snapshotsDir.file(zipName, `${text}\n`, { date: zipDate });
    } else {
      zip.file(`snapshots/${zipName}`, `${text}\n`, { date: zipDate });
    }
  }

  return await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

async function downloadEscapeSnapshotsArchiveZip(archive, fileName) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const blob = await buildEscapeSnapshotsZipBlob(archive);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = normalizeZipFileName(fileName);
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  } catch (_) {
    return false;
  }
}

async function exportEscapeSnapshotsArchive(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const baseName = getEscapeSnapshotBaseFileName();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = normalizeZipFileName(source.fileName || `${baseName}_escape_snapshots_${stamp}.zip`);

  const opfsRead = await readAllEscapeSnapshotsFromOpfs();
  const archive = {
    exportedAt: new Date().toISOString(),
    format: 'coopt-escape-snapshots-archive-v1',
    source: opfsRead.source,
    count: Number(opfsRead.count) || 0,
    snapshots: Array.isArray(opfsRead.snapshots) ? opfsRead.snapshots : [],
  };

  if (source.download !== false) {
    await downloadEscapeSnapshotsArchiveZip(archive, fileName);
  }

  return {
    ok: true,
    fileName,
    count: archive.count,
    archive,
  };
}

async function listEscapeSnapshots() {
  const opfsRead = await readAllEscapeSnapshotsFromOpfs();
  return {
    ok: true,
    source: opfsRead.source,
    count: Number(opfsRead.count) || 0,
    files: (Array.isArray(opfsRead.snapshots) ? opfsRead.snapshots : []).map((entry) => ({
      fileName: String(entry?.fileName || ''),
      size: Number(entry?.size) || 0,
      lastModified: Number(entry?.lastModified) || 0,
      escapeLoop: Number(entry?.payload?.escapeLoop),
      loopScore: Number(entry?.payload?.loopScore),
      savedAt: String(entry?.payload?.savedAt || ''),
    })),
  };
}

// Pin the complete prescription, including glass and automatically sized
// apertures. The live editor may still refer to a preview or a rejected probe.
async function verifyFit(model, rows) {
  const fresh = rows.map(row=>({...row,current:null,status:'Pending',score:null,
    _violation:null,_contribution:null}));
  return withMeritContext(()=>withTrialModel(model,async()=>{
    const table = await window.__cooptEvaluateCommittedRequirements(fresh, false, true);
    return checkSavedScore(rows,table);
  }));
}

async function restoreFit(model, rows) {
  if (!saveSystemConfigurationsRaw(structuredClone(model))) throw Error('Cannot restore optimizer snapshot');
  if (rows?.length && window.tableOpticalSystem?.setData)
    await window.tableOpticalSystem.setData(structuredClone(rows));
}

async function runGlobalOptimization(options = {}) {
  const outerOpts = isPlainObject(options) ? { ...options } : {};
  // A mixed search runs on a private prescription with its group controls
  // temporarily removed. Never publish those snapshots or clear the user's
  // ordinary escape archive. Its caller verifies each restored full model.
  const groupRound = typeof outerOpts.__groupRound === 'function' ? outerOpts.__groupRound : null;
  const escapeSnapshotResetOnRun = !groupRound && outerOpts.escapeSnapshotResetOnRun !== false;
  const escapeSnapshotSaveMode = String(outerOpts.escapeSnapshotSaveMode || 'auto').trim().toLowerCase();
  const methodRaw = String(outerOpts.method || 'global-al').trim().toLowerCase();
  const multistart = methodRaw === 'global-search';
  // Auto mode is default. Manual inner/outer loop settings are honored only when explicitly requested.
  const escapeIterationMode = String(
    outerOpts.escapeIterationMode
      ?? outerOpts.escapeGlobalIterationMode
      ?? 'auto'
  ).trim().toLowerCase();
  const useManualEscapeIterations = escapeIterationMode === 'manual';
  
  // Auto-set inner method based on global method if not explicitly specified
  let innerMethodRaw = String(
    outerOpts.escapeInnerMethod
      || outerOpts.globalInnerMethod
      || outerOpts.escapeLocalMethod
      || (methodRaw === 'global-lm' ? 'lm' : methodRaw === 'global-sqp' ? 'kkt-sqp' : 'kkt')
  ).trim().toLowerCase();
  
  const innerMethod = multistart ? 'kkt-sqp' : innerMethodRaw === 'cd' || innerMethodRaw === 'lm' || innerMethodRaw === 'kkt' || innerMethodRaw === 'kkt-sqp'
    ? innerMethodRaw
    : 'kkt';
  const targetIterations = Number.isFinite(Number(outerOpts.maxIterations))
    ? Math.max(1, Math.floor(Number(outerOpts.maxIterations)))
    : 24;
  const configuredOuterLoops = Number.isFinite(Number(outerOpts.escapeGlobalMaxRestarts))
    ? Math.max(1, Math.floor(Number(outerOpts.escapeGlobalMaxRestarts)))
    : 2;
  const activeCfgForEscape = getActiveConfigRef(loadSystemConfigurationsRaw());
  const escapeVariableCount = Math.max(0, captureEscapeVariableState(activeCfgForEscape).length);
  const autoInnerIterationsByBudget = Math.max(1, Math.ceil(targetIterations / Math.max(1, configuredOuterLoops)));
  const autoInnerIterationsByVariables = escapeVariableCount > 0
    ? Math.ceil(escapeVariableCount * 1.5)
    : 0;
  const innerIterationsDefault = Math.max(
    1,
    Math.min(targetIterations, Math.max(autoInnerIterationsByBudget, autoInnerIterationsByVariables))
  );
  const innerIterations = useManualEscapeIterations && Number.isFinite(Number(outerOpts.escapeGlobalLocalIterations))
    ? Math.max(1, Math.floor(Number(outerOpts.escapeGlobalLocalIterations)))
    : outerOpts.escapeGlobalUseTotalIterationBudget === true ? innerIterationsDefault : targetIterations;
  const useTotalIterationBudget = (() => {
    if (outerOpts.escapeGlobalUseTotalIterationBudget === true) return true;
    if (outerOpts.escapeGlobalUseTotalIterationBudget === false) return false;
    // Treat Max Iterations as a per-Escape inner budget so Global keeps
    // progressing through every configured Escape loop instead of stopping
    // at Escape 1 once the first inner run consumes the whole budget.
    return false;
  })();
  const plannedTotalIterations = useTotalIterationBudget
    ? targetIterations
    : Math.max(1, innerIterations * Math.max(1, configuredOuterLoops));
  // Escape count follows configured outer loops strictly.
  const outerLoops = Math.max(1, configuredOuterLoops);
  const escapeWidth = clampEscapePositive(outerOpts.escapeFunctionWidth ?? outerOpts.escapeGlobalWidth, 0.75);
  const escapeHeightFactor = clampEscapePositive(outerOpts.escapeFunctionHeight ?? outerOpts.escapeGlobalHeight, 4);
  const escapeHeightFloor = clampEscapePositive(outerOpts.escapeFunctionHeightFloor ?? outerOpts.escapeGlobalHeightFloor, 1);
  const minima = multistart ? [] : normalizeEscapeMinima(outerOpts.__escapeGlobalMinima);
  const progress = typeof outerOpts.onProgress === 'function' ? outerOpts.onProgress : null;
  const shouldStop = typeof outerOpts.shouldStop === 'function' ? outerOpts.shouldStop : null;
  await preloadOptimizerWasmBridge();
  const Search = getEscapeSearch();
  if (!Search) throw new Error('Escape search requires the co-opt Rust solver');
  const starts = multistart ? new GlobalStarts(getOptimizerLoop(),outerOpts.searchSeed,outerOpts.searchSpan) : null;
  const rounds = [];
  let winningRound = 0;
  const search = new Search(outerLoops, innerIterations, useTotalIterationBudget ? targetIterations : 0);
  try {
    let readPoint = null;
    let interrupted = false;
    for (const seed of minima) {
      if (!search.remember(Float64Array.from(seed.center), Float64Array.from(seed.scales),
          seed.width, seed.height, 1, seed.height)) throw new Error('Invalid escape seed');
    }
    const makeInnerOpts = (escapeMinima, iterBudget, onProgressProxy) => ({
      ...outerOpts,
      method: innerMethod,
      maxIterations: Math.max(1, Math.floor(Number(iterBudget) || innerIterations)),
      onProgress: typeof onProgressProxy === 'function' ? onProgressProxy : outerOpts.onProgress,
      forceNative: outerOpts.forceNative === undefined ? true : !!outerOpts.forceNative,
      kktUseWasmPilotOptimizer: outerOpts.kktUseWasmPilotOptimizer !== false,
      kktUseMatrixFreeCore: outerOpts.kktUseMatrixFreeCore !== false,
      kktMatrixFreePriority: outerOpts.kktMatrixFreePriority === undefined ? true : !!outerOpts.kktMatrixFreePriority,
      __escapeSearch: search,
      __globalStarts: starts,
      __registerEscapePoint: read => { readPoint = read; },
      __escapeGlobalMinima: escapeMinima,
      __escapeGlobalDepth: Number(outerOpts.__escapeGlobalDepth || 0) + 1
    });

    let bestResult = null;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestSystemConfigSnapshot = null;
    let bestOpticalSystemRowsSnapshot = null;
    const original = groupRound ? null : structuredClone(loadSystemConfigurationsRaw());
    const originalRows = original && structuredClone(primaryTraceRows(getActiveConfigRef(original)) ?? outerOpts.opticalSystemRows);
    let rejectedFit = null;
    let totalIterations = 0;

    // Start each Global(Escape) run from a clean snapshot set to avoid mixing old files.
    if (escapeSnapshotResetOnRun) {
      try {
        await clearEscapeSnapshotsInOpfs();
      } catch (_) {}
    }

    for (let loopIndex = 0; ; loopIndex++) {
      const stopped = !!shouldStop?.();
      const iterBudget = search.next_budget(stopped);
      if (iterBudget <= 0) { interrupted ||= stopped; break; }
      readPoint = null;

      // Keep the inner solver's iteration index intact for API consumers.
      // Earlier rounds may stop short of their budget. Count only completed work.
      const escapeProgress = {
        offset: totalIterations, limit: plannedTotalIterations,
        committedBest: Number.isFinite(bestScore) ? bestScore : undefined
      };
      if (progress) {
        try {
          progress({
            phase: loopIndex === 0 ? 'escape-start' : 'escape-restart',
            iter: loopIndex,
            escapeProgress,
            current: Number.isFinite(bestScore) ? bestScore : Number.NaN,
            best: Number.isFinite(bestScore) ? bestScore : Number.NaN,
            method: methodRaw,
            escapeLoop: loopIndex + 1,
            escapeLoops: outerLoops,
            maxIterations: plannedTotalIterations,
            accepted: false
          });
        } catch (_) {}
      }

      // Progress events can describe a rejected probe. Compare only the
      // persisted winner of each round, without its artificial escape penalty.
      const reportInner = progress ? event => progress({
        ...event, escapeProgress, escapeLoop: loopIndex + 1, escapeLoops: outerLoops
      }) : null;
      // A later fit may have changed a glass choice as well as geometry.
      // Restore the measured incumbent before taking its next start.
      if (starts && bestSystemConfigSnapshot) {
        saveSystemConfigurationsRaw(JSON.parse(JSON.stringify(bestSystemConfigSnapshot)));
        const table = typeof window==='undefined' ? null : window.tableOpticalSystem;
        if (!groupRound && table?.setData && bestOpticalSystemRowsSnapshot?.length)
          await table.setData(JSON.parse(JSON.stringify(bestOpticalSystemRowsSnapshot)));
      }
      const result = await runOptimizationMVP(makeInnerOpts(minima, iterBudget, reportInner));
      interrupted ||= !!result?.aborted;
      const innerProfile = outerOpts.profile ? getLastOptimizeProfile() : null;
      if (innerProfile?.counts) innerProfile.counts[starts ? 'rustGlobalRounds' : 'rustEscapeRounds'] = loopIndex + 1;
      const consumed = Number.isFinite(Number(result?.iterations))
        ? Math.max(0, Math.floor(Number(result.iterations)))
        : 0;
      totalIterations += consumed;
      let rawScore = result?.rawRequirementScore;
      const savedRows=outerOpts.systemRequirementsRows;
      const evaluateSaved=typeof window==='undefined' ? null : (window as any).__cooptEvaluateCommittedRequirements;
      if (groupRound && result?.ok && !interrupted) {
        const verified=await groupRound(result,{
          round:loopIndex+1,iterations:consumed,start:starts?.summary,penalty:result.escapePenalty,
          minima:minima.length,
        });
        rawScore=verified.score;
        result.feasible=verified.feasible;
        result.violationScore=verified.violation;
        if (!saveSystemConfigurationsRaw(result.systemConfigSnapshot)) throw Error('Cannot restore group round');
      } else if (!groupRound && result?.ok && Array.isArray(savedRows)
          && requirementTableScore(savedRows).reqCount && evaluateSaved) {
        const measured = await verifyFit(result.systemConfigSnapshot ?? loadSystemConfigurationsRaw(),savedRows);
        if (measured.failed.length) {
          // A failed optical evaluation belongs to this start only. Consume
          // its budget, but never archive, rank or seed from an unscored fit.
          search.complete(consumed,Infinity,interrupted);
          rounds.push({round:loopIndex+1,iterations:consumed,score:NaN,
            failed:measured.failed,aborted:interrupted,start:starts?.summary});
          rejectedFit = {variables:result.variables,failed:measured.failed};
          if (starts) starts.reject();
          await restoreFit(bestSystemConfigSnapshot ?? original,bestOpticalSystemRowsSnapshot ?? originalRows);
          if (!starts || interrupted || shouldStop?.()) break;
          continue;
        }
        result.verifiedFit = measured;
        if (outerOpts.kktRequirementsAsConstraints && measured.unmet.length) result.feasible = false;
        rawScore=result.rawRequirementScore=measured.score;
        if (innerProfile?.counts) innerProfile.counts.escapeVerifiedRows=measured.reqCount;
      }
      const actualScore = Number.isFinite(rawScore) ? rawScore : await readCurrentRequirementScoreForEscapeSearch();
      const candidateScore = Number.isFinite(actualScore) ? actualScore : Number(result?.objectiveScore ?? result?.best);
      const escapeLoopExternalBestScore = candidateScore;
      // Complete each round for the iteration budget. A smaller raw score
      // cannot displace a feasible lens when AL or SQP enforces hard limits.
      let improves = search.complete(consumed,candidateScore,interrupted || !result?.ok);
      if ((groupRound || innerMethod === 'kkt' || innerMethod === 'kkt-sqp') && outerOpts.kktRequirementsAsConstraints && bestResult?.ok) {
        const feasible = result?.feasible === true, previous = bestResult.feasible === true;
        const violation = result?.violationScore ?? Infinity;
        const previousViolation = bestResult.violationScore ?? Infinity;
        improves = Number.isFinite(candidateScore) && (feasible !== previous ? feasible
          : !feasible && violation !== previousViolation ? violation < previousViolation : candidateScore < bestScore);
      }
      if (interrupted && bestResult?.ok) improves=false;
      if (result?.ok && improves) winningRound=loopIndex+1;
      if (result?.ok) rounds.push({round:loopIndex+1,iterations:consumed,score:candidateScore,
        feasible:result?.feasible,aborted:interrupted, start:starts?.summary});
      if (innerProfile?.counts) {
        innerProfile.counts.escapeRawScore = candidateScore;
        innerProfile.counts.escapeBestRawScore = improves ? candidateScore : bestScore;
      }
      const escapeLoopBestScore = (() => {
        const byEscapeBest = Number(result?.best);
        if (Number.isFinite(byEscapeBest)) return byEscapeBest;
        const byObjective = Number(result?.objectiveScore);
        if (Number.isFinite(byObjective)) return byObjective;
        return Number(candidateScore);
      })();

      // Persist a JSON snapshot for each standalone escape iteration.
      if (!groupRound) try {
        const snapshotSystemConfig = loadSystemConfigurationsRaw();
        const snapshotRows = (() => {
          try {
            if (typeof window !== 'undefined' && typeof window.getOpticalSystemRows === 'function') {
              const rows = window.getOpticalSystemRows(window.tableOpticalSystem);
              return Array.isArray(rows) ? JSON.parse(JSON.stringify(rows)) : [];
            }
          } catch (_) {}
          return [];
        })();
        const baseSystemConfig = (snapshotSystemConfig && typeof snapshotSystemConfig === 'object')
          ? (() => {
              try { return JSON.parse(JSON.stringify(snapshotSystemConfig)); } catch (_) { return snapshotSystemConfig; }
            })()
          : {};

        const activeConfig = (() => {
          try {
            const cfgs = Array.isArray((baseSystemConfig as any)?.configurations)
              ? (baseSystemConfig as any).configurations
              : [];
            const activeId = (baseSystemConfig as any)?.activeConfigId;
            return cfgs.find((c: any) => String(c?.id ?? '') === String(activeId ?? '')) || cfgs[0] || null;
          } catch (_) {
            return null;
          }
        })();

        // Save as a normal loadable design JSON (top-level configurations),
        // and keep escape-search metadata as extra fields.
        const payload = {
          ...(baseSystemConfig as any),
          savedAt: new Date().toISOString(),
          optimizer: starts ? 'global-search' : 'global-escape',
          escapeLoop: loopIndex + 1,
          escapeLoops: outerLoops,
          loopScore: Number.isFinite(candidateScore) ? candidateScore : null,
          bestScoreAtSave: Number.isFinite(escapeLoopExternalBestScore) ? escapeLoopExternalBestScore : null,
          bestInternalScoreAtSave: Number.isFinite(escapeLoopBestScore) ? escapeLoopBestScore : null,
          globalBestAtSave: improves ? candidateScore : Number.isFinite(bestScore) ? bestScore : null,
          feasible: result?.feasible,
          search: starts ? {...starts.summary,winningRound} : {penalty:result?.escapePenalty ?? 0, objective:result?.unpenalizedCost,
            departed:(innerProfile?.counts?.escapeDeparturesTraced ?? 0)>0},
          innerMethod,
          maxIterations: plannedTotalIterations,
          totalIterations,
          opticalSystemRowsSnapshot: snapshotRows,
          source: Array.isArray((baseSystemConfig as any)?.source)
            ? (baseSystemConfig as any).source
            : (Array.isArray(activeConfig?.source) ? activeConfig.source : []),
          object: Array.isArray((baseSystemConfig as any)?.object)
            ? (baseSystemConfig as any).object
            : (Array.isArray(activeConfig?.object) ? activeConfig.object : []),
        };
        const fileName = buildEscapeSnapshotFileName(loopIndex + 1, escapeLoopExternalBestScore);
        await persistEscapeSnapshotJson(payload, fileName, escapeSnapshotSaveMode);
      } catch (_) {}

      if (!bestResult || (result?.ok && improves)) {
        bestResult = result;
        bestScore = Number.isFinite(candidateScore) ? candidateScore : Infinity;
        bestSystemConfigSnapshot = (() => {
          const fromResult = result?.systemConfigSnapshot;
          if (fromResult && typeof fromResult === 'object') {
            try { return JSON.parse(JSON.stringify(fromResult)); } catch (_) { return fromResult; }
          }
          try {
            return JSON.parse(JSON.stringify(loadSystemConfigurationsRaw()));
          } catch (_) {
            return null;
          }
        })();
        bestOpticalSystemRowsSnapshot = (() => {
          const fromResult = result?.opticalSystemRowsSnapshot;
          if (Array.isArray(fromResult) && fromResult.length > 0) {
            try { return JSON.parse(JSON.stringify(fromResult)); } catch (_) { return fromResult; }
          }
          try {
            if (typeof window !== 'undefined' && typeof window.getOpticalSystemRows === 'function') {
              const rows = window.getOpticalSystemRows(window.tableOpticalSystem);
              return Array.isArray(rows) ? JSON.parse(JSON.stringify(rows)) : [];
            }
          } catch (_) {}
          return [];
        })();
      }

      if (interrupted || !result?.ok || !consumed || shouldStop?.()) break;
      if (!search.next_budget(false)) break;
      const variableState = readPoint?.() ?? captureEscapeVariableState(getActiveConfigRef(loadSystemConfigurationsRaw()));
      if (!variableState.length) break;
      const center = variableState.map(entry => entry.value);
      if (starts) {
        starts.finish(center,improves);
        continue;
      }
      const scales = variableState.map(entry => clampEscapePositive(entry.scale, 1));
      // Height is a fraction of the unpenalized sum of squares. The
      // displayed mean RMS has different dimensions and field count.
      const raw = Number.isFinite(result?.unpenalizedCost) ? result.unpenalizedCost : candidateScore;
      if (!search.remember(Float64Array.from(center), Float64Array.from(scales),
          escapeWidth, raw, escapeHeightFactor, escapeHeightFloor)) throw new Error('Invalid escape minimum');
      minima.push({center, scales, ids: variableState.map(entry => entry.id), width: escapeWidth,
        height: Math.max(escapeHeightFloor, Math.abs(raw) * escapeHeightFactor), label: 'escape-' + (loopIndex + 1)});
    }

    if (bestSystemConfigSnapshot) {
      try {
        saveSystemConfigurationsRaw(bestSystemConfigSnapshot);
      } catch (_) {}
    }

    if (!groupRound && Array.isArray(bestOpticalSystemRowsSnapshot) && bestOpticalSystemRowsSnapshot.length > 0) {
      try {
        const table = (typeof window !== 'undefined') ? window.tableOpticalSystem : null;
        if (table && typeof table.setData === 'function') {
          await table.setData(bestOpticalSystemRowsSnapshot);
        }
      } catch (_) {}
    }

    if (!bestResult && rejectedFit) {
      // All attempts failed. The public return value must describe the
      // restored design, never the last unmeasurable trial.
      const initial = await verifyFit(original,outerOpts.systemRequirementsRows);
      return {ok:Number.isFinite(initial.score),method:'global',innerMethod,aborted:interrupted,
        rounds,winningRound:0,iterations:totalIterations,variables:rejectedFit.variables,
        systemConfigSnapshot:original,opticalSystemRowsSnapshot:originalRows,
        best:initial.score,objectiveScore:initial.score,rawRequirementScore:initial.score,
        termination:'retained-start',noVerifiedFit:true,verifiedFit:initial,
        failed:rejectedFit.failed,reason:'No verified fit: '+rejectedFit.failed.join(', ')};
    }
    const base = bestResult && typeof bestResult === 'object' ? { ...bestResult } : {};
    return {
      ...base,
      ok: !!bestResult?.ok,
      aborted: interrupted || !!bestResult?.aborted,
      method: 'global',
      globalMethod: starts ? 'multistart' : 'escape',
      rounds, winningRound,
      innerMethod,
      iterations: useTotalIterationBudget
        ? Math.max(0, Math.min(totalIterations, targetIterations))
        : Math.max(0, totalIterations),
      best: Number.isFinite(bestScore) ? bestScore : Number(base?.best ?? Number.NaN),
      objectiveScore: Number.isFinite(bestScore) ? bestScore : Number(base?.objectiveScore ?? Number.NaN),
      escapeMinimaCount: minima.length,
      systemConfigSnapshot: bestSystemConfigSnapshot || base?.systemConfigSnapshot,
      opticalSystemRowsSnapshot: Array.isArray(bestOpticalSystemRowsSnapshot)
        ? bestOpticalSystemRowsSnapshot
        : base?.opticalSystemRowsSnapshot
    };
  } finally {
    search?.free();
  }
}

/**
 * Run the selected optimizer on the active configuration.
 * protectScore compares saved merit at the GUI boundary. Set to false
 * to allow a higher merit only when all outstanding hard limits are met.
 *
 * @param {{
 *   protectScore?: boolean,
 *   runUntilStopped?: boolean,
 *   maxIterations?: number,
 *   stepFraction?: number,
 *   minStep?: number,
 *   stepDecay?: number,
 *   stallLimit?: number,
 *   logEvery?: number
 * }=} options
 * @returns {{ ok: boolean, before?: number, best?: number, iterations?: number, variables?: number, reason?: string }}
 */
export async function runOptimizationMVP(options = {}) {
  // Compare once at the GUI boundary, never inside an AL/SQP iteration,
  // escape restart, or discrete-group solve. Group search has its own verifier.
  const rows = options?.systemRequirementsRows;
  if (typeof options?.protectScore !== 'boolean' || !Array.isArray(rows)
      || !requirementTableScore(rows).reqCount || typeof window==='undefined'
      || !window.__cooptEvaluateCommittedRequirements) return solveMVP(options);
  const initial = structuredClone(loadSystemConfigurationsRaw());
  if (!initial || initial.configurations?.some(c=>c.discreteGroups?.some(g=>g.enabled))) {
    return solveMVP({...options,protectScore:undefined});
  }
  const initialRows = structuredClone(primaryTraceRows(getActiveConfigRef(initial)) ?? options.opticalSystemRows);
  const before = await verifyFit(initial, rows);
  const result = await solveMVP({...options,protectScore:undefined});
  if ((!result?.ok && !result?.noVerifiedFit) || result.termination==='no-feasible-step') return result;
  const after = result.verifiedFit ?? await verifyFit(result.systemConfigSnapshot ?? loadSystemConfigurationsRaw(),rows);
  const hard = !!options.kktRequirementsAsConstraints;
  const rejection = result.noVerifiedFit ? 'unverified' : rejectFit(before,after,hard,options.protectScore);
  if (!rejection) return result;

  await restoreFit(initial,initialRows);
  return {...result,systemConfigSnapshot:initial,opticalSystemRowsSnapshot:initialRows,
    winningRound:0,termination:'retained-start',retainedStart:{reason:rejection,before,after},
    feasible:Number.isFinite(before.score) && (!hard || !before.unmet.length),
    best:before.score,objectiveScore:before.score,rawRequirementScore:before.score,
    verifiedFit:before};
}

async function solveMVP(options = {}) {

  const opts = isPlainObject(options) ? options : {};
  const configuredRayGridSize = loadOptimizeRayGridSize();
  const configuredSpotRayCount = Number.isFinite(Number(opts.spotRayCountFast))
    ? Math.max(1, Math.floor(Number(opts.spotRayCountFast)))
    : optimizeRayCountFromGridSize(configuredRayGridSize);
  const configuredMtfSamplingSize = Number.isFinite(Number(opts.mtfSamplingSizeFast))
    ? Math.max(16, Math.min(4096, Math.floor(Number(opts.mtfSamplingSizeFast))))
    : Math.max(16, configuredRayGridSize);
  const optsWithSpeedPreset = {
    ...opts,
    spotRayCountFast: configuredSpotRayCount,
    mtfSamplingSizeFast: configuredMtfSamplingSize,
    systemRequirementsRows: Array.isArray(opts.systemRequirementsRows)
      ? applyOptimizerRequirementSampling(opts.systemRequirementsRows, configuredSpotRayCount, configuredMtfSamplingSize)
      : opts.systemRequirementsRows,
    forceNative: opts.forceNative === undefined ? true : !!opts.forceNative,
    kktUseWasmPilotOptimizer: opts.kktUseWasmPilotOptimizer !== false,
    kktUseMatrixFreeCore: opts.kktUseMatrixFreeCore !== false,
    kktMatrixFreePriority: opts.kktMatrixFreePriority === undefined ? true : !!opts.kktMatrixFreePriority,
  };
  if (groupSearchInProgress() && !opts.__groupFit) throw Error('Group search already running');
  const systemConfigForRoute = loadSystemConfigurationsRaw();
  if (systemConfigForRoute?.configurations?.some(c=>c.discreteGroups?.some(g=>g.enabled))) {
    const result=await runDiscreteSearch(systemConfigForRoute,opts,runOptimizationMVP);
    if (result.feasible && !saveSystemConfigurationsRaw(result.systemConfigSnapshot))
      throw Error('離散変数グループの最良候補を保存できません。 / Could not store the best group assignment');
    return result;
  }
  const activeCfgForRoute = getActiveConfigRef(systemConfigForRoute);
  const activeRequirementRows = getActiveRequirementRowsForOptimizer(optsWithSpeedPreset);
  const surfaceConfigs = (systemConfigForRoute?.configurations ?? []).filter(c =>
    (primaryTraceRows(c) ?? c?.opticalSystem)?.some(usesSurfaceTrace));
  const hasFreeform = surfaceConfigs.length > 0;
  // This affects spot routing and rejection of untraceable trial steps.
  // Restrictions on other freeform operands apply only to actual new shapes.
  const commonSpots = hasFreeform || (activeRequirementRows.some(r=>r.enabled!==false &&
    ['SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT','SPOT_SIZE_CURRENT'].includes(r.operand)) &&
    systemConfigForRoute?.configurations?.some(c=>usesSurfaceSpot(primaryTraceRows(c) ?? c.opticalSystem,c.object)));
  // A blocked real-ray candidate can be backtracked even on a conventional
  // prescription with no spot operand. Invalid input is never a rejected probe.
  const realRayTrials = activeRequirementRows.some(r=>r.enabled!==false && (r.operand==='REAY' || r.operand==='ENPD_REAL') && Number(r.weight??1)>0);
  const wavefrontTrials = activeRequirementRows.some(r=>r.enabled!==false && usesWavefrontReference(r.operand));
  const physicalTrials = activeRequirementRows.some(r=>r.enabled!==false && isPhysicalMetric(r.operand));
  const hasDiscrete = !!systemConfigForRoute?.configurations?.some(hasAllowedLensValues);
  const untraceableTrial = (error:unknown) => {
    const code=(error as {diagnostic?:{code?:string}})?.diagnostic?.code;
    // A trial prescription may lose an axial intersection. Backtrack on
    // optical failures only. Malformed inputs and backend errors must surface.
    if (wavefrontTrials && /\b(?:CHIEF_(?:STOP_AIM|STOP_TRACE|IMAGE_TRACE|TRACE)|EXIT_PUPIL_(?:PARALLEL|AT_INFINITY|SKEW|NONFINITE|SPHERE_MISS|EMPTY|ZERO_RADIUS))\b/.test(String(error))) return true;
    if (physicalTrials && code==='PHYSICAL_METRIC_UNAVAILABLE') return true;
    return (commonSpots || realRayTrials || hasDiscrete) && (rejectedSpotTrial(error) ||
      ((realRayTrials || hasDiscrete) && (code==='BLOCKED_RAY' || code==='RAY_MISSED')));
  };
  if (hasFreeform) {
    // The shared solver calls the full surface kernel for each candidate.
    // Never pass a versioned row to an optimizer that only knows a radius.
    const supported = new Set<string>([...primaryMetricKeys, ...physicalKeys, ...zoneKeys, 'HFOV', 'REAY', 'ENPD_REAL', 'REQMATH', 'SPOT_SIZE_ANNULAR',
      'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT', 'THIC', 'SDIST', 'CTCT']);
    const unsupported = activeRequirementRows.filter(r => r?.enabled !== false && Number(r?.weight ?? 1)>0 &&
      (r.configId == null || r.configId === '' || surfaceConfigs.some(c => String(c.id)===String(r.configId)) ||
        !systemConfigForRoute.configurations.some(c => String(c.id)===String(r.configId))) &&
      !supported.has(String(r?.operand ?? '').trim().toUpperCase()));
    if (unsupported.length) throw new Error('自由曲面で未対応の評価項目 / Unsupported freeform operands: ' +
      [...new Set(unsupported.map(r => r.operand))].join(', '));
  }
  const methodRaw = String(opts.method || (hasDiscrete ? 'kkt-sqp' : '')).trim().toLowerCase();
  // Only these solvers project and measure the complete candidate before
  // accepting it. A whole-run shortcut could silently bypass the list.
  if (hasDiscrete && !['kkt-sqp','sqp','sqp-kkt','kkt','al','al-gn','augmentedlagrangian','augmented-lagrangian'].includes(methodRaw))
    return {ok:false,reason:'許容値リストを使う場合は KKT-SQP または AL-GN を選んでください。 / Allowed values require KKT-SQP or AL-GN.'};
  const escapeGlobalDepth = Number(optsWithSpeedPreset.__escapeGlobalDepth || 0);
  if (escapeGlobalDepth <= 0 && (methodRaw === 'global' || methodRaw === 'escape' || methodRaw === 'escapefunction' || methodRaw === 'global-al' || methodRaw === 'global-search' || methodRaw === 'global-sqp' || methodRaw === 'global-lm')) {
    // Only local iterations may override pupil sampling. Compare every
    // completed round at the grid saved on each evaluation row.
    return runGlobalOptimization({...optsWithSpeedPreset,
      systemRequirementsRows:opts.systemRequirementsRows ?? systemConfigForRoute?.systemRequirements});
  }
  const kktUseWasmPilotOptimizer = optsWithSpeedPreset?.kktUseWasmPilotOptimizer !== false;
  const categoricalMaterialVarsForRoute = activeCfgForRoute
    ? getCategoricalMaterialVariables(activeCfgForRoute)
    : [];
  const requestedMethod = methodRaw === 'slsqp' ? 'slsqp' : (methodRaw === 'kkt-sqp' || methodRaw === 'sqp' || methodRaw === 'sqp-kkt')
    ? 'kkt-sqp'
    : (methodRaw === 'kkt' || methodRaw === 'al' || methodRaw === 'al-gn' || methodRaw === 'augmentedlagrangian' || methodRaw === 'augmented-lagrangian')
    ? 'kkt'
    : (methodRaw === 'global-al' || methodRaw === 'global' || methodRaw === 'escape' || methodRaw === 'escapefunction')
    ? 'global-al'
    : methodRaw === 'global-lm' || methodRaw === 'global-sqp' || methodRaw === 'global-search'
    ? methodRaw
    : (methodRaw === 'cd' || methodRaw === 'coordinatedescent')
    ? 'cd'
    : 'lm';
  const coupledQconMultiStartDepth = Math.max(0, Math.floor(Number(optsWithSpeedPreset.__coupledQconMultiStartDepth) || 0));
  const numericRouteVars = activeCfgForRoute
    ? listDesignVariables(activeCfgForRoute).filter(entry => Number.isFinite(Number(entry?.value)))
    : [];
  const qconRouteVars = numericRouteVars.filter(entry => {
    const block = findPrescriptionParameter(activeCfgForRoute,entry.id)?.row;
    return isQconCoefficientVariable(block, entry?.key);
  });
  const hasSpotAnnularAllRequirement = activeRequirementRows.some(row => {
    const enabled = row?.enabled === undefined || row?.enabled === null ? true : !!row.enabled;
    return enabled
      && Number(row?.weight ?? 1) > 0
      && String(row?.operand ?? '').trim().toUpperCase() === 'SPOT_SIZE_ANNULAR'
      && String(row?.fieldScope ?? '').trim().toUpperCase() === 'ALL';
  });
  const shouldRunCoupledQconMultiStart = !hasDiscrete && requestedMethod === 'kkt-sqp'
    && coupledQconMultiStartDepth === 0
    && optsWithSpeedPreset.kktCoupledQconMultiStart === true
    && hasSpotAnnularAllRequirement
    && qconRouteVars.length > 1
    && qconRouteVars.length === numericRouteVars.length;

  if (shouldRunCoupledQconMultiStart) {
    const baselineSystemConfig = JSON.parse(JSON.stringify(systemConfigForRoute));
    const multiStartProgress = typeof optsWithSpeedPreset.onProgress === 'function'
      ? optsWithSpeedPreset.onProgress
      : null;
    const multiStartStartedAt = Date.now();
    const localIterations = Number.isFinite(Number(optsWithSpeedPreset.kktCoupledQconLocalIterations))
      ? Math.max(1, Math.floor(Number(optsWithSpeedPreset.kktCoupledQconLocalIterations)))
      : 2;
    let bestCandidateScore = Number.POSITIVE_INFINITY;
    let bestCandidateSystemConfig = baselineSystemConfig;
    const candidateDirections: number[][] = [[]];
    for (let mode = 0; mode < qconRouteVars.length; mode++) {
      const direction = qconRouteVars.map((_, order) => (
        Math.cos(Math.PI * (order + 0.5) * mode / qconRouteVars.length)
      ));
      const norm = Math.max(...direction.map(value => Math.abs(value)), 1e-12);
      candidateDirections.push(direction.map(value => value / norm));
      candidateDirections.push(direction.map(value => -value / norm));
    }

    for (let candidateIndex = 0; candidateIndex < candidateDirections.length; candidateIndex++) {
      const direction = candidateDirections[candidateIndex];
      if (__optimizerStopRequested) {
        saveSystemConfigurationsRaw(baselineSystemConfig);
        return { ok: true, aborted: true, reason: 'stopped-during-coupled-qcon-multi-start' };
      }
      if (multiStartProgress) {
        try {
          multiStartProgress({
            phase: 'initializing',
            method: requestedMethod,
            initialization: 'coupled-qcon-multi-start',
            candidate: candidateIndex + 1,
            candidates: candidateDirections.length,
            status: 'start',
            elapsedMs: Date.now() - multiStartStartedAt,
            best: bestCandidateScore,
          });
        } catch (_) {}
      }
      const candidateSystemConfig = JSON.parse(JSON.stringify(baselineSystemConfig));
      const candidateActiveConfig = getActiveConfigRef(candidateSystemConfig);
      if (direction.length === qconRouteVars.length) {
        for (let index = 0; index < qconRouteVars.length; index++) {
          const variable = qconRouteVars[index];
          const block = findPrescriptionParameter(candidateActiveConfig,variable.id)?.row;
          const amplitude = defaultScaleForSurfaceField(block, variable?.key);
          setDesignVariableValue(candidateActiveConfig, variable.id, Number(variable.value) + direction[index] * amplitude);
        }
      }
      saveSystemConfigurationsRaw(candidateSystemConfig);
      const candidateResult = await runOptimizationMVP({
        ...optsWithSpeedPreset,
        __coupledQconMultiStartDepth: coupledQconMultiStartDepth + 1,
        __disableKktNoImproveFallback: true,
        maxIterations: localIterations,
        kktInitProbe: false,
        onProgress: multiStartProgress
          ? (event) => {
              if (String(event?.phase ?? '').trim().toLowerCase() !== 'iter') return;
              try {
                multiStartProgress({
                  phase: 'initializing',
                  method: requestedMethod,
                  initialization: 'coupled-qcon-multi-start',
                  candidate: candidateIndex + 1,
                  candidates: candidateDirections.length,
                  status: 'progress',
                  localIteration: Math.max(1, Math.floor(Number(event?.iter) || 0) + 1),
                  localIterations,
                  elapsedMs: Date.now() - multiStartStartedAt,
                  best: bestCandidateScore,
                });
              } catch (_) {}
            }
          : undefined,
        onProgressKKT: undefined,
      });
      if (candidateResult?.aborted) {
        saveSystemConfigurationsRaw(baselineSystemConfig);
        return candidateResult;
      }
      const candidateScore = Number(candidateResult?.best ?? candidateResult?.objectiveScore);
      if (Number.isFinite(candidateScore) && candidateScore < bestCandidateScore) {
        bestCandidateScore = candidateScore;
        bestCandidateSystemConfig = JSON.parse(JSON.stringify(loadSystemConfigurationsRaw()));
      }
      if (multiStartProgress) {
        try {
          multiStartProgress({
            phase: 'initializing',
            method: requestedMethod,
            initialization: 'coupled-qcon-multi-start',
            candidate: candidateIndex + 1,
            candidates: candidateDirections.length,
            status: 'done',
            elapsedMs: Date.now() - multiStartStartedAt,
            best: bestCandidateScore,
          });
        } catch (_) {}
      }
    }

    saveSystemConfigurationsRaw(bestCandidateSystemConfig);
    return runOptimizationMVP({
      ...optsWithSpeedPreset,
      __coupledQconMultiStartDepth: coupledQconMultiStartDepth + 1,
    });
  }
  const unsupportedNativeOperands = findUnsupportedNativeRequirementOperands(
    activeRequirementRows
  );
  const hasHeavyAsyncRequirementOperands = requestedMethod === 'slsqp' || hasDiscrete || hasAsyncPreferredRequirementOperands(activeRequirementRows);
  const effectiveMethod = requestedMethod;
  const effectiveOpts = optsWithSpeedPreset;
  // A whole-run shortcut cannot observe the outer search's additional residuals.
  const canAttemptNativeRoute = !wavefrontTrials && !hasDiscrete && !escapeGlobalDepth && effectiveMethod !== 'kkt-sqp' && effectiveMethod !== 'slsqp' && hasOpticalHost() && effectiveOpts.forceTs !== true;
  // Never route a requirement set containing an unsupported operand to the
  // native optimizer.  `forceNative` used to bypass this guard; unsupported
  // operands then became a constant invalid-operand penalty, so KKT could
  // report apparent progress without ever optimizing (for example) MTFT/MTFS.
  // Keep the native fast path for fully supported sets, and use the Web/WASM
  // optimizer whenever the complete merit function cannot be evaluated here.
  // The desktop step optimizes one sequential row table. Coupled solves and
  // placements use the shared evaluator so each trial updates the whole model.
  const groups = activeCfgForRoute?.opticalSubsystems ?? [];
  const primary = groups.find(g => g.id === 'sequential' && g.source === 'rows');
  const supportsNativePrescription = !hasFreeform && canAttemptNativeRoute && primary && groups.length === 1
    && systemConfigForRoute.configurations.length === 1 && !activeCfgForRoute.scenarios?.length
    && !activeCfgForRoute.opticalSurfaces?.length && !listAssemblyDesignVariables(activeCfgForRoute).length
    && !hasAutoRadii(primary.rows)
        && !primary.rows.some(r => Object.values(r.lensCellControls ?? {}).some(c => c.mode === 'S'))
    && numericRouteVars.every(v => /^(radius|thickness|conic|coef[0-9]+)$/.test(v.key));
  const shouldPreferNativeRoute = supportsNativePrescription
    && unsupportedNativeOperands.length === 0
    && categoricalMaterialVarsForRoute.length === 0
    && (effectiveOpts.forceNative === true || effectiveOpts.preferNative === true);

  if (hasOpticalHost() && effectiveOpts.forceTs !== true && unsupportedNativeOperands.length > 0) {
    try {
      console.warn('[OptimizerMVP] Falling back to TS optimizer because native optimizer does not support some active requirement operands.', {
        unsupportedOperands: unsupportedNativeOperands,
      });
    } catch (_) {}
  }

  if (hasOpticalHost() && effectiveOpts.forceTs !== true && categoricalMaterialVarsForRoute.length > 0) {
    try {
      console.warn('[OptimizerMVP] Falling back to TS optimizer because active design variables include categorical material(V) entries that native optimization does not optimize.', {
        categoricalMaterialVars: categoricalMaterialVarsForRoute.map((v: any) => String(v?.id ?? '')).filter(Boolean),
      });
    } catch (_) {}
  }

  // Native route is available on Tauri. `forceNative` keeps strict behavior for
  // benchmarking, while `preferNative` falls back to TS when native startup fails.
  if (shouldPreferNativeRoute) {
    const nativeResult = await runOptimizationMvpnative({
      ...effectiveOpts,
      opticalSystemRows: primaryTraceRows(activeCfgForRoute),
      systemConfigSnapshot: systemConfigForRoute,
    });
    if (effectiveOpts.forceNative === true || nativeResult?.ok !== false || nativeResult?.aborted) {
      return nativeResult;
    }
    try {
      console.warn('[OptimizerMVP] Native optimizer failed, falling back to TS optimizer.', {
        reason: nativeResult?.reason,
        nativeMessage: nativeResult?.nativeMessage,
      });
    } catch (_) {}
  }

  // Reset global stop flags at the start of each run.
  __optimizerStopRequested = false;
  try {
    if (typeof globalThis !== 'undefined') {
      globalThis.__stopOptimization = false;
    }
  } catch (_) {}

  // Each local solve owns the evaluator until its final verification has
  // restored the prescription. Outer searches can read the saved result
  // between rounds without trying to enter the same context recursively.
  return withMeritContext(async () => {
  // Lightweight profiler to quickly identify bottlenecks.
  // Disabled by default; enable via { profile:true }.
  // The app enables it for normal interactive runs, but suppresses the verbose
  // developer-console table and instead prints one compact System Console line.
  // Keeping the timing collection separate from its presentation makes cost data
  // available without flooding the user-facing console.
  reportOptimizerCompute(effectiveOpts, optimizerCompute('shared'));
  const __profileEnabled = (effectiveOpts.profile === undefined) ? false : !!effectiveOpts.profile;
  const __profileConsole = effectiveOpts.profileConsole !== false;
  const __profile = __profileEnabled ? {
    t0: nowMs(),
    startedAt: Date.now(),
    totalMs: 0,
    timingBuckets: {
      time_objective_eval: 0,
      time_wasm_call: 0,
      time_js_overhead: 0
    },
    sectionsMs: /** @type {Record<string, number>} */ ({}),
    operandMs: /** @type {Record<string, { ms:number, calls:number }>} */ ({}),
    operandCfgMs: /** @type {Record<string, { ms:number, calls:number }>} */ ({}),
    lastSeenOperandCfg: /** @type {Record<string, any>} */ ({}),
    counts: {
      calculateOperandValueCalls: 0,
      calculateOperandValueMs: 0,
      operandValueCacheHits: 0,
      operandValueCacheMisses: 0,
      meritRuntimeCacheEnabled: 0,
      wasmLinearSolveCalls: 0,
      wasmLinearSolveHits: 0,
      wasmLinearSolveFallbacks: 0,
      wasmNormalEqCalls: 0,
      wasmNormalEqHits: 0,
      wasmNormalEqFallbacks: 0,
      kktFiniteDiffJacobianCalls: 0,
      kktFiniteDiffJacobianMs: 0,
      kktFiniteDiffColumns: 0,
      kktFiniteDiffColumnsRaw: 0,
      kktFiniteDiffColumnsEffective: 0,
      kktFiniteDiffGroups: 0,
      kktAnalyticConstraintRows: 0,
      kktAnalyticEqualityCandidateRows: 0,
      kktAnalyticEqualityRows: 0,
      kktAnalyticEqualityCalibratedRows: 0,
      kktFiniteDiffResidualEvals: 0,
      kktNativeBatchFdCalls: 0,
      kktNativeBatchFdHits: 0,
      kktNativeBatchFdFallbacks: 0,
      kktNativeBatchFdCandidates: 0,
      kktNativeBatchFdDeltaUpdates: 0,
      kktNativeBatchFdSessionReuses: 0,
      kktNativeBatchFdMs: 0,
      kktJacobianFullCalls: 0,
      kktJacobianPartialCalls: 0,
      kktJacobianReuseCalls: 0,
      kktIterCount: 0,
      kktIterMs: 0,
      evalResidualsNowCalls: 0,
      evalResidualsNowMs: 0,
      evalCompositeCalls: 0,
      evalCompositeMs: 0,
      onProgressCalls: 0,
      onProgressMs: 0,
      nextFrameCalls: 0,
      nextFrameMs: 0,
      timeObjectiveEvalCalls: 0,
      timeWasmCallCalls: 0,
      timeJsOverheadCalls: 0,
      kktWasmPilotCalls: 0,
      kktWasmPilotHits: 0,
      kktWasmPilotFallbacks: 0,
      kktWasmPilotLastReason: 'not-run',
      kktWasmBufferCalls: 0,
      kktWasmBufferHits: 0,
      kktWasmBufferFallbacks: 0,
      kktWasmBufferStatusHistogram: {},
      kktMatrixFreeCalls: 0,
      kktMatrixFreeHits: 0,
      kktMatrixFreeFallbacks: 0,
      kktMatrixFreeCgIters: 0,
      kktMatrixFreeSolverIters: 0,
      kktMatrixFreeResidualNorm: Number.NaN,
      kktMatrixFreeMs: 0,
      kktMatrixFreeLastFallbackReason: 'none',
      kktMatrixFreeFallbackReasons: {}
    }
  } : null;

  if (__profile) {
    try { effectiveOpts.observeCounters?.(__profile.counts); }
    catch { /* A diagnostic observer has no authority over the calculation. */ }
  }
  let __profileEmitted = false;

  const __profAdd = (name, dt) => {
    if (!__profile) return;
    const key = String(name || 'unknown');
    const v = Number(dt);
    if (!Number.isFinite(v) || v < 0) return;
    __profile.sectionsMs[key] = (__profile.sectionsMs[key] || 0) + v;
  };

  const __profWrap = (name, fn) => {
    if (!__profile) return fn();
    const t = nowMs();
    try {
      return fn();
    } finally {
      __profAdd(name, nowMs() - t);
    }
  };

  const __profileBucketWrap = (bucket, fn) => {
    if (!__profile) return fn();
    const t = nowMs();
    try {
      return fn();
    } finally {
      const dt = Math.max(0, nowMs() - t);
      if (!Number.isFinite(dt)) return;
      const buckets = __profile.timingBuckets || (__profile.timingBuckets = {
        time_objective_eval: 0,
        time_wasm_call: 0,
        time_js_overhead: 0
      });
      if (bucket === 'time_objective_eval') {
        buckets.time_objective_eval = (Number(buckets.time_objective_eval) || 0) + dt;
        __profile.counts.timeObjectiveEvalCalls = (Number(__profile.counts.timeObjectiveEvalCalls) || 0) + 1;
      } else if (bucket === 'time_wasm_call') {
        buckets.time_wasm_call = (Number(buckets.time_wasm_call) || 0) + dt;
        __profile.counts.timeWasmCallCalls = (Number(__profile.counts.timeWasmCallCalls) || 0) + 1;
      } else if (bucket === 'time_js_overhead') {
        buckets.time_js_overhead = (Number(buckets.time_js_overhead) || 0) + dt;
        __profile.counts.timeJsOverheadCalls = (Number(__profile.counts.timeJsOverheadCalls) || 0) + 1;
      }
    }
  };

  const __emitProfileSummary = (result) => {
    if (!__profile) return;
    __profileEmitted = true;
    try {
      __profile.totalMs = nowMs() - __profile.t0;
      __profile.endedAt = Date.now();
      __profile.method = String(opts.method || 'lm');
      __profile.result = result || null;

      // Convenience top-level aliases (older snippets expect these at root).
      if (__profile.counts && typeof __profile.counts === 'object') {
        __profile.calculateOperandValueCalls = Number(__profile.counts.calculateOperandValueCalls) || 0;
        __profile.calculateOperandValueMs = Number(__profile.counts.calculateOperandValueMs) || 0;
        __profile.operandValueCacheHits = Number(__profile.counts.operandValueCacheHits) || 0;
        __profile.operandValueCacheMisses = Number(__profile.counts.operandValueCacheMisses) || 0;
        __profile.operandValueCacheHitRate = (
          (__profile.operandValueCacheHits + __profile.operandValueCacheMisses) > 0
            ? (__profile.operandValueCacheHits / (__profile.operandValueCacheHits + __profile.operandValueCacheMisses))
            : 0
        );
        __profile.meritRuntimeCacheEnabled = Number(__profile.counts.meritRuntimeCacheEnabled) || 0;
        __profile.wasmLinearSolveCalls = Number(__profile.counts.wasmLinearSolveCalls) || 0;
        __profile.wasmLinearSolveHits = Number(__profile.counts.wasmLinearSolveHits) || 0;
        __profile.wasmLinearSolveFallbacks = Number(__profile.counts.wasmLinearSolveFallbacks) || 0;
        __profile.wasmNormalEqCalls = Number(__profile.counts.wasmNormalEqCalls) || 0;
        __profile.wasmNormalEqHits = Number(__profile.counts.wasmNormalEqHits) || 0;
        __profile.wasmNormalEqFallbacks = Number(__profile.counts.wasmNormalEqFallbacks) || 0;
        __profile.kktFiniteDiffJacobianCalls = Number(__profile.counts.kktFiniteDiffJacobianCalls) || 0;
        __profile.kktFiniteDiffJacobianMs = Number(__profile.counts.kktFiniteDiffJacobianMs) || 0;
        __profile.kktFiniteDiffColumns = Number(__profile.counts.kktFiniteDiffColumns) || 0;
        __profile.kktFiniteDiffColumnsRaw = Number(__profile.counts.kktFiniteDiffColumnsRaw) || 0;
        __profile.kktFiniteDiffColumnsEffective = Number(__profile.counts.kktFiniteDiffColumnsEffective) || 0;
        __profile.kktFiniteDiffGroups = Number(__profile.counts.kktFiniteDiffGroups) || 0;
        __profile.kktAnalyticConstraintRows = Number(__profile.counts.kktAnalyticConstraintRows) || 0;
        __profile.kktAnalyticEqualityCandidateRows = Number(__profile.counts.kktAnalyticEqualityCandidateRows) || 0;
        __profile.kktAnalyticEqualityRows = Number(__profile.counts.kktAnalyticEqualityRows) || 0;
        __profile.kktAnalyticEqualityCalibratedRows = Number(__profile.counts.kktAnalyticEqualityCalibratedRows) || 0;
        __profile.kktFiniteDiffResidualEvals = Number(__profile.counts.kktFiniteDiffResidualEvals) || 0;
        __profile.kktNativeBatchFdCalls = Number(__profile.counts.kktNativeBatchFdCalls) || 0;
        __profile.kktNativeBatchFdHits = Number(__profile.counts.kktNativeBatchFdHits) || 0;
        __profile.kktNativeBatchFdFallbacks = Number(__profile.counts.kktNativeBatchFdFallbacks) || 0;
        __profile.kktNativeBatchFdCandidates = Number(__profile.counts.kktNativeBatchFdCandidates) || 0;
        __profile.kktNativeBatchFdDeltaUpdates = Number(__profile.counts.kktNativeBatchFdDeltaUpdates) || 0;
        __profile.kktNativeBatchFdSessionReuses = Number(__profile.counts.kktNativeBatchFdSessionReuses) || 0;
        __profile.kktNativeBatchFdMs = Number(__profile.counts.kktNativeBatchFdMs) || 0;
        __profile.kktJacobianFullCalls = Number(__profile.counts.kktJacobianFullCalls) || 0;
        __profile.kktJacobianPartialCalls = Number(__profile.counts.kktJacobianPartialCalls) || 0;
        __profile.kktJacobianReuseCalls = Number(__profile.counts.kktJacobianReuseCalls) || 0;
        __profile.kktIterCount = Number(__profile.counts.kktIterCount) || 0;
        __profile.kktIterMs = Number(__profile.counts.kktIterMs) || 0;
        __profile.wasmBridgeDebug = getOptimizerWasmBridgeDebugInfo();
        __profile.evalResidualsNowCalls = Number(__profile.counts.evalResidualsNowCalls) || 0;
        __profile.evalResidualsNowMs = Number(__profile.counts.evalResidualsNowMs) || 0;
        __profile.evalCompositeCalls = Number(__profile.counts.evalCompositeCalls) || 0;
        __profile.evalCompositeMs = Number(__profile.counts.evalCompositeMs) || 0;
        __profile.onProgressCalls = Number(__profile.counts.onProgressCalls) || 0;
        __profile.onProgressMs = Number(__profile.counts.onProgressMs) || 0;
        __profile.nextFrameCalls = Number(__profile.counts.nextFrameCalls) || 0;
        __profile.nextFrameMs = Number(__profile.counts.nextFrameMs) || 0;
        __profile.time_objective_eval = Number(__profile.timingBuckets?.time_objective_eval) || 0;
        __profile.time_wasm_call = Number(__profile.timingBuckets?.time_wasm_call) || 0;
        const measuredJsOverhead = Number(__profile.timingBuckets?.time_js_overhead) || 0;
        const inferredJsOverhead = Math.max(0, (Number(__profile.totalMs) || 0) - __profile.time_objective_eval - __profile.time_wasm_call);
        __profile.time_js_overhead = Math.max(measuredJsOverhead, inferredJsOverhead);
        __profile.kktWasmPilotCalls = Number(__profile.counts.kktWasmPilotCalls) || 0;
        __profile.kktWasmPilotHits = Number(__profile.counts.kktWasmPilotHits) || 0;
        __profile.kktWasmPilotFallbacks = Number(__profile.counts.kktWasmPilotFallbacks) || 0;
        __profile.kktWasmPilotLastReason = String(__profile.counts.kktWasmPilotLastReason || 'not-run');
        __profile.kktWasmBufferCalls = Number(__profile.counts.kktWasmBufferCalls) || 0;
        __profile.kktWasmBufferHits = Number(__profile.counts.kktWasmBufferHits) || 0;
        __profile.kktWasmBufferFallbacks = Number(__profile.counts.kktWasmBufferFallbacks) || 0;
        __profile.kktWasmBufferStatusHistogram = (__profile.counts.kktWasmBufferStatusHistogram && typeof __profile.counts.kktWasmBufferStatusHistogram === 'object')
          ? { ...__profile.counts.kktWasmBufferStatusHistogram }
          : {};
      }
    } catch (_) {}

    try {
      __profile.compute = reportOptimizerCompute(effectiveOpts, optimizerCompute('shared', __profile.counts));
      setLastOptimizeProfile(__profile);
    } catch (_) {}

    // The caller can consume the structured profile through getLastProfile().
    // Avoid logging the full nested table on every normal interactive run.
    if (!__profileConsole) return;

    try {
      const totalMs = Number(__profile.totalMs) || 0;
      const rows = [];

      const addRow = (section, ms, calls) => {
        const t = Number(ms);
        const c = Number(calls);
        const pct = (totalMs > 0 && Number.isFinite(t)) ? (100 * t / totalMs) : 0;
        const per = (Number.isFinite(t) && Number.isFinite(c) && c > 0) ? (t / c) : null;
        rows.push({
          section,
          ms: Number.isFinite(t) ? Math.round(t) : null,
          pctTotal: Number.isFinite(pct) ? Math.round(pct * 10) / 10 : null,
          calls: Number.isFinite(c) ? c : null,
          msPerCall: (per === null || !Number.isFinite(per)) ? null : Math.round(per * 1000) / 1000
        });
      };

      // Note: these timers are not mutually exclusive (nested). pctTotal is still
      // useful as an upper bound for “how much of wall time is spent here”.
      addRow('calculateOperandValue', __profile.counts.calculateOperandValueMs, __profile.counts.calculateOperandValueCalls);
      addRow('evalResidualsNow', __profile.counts.evalResidualsNowMs, __profile.counts.evalResidualsNowCalls);
      addRow('evalCompositeFromRequirements', __profile.counts.evalCompositeMs, __profile.counts.evalCompositeCalls);
      addRow('time_objective_eval', __profile.time_objective_eval, __profile.counts.timeObjectiveEvalCalls);
      addRow('time_wasm_call', __profile.time_wasm_call, __profile.counts.timeWasmCallCalls);
      addRow('time_js_overhead', __profile.time_js_overhead, __profile.counts.timeJsOverheadCalls);
      addRow('onProgress', __profile.counts.onProgressMs, __profile.counts.onProgressCalls);
      addRow('nextFrame', __profile.counts.nextFrameMs, __profile.counts.nextFrameCalls);

      for (const k of Object.keys(__profile.sectionsMs || {})) {
        if (k === 'evalResidualsNow' || k === 'evalCompositeFromRequirements' || k === 'calculateOperandValue') continue;
        addRow(String(k), __profile.sectionsMs[k], null);
      }

      rows.sort((a, b) => (Number(b.ms) || 0) - (Number(a.ms) || 0));

      console.groupCollapsed('[OptimizerMVP] profile', {
        totalMs: Math.round(totalMs),
        method: __profile.method,
        ok: result ? !!result.ok : null,
        aborted: result ? !!result.aborted : null
      });
      if (typeof console.table === 'function') console.table(rows);
      else console.log(rows);

      // Operand-level breakdown (dominant hot path).
      const byOperand = [];
      try {
        const m = __profile.operandMs || {};
        for (const k of Object.keys(m)) {
          const e = m[k];
          const ms = Number(e?.ms);
          const calls = Number(e?.calls);
          if (!Number.isFinite(ms) || ms <= 0) continue;
          const pct = (totalMs > 0) ? (100 * ms / totalMs) : 0;
          const per = (Number.isFinite(calls) && calls > 0) ? (ms / calls) : null;
          byOperand.push({ operand: k, ms: Math.round(ms), pctTotal: Math.round(pct * 10) / 10, calls: Number.isFinite(calls) ? calls : null, msPerCall: (per === null || !Number.isFinite(per)) ? null : Math.round(per * 1000) / 1000 });
        }
      } catch (_) {}
      byOperand.sort((a, b) => (Number(b.ms) || 0) - (Number(a.ms) || 0));
      if (byOperand.length > 0) {
        console.log('[OptimizerMVP] profile by operand (top 12)');
        if (typeof console.table === 'function') console.table(byOperand.slice(0, 12));
        else console.log(byOperand.slice(0, 12));

        // Ensure the top operand is visible even when console.table output isn't copied.
        try {
          __profile.dominantOperand = byOperand[0] || null;
          console.log('[OptimizerMVP] dominant operand', __profile.dominantOperand);
        } catch (_) {}
      }

      // Operand+config breakdown (helps catch one heavy config).
      const byOperandCfg = [];
      try {
        const m = __profile.operandCfgMs || {};
        for (const k of Object.keys(m)) {
          const e = m[k];
          const ms = Number(e?.ms);
          const calls = Number(e?.calls);
          if (!Number.isFinite(ms) || ms <= 0) continue;
          const pct = (totalMs > 0) ? (100 * ms / totalMs) : 0;
          const per = (Number.isFinite(calls) && calls > 0) ? (ms / calls) : null;
          byOperandCfg.push({ key: k, ms: Math.round(ms), pctTotal: Math.round(pct * 10) / 10, calls: Number.isFinite(calls) ? calls : null, msPerCall: (per === null || !Number.isFinite(per)) ? null : Math.round(per * 1000) / 1000 });
        }
      } catch (_) {}
      byOperandCfg.sort((a, b) => (Number(b.ms) || 0) - (Number(a.ms) || 0));
      if (byOperandCfg.length > 0) {
        console.log('[OptimizerMVP] profile by operand+config (top 12)');
        if (typeof console.table === 'function') console.table(byOperandCfg.slice(0, 12));
        else console.log(byOperandCfg.slice(0, 12));

        // Same as above: make sure the top entry is visible in plain logs.
        try {
          __profile.dominantOperandCfg = byOperandCfg[0] || null;
          console.log('[OptimizerMVP] dominant operand+config', __profile.dominantOperandCfg);
        } catch (_) {}
      }

      // If the dominant hot spot is a Spot operand, surface its debug snapshot.
      try {
        const dom = __profile.dominantOperandCfg;
        const domKey = dom && dom.key ? String(dom.key) : '';
        const sep = domKey.indexOf('|cfg:');
        const domOperand = (sep >= 0) ? domKey.slice(0, sep) : '';
        const domCfgLabel = (sep >= 0) ? domKey.slice(sep + 5) : '';
        const isSpot = !!domOperand && String(domOperand).startsWith('SPOT_SIZE');
        if (isSpot) {
          const last = (__profile.lastSeenOperandCfg && domKey && __profile.lastSeenOperandCfg[domKey])
            ? __profile.lastSeenOperandCfg[domKey]
            : null;

          const cfgForKey = (domCfgLabel && domCfgLabel !== 'active') ? String(domCfgLabel) : '';
          const spotDebugKey = `operand:${String(domOperand ?? '')}|cfg:${String(cfgForKey ?? '')}`
            + `|p1:${String(last?.param1 ?? '')}|p2:${String(last?.param2 ?? '')}`
            + `|p3:${String(last?.param3 ?? '')}|p4:${String(last?.param4 ?? '')}`;

          let spotDebug = null;
          try {
            const fastByKey = getSpotSizeDebugFastByKeyMap();
            const anyByKey = (typeof window !== 'undefined' && window.__cooptSpotSizeDebugByKey && typeof window.__cooptSpotSizeDebugByKey === 'object')
              ? window.__cooptSpotSizeDebugByKey
              : null;
            spotDebug = (fastByKey && fastByKey[spotDebugKey])
              ? fastByKey[spotDebugKey]
              : (anyByKey && anyByKey[spotDebugKey])
                ? anyByKey[spotDebugKey]
                : null;
          } catch (_) {
            spotDebug = null;
          }

          __profile.dominantSpotDebugKey = spotDebugKey;
          __profile.dominantSpotDebug = spotDebug;
          console.log('[OptimizerMVP] dominant spot debug key', spotDebugKey);
          console.log('[OptimizerMVP] dominant spot debug', spotDebug);
        }
      } catch (_) {}

      const top = rows[0];
      if (top && top.section) {
        console.log('[OptimizerMVP] profile dominant', {
          section: top.section,
          ms: top.ms,
          pctTotal: top.pctTotal,
          calls: top.calls
        });
      }

      try {
        const analyticCandidates = pickAnalyticDerivativeCandidates(__profile, { limit: 3, minCalls: 5, minMs: 1, hotPct: 2 });
        __profile.analyticDerivativeCandidates = analyticCandidates;
        const topCandidates = Array.isArray(analyticCandidates?.candidates) ? analyticCandidates.candidates : [];
        if (topCandidates.length > 0) {
          console.log('[OptimizerMVP] analytic-derivative candidates (top)', topCandidates.map((c) => ({
            operand: c.operand,
            ms: Math.round(Number(c.ms) || 0),
            calls: Number(c.calls) || 0,
            msPerCall: Math.round((Number(c.msPerCall) || 0) * 1000) / 1000,
            pctOperand: Math.round((Number(c.pctOperand) || 0) * 10) / 10,
            dominantCfgKey: c.dominantCfgKey
          })));
        }
      } catch (_) {}

      try {
        const cacheHits = Number(__profile.counts.operandValueCacheHits) || 0;
        const cacheMisses = Number(__profile.counts.operandValueCacheMisses) || 0;
        const cacheTotal = cacheHits + cacheMisses;
        const hitRate = cacheTotal > 0 ? (100 * cacheHits / cacheTotal) : 0;
        const objectiveMs = Number(__profile.time_objective_eval) || 0;
        const wasmMs = Number(__profile.time_wasm_call) || 0;
        const jsMs = Number(__profile.time_js_overhead) || 0;
        const totalMeasured = Math.max(1e-9, objectiveMs + wasmMs + jsMs);
        const pilotCalls = Number(__profile.counts.kktWasmPilotCalls) || 0;
        const pilotHits = Number(__profile.counts.kktWasmPilotHits) || 0;
        const pilotFallbacks = Number(__profile.counts.kktWasmPilotFallbacks) || 0;
        const pilotLastReason = String(__profile.counts.kktWasmPilotLastReason || 'not-run');
        const pilotHitRatePct = pilotCalls > 0 ? (100 * pilotHits / pilotCalls) : 0;
        const bufferCalls = Number(__profile.counts.kktWasmBufferCalls) || 0;
        const bufferHits = Number(__profile.counts.kktWasmBufferHits) || 0;
        const bufferFallbacks = Number(__profile.counts.kktWasmBufferFallbacks) || 0;
        const bufferHitRatePct = bufferCalls > 0 ? (100 * bufferHits / bufferCalls) : 0;
        const bufferStatusHistogram = (__profile.counts.kktWasmBufferStatusHistogram && typeof __profile.counts.kktWasmBufferStatusHistogram === 'object')
          ? { ...__profile.counts.kktWasmBufferStatusHistogram }
          : {};
        console.log('[OptimizerMVP] cache stats', {
          operandValueCacheHits: cacheHits,
          operandValueCacheMisses: cacheMisses,
          operandValueCacheHitRatePct: Math.round(hitRate * 10) / 10,
          meritRuntimeCacheEnabled: Number(__profile.counts.meritRuntimeCacheEnabled) || 0,
          wasmLinearSolveCalls: Number(__profile.counts.wasmLinearSolveCalls) || 0,
          wasmLinearSolveHits: Number(__profile.counts.wasmLinearSolveHits) || 0,
          wasmLinearSolveFallbacks: Number(__profile.counts.wasmLinearSolveFallbacks) || 0,
          wasmNormalEqCalls: Number(__profile.counts.wasmNormalEqCalls) || 0,
          wasmNormalEqHits: Number(__profile.counts.wasmNormalEqHits) || 0,
          wasmNormalEqFallbacks: Number(__profile.counts.wasmNormalEqFallbacks) || 0,
          kktFiniteDiffJacobianCalls: Number(__profile.counts.kktFiniteDiffJacobianCalls) || 0,
          kktFiniteDiffJacobianMs: Number(__profile.counts.kktFiniteDiffJacobianMs) || 0,
          kktFiniteDiffColumns: Number(__profile.counts.kktFiniteDiffColumns) || 0,
          kktFiniteDiffColumnsRaw: Number(__profile.counts.kktFiniteDiffColumnsRaw) || 0,
          kktFiniteDiffColumnsEffective: Number(__profile.counts.kktFiniteDiffColumnsEffective) || 0,
          kktFiniteDiffGroups: Number(__profile.counts.kktFiniteDiffGroups) || 0,
          kktAnalyticConstraintRows: Number(__profile.counts.kktAnalyticConstraintRows) || 0,
          kktAnalyticEqualityCandidateRows: Number(__profile.counts.kktAnalyticEqualityCandidateRows) || 0,
          kktAnalyticEqualityRows: Number(__profile.counts.kktAnalyticEqualityRows) || 0,
          kktAnalyticEqualityCalibratedRows: Number(__profile.counts.kktAnalyticEqualityCalibratedRows) || 0,
          kktFiniteDiffResidualEvals: Number(__profile.counts.kktFiniteDiffResidualEvals) || 0,
          kktJacobianFullCalls: Number(__profile.counts.kktJacobianFullCalls) || 0,
          kktJacobianPartialCalls: Number(__profile.counts.kktJacobianPartialCalls) || 0,
          kktJacobianReuseCalls: Number(__profile.counts.kktJacobianReuseCalls) || 0,
          kktIterCount: Number(__profile.counts.kktIterCount) || 0,
          kktIterMs: Number(__profile.counts.kktIterMs) || 0,
          kktIterAvgMs: (() => {
            const c = Number(__profile.counts.kktIterCount) || 0;
            const ms = Number(__profile.counts.kktIterMs) || 0;
            return c > 0 ? ms / c : 0;
          })(),
          time_objective_eval: objectiveMs,
          time_wasm_call: wasmMs,
          time_js_overhead: jsMs,
          kktWasmPilotCalls: pilotCalls,
          kktWasmPilotHits: pilotHits,
          kktWasmPilotFallbacks: pilotFallbacks,
          kktWasmPilotLastReason: pilotLastReason,
          kktWasmBufferCalls: bufferCalls,
          kktWasmBufferHits: bufferHits,
          kktWasmBufferFallbacks: bufferFallbacks,
          kktWasmBufferHitRatePct: Math.round(bufferHitRatePct * 10) / 10,
          kktWasmBufferStatusHistogram: bufferStatusHistogram,
          kktMatrixFreeCalls: Number(__profile.counts.kktMatrixFreeCalls) || 0,
          kktMatrixFreeHits: Number(__profile.counts.kktMatrixFreeHits) || 0,
          kktMatrixFreeFallbacks: Number(__profile.counts.kktMatrixFreeFallbacks) || 0,
          kktMatrixFreeCgIters: Number(__profile.counts.kktMatrixFreeCgIters) || 0,
          kktMatrixFreeSolverIters: Number(__profile.counts.kktMatrixFreeSolverIters) || 0,
          kktMatrixFreeResidualNorm: Number(__profile.counts.kktMatrixFreeResidualNorm),
          kktMatrixFreeMs: Number(__profile.counts.kktMatrixFreeMs) || 0,
          kktMatrixFreeLastFallbackReason: String(__profile.counts.kktMatrixFreeLastFallbackReason || 'none'),
          kktMatrixFreeFallbackReasons: (__profile.counts.kktMatrixFreeFallbackReasons && typeof __profile.counts.kktMatrixFreeFallbackReasons === 'object')
            ? { ...__profile.counts.kktMatrixFreeFallbackReasons }
            : {}
        });

        console.log('[OptimizerMVP] timing comparison', {
          objectivePctOfMeasured: Math.round((objectiveMs / totalMeasured) * 1000) / 10,
          wasmPctOfMeasured: Math.round((wasmMs / totalMeasured) * 1000) / 10,
          jsOverheadPctOfMeasured: Math.round((jsMs / totalMeasured) * 1000) / 10,
          wasmToObjectiveRatio: objectiveMs > 0 ? Math.round((wasmMs / objectiveMs) * 1000) / 1000 : null,
          objectiveToWasmRatio: wasmMs > 0 ? Math.round((objectiveMs / wasmMs) * 1000) / 1000 : null,
          kktWasmPilotEnabled: kktUseWasmPilotOptimizer,
          kktMatrixFreeEnabled: kktUseMatrixFreeCore,
          kktWasmPilotHitRatePct: Math.round(pilotHitRatePct * 10) / 10,
          kktWasmPilotLastReason: pilotLastReason,
          kktWasmBufferHitRatePct: Math.round(bufferHitRatePct * 10) / 10
        });
      } catch (_) {}
      console.groupEnd();
    } catch (_) {}
  };

  // Reset MeritFunctionEditor debug counters to ensure clean state
  try {
    if (typeof window !== 'undefined' && window.meritFunctionEditor) {
      // Reset LA_RMS_UM call counter
      if (typeof window.meritFunctionEditor.__laRmsCallCount !== 'undefined') {
        window.meritFunctionEditor.__laRmsCallCount = 0;
      }
      // Reset any other counters if needed
    }
  } catch (_) {}
  
  // Clear spot diagram debug cache to ensure fresh evaluations
  try {
    if (typeof window !== 'undefined') {
      setWindowDebugBagValue('optimizerMvp', 'spotSizeDebugFast', null);
      setWindowDebugBagValue('optimizerMvp', 'spotSizeDebugFastByKey', {});
    }
  } catch (_) {}
  
  // Clear any leftover override variables from previous optimization runs
  // This ensures a clean slate and prevents state contamination between runs
  try {
    if (typeof window !== 'undefined') {
      // Clear blocks override (will be set fresh during this run)
      setPrescriptionOverrideGlobal(undefined);
      // Clear scenario override (will be managed within this run)
      setScenarioOverrideGlobal(null);
    }
    if (typeof globalThis !== 'undefined') {
      // Clear optical system rows override (will be managed within this run)
      delete globalThis.__cooptOpticalSystemRowsOverride;
      // Clear fast mode settings (will be set fresh during this run)
      delete globalThis.__cooptMeritFastMode;
    }
  } catch (_) {}
  
  const runUntilStopped = !!effectiveOpts.runUntilStopped;
  const method = effectiveMethod;
  // 【修正】KKT法はLM法より収束が遅いため、デフォルトを100→500に増加
  const defaultMaxIter = (method === 'kkt' || method === 'kkt-sqp') ? 500 : 100;
  const maxIterations = runUntilStopped
    ? Number.MAX_SAFE_INTEGER
    : (Number.isFinite(Number(effectiveOpts.maxIterations)) ? Math.max(1, Math.floor(Number(effectiveOpts.maxIterations))) : defaultMaxIter);
  const stepFraction = Number.isFinite(Number(effectiveOpts.stepFraction)) ? Math.max(1e-6, Number(effectiveOpts.stepFraction)) : 0.02;
  const minStep = Number.isFinite(Number(effectiveOpts.minStep)) ? Math.max(1e-12, Number(effectiveOpts.minStep)) : 1e-6;
  const stepDecay = Number.isFinite(Number(effectiveOpts.stepDecay)) ? Math.min(0.95, Math.max(0.1, Number(effectiveOpts.stepDecay))) : 0.5;
  const stallLimit = runUntilStopped
    ? Number.MAX_SAFE_INTEGER
    : (Number.isFinite(Number(effectiveOpts.stallLimit)) ? Math.max(1, Math.floor(Number(effectiveOpts.stallLimit))) : 5);
  const logEvery = Number.isFinite(Number(effectiveOpts.logEvery)) ? Math.max(1, Math.floor(Number(effectiveOpts.logEvery))) : 1;

  const lmLambda0 = Number.isFinite(Number(opts.lmLambda0)) ? Math.max(1e-12, Number(opts.lmLambda0)) : 1e-3;
  const lmLambdaUp = Number.isFinite(Number(opts.lmLambdaUp)) ? Math.max(1.1, Number(opts.lmLambdaUp)) : 10;
  const lmLambdaDown = Number.isFinite(Number(opts.lmLambdaDown)) ? Math.min(0.95, Math.max(1e-3, Number(opts.lmLambdaDown))) : 0.3;
  // Both LM kernels apply lambda * (diag(JᵀJ) + I). Lambda is
  // dimensionless. Scaling it by max(diag(JᵀJ)) again freezes variables
  // when a curvature or a high-order departure has a large derivative.
  const lmTau = Number.isFinite(Number(opts.lmTau)) ? Math.max(1e-6, Number(opts.lmTau)) : 1e-3;
  const fdStepFraction = Number.isFinite(Number(opts.fdStepFraction)) ? Math.max(1e-10, Number(opts.fdStepFraction)) : 2e-3;
  // Default must be tiny enough for asphere coefficients (often ~1e-12 and smaller).
  // A too-large absolute FD step will destroy Jacobians for coef vars.
  const fdMinStep = Number.isFinite(Number(opts.fdMinStep)) ? Math.max(1e-30, Number(opts.fdMinStep)) : 1e-18;
  const fdScaledStep = Number.isFinite(Number(opts.fdScaledStep)) ? Math.max(1e-9, Number(opts.fdScaledStep)) : 8e-3;
  const qconFdStepAbs = Number.isFinite(Number(opts.qconFdStepAbs)) ? Math.max(1e-12, Number(opts.qconFdStepAbs)) : null;
  const qconFdStepRel = Number.isFinite(Number(opts.qconFdStepRel)) ? Math.max(0, Number(opts.qconFdStepRel)) : null;
  const qconInitialStepScale = Number.isFinite(Number(opts.qconInitialStepScale))
    ? Math.max(1e-12, Number(opts.qconInitialStepScale))
    : null;

  // Aspheric coefficient regularization (Tikhonov): penalizes large high-order terms
  // Helps prevent overfitting and improves manufacturability
  // alphaReg = 0: no regularization (default for fast convergence)
  // alphaReg > 0: add penalty term alphaReg * ||coef||^2 to cost function
  // 
  // IMPROVEMENT: For high-order coefficients (A14+), consider enabling gentle regularization
  // to improve convergence. Use opts.asphericRegularization to control this.
  // Suggested value for difficult cases: 1e-6 to 1e-4
  const asphericRegularization = Number.isFinite(Number(opts.asphericRegularization)) ? Math.max(0, Number(opts.asphericRegularization)) : 0;

  // Continuation/staged optimization for aspherics.
  // Default OFF so LM can optimize all enabled coefficients immediately unless the user
  // explicitly opts into staged continuation.
  const staged = (opts.staged === undefined) ? false : !!opts.staged;
  const stageMaxCoefList = staged ? buildStagedCoefMaxList(opts) : [10];
  // Fast stall limit: move to next stage quickly
  const stageStallLimit = Number.isFinite(Number(opts.stageStallLimit)) ? Math.max(1, Math.floor(Number(opts.stageStallLimit))) : 5;

  // Trust region / step control in scaled coordinates.
  const trustRegion = (opts.trustRegion === undefined) ? true : !!opts.trustRegion;
  // In staged LM (especially with asphere coefficients), larger trust region for faster convergence.
  const trustRegionDelta = Number.isFinite(Number(opts.trustRegionDelta))
    ? Math.max(1e-6, Number(opts.trustRegionDelta))
    : ((method === 'lm' && staged) ? 0.15 : 0.2);
  const trustRegionDeltaMax = Number.isFinite(Number(opts.trustRegionDeltaMax))
    ? Math.max(trustRegionDelta, Number(opts.trustRegionDeltaMax))
    : Math.max(trustRegionDelta, 2.0);

  // Reset aspheric coefficients to zero before optimization to avoid local minima
  const resetAsphericCoefs = !!opts.resetAsphericCoefficients;

  // Optional: restart/jitter when LM is stuck (e.g. reject streak) to escape local minima.
  // This is intentionally simple; it prefers coefficient-like variables but will fall back
  // to jittering active variables if no coef vars are present (common in early-stage designs).
  const restartOnRejectStreak = Number.isFinite(Number(opts.restartOnRejectStreak))
    ? Math.max(1, Math.floor(Number(opts.restartOnRejectStreak)))
    : 8;
  const restartMaxCount = Number.isFinite(Number(opts.restartMaxCount))
    ? Math.max(0, Math.floor(Number(opts.restartMaxCount)))
    : 2;
  // Jitter magnitude is in scaled coordinates: delta = jitterScaled * scale(var)
  const restartJitterScaled = Number.isFinite(Number(opts.restartJitterScaled))
    ? Math.max(0, Number(opts.restartJitterScaled))
    : 0.035;

  // Backtracking line search along LM step.
  const backtracking = (opts.backtracking === undefined) ? true : !!opts.backtracking;
  const backtrackingMaxTries = Number.isFinite(Number(opts.backtrackingMaxTries)) ? Math.max(1, Math.floor(Number(opts.backtrackingMaxTries))) : 5;
  const lineSearchC = Number.isFinite(Number(opts.lineSearchC)) ? Math.max(1e-8, Number(opts.lineSearchC)) : 1e-4;
  const lineSearchRho = Number.isFinite(Number(opts.lineSearchRho)) ? Math.min(0.95, Math.max(1e-3, Number(opts.lineSearchRho))) : 0.5;
  const lineSearchMaxBacktrack = Number.isFinite(Number(opts.lineSearchMaxBacktrack)) ? Math.max(1, Math.floor(Number(opts.lineSearchMaxBacktrack))) : 20;
  const lmGeodesicAcceleration = (opts.lmGeodesicAcceleration === undefined) ? true : !!opts.lmGeodesicAcceleration;
  const lmGeodesicAsphereOnly = (opts.lmGeodesicAsphereOnly === undefined) ? true : !!opts.lmGeodesicAsphereOnly;
  const lmGeodesicProbeAlpha = Number.isFinite(Number(opts.lmGeodesicProbeAlpha))
    ? Math.max(1e-3, Math.min(0.5, Number(opts.lmGeodesicProbeAlpha)))
    : 0.1;
  const lmGeodesicAccelLimit = Number.isFinite(Number(opts.lmGeodesicAccelLimit))
    ? Math.max(0.05, Math.min(2.0, Number(opts.lmGeodesicAccelLimit)))
    : 0.75;
  // If the LM step becomes (near-)zero (common when residuals are flat / discontinuous),
  // rho tends to 0 and we can get stuck rejecting forever. Allow a tiny random exploration
  // step inside the same trust-region envelope to break out.
  // Default OFF: user requested no perturbation after rho=0.
  const lmExploreWhenFlat = (opts.lmExploreWhenFlat === undefined) ? false : !!opts.lmExploreWhenFlat;
  const lmExploreTries = Number.isFinite(Number(opts.lmExploreTries)) ? Math.max(1, Math.floor(Number(opts.lmExploreTries))) : 3;
  const useWasmLinearSolve = true;
  // Default to Rust/WASM kernels for TS KKT runs. Every call site still keeps
  // the existing fallback path, so explicit `false` remains the escape hatch.
  const kktUseMatrixFreeCore = opts?.kktUseMatrixFreeCore !== false;
  const kktMatrixFreePriority = opts?.kktMatrixFreePriority === true;
  const phaseCDebug = opts?.phaseCDebug === true;
  let kktWasmPilotFallbackLogged = false;

  if (useWasmLinearSolve) {
    try {
      await preloadOptimizerWasmBridge();
    } catch (_) {}
  }
  const Core = getOptimizerLoop();
  const adjustDamping = (state, update) => Core
    ? { damping: Core.damping(state.damping, update.hessianScale, update.accepted, update.gainRatio), rejectMultiplier: 2 }
    : updateAdaptiveSqpDamping(state, update);

  if (method === 'kkt' || method === 'kkt-sqp') {
    try {
      const wasmDbg = getOptimizerWasmBridgeDebugInfo();
      console.log('[WASM-PILOT] Route configured', {
        runtime: hasOpticalHost() ? 'tauri' : 'web',
        enabled: kktUseWasmPilotOptimizer,
        explicitOverride: opts?.kktUseWasmPilotOptimizer !== undefined,
        wasmBridgeReady: wasmDbg?.ready === true,
        hasPilotBufferAbi: wasmDbg?.hasPilotBufferAbi === true,
        hasBuildNormalEq: wasmDbg?.hasBuildNormalEq === true,
        initSource: wasmDbg?.initSource || 'unknown',
        initError: wasmDbg?.initError || null,
      });
    } catch (_) {}
  }

  // Persistence control: for correctness, we default to saving in inner loops.
  // If you want speed and your evaluator reads from the live activeCfg object,
  // set persistInnerLoop=false.
  const persistInnerLoop = (opts.persistInnerLoop === undefined) ? true : !!opts.persistInnerLoop;

  const multiScenario = !!opts.multiScenario;
  const onProgressRaw = (typeof opts.onProgress === 'function') ? opts.onProgress : null;
  const onProgress = (!onProgressRaw)
    ? null
    : (!__profile)
      ? onProgressRaw
      : (payload) => {
        const t = nowMs();
        try {
          __profile.counts.onProgressCalls++;
          return onProgressRaw(payload);
        } catch (_) {
        } finally {
          const dt = nowMs() - t;
          __profile.counts.onProgressMs += dt;
          __profAdd('onProgress', dt);
        }
      };
  const userShouldStop = (typeof opts.shouldStop === 'function') ? opts.shouldStop : null;
  let __stopReasonLogged = false;

  // Fast path for expensive operands (notably Spot RMS/diameter).
  // Optimizer can tolerate approximate evaluation to gain speed.
  // You can disable by passing { spotFastMode: false }.
  const spotFastMode = (opts.spotFastMode === undefined) ? true : !!opts.spotFastMode;
  const spotAnnularRingCountFast = Number.isFinite(Number(opts.spotAnnularRingCountFast))
    ? Math.max(1, Math.min(50, Math.floor(Number(opts.spotAnnularRingCountFast))))
    : 10;
  const spotRayCountFast = Number.isFinite(Number(opts.spotRayCountFast))
    ? Math.max(5, Math.floor(Number(opts.spotRayCountFast)))
    : 1 + 8 * spotAnnularRingCountFast;
  const mtfSamplingSizeFast = Number.isFinite(Number(opts.mtfSamplingSizeFast))
    ? Math.max(16, Math.min(4096, Math.floor(Number(opts.mtfSamplingSizeFast))))
    : 32;
  const spotSamplingPlan = createAdaptiveSpotSamplingPlan(
    spotRayCountFast,
    maxIterations,
    opts.adaptiveSpotSampling === true,
    opts.adaptiveSpotFinalFraction,
  );
  const kktStrictRayGridSize = Number.isFinite(Number(opts?.kktStrictRayGridSize))
    ? Math.max(8, Math.floor(Number(opts.kktStrictRayGridSize)))
    : loadOptimizeRayGridSize();
  const kktStrictSpotRayCount = Number.isFinite(Number(opts?.kktStrictSpotRayCount))
    ? Math.max(5, Math.floor(Number(opts.kktStrictSpotRayCount)))
    : optimizeRayCountFromGridSize(kktStrictRayGridSize);
  const kktStrictMtfSamplingSize = Number.isFinite(Number(opts?.kktStrictMtfSamplingSize))
    ? Math.max(16, Math.floor(Number(opts.kktStrictMtfSamplingSize)))
    : Math.max(16, kktStrictRayGridSize);
  // Finite-difference MTF values are used only to estimate a search direction.
  // Do not pay the full OPD/PSF grid cost once for every perturbed variable.
  // Candidate acceptance and the final report still use kktStrictMtfSamplingSize.
  // 8x8 is FD-only.  Production/strict MTF sampling remains at least 16x16.
  const kktMtfSamplingLevels = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];
  const kktFdMtfSamplingRequested = Number.isFinite(Number(opts?.kktFdMtfSamplingSize))
    ? Math.max(8, Math.floor(Number(opts.kktFdMtfSamplingSize)))
    : kktStrictMtfSamplingSize;
  const kktFdMtfSamplingSize = kktMtfSamplingLevels.reduce((selected, level) => (
    level <= kktFdMtfSamplingRequested ? level : selected
  ), 16);
  const kktUseCoarseMtfFiniteDifferences = opts?.kktUseCoarseMtfFiniteDifferences !== false
    && kktFdMtfSamplingSize < kktStrictMtfSamplingSize;
  const kktStrictRefineAcceptedCandidates = hasDiscrete || opts?.kktStrictRefineAcceptedCandidates !== false;
  const kktPeriodicFullSweepEvery = Number.isFinite(Number(opts?.kktPeriodicFullSweepEvery))
    ? Math.max(1, Math.floor(Number(opts.kktPeriodicFullSweepEvery)))
    : 4;
  let activeSpotRayCount = adaptiveSpotRayCountAtIteration(spotSamplingPlan, 0);
  const activeSpotAnnularRingCount = () => spotAnnularRingCountFast;
  const shouldStop = (context: string = '') => {
    const internalStop = !!__optimizerStopRequested;
    const legacyStop = (() => {
      try { return !!(typeof globalThis !== 'undefined' && globalThis.__stopOptimization); } catch (_) { return false; }
    })();

    let userStop = false;
    let userStopError: any = null;
    try {
      userStop = userShouldStop ? !!userShouldStop() : false;
    } catch (e) {
      userStopError = e;
      userStop = false;
    }

    const stop = internalStop || userStop;
    if (stop && !__stopReasonLogged) {
      __stopReasonLogged = true;
      try {
        const uiStopReason = (() => {
          try {
            return (typeof globalThis !== 'undefined') ? ((globalThis as any).__cooptLastUiStopReason ?? null) : null;
          } catch (_) {
            return null;
          }
        })();
        console.warn('🛑 [OptimizerMVP] Stop requested', {
          context: context || 'generic',
          internalStop,
          userStop,
          legacyStop,
          uiStopReason,
          userStopError: userStopError ? String(userStopError) : null
        });
      } catch (_) {}
    }
    return stop;
  };

  const getMeritEditorHosts = (): any[] => {
    const hosts: any[] = [];
    const pushHost = (h: any) => {
      if (!h || typeof h !== 'object') return;
      if (hosts.includes(h)) return;
      hosts.push(h);
    };
    try {
      const w = (typeof window !== 'undefined') ? (window as any) : null;
      pushHost(w);
      try {
        const op = w?.opener;
        if (op && !op.closed) pushHost(op);
      } catch (_) {}
    } catch (_) {}
    return hosts;
  };

  const waitForMeritEditorReady = async (): Promise<any | null> => {
    const start = Date.now();
    const maxWaitMs = Number.isFinite(Number(opts?.meritEditorWaitMs))
      ? Math.max(0, Math.min(10000, Number(opts.meritEditorWaitMs)))
      : 2500;
    const intervalMs = 50;
    while (Date.now() - start <= maxWaitMs) {
      const hosts = getMeritEditorHosts();
      for (const h of hosts) {
        try {
          if (typeof h.__cooptInitMeritFunctionEditor === 'function') {
            h.__cooptInitMeritFunctionEditor();
          }
        } catch (_) {}
        try {
          const ed = h.meritFunctionEditor;
          if (ed && typeof ed.calculateOperandValue === 'function') {
            return ed;
          }
        } catch (_) {}
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return null;
  };

  const editor = await waitForMeritEditorReady();
  if (!editor || typeof editor.calculateOperandValue !== 'function') {
    return { ok: false, reason: 'meritFunctionEditor.calculateOperandValue() is not ready.' };
  }

  // Instrument calculateOperandValue() calls (dominant hot path in most runs).
  let __prevCalcOperandValue = null;
  try {
    if (__profile) {
      __prevCalcOperandValue = editor.calculateOperandValue;
      const original = editor.calculateOperandValue.bind(editor);
      editor.calculateOperandValue = (opObj) => {
        const t = nowMs();
        try {
          return original(opObj);
        } finally {
          const dt = nowMs() - t;
          __profile.counts.calculateOperandValueCalls++;
          __profile.counts.calculateOperandValueMs += dt;
          __profAdd('calculateOperandValue', dt);

          try {
            const opName = (opObj && opObj.operand !== undefined && opObj.operand !== null)
              ? String(opObj.operand)
              : 'UNKNOWN';
            const cfg = (opObj && opObj.configId !== undefined && opObj.configId !== null)
              ? String(opObj.configId)
              : '';

            const byOp = __profile.operandMs;
            const prevOp = byOp[opName] || { ms: 0, calls: 0 };
            prevOp.ms += dt;
            prevOp.calls += 1;
            byOp[opName] = prevOp;

            const key = cfg ? `${opName}|cfg:${cfg}` : `${opName}|cfg:active`;
            const byOpCfg = __profile.operandCfgMs;
            const prevCfg = byOpCfg[key] || { ms: 0, calls: 0 };
            prevCfg.ms += dt;
            prevCfg.calls += 1;
            byOpCfg[key] = prevCfg;

            // Keep last params for this operand+cfg so we can fetch spot debug snapshots.
            __profile.lastSeenOperandCfg[key] = {
              operand: opName,
              configId: cfg,
              param1: opObj?.param1,
              param2: opObj?.param2,
              param3: opObj?.param3,
              param4: opObj?.param4
            };
          } catch (_) {}
        }
      };
    }
  } catch (_) {
    __prevCalcOperandValue = null;
  }

  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) {
    try {
      if (__prevCalcOperandValue) editor.calculateOperandValue = __prevCalcOperandValue;
    } catch (_) {}
    const res = { ok: false, reason: 'systemConfigurations not found.' };
    __emitProfileSummary(res);
    return res;
  }

  const activeCfg = getActiveConfigRef(systemConfig);
  const activeConfigId = activeCfg ? activeCfg.id : null;

  const allConfigs = Array.isArray(systemConfig.configurations) ? systemConfig.configurations : [];
  if (allConfigs.length === 0) {
    try {
      if (__prevCalcOperandValue) editor.calculateOperandValue = __prevCalcOperandValue;
    } catch (_) {}
    const res = { ok: false, reason: 'No configurations found in systemConfigurations.' };
    __emitProfileSummary(res);
    return res;
  }

  // Multi-config optimization: target ALL configurations.
  const targetConfigs = allConfigs;
  const targetConfigIds = targetConfigs
    .filter(c => c && c.id !== undefined && c.id !== null)
    .map(c => String(c.id));

  /** @type {Record<string, any>} */
  const configsById = {};
  for (const c of targetConfigs) {
    if (!c || c.id === undefined || c.id === null) continue;
    configsById[String(c.id)] = c;
  }

  // Validate that every targeted config has Blocks (Design Intent).
  const noBlocks = targetConfigs
    .filter(c => !c || !(c.opticalSubsystems?.length || c.opticalSurfaces?.length))
    .map(c => c?.name ? `${String(c.name)}(${String(c?.id ?? '')})` : String(c?.id ?? ''));
  if (noBlocks.length > 0) {
    try {
      if (__prevCalcOperandValue) editor.calculateOperandValue = __prevCalcOperandValue;
    } catch (_) {}
    const res = { ok: false, reason: `Some configurations have no optical prescription: ${noBlocks.join(', ')}` };
    __emitProfileSummary(res);
    return res;
  }

  const fatalExpandMessages = formatFatalExpandIssues(targetConfigs);
  if (fatalExpandMessages.length > 0) {
    try {
      if (__prevCalcOperandValue) editor.calculateOperandValue = __prevCalcOperandValue;
    } catch (_) {}
    const res = {
      ok: false,
      reason: `Optimize aborted because Invalid surface prescription: ${fatalExpandMessages.join(' || ')}`
    };
    __emitProfileSummary(res);
    return res;
  }

  // Non-persistent override map so Merit evaluation can see in-flight block edits.
  /** @type {Record<string, any[]>} */
  const groupsByConfigId = {};
  /** Full non-block layout state used by Port-routed variables and operands. */
  const assemblyByConfigId = {};
  for (const cid of targetConfigIds) {
    const cfg = configsById[cid];
    groupsByConfigId[cid] = JSON.parse(JSON.stringify(cfg.opticalSubsystems || []));
    assemblyByConfigId[cid] = JSON.parse(JSON.stringify({
      designConnections: cfg.designConnections ?? [],
      opticalSurfaces: cfg.opticalSurfaces ?? [],
      portRoutes: cfg.portRoutes ?? [],
      routeSets: cfg.routeSets ?? [],
    }));
  }

  const autoConfigIds = targetConfigIds.filter(cid =>
    hasAutoRadii(groupsByConfigId[cid].find(group => group.id === 'sequential')?.rows));
  const autoRadii = autoConfigIds.length > 0;
  const autoConfigs = () => autoConfigIds.map(cid => ({
    ...configsById[cid], opticalSubsystems: groupsByConfigId[cid],
  }));
  // Rebind after best-state restores, which may replace the actual rows.
  if (autoRadii) stageAutoRadii(autoConfigs());
  const stageApertures = () => {
    const started = nowMs();
    try {
      bumpOptimizerProfileCount('autoApertureChecks');
      return stageAutoRadii(autoConfigs());
    } catch (error) {
      bumpOptimizerProfileCount('autoApertureRejections');
      if (__profile) __profile.lastRejectedAperture = String(error);
      return null;
    } finally {
      bumpOptimizerProfileCount('autoApertureMs', nowMs()-started);
    }
  };

  let __prevPrescriptionOverride;
  let __prevAssemblyOverride;
  let __prevOpticalRowsOverride;
  let __prevScenarioOverride;
  let sqpSpotPool: OptimizerSpotPool | undefined;
  let taPool: OptimizerSpotPool | undefined;
  let taStopTimer: ReturnType<typeof setInterval> | undefined;
  let __prevMeritFastMode;
  let __prevOptimizerProfileContext;
  let __prevDisableRayTraceDebug;
  let __prevDisablePersistedTableFallback;
  let __prevTaEvalRunId;
  let __persistedOptimizerResultForUi = false;
  try { __prevPrescriptionOverride = (typeof window !== 'undefined') ? window.__cooptPrescriptionOverride : undefined; } catch (_) { __prevPrescriptionOverride = undefined; }
  try { __prevAssemblyOverride = (typeof window !== 'undefined') ? window.__cooptAssemblyOverride : undefined; } catch (_) { __prevAssemblyOverride = undefined; }
  try { __prevOpticalRowsOverride = (typeof globalThis !== 'undefined') ? globalThis.__cooptOpticalSystemRowsOverride : undefined; } catch (_) { __prevOpticalRowsOverride = undefined; }
  try { __prevScenarioOverride = (typeof window !== 'undefined') ? window.__cooptScenarioOverride : undefined; } catch (_) { __prevScenarioOverride = undefined; }
  try { __prevMeritFastMode = (typeof globalThis !== 'undefined') ? globalThis.__cooptMeritFastMode : undefined; } catch (_) { __prevMeritFastMode = undefined; }
  try { __prevOptimizerProfileContext = (typeof globalThis !== 'undefined') ? globalThis.__cooptOptimizerProfileContext : undefined; } catch (_) { __prevOptimizerProfileContext = undefined; }
  try { __prevDisableRayTraceDebug = (typeof globalThis !== 'undefined') ? globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG : undefined; } catch (_) { __prevDisableRayTraceDebug = undefined; }
  try { __prevDisablePersistedTableFallback = (typeof globalThis !== 'undefined') ? (globalThis as any).__cooptDisablePersistedTableFallback : undefined; } catch (_) { __prevDisablePersistedTableFallback = undefined; }
  try { __prevTaEvalRunId = (typeof globalThis !== 'undefined') ? (globalThis as any).__cooptTaEvalRunId : undefined; } catch (_) { __prevTaEvalRunId = undefined; }

  const restorePreOptimizationGlobalsForUiSync = () => {
    try {
      setPrescriptionOverrideGlobal(__persistedOptimizerResultForUi ? undefined : __prevPrescriptionOverride);
    } catch (_) {}
    try {
      setAssemblyOverrideGlobal(__persistedOptimizerResultForUi ? undefined : __prevAssemblyOverride);
    } catch (_) {}
    try {
      if (typeof window !== 'undefined') {
        try { delete (window as any).__cooptOpticalSystemByConfigId; } catch (_) {}
        try { delete (window as any).__cooptSystemConfig; } catch (_) {}
      }
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__persistedOptimizerResultForUi) {
          try { delete globalThis.__cooptOpticalSystemRowsOverride; } catch (_) {
            globalThis.__cooptOpticalSystemRowsOverride = null;
          }
        } else {
          globalThis.__cooptOpticalSystemRowsOverride = __prevOpticalRowsOverride;
        }
      }
    } catch (_) {}
    try {
      setScenarioOverrideGlobal((__prevScenarioOverride && typeof __prevScenarioOverride === 'object') ? __prevScenarioOverride : null);
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevMeritFastMode !== undefined) globalThis.__cooptMeritFastMode = __prevMeritFastMode;
        else {
          try { delete globalThis.__cooptMeritFastMode; } catch (_) {}
        }
      }
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevDisableRayTraceDebug !== undefined) globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG = __prevDisableRayTraceDebug;
        else {
          try { delete globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG; } catch (_) {}
        }
      }
    } catch (_) {}
    try {
      if (__prevCalcOperandValue && editor && typeof editor.calculateOperandValue === 'function') {
        editor.calculateOperandValue = __prevCalcOperandValue;
      }
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevOptimizerProfileContext !== undefined) globalThis.__cooptOptimizerProfileContext = __prevOptimizerProfileContext;
        else {
          try { delete globalThis.__cooptOptimizerProfileContext; } catch (_) {}
        }
      }
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevDisablePersistedTableFallback !== undefined) (globalThis as any).__cooptDisablePersistedTableFallback = __prevDisablePersistedTableFallback;
        else {
          try { delete (globalThis as any).__cooptDisablePersistedTableFallback; } catch (_) {}
        }

        if (__prevTaEvalRunId !== undefined) (globalThis as any).__cooptTaEvalRunId = __prevTaEvalRunId;
        else {
          try { delete (globalThis as any).__cooptTaEvalRunId; } catch (_) {}
        }

        try { delete (globalThis as any).__cooptEvalXKey; } catch (_) {}
        try { delete (globalThis as any).__cooptEvalXKeyApproxTa; } catch (_) {}
      }
    } catch (_) {}
  };

  const publishLatestSystemConfigForUiSync = () => {
    try {
      if (typeof window === 'undefined' || !systemConfig || typeof systemConfig !== 'object') return;
      const cloned = JSON.parse(JSON.stringify(systemConfig));
      window.__cooptSystemConfig = cloned;
      window.__cooptPreferRuntimeSystemConfig = true;
      window.__cooptDeferDerivedUiUntil = Date.now() + 1500;
    } catch (_) {}
  };

  const recalculateMeritIfSurfaceRangesValid = () => {
    try {
      if (!window.meritFunctionEditor || typeof window.meritFunctionEditor.calculateMerit !== 'function') {
        return;
      }

      const meritRows = (typeof window.meritFunctionEditor.getData === 'function')
        ? window.meritFunctionEditor.getData()
        : [];
      if (!Array.isArray(meritRows) || meritRows.length === 0) {
        window.meritFunctionEditor.calculateMerit();
        return;
      }

      const opticalRows = (() => {
        try {
          if (window.tableOpticalSystem && typeof window.tableOpticalSystem.getData === 'function') {
            const rows = window.tableOpticalSystem.getData();
            return Array.isArray(rows) ? rows : [];
          }
        } catch (_) {}
        return [];
      })();

      const validSurfaceIds = new Set<number>();
      for (const row of opticalRows) {
        const objectType = String((row as any)?.['object type'] ?? '').trim().toLowerCase();
        if (objectType === 'object' || objectType === 'image') continue;
        const surfaceId = Number((row as any)?.id);
        if (Number.isFinite(surfaceId)) validSurfaceIds.add(surfaceId);
      }

      const invalidEfflOperand = meritRows.find((operand: any) => {
        if (String(operand?.operand ?? '').trim().toUpperCase() !== 'EFFL') return false;
        const startSurf = Number.parseInt(String(operand?.param2 ?? '').trim(), 10);
        const endSurf = Number.parseInt(String(operand?.param3 ?? '').trim(), 10);
        if (!Number.isFinite(startSurf) || !Number.isFinite(endSurf)) return false;
        for (let surfaceId = startSurf; surfaceId <= endSurf; surfaceId += 1) {
          if (validSurfaceIds.has(surfaceId)) return false;
        }
        return true;
      });

      if (invalidEfflOperand) {
        console.warn('⚠️ [OptimizerMVP] Skipping final merit recalculation because the active merit table references non-existent EFFL surfaces after restore:', {
          operandId: invalidEfflOperand.id,
          range: `${invalidEfflOperand.param2}-${invalidEfflOperand.param3}`,
          availableSurfaces: Array.from(validSurfaceIds).sort((a, b) => a - b)
        });
        return;
      }

      window.meritFunctionEditor.calculateMerit();
    } catch (_) {}
  };

  try {
    setPrescriptionOverrideGlobal(groupsByConfigId);
  } catch (_) {}
  try {
    // Keep a live reference: finite-difference updates mutate these objects in
    // place, so route operands always see the current candidate geometry.
    setAssemblyOverrideGlobal(assemblyByConfigId);
  } catch (_) {}

  // Allow shared yield helpers (e.g. nextFrame()) to attribute time to this run.
  try {
    if (__profile && typeof globalThis !== 'undefined') {
      globalThis.__cooptOptimizerProfileContext = __profile;
    }
  } catch (_) {}

  // Tell merit-function evaluation to use a fast approximation for Spot-based operands.
  // (This avoids the Spot Diagram generator and reduces ray count.)
  try {
    if (spotFastMode && typeof globalThis !== 'undefined') {
      const spotEarlyAbortEnabled = (opts.spotEarlyAbortEnabled === undefined) ? true : !!opts.spotEarlyAbortEnabled;
      const spotEarlyAbortMinAttempt = Number.isFinite(Number(opts.spotEarlyAbortMinAttempt))
        ? Math.max(5, Math.floor(Number(opts.spotEarlyAbortMinAttempt)))
        : 8;
      const spotEarlyAbortMinHitRate = Number.isFinite(Number(opts.spotEarlyAbortMinHitRate))
        ? Math.max(0.001, Math.min(0.999, Number(opts.spotEarlyAbortMinHitRate)))
        : 0.20;
      const spotEarlyAbortMaxHits = Number.isFinite(Number(opts.spotEarlyAbortMaxHits))
        ? Math.max(0, Math.floor(Number(opts.spotEarlyAbortMaxHits)))
        : 8;
      const spotEarlyAbortMaxAttempt = Number.isFinite(Number(opts.spotEarlyAbortMaxAttempt))
        ? Math.max(spotEarlyAbortMinAttempt, Math.floor(Number(opts.spotEarlyAbortMaxAttempt)))
        : 12;
      const spotEarlyAbortMissStreakMin = Number.isFinite(Number(opts.spotEarlyAbortMissStreakMin))
        ? Math.max(5, Math.floor(Number(opts.spotEarlyAbortMissStreakMin)))
        : 8;
      const spotEarlyAbortBlockStreakMin = Number.isFinite(Number(opts.spotEarlyAbortBlockStreakMin))
        ? Math.max(3, Math.floor(Number(opts.spotEarlyAbortBlockStreakMin)))
        : 4;
      const spotEarlyAbortStreakMaxHits = Number.isFinite(Number(opts.spotEarlyAbortStreakMaxHits))
        ? Math.max(0, Math.floor(Number(opts.spotEarlyAbortStreakMaxHits)))
        : 12;

      globalThis.__cooptMeritFastMode = {
        enabled: true,
        reuseNativeOperands: opts?.kktRuntimeCache !== false,
        imageHeightAngleSeeds: new Map(),
        transverseCache: new Map(),
        spotRayCount: activeSpotRayCount,
        spotAnnularRingCount: activeSpotAnnularRingCount(),
        mtfSamplingSize: mtfSamplingSizeFast,
        // Keep semantics aligned with Requirements/Spot Diagram (surfaceIndex, primary wavelength, etc.)
        // while still avoiding reading live UI tables for non-active configs.
        spotUseUiDefaults: true,
        spotUseUiTables: false,
        // Fast-mode early-abort knobs (hit-rate based)
        spotEarlyAbortEnabled,
        spotEarlyAbortMinAttempt,
        spotEarlyAbortMinHitRate,
        spotEarlyAbortMaxHits
        ,
        // Additional early-abort knobs (streak/cap based)
        spotEarlyAbortMaxAttempt,
        spotEarlyAbortMissStreakMin,
        spotEarlyAbortBlockStreakMin,
        spotEarlyAbortStreakMaxHits
      };
    }
  } catch (_) {}

  // Disable ray-tracing detailed debug logging during optimization.
  // This prevents the WASM intersection fast-path from being bypassed due to debugLog being non-null.
  try {
    if (typeof globalThis !== 'undefined') globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG = true;
  } catch (_) {}

  // Avoid using persisted table-data fallback during optimization runs.
  // This prevents stale cross-file localStorage values from contaminating current design state.
  try {
    if (typeof globalThis !== 'undefined') (globalThis as any).__cooptDisablePersistedTableFallback = true;
  } catch (_) {}

  // Ensure the active-config evaluator sees Blocks, not stale live UI tables.
  try {
    if (activeConfigId !== null && activeConfigId !== undefined) {
      const ab = groupsByConfigId[String(activeConfigId)];
      if (Array.isArray(ab)) updateActivePrescriptionOverride(ab,configsById?.[String(activeConfigId)]?.source);
    }
  } catch (_) {}

  // Run-scoped ID for TA cross-eval cache keys (prevents leakage across benchmark runs).
  try {
    if (typeof globalThis !== 'undefined') {
      const rid = `run-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
      (globalThis as any).__cooptTaEvalRunId = rid;
    }
  } catch (_) {}

  try {

  const requirementsRaw = getSystemRequirementsRaw(systemConfig, opts.systemRequirementsRows);
  const requirements = (Array.isArray(requirementsRaw) ? requirementsRaw : [])
    .map(r => normalizeRequirementRow(r, systemConfig, activeConfigId));

  const expandedRequirements = expandRequirementScopesForOptimizer(
    expandRequirementsForTargetConfigs(requirements, targetConfigIds, activeConfigId),
    systemConfig,
    activeConfigId,
    Array.isArray(opts.sourceRows) ? opts.sourceRows : null
  )
    .filter(r => {
      const w = toFiniteNumber(r.weight, 1);
      return w > 0;
    });

  const requirementCount = expandedRequirements.length;
  if (requirementCount === 0) {
    return { ok: false, reason: 'No active System Requirements for any configuration (check operand / enabled / weight).' };
  }

  const residualItems = buildResidualItemsForConfigs(expandedRequirements, configsById, multiScenario);
  const residualCount = residualItems.length;
  if (residualCount === 0) {
    return { ok: false, reason: 'No residual items were generated for the selected configs/scenarios.' };
  }

  const jointState = {
    configsById,
    groupsByConfigId,
    assemblyByConfigId,
    baselineGroupsByConfigId: snapshotGroupsByConfigId(groupsByConfigId),
    baselineAssemblyByConfigId: snapshotAssemblyByConfigId(assemblyByConfigId),
    targetConfigIds,
    activeConfigId
  };

  const cloneForOptimizerResult = (value) => {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return null;
    }
  };

  const buildOptimizerResultSnapshotForUi = () => {
    try {
      const systemConfigSnapshot = cloneForOptimizerResult(systemConfig);
      if (!systemConfigSnapshot || typeof systemConfigSnapshot !== 'object') return null;
      try {
        const snapshotConfigs = Array.isArray(systemConfigSnapshot.configurations) ? systemConfigSnapshot.configurations : [];
        for (const cfg of snapshotConfigs) {
          const cid = String(cfg?.id ?? '').trim();
          const blocks = cid && groupsByConfigId ? groupsByConfigId[cid] : null;
          if (!cfg || !Array.isArray(blocks)) continue;
          const clonedBlocks = cloneForOptimizerResult(blocks) || blocks;
          cfg.opticalSubsystems = clonedBlocks;
          const assembly = assemblyByConfigId?.[cid];
          if (assembly) {
            cfg.designConnections = cloneForOptimizerResult(assembly.designConnections ?? []);
            cfg.opticalSurfaces = cloneForOptimizerResult(assembly.opticalSurfaces ?? []);
            cfg.portRoutes = cloneForOptimizerResult(assembly.portRoutes ?? []);
            cfg.routeSets = cloneForOptimizerResult(assembly.routeSets ?? []);
          }
          updateExpandedOpticalSystemInConfig(cfg);
          if (wavefrontTrials) syncDerivedSystemDataFromOpticalSystem(cfg);
        }
      } catch (_) {}
      const activeId = String(systemConfigSnapshot.activeConfigId ?? jointState?.activeConfigId ?? '').trim();
      const configs = Array.isArray(systemConfigSnapshot.configurations) ? systemConfigSnapshot.configurations : [];
      const activeConfig = configs.find(c => c && String(c.id ?? '') === activeId) || configs[0] || null;
      const opticalSystemRowsSnapshot = Array.isArray(activeConfig?.opticalSystem)
        ? cloneForOptimizerResult(activeConfig.opticalSystem)
        : [];
      return {
        systemConfigSnapshot,
        opticalSystemRowsSnapshot: Array.isArray(opticalSystemRowsSnapshot) ? opticalSystemRowsSnapshot : [],
        activeConfigId: activeId,
      };
    } catch (_) {
      return null;
    }
  };

  const acceptedPrescription = () => {
    const snapshot = buildOptimizerResultSnapshotForUi();
    return {acceptedSystemConfig: snapshot?.systemConfigSnapshot, rows: snapshot?.opticalSystemRowsSnapshot ?? []};
  };
  let __lastOptimizerResultSnapshotForUi = null;

  let bestFeasibleEval = null;
  let bestInfeasibleEval = null;
  let bestScoreEval = null;
  let bestScoreBlocksSnapshot = null;
  const enforceRequiredLimits = method === 'slsqp' ? opts?.kktRequirementsAsConstraints !== false
    : (method === 'kkt-sqp' || method === 'kkt') && opts?.kktRequirementsAsConstraints === true;
  const recordEval = (e) => {
    if (!e) return;
    const snap = (e.blocksSnapshot && typeof e.blocksSnapshot === 'object')
      ? snapshotGroupsByConfigId(e.blocksSnapshot)
      : snapshotGroupsByConfigId(groupsByConfigId);
    const assemblySnap = (e.assemblySnapshot && typeof e.assemblySnapshot === 'object')
      ? snapshotAssemblyByConfigId(e.assemblySnapshot)
      : snapshotAssemblyByConfigId(assemblyByConfigId);
    const scoredEval = { ...e, blocksSnapshot: snap, assemblySnapshot: assemblySnap };
    if (
      !bestScoreEval ||
      (enforceRequiredLimits ? compareEval(e, bestScoreEval) :
        toFiniteNumber(e.score, Infinity) < (toFiniteNumber(bestScoreEval.score, Infinity) - 1e-12))
    ) {
      bestScoreEval = scoredEval;
      bestScoreBlocksSnapshot = snap;
    }
    if (e.feasible) {
      if (!bestFeasibleEval || compareEval(e, bestFeasibleEval)) {
        bestFeasibleEval = scoredEval;
      }
    } else {
      if (!bestInfeasibleEval || compareEval(e, bestInfeasibleEval)) {
        bestInfeasibleEval = scoredEval;
      }
    }
  };
  const getBestEvalSoFar = () => bestFeasibleEval || bestInfeasibleEval;
  const getBestScoreEvalSoFar = () => bestScoreEval || bestFeasibleEval || bestInfeasibleEval;
  // Only materialize per-field tables for progress events. Derivative probes
  // and cached evaluations share an immutable pair of scalars per condition.
  const progressMeasurements = (evaluation: any) =>
    requirementProgress(residualItems, evaluation?.readings);
  // Optional, benchmark-only observer. Trials include rejected probes and
  // finite differences. They must never update the active design or the
  // optimizer's best score. Missing/partial evaluations have no table sum.
  const observeEvaluation = __profile && typeof effectiveOpts.observeEvaluation === 'function'
    ? (kind: string, value?: any, error?: any) => {
      try {
        const score = value && kind !== 'limits' ? progressMeasurements(value).requirementScore : undefined;
        const code = String(error?.diagnostic?.code ?? error?.code ?? '');
        const status = error ? (/^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'failed')
          : kind === 'limits' ? 'limits' : Number.isFinite(score) ? 'measured' : 'unavailable';
        effectiveOpts.observeEvaluation({kind, status, feasible:value?.feasible,
          score:Number.isFinite(score) ? score : null});
      } catch { /* Diagnostics must not influence the numerical result. */ }
    } : null;
  // Resolve the same ordered joint variables for the probes and the stored
  // minima, including per-configuration parameters and assembly placements.
  const escapeMinima = opts.__escapeGlobalMinima ?? [];
  const escapeSearch = opts.__escapeSearch;
  const globalStarts: GlobalStarts | undefined = opts.__globalStarts;
  const globalRestart = !!globalStarts?.round;
  // The Rust kernel returns one scalar residual per minimum. Different
  // basins must remain separate rows of J even when their gradients cancel.
  const escapeCount = escapeMinima.length;
  const escapePosition = () => vars.map(v => Number(getJointCurrentValue(jointState,v.id)));
  const escapeCost = (point?:number[], residuals?:number[]) => {
    if (!escapeCount) return 0;
    const block = escapeSearch.terms(Float64Array.from(point ?? escapePosition()), false);
    if (block.length !== 1+escapeCount) throw new Error('Invalid escape residuals');
    if (residuals) for (let i=1;i<block.length;i++) residuals.push(block[i]);
    bumpOptimizerProfileCount('rustEscapeEvaluations');
    if (__profile?.counts) __profile.counts.rustPeakEscapePenalty =
      Math.max(__profile.counts.rustPeakEscapePenalty || 0, block[0]);
    return block[0];
  };
  const escapeJacobian = (x:number[]):number[][] => {
    if (!escapeCount) return [];
    const block = escapeSearch.terms(Float64Array.from(x),true);
    if (block.length !== 1+escapeCount*x.length) throw new Error('Invalid escape gradient');
    bumpOptimizerProfileCount('rustEscapeGradients');
    return Array.from({length:escapeCount},(_,i) =>
      Array.from(block.subarray(1+i*x.length,1+(i+1)*x.length)) as number[]);
  };
  // The local solve may start uphill. The outer search keeps the original,
  // unpenalized winner and discards untraceable or infeasible departures.
  const escapeDepartures = function* (x:number[], bounds:{min?:number;max?:number}[]) {
    if (!escapeCount || !x.length) return;
    const box = Float64Array.from(bounds.flatMap(b=>[b?.min ?? -Infinity,b?.max ?? Infinity]));
    const current = Float64Array.from(x);
    for (let trial=0;trial<6 && !shouldStop?.();trial++) {
      const point=escapeSearch.departure(current,box,trial);
      if (point.length === x.length) {
        bumpOptimizerProfileCount('rustEscapeDepartures');
        yield Array.from(point) as number[];
      }
    }
  };
  const evalCompositeFromRequirements = () => {
    const req = evaluateRequirementsAllConfigsAllScenarios({
      expandedRequirements, residualItems, multiScenario, collectReadings: !!onProgress
    });
    const violationScore = toFiniteNumber(req.violationScore, 0);
    const softPenalty = toFiniteNumber(req.softPenalty, 0);
    const baseScore = violationScore + softPenalty;
    const escapePenalty = escapeCost();
    const score = baseScore + escapePenalty;
    return {
      merit: 0,
      score,
      baseScore,
      requirementScore: baseScore,
      escapePenalty,
      feasible: !!req.feasible,
      violationScore,
      softPenalty,
      readings: req.readings,
      hardViolations: req.hardViolations || [],
      softViolations: req.softViolations || []
    };
  };

  const evalCompositeFromRequirementsProfiled = __profile
    ? () => {
      return __profileBucketWrap('time_objective_eval', () => {
        const t = nowMs();
        try {
          __profile.counts.evalCompositeCalls++;
          const value = evalCompositeFromRequirements();
          observeEvaluation?.('composite', value);
          return value;
        } catch (error) {
          observeEvaluation?.('composite', undefined, error);
          throw error;
        } finally {
          const dt = nowMs() - t;
          __profile.counts.evalCompositeMs += dt;
          __profAdd('evalCompositeFromRequirements', dt);
        }
      });
    }
    : evalCompositeFromRequirements;

  const jointVars = enumerateJointVariables({ targetConfigIds, groupsByConfigId, assemblyByConfigId, activeConfigId });
  jointState.sharedLimits = jointVars.sharedLimits;
  if (Array.isArray(jointVars.errors) && jointVars.errors.length > 0) {
    return { ok: false, reason: `Design variables are inconsistent across configs: ${jointVars.errors.slice(0, 6).join(' | ')}${jointVars.errors.length > 6 ? ' | ...' : ''}` };
  }

  const vars = (Array.isArray(jointVars.numeric) ? jointVars.numeric : [])
    .map(coerceBlankAsphereToZero)
    .filter(v => v && typeof v.value === 'number' && Number.isFinite(v.value));
  const catVars = Array.isArray(jointVars.categoricalMaterial) ? jointVars.categoricalMaterial : [];
  if (method === 'slsqp' && catVars.length) {
    return {ok:false, reason:'SLSQP は連続変数専用です。ガラス名を固定するか KKT-SQP を選択してください。 / Fix catalog glass variables or select KKT-SQP.'};
  }
  const sweepMaterials = ({evalState, iter, bestEval, commitTrial = null, glassGeometry = null}) => runCategoricalMaterialSweep({
    stageApertures: autoRadii ? stageApertures : null, glassGeometry,
    rankGlass: opts.rankGlass === true, canRankGlass: targetConfigs.length === 1,
    requireFeasibleEdges: autoRadii && enforceRequiredLimits && activeRequirementRows.some(row =>
      row?.enabled !== false && toFiniteNumber(row.weight, 1) > 0 &&
      requirementRole(row) === 'constraint' && followsAperture(row)),
    activeCfg, systemConfig, jointState, categoricalVars: catVars,
    evalState, commitTrial, iter, bestEval, onProgress, shouldStop, multiScenario,
    acceptedSnapshot: buildOptimizerResultSnapshotForUi,
    rejectGlassTrial(error, variableId, from, to) {
      if (!rejectOpticalProbe(error)) return false;
      bumpOptimizerProfileCount('untraceableGlassTrials');
      if (__profile) __profile.lastRejectedGlass = {variableId, from, to, diagnostic: error.diagnostic};
      return true;
    },
    progressMeasurements,
  });
  const hasInfiniteRadiusSeedVars = targetConfigs.some((cfg) => {
    const all = listDesignVariables(cfg || {});
    return Array.isArray(all) && all.some((v) => {
      const key = String(v?.key ?? '').trim();
      const raw = String(v?.value ?? '').trim();
      return /^inf(inity)?$/i.test(raw)
        && (/^(front|back)radius$/i.test(key) || /^radius$/i.test(key) || /^surf\d+radius$/i.test(key));
    });
  });
  const asphereVarCount = vars.filter(v => isAsphereCoefKey(v?.key)).length;

  if (vars.length === 0 && catVars.length === 0) {
    return { ok: false, reason: formatNoVariableReason(activeCfg) };
  }

  // Box constraints stay separate from weighted requirement residuals.
  const resolveBoundsForVarId = (varId: string) => {
    try {
      const parsed = parseJointVariableId(varId);
      const shared = !parsed.configId && jointVars.sharedLimits.get(parsed.baseId);
      if (shared) return {min:shared.min??null,max:shared.max??null};
      const cfgId = parsed.configId ? String(parsed.configId) : String(activeConfigId ?? '');
      const blocks = (jointState && jointState.groupsByConfigId && cfgId)
        ? jointState.groupsByConfigId[cfgId]
        : activeCfg?.opticalSubsystems;
      const entry = groupVariableOptions(blocks, parsed.baseId);
      const opt = (entry && typeof entry === 'object') ? entry.optimize : null;
      let minV = Number.isFinite(Number(opt?.min)) ? Number(opt.min) : null;
      let maxV = Number.isFinite(Number(opt?.max)) ? Number(opt.max) : null;
      const absMaxRaw = Number(opt?.clampAbsMax);
      const clampAbsMax = Number.isFinite(absMaxRaw) ? Math.abs(absMaxRaw) : null;

      if (clampAbsMax !== null) {
        minV = (minV === null) ? -clampAbsMax : Math.max(minV, -clampAbsMax);
        maxV = (maxV === null) ? clampAbsMax : Math.min(maxV, clampAbsMax);
      }

      if (minV !== null && maxV !== null && minV > maxV) {
        const tmp = minV;
        minV = maxV;
        maxV = tmp;
      }
      return { min: minV, max: maxV };
    } catch (_) {
      return { min: null, max: null };
    }
  };

  // LM differences and coordinate moves must start inside the box. Otherwise
  // writing a probe also clamps unrelated coordinates and corrupts the step.
  const evaluateBoxStart = async <T>(evaluate: () => T | Promise<T>, merit: (state:T) => number): Promise<T> => {
    const x = vars.map(v => Number(getJointCurrentValue(jointState, v.id)));
    const bounds = vars.map(v => resolveBoundsForVarId(v.id));
    const clamp = (point:number[]) => point.map((v,i) => Math.max(bounds[i].min ?? -Infinity, Math.min(bounds[i].max ?? Infinity, v)));
    const projected = clamp(x);
    if (x.every((v,i) => v === projected[i])) return evaluate();
    const setPoint = (point: number[]) => point.forEach((v,i) => {
      if (!setJointDesignVariableValue(jointState, vars[i].id, v)) throw new Error('Invalid variable ' + vars[i].id);
    });
    // A midpoint may itself be close to zero optical power. Compare the
    // exact objective of both bounded designs before building a Jacobian.
    const center = interiorStart(x,bounds);
    const candidates = center ? [clamp(center),projected] : [projected];
    let best: { point:number[], state:T } | undefined;
    let failure: unknown;
    for (const point of candidates) {
      setPoint(point);
      try {
        const state = await evaluate();
        if (!best || merit(state) < merit(best.state)) best = {point,state};
      } catch (error) {
        if (!rejectOpticalProbe(error)) throw error;
        failure ??= error;
        if (candidates.length === 1) {
          const retry = interiorStart(x,bounds,1);
          if (retry) candidates.push(clamp(retry));
        }
      }
    }
    if (!best) throw failure;
    if (best.point !== candidates.at(-1)) setPoint(best.point);
    return best.state;
  };
  const rejectOpticalProbe = (error: unknown) => {
    if (!untraceableTrial(error) || shouldStop?.()) return false;
    bumpOptimizerProfileCount('untraceableProbes');
    if (__profile) __profile.lastRejectedSpot = (error as any).diagnostic;
    return true;
  };

  // Helper functions used by both LM and AL methods
  const getScaleForVar = (v) => {
    try {
      const parsed = parseJointVariableId(v.id);
      const cfgId = parsed.configId ? String(parsed.configId) : String(activeConfigId ?? '');
      const blocks = ((jointState && jointState.groupsByConfigId && cfgId)
        ? jointState.groupsByConfigId[cfgId]
        : null) ?? activeCfg?.opticalSubsystems;
      const entry = groupVariableOptions(blocks, parsed.baseId);
      const scaleFromEntry = entry?.optimize && Number.isFinite(Number(entry.optimize.scale)) ? Number(entry.optimize.scale) : null;
      const blockId = String(parsed.baseId ?? '').split('.')[0];
      const block = findPrescriptionParameter({opticalSubsystems:blocks}, parsed.baseId)?.row;
      const qconVariable = isQconCoefficientVariable(block, v.key);
      const base = qconVariable
        ? defaultScaleForSurfaceField(block, v.key)
        : (scaleFromEntry !== null ? Math.max(1e-30, scaleFromEntry) : defaultScaleForSurfaceField(block, v.key));
      if (qconVariable) return base;
      const mag = Math.abs(Number(v.value));
      const s = Math.max(base, Number.isFinite(mag) ? mag : 0);
      return Number.isFinite(s) && s > 0 ? s : base;
    } catch (_) {
      const base = defaultScaleForKey(v?.key);
      const mag = Math.abs(Number(v?.value));
      const s = Math.max(base, Number.isFinite(mag) ? mag : 0);
      return Number.isFinite(s) && s > 0 ? s : base;
    }
  };

  if (opts.__registerEscapePoint) {
    const previousIds = escapeMinima.at(-1)?.ids;
    if (previousIds && (previousIds.length !== vars.length || vars.some((v,i) => previousIds[i] !== v.id))) {
      throw new Error('Design variables changed between escape rounds');
    }
    opts.__registerEscapePoint(() => vars.map(v => {
      const value = Number(getJointCurrentValue(jointState, v.id));
      return { id: v.id, value, scale: getScaleForVar({...v, value}) };
    }));
  }
  const finiteDifferenceStepForVar = (v, localSqp = false) => {
    const x = Number(v.value);
    const absx = Math.abs(x);
    const scale = getScaleForVar(v);
    const qconVariable = (() => {
      try {
        const parsed = parseJointVariableId(v.id);
        const cfgId = parsed.configId ? String(parsed.configId) : String(activeConfigId ?? '');
        const blocks = ((jointState && jointState.groupsByConfigId && cfgId)
          ? jointState.groupsByConfigId[cfgId]
          : null) ?? activeCfg?.opticalSubsystems;
        const blockId = String(parsed.baseId ?? '').split('.')[0];
        const block = findPrescriptionParameter({opticalSubsystems:blocks}, parsed.baseId)?.row;
        return isQconCoefficientVariable(block, v.key);
      } catch (_) {
        return false;
      }
    })();

    // Prefer a scaled step so tiny coef vars get a meaningful derivative.
    // Keep relative step too so large radii still use a reasonable perturbation.
    const relFraction = qconVariable && qconFdStepRel !== null ? qconFdStepRel : fdStepFraction;
    // Coordinate search probes can cross the spot minimum. Differentiate
    // the geometry locally when building the SQP or Gauss–Newton model.
    const localGeometry = localSqp && /^(radius|thickness|semidia|semiX|semiY)$/.test(v.key);
    const rel = absx * (localGeometry && opts.fdStepFraction == null ? 1e-5 : relFraction);
    const scaled = qconVariable && qconFdStepAbs !== null ? qconFdStepAbs
      : scale * (localGeometry && opts.fdScaledStep == null ? 1e-5 : fdScaledStep);

    // Allow per-variable overrides via optimize.fdStepAbs / optimize.fdStepRel if present.
    try {
      const entry = getJointVariableEntry(jointState, v.id);
      const o = entry?.optimize;
      const absOverride = o && Number.isFinite(Number(o.fdStepAbs)) ? Math.max(0, Number(o.fdStepAbs)) : null;
      const relOverride = o && Number.isFinite(Number(o.fdStepRel)) ? Math.max(0, Number(o.fdStepRel)) : null;
      const rel2 = relOverride !== null ? absx * relOverride : rel;
      const h0 = Math.max(rel2, scaled);
      const h = absOverride !== null ? Math.max(absOverride, h0) : Math.max(fdMinStep, h0);
      return Number.isFinite(h) && h > 0 ? h : Math.max(fdMinStep, 1e-18);
    } catch (_) {
      const h = Math.max(fdMinStep, rel, scaled);
      return Number.isFinite(h) && h > 0 ? h : Math.max(fdMinStep, 1e-18);
    }
  };

  const solveLinearSystemWithOptionalWasm = (matrix, rhs, preferSpd = true) => {
    if (__profile && __profile.counts) {
      __profile.counts.wasmLinearSolveCalls = (Number(__profile.counts.wasmLinearSolveCalls) || 0) + 1;
    }

    if (useWasmLinearSolve) {
      const wasmSolved = __profileBucketWrap('time_wasm_call', () => solveLinearSystemWithOptimizerWasm(matrix, rhs, preferSpd));
      if (Array.isArray(wasmSolved) && wasmSolved.length === rhs.length) {
        if (__profile && __profile.counts) {
          __profile.counts.wasmLinearSolveHits = (Number(__profile.counts.wasmLinearSolveHits) || 0) + 1;
        }
        return wasmSolved;
      }
    }

    if (__profile && __profile.counts) {
      __profile.counts.wasmLinearSolveFallbacks = (Number(__profile.counts.wasmLinearSolveFallbacks) || 0) + 1;
    }

    let solved = __profileBucketWrap('time_js_overhead', () => solveSymmetricPositiveDefinite(matrix, rhs));
    if (!solved) solved = __profileBucketWrap('time_js_overhead', () => solveLinearSystemFallback(matrix, rhs));
    return solved;
  };

  const updateTrustRegionRadiusWithOptionalWasm = ({
    predictedReduction,
    actualReduction,
    currentRadius,
    minRadius,
    maxRadius,
    eta1 = 0.25,
    eta2 = 0.75,
    gammaDec = 0.5,
    gammaInc = 2.0
  }) => {
    const nextRadius = __profileBucketWrap('time_wasm_call', () => updateTrustRegionRadiusWasm(
      predictedReduction,
      actualReduction,
      currentRadius,
      eta1,
      eta2,
      gammaDec,
      gammaInc,
      minRadius,
      maxRadius
    ));
    return Number.isFinite(nextRadius) ? nextRadius : null;
  };

  const sanitizeJacobianRows = (J, rowCount, colCount) => {
    const safeRowCount = Number.isFinite(Number(rowCount)) ? Math.max(0, Math.floor(Number(rowCount))) : 0;
    const safeColCount = Number.isFinite(Number(colCount)) ? Math.max(0, Math.floor(Number(colCount))) : 0;
    const out = new Array(safeRowCount);
    for (let i = 0; i < safeRowCount; i++) {
      const srcRow = Array.isArray(J?.[i]) ? J[i] : [];
      const dstRow = new Array(safeColCount).fill(0);
      for (let j = 0; j < safeColCount; j++) {
        const value = Number(srcRow[j]);
        dstRow[j] = Number.isFinite(value) ? value : 0;
      }
      out[i] = dstRow;
    }
    return out;
  };

  const buildNormalEquationsWithOptionalWasm = (J, r, m, n) => {
    if (__profile && __profile.counts) {
      __profile.counts.wasmNormalEqCalls = (Number(__profile.counts.wasmNormalEqCalls) || 0) + 1;
    }

    const rowCount = Math.max(0, Math.min(
      Number.isFinite(Number(m)) ? Math.floor(Number(m)) : 0,
      Array.isArray(J) ? J.length : 0,
      Array.isArray(r) ? r.length : 0,
    ));
    const colCount = Number.isFinite(Number(n)) ? Math.max(0, Math.floor(Number(n))) : 0;

    if (rowCount <= 0 || colCount <= 0) {
      return {
        A: Array.from({ length: colCount }, () => Array(colCount).fill(0)),
        g: Array(colCount).fill(0),
      };
    }

    const sanitizedJ = new Array(rowCount);
    const sanitizedR = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
      const srcRow = Array.isArray(J?.[i]) ? J[i] : [];
      const dstRow = new Array(colCount).fill(0);
      for (let j = 0; j < colCount; j++) {
        const value = Number(srcRow[j]);
        dstRow[j] = Number.isFinite(value) ? value : 0;
      }
      sanitizedJ[i] = dstRow;
      const residual = Number(r[i]);
      sanitizedR[i] = Number.isFinite(residual) ? residual : 0;
    }

    if (useWasmLinearSolve) {
      const wasmBuilt = __profileBucketWrap('time_wasm_call', () => buildNormalEquationsWithOptimizerWasm(sanitizedJ, sanitizedR, rowCount, colCount));
      if (wasmBuilt && Array.isArray(wasmBuilt.A) && Array.isArray(wasmBuilt.g)) {
        if (__profile && __profile.counts) {
          __profile.counts.wasmNormalEqHits = (Number(__profile.counts.wasmNormalEqHits) || 0) + 1;
        }
        return wasmBuilt;
      }
    }

    if (__profile && __profile.counts) {
      __profile.counts.wasmNormalEqFallbacks = (Number(__profile.counts.wasmNormalEqFallbacks) || 0) + 1;
    }

    return __profileBucketWrap('time_js_overhead', () => {
      const A = Array.from({ length: colCount }, () => Array(colCount).fill(0));
      const g = Array(colCount).fill(0);
      for (let j = 0; j < colCount; j++) {
        let gj = 0;
        for (let i = 0; i < rowCount; i++) {
          gj += sanitizedJ[i][j] * sanitizedR[i];
        }
        g[j] = gj;
      }
      for (let j = 0; j < colCount; j++) {
        for (let k = 0; k <= j; k++) {
          let s = 0;
          for (let i = 0; i < rowCount; i++) {
            s += sanitizedJ[i][j] * sanitizedJ[i][k];
          }
          A[j][k] = s;
          A[k][j] = s;
        }
      }
      return { A, g };
    });
  };

  const solveNormalEqMatrixFreeWithOptionalWasm = (J, r, damping, n) => {
    if (!kktUseMatrixFreeCore) return null;
    const __mfT0 = nowMs();
    const matrixFreeCounts = (__profile && __profile.counts) ? __profile.counts : null;
    const completeMatrixFree = (result, fallbackReason = null) => {
      if (matrixFreeCounts) {
        matrixFreeCounts.kktMatrixFreeMs = (Number(matrixFreeCounts.kktMatrixFreeMs) || 0) + Math.max(0, nowMs() - __mfT0);
      }
      if (fallbackReason && matrixFreeCounts) {
        const reason = String(fallbackReason || 'unknown');
        matrixFreeCounts.kktMatrixFreeFallbacks = (Number(matrixFreeCounts.kktMatrixFreeFallbacks) || 0) + 1;
        matrixFreeCounts.kktMatrixFreeLastFallbackReason = reason;
        const histogram = (matrixFreeCounts.kktMatrixFreeFallbackReasons && typeof matrixFreeCounts.kktMatrixFreeFallbackReasons === 'object')
          ? matrixFreeCounts.kktMatrixFreeFallbackReasons
          : (matrixFreeCounts.kktMatrixFreeFallbackReasons = {});
        histogram[reason] = (Number(histogram[reason]) || 0) + 1;
      }
      if (fallbackReason && phaseCDebug) {
        try {
          console.log('[PHASE-C][matrix-free] fallback', {
            reason: String(fallbackReason),
            damping: Number(damping),
            n,
            m: Array.isArray(J) ? J.length : null
          });
        } catch (_) {}
      }
      return result;
    };

    const completeMatrixFreeSuccess = (dx, predictedReduction, cgIters, finalResidualNorm) => {
      if (matrixFreeCounts) {
        matrixFreeCounts.kktMatrixFreeHits = (Number(matrixFreeCounts.kktMatrixFreeHits) || 0) + 1;
        matrixFreeCounts.kktMatrixFreeCgIters = (Number(matrixFreeCounts.kktMatrixFreeCgIters) || 0) + (Number(cgIters) || 0);
        matrixFreeCounts.kktMatrixFreeSolverIters = (Number(matrixFreeCounts.kktMatrixFreeSolverIters) || 0) + (Number(cgIters) || 0);
        matrixFreeCounts.kktMatrixFreeResidualNorm = Number.isFinite(finalResidualNorm) ? finalResidualNorm : Number.NaN;
      }

      if (!Array.isArray(dx) || !dx.every((v) => Number.isFinite(v))) {
        return completeMatrixFree(null, 'non-finite-solution');
      }

      return completeMatrixFree({
        dx,
        predictedReduction: Number.isFinite(predictedReduction) ? predictedReduction : Number.NaN
      });
    };

    if (!Array.isArray(J) || !Array.isArray(r) || n <= 0) return completeMatrixFree(null, 'invalid-input-shape');

    const m = Math.max(0, Math.min(J.length, r.length));
    if (m <= 0) return completeMatrixFree(null, 'invalid-residual-shape');

    const sanitizedJ = sanitizeJacobianRows(J, m, n);
    const sanitizedR = new Array(m);
    for (let i = 0; i < m; i++) {
      const residual = Number(r[i]);
      sanitizedR[i] = Number.isFinite(residual) ? residual : 0;
    }

    const jFlat = new Float64Array(m * n);
    for (let i = 0; i < m; i++) {
      const rowBase = i * n;
      for (let j = 0; j < n; j++) {
        const value = Number(sanitizedJ[i][j]);
        if (!Number.isFinite(value)) return completeMatrixFree(null, 'non-finite-jacobian');
        jFlat[rowBase + j] = value;
      }
    }

    if (__profile && __profile.counts) {
      __profile.counts.kktMatrixFreeCalls = (Number(__profile.counts.kktMatrixFreeCalls) || 0) + 1;
    }

    const g = new Array(n).fill(0);
    for (let j = 0; j < n; j++) {
      let gj = 0;
      for (let i = 0; i < m; i++) {
        gj += sanitizedJ[i][j] * sanitizedR[i];
      }
      g[j] = gj;
    }
    const b = g.map((v) => -v);

    const lambda = Number.isFinite(Number(damping)) ? Math.max(0, Number(damping)) : 0;
    const matvec = (v) => {
      if (!Array.isArray(v) || v.length !== n) return null;
      let out = __profileBucketWrap('time_wasm_call', () => normalEqMatvecFlatWasm(jFlat, m, n, v, lambda));
      if (Array.isArray(out) && out.length === n) {
        return out;
      }
      return __profileBucketWrap('time_js_overhead', () => {
        const tmp = new Array(m).fill(0);
        for (let i = 0; i < m; i++) {
          let s = 0;
          const rowBase = i * n;
          for (let j = 0; j < n; j++) s += jFlat[rowBase + j] * v[j];
          tmp[i] = s;
        }
        const y = new Array(n).fill(0);
        for (let j = 0; j < n; j++) {
          let s = 0;
          for (let i = 0; i < m; i++) s += jFlat[i * n + j] * tmp[i];
          y[j] = s + lambda * v[j];
        }
        return y;
      });
    };

    const maxIter = Number.isFinite(Number(opts?.kktMatrixFreeCgMaxIter))
      ? Math.max(4, Math.floor(Number(opts.kktMatrixFreeCgMaxIter)))
      : Math.max(12, Math.min(6 * n, 192));
    const tolRel = Number.isFinite(Number(opts?.kktMatrixFreeCgTolRel))
      ? Math.max(1e-12, Number(opts.kktMatrixFreeCgTolRel))
      : 1e-8;
    const tolAbsOpt = Number.isFinite(Number(opts?.kktMatrixFreeCgTolAbs))
      ? Math.max(1e-15, Number(opts.kktMatrixFreeCgTolAbs))
      : null;

    const diagA = new Array(n).fill(0);
    for (let j = 0; j < n; j++) {
      let sumSq = 0;
      for (let i = 0; i < m; i++) {
        const v = jFlat[i * n + j];
        sumSq += v * v;
      }
      const d = sumSq + lambda;
      diagA[j] = Number.isFinite(d) && d > 1e-12 ? d : 1e-12;
    }

    const x = new Array(n).fill(0);
    let residual = b.slice();
    const z = new Array(n).fill(0);
    for (let i = 0; i < n; i++) z[i] = residual[i] / diagA[i];
    let p = z.slice();

    const bNorm = Math.sqrt(Math.max(0, dot(b, b)));
    const tolAbs = tolAbsOpt !== null ? tolAbsOpt : Math.max(1e-12, bNorm * tolRel);
    let finalResidualNorm = Math.sqrt(Math.max(0, dot(residual, residual)));

    let rz = dot(residual, z);
    if (!Number.isFinite(rz) || rz <= 0) {
      // When b is already near zero, x=0 is a valid converged solution.
      if (finalResidualNorm <= tolAbs) {
        return completeMatrixFreeSuccess(x, 0, 0, finalResidualNorm);
      }
      return completeMatrixFree(null, 'invalid-initial-rz');
    }

    let cgIters = 0;
    for (let k = 0; k < maxIter; k++) {
      cgIters = k + 1;
      const Ap = matvec(p);
      if (!Array.isArray(Ap) || Ap.length !== n) return completeMatrixFree(null, 'matvec-failed');

      const pAp = dot(p, Ap);
      if (!Number.isFinite(pAp) || Math.abs(pAp) <= 1e-30) return completeMatrixFree(null, 'degenerate-pap');
      const alpha = rz / pAp;
      if (!Number.isFinite(alpha)) return completeMatrixFree(null, 'invalid-alpha');

      for (let i = 0; i < n; i++) {
        x[i] += alpha * p[i];
        residual[i] -= alpha * Ap[i];
      }

      const rNorm = Math.sqrt(Math.max(0, dot(residual, residual)));
      if (!Number.isFinite(rNorm)) return completeMatrixFree(null, 'non-finite-residual');
      finalResidualNorm = rNorm;
      if (rNorm <= tolAbs) {
        break;
      }

      for (let i = 0; i < n; i++) z[i] = residual[i] / diagA[i];
      const rzNext = dot(residual, z);
      if (!Number.isFinite(rzNext) || rzNext <= 0) return completeMatrixFree(null, 'invalid-rz-next');

      const beta = rzNext / Math.max(1e-30, rz);
      if (!Number.isFinite(beta)) return completeMatrixFree(null, 'invalid-beta');
      for (let i = 0; i < n; i++) {
        p[i] = z[i] + beta * p[i];
      }
      rz = rzNext;
    }

    const Adx = matvec(x);
    if (!Array.isArray(Adx) || Adx.length !== n) return completeMatrixFree(null, 'post-matvec-failed');
    const linear = dot(g, x);
    const quad = 0.5 * dot(x, Adx);
    const predictedReduction = -(linear + quad);

    return completeMatrixFreeSuccess(x, predictedReduction, cgIters, finalResidualNorm);
  };

  // The pool belongs to this solve. Jobs carry the full prescription and
  // field, so no optical result survives a variable change or a restart.
  const openSpotPool = (seeds: Map<string, {x:number;y:number}>) => {
    const nativeSpotHost = hasOpticalHost() || !!cliKernel();
    const observed = (workers:number, result:{accelerator?:string;gpuAimedRays:number;gpuTracedRays?:number;gpuDifferentiatedRays?:number;prepareMs:number;kernelMs:number;waitMs:number}) => {
      if (result.gpuAimedRays) {
        const device=result.accelerator==='cuda-oxide'?'oxide':'cubecl';
        bumpOptimizerProfileCount(device+'AimBatches');
        bumpOptimizerProfileCount(device+'AimedRays',result.gpuAimedRays);
        if (result.gpuTracedRays) bumpOptimizerProfileCount(device+'TracedRays',result.gpuTracedRays);
        if (result.gpuDifferentiatedRays) bumpOptimizerProfileCount(device+'DifferentiatedRays',result.gpuDifferentiatedRays);
      }
      if (result.kernelMs >= COOPT_OPTIMIZER_UI_YIELD_MIN_INTERVAL_MS) lastNativeSpotResponseAt = nowMs();
      bumpOptimizerProfileCount('nativeSpotPrepareMs', result.prepareMs);
      bumpOptimizerProfileCount('nativeSpotKernelMs', result.kernelMs);
      bumpOptimizerProfileCount('nativeSpotWaitMs', result.waitMs);
      bumpOptimizerProfileCount('nativeSpotTimed');
      bumpOptimizerProfileCount('nativeSpotBatches');
      if (workers>0) bumpOptimizerProfileCount('nativeSpotRayonCalls');
      else bumpOptimizerProfileCount('nativeSpotSerialCalls');
      if (__profile?.counts) __profile.counts.maxSpotRayonWorkers = Math.max(
        workers, Number(__profile.counts.maxSpotRayonWorkers) || 0);
    };
    const surfaces = nativeSpotHost ? nativeSurfaceSpots(() => !!sqpSpotPool?.closed, observed, opts?.gpuAiming, bumpOptimizerProfileCount) : undefined;
    sqpSpotPool = new OptimizerSpotPool(seeds, nativeSpotHost
      ? async (job, trial) => {
        if ('surfaceRequest' in job) return surfaces!(job, trial);
        const result = await runOptimizerSpotKernel(job, opts?.gpuAiming);
        observed(result.workers,result);
        return result.metrics;
      } : undefined);
  };

  // CD and LM must trace the same fields as the requirements editor.
  // Keep the asynchronous per-design cache and restore the configuration
  // override when a probe fails as well as when it succeeds.
  const createResidualEvaluator = () => {
    const fast = (globalThis as any).__cooptMeritFastMode;
    if (commonSpots && fast?.enabled && !multiScenario && targetConfigIds.length === 1
        && groupsByConfigId[targetConfigIds[0]]?.length === 1
        && !(window as any).__cooptDisableRequirementRustFirst
        && (hasOpticalHost() || !!cliKernel() || (opticalWorkersEnabled() && navigator.hardwareConcurrency > 1))
        && Array.from(optimizerSpotGroups(residualItems,new Map()).values()).some(g=>g.length>1)) {
      openSpotPool(fast.imageHeightAngleSeeds);
    }
    const nonFiniteResidualPenalty = Number.isFinite(Number(opts.nonFiniteResidualPenalty))
      ? Math.max(1, Number(opts.nonFiniteResidualPenalty))
      : 1e4;

    // Debug aid: record the worst residual contributor so we can see which operand
    // is driving the cost to ~1e9 (e.g., when an operand returns 1e9).
    let __cooptLastResidualDebugAt = 0;
    const __cooptResidualDebugThrottleMs = 200;

    // Residuals are built from Requirements violation amounts.
    // Hard+soft are both included as residuals (soft continues to improve after feasible).
    const evalResidualsNow = async () => {
      /** @type {number[]} */
      const residuals = [];
      const operandValueCache = new Map();

      // Also compute the linear composite score (same semantics as evalCompositeFromRequirements)
      // without re-evaluating operands.
      let feasible = true;
      let violationScore = 0;
      let softPenalty = 0;
      const hardViolations = [];
      const softViolations = [];

      // Multi-config correctness: `getOpticalSystemRows()` consults globalThis.__cooptOpticalSystemRowsOverride.
      // When evaluating residuals for different configIds, we must swap the override accordingly,
      // otherwise many operands appear constant (J≈0 → dx≈0 → pred≈0 → rho=0) and LM stalls.
      let __prevOptRows = undefined;
      const __rowsByCfg = new Map();
      let __lastCfgId = null;

      let worst = null;
      let worstContribution = -Infinity;
      let nonFiniteCount = 0;

      const prev = getScenarioOverrideGlobal();
      const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};
      let __prevRuntimeCache = null;

      const itemsArr = Array.isArray(residualItems) ? residualItems : [];
      const readings = onProgress ? new Float64Array(2 * itemsArr.length).fill(NaN) : undefined;
      // The table reduces each requirement to one value. The solver
      // still sees one residual per condition.
      const displayed = new Map<string,{rms:boolean, sum:number, count:number}>();
      const refs = referencePass(expandedRequirements);
      try {
        try {
          __prevRuntimeCache = (editor && editor._runtimeCache !== undefined) ? editor._runtimeCache : null;
          if (editor) {
            editor._runtimeCache = new Map();
            if (__profile) __profile.counts.meritRuntimeCacheEnabled = (Number(__profile.counts.meritRuntimeCacheEnabled) || 0) + 1;
          }
        } catch (_) {
          __prevRuntimeCache = null;
        }

        try {
          __prevOptRows = (typeof globalThis !== 'undefined') ? globalThis.__cooptOpticalSystemRowsOverride : undefined;
        } catch (_) {
          __prevOptRows = undefined;
        }

        for (let itemIndex = 0; itemIndex < itemsArr.length; itemIndex++) {
          const it = itemsArr[itemIndex];
          const r = it?.req;
          const cfgIdRaw = String(it?.configId ?? '').trim();
          const cfgId = cfgIdRaw || String(activeConfigId ?? '').trim();
        const sid = it?.scenarioId ? String(it.scenarioId) : null;
        const sw = toFiniteNumber(it?.scenarioWeight, 1);

        const w = Math.max(0, toFiniteNumber(r?.weight, 1)) * Math.max(0, toFiniteNumber(sw, 1));
        if (!(w > 0)) {
          residuals.push(0);
          continue;
        }

        const sqrtW = (w >= 0) ? Math.sqrt(w) : NaN;
        if (!Number.isFinite(sqrtW)) {
          residuals.push(0);
          continue;
        }

        if (cfgId) {
          if (sid) overrideMap[cfgId] = sid;
          else delete overrideMap[cfgId];
          setScenarioOverrideGlobal(overrideMap);
        }

        // Switch optical system override to the config under evaluation.
        try {
          if (__lastCfgId !== cfgId) {
            __lastCfgId = cfgId;
            if (__rowsByCfg.has(cfgId)) {
              if (typeof globalThis !== 'undefined') globalThis.__cooptOpticalSystemRowsOverride = __rowsByCfg.get(cfgId);
            } else {
              const blocks = (groupsByConfigId && cfgId) ? groupsByConfigId[cfgId] : null;
              let rows = null;
              if (Array.isArray(blocks)) {
                const expanded = projectedPrescription(blocks,configsById[cfgId]?.source);
                rows = (expanded && Array.isArray(expanded.rows)) ? expanded.rows : null;
              }
              __rowsByCfg.set(cfgId, rows);
              if (typeof globalThis !== 'undefined') globalThis.__cooptOpticalSystemRowsOverride = rows;
            }
          }
        } catch (_) {}

        // Evaluate this whole candidate with the same wavelength batches as
        // the table. Coupled rows and mixed configurations stay sequential.
        if ((method === 'cd' || (method === 'lm' && commonSpots)) && itemIndex === 0 && !refs && !multiScenario &&
            itemsArr.every(item => String(item.configId) === cfgId && !item.scenarioId && Number(item.req?.weight ?? 1) > 0)) {
          await prefetchOptimizerSpotRequirementGroups(editor, itemsArr, operandValueCache, async () => {},
            sqpSpotPool?.closed ? undefined : sqpSpotPool);
        }

        const opObj = {
          operand: r?.operand,
          configId: cfgId,
          param1: r?.param1,
          param2: r?.param2,
          param3: r?.param3,
          param4: r?.param4,
          param5: r?.param5,
          routeFieldIndex: r?.routeFieldIndex,
          routeSpectrumIndex: r?.routeSpectrumIndex,
          __reqOp: r?.op,
          target: r?.target,
          weight: r?.weight
        };
        refs?.bind(r, opObj, sid);

        const opCacheKey = optimizerOperandCacheKey(it);

        let rawValue;
        if (operandValueCache.has(opCacheKey)) {
          if (__profile) __profile.counts.operandValueCacheHits = (Number(__profile.counts.operandValueCacheHits) || 0) + 1;
          rawValue = operandValueCache.get(opCacheKey);
        } else {
          if (__profile) __profile.counts.operandValueCacheMisses = (Number(__profile.counts.operandValueCacheMisses) || 0) + 1;
          if (editor && typeof editor.calculateOperandValueAsync === 'function') {
            rawValue = await editor.calculateOperandValueAsync(opObj);
          } else {
            rawValue = editor.calculateOperandValue(opObj);
          }
          operandValueCache.set(opCacheKey, rawValue);
        }

        const evaluated = computeAmountOrPenalty(r?.op, rawValue, r?.target, r?.tol);
        refs?.record(r, sid, evaluated.current, evaluated.ok ? evaluated.amount : null);
        const current = evaluated.current;
        let residualVal = 0;
        const amount = evaluated.amount;
        let worstReason = evaluated.reason;

        if (evaluated.reason !== 'ok' && evaluated.reason !== 'violation') {
          nonFiniteCount++;
          residualVal = sqrtW * nonFiniteResidualPenalty;
        } else {
          residualVal = sqrtW * Math.max(0, amount);
          if (readings) {
            readings[2*itemIndex] = current;
            readings[2*itemIndex+1] = amount;
          }
        }

        residuals.push(residualVal);
        if (!multiScenario && Number.isFinite(amount)) {
          const key = String(r.id ?? itemIndex);
          const cell = displayed.get(key) ?? {rms:displayRms(r),sum:0,count:0};
          const value = w * Math.max(0,amount);
          cell.sum += cell.rms ? value * value : value;
          cell.count++;
          displayed.set(key,cell);
        }

        // Composite score (linear penalty) and violation lists.
        try {
          if (Number.isFinite(amount) && amount > 0) {
            const entry = {
              id: r?.id,
              operand: r?.operand,
              configId: cfgId,
              scenarioId: sid ? String(sid) : null,
              op: r?.op,
              target: r?.target,
              tol: r?.tol,
              weight: w,
              current,
              amount,
              reason: worstReason
            };

            feasible = false;
            violationScore += w * amount;
            hardViolations.push(entry);
          }
        } catch (_) {}

        const contrib = residualVal * residualVal;
        if (Number.isFinite(contrib) && contrib > worstContribution) {
          worstContribution = contrib;
          worst = {
            itemIndex,
            residual: residualVal,
            contribution: contrib,
            reason: worstReason,
            reqId: r?.id,
            operand: r?.operand,
            op: r?.op,
            target: r?.target,
            tol: r?.tol,
            configId: cfgId,
            scenarioId: sid,
            current,
            amount,
            weight: w,
            param1: r?.param1,
            param2: r?.param2,
            param3: r?.param3,
            param4: r?.param4
          };
        }
        }
      } finally {
        try {
          if (typeof globalThis !== 'undefined') {
            globalThis.__cooptOpticalSystemRowsOverride = __prevOptRows;
          }
        } catch (_) {}
        try {
          if (editor) editor._runtimeCache = __prevRuntimeCache;
        } catch (_) {}
      }

      try {
        // residuals were evaluated in the loop above.
      } finally {
        try {
          setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
        } catch (_) {}
      }

      const unpenalizedCost = norm2Squared(residuals);
      const escapePenalty = escapeCost(undefined,residuals);
      const cost = unpenalizedCost + escapePenalty;

      const tableScore = !nonFiniteCount && displayed.size
        ? Array.from(displayed.values()).reduce((sum, r) => sum + (r.rms ? Math.sqrt(r.sum / r.count) : r.sum), 0)
        : NaN;
      // CD ranks scalar scores. Count a multi-field RMS once, as in the
      // requirements table. Summing every condition would multiply its
      // weight relative to focal length and F-number as fields are added.
      if (method === 'cd' && displayed.size) {
        violationScore = Number.isFinite(tableScore) ? tableScore : Infinity;
      }
      const composite = {
        merit: 0,
        feasible,
        violationScore,
        softPenalty,
        score: escapeCount ? Math.sqrt(cost) : violationScore + softPenalty,
        requirementScore: violationScore + softPenalty,
        unpenalizedCost,
        readings,
        tableScore,
        escapePenalty,
        hardViolations,
        softViolations
      };

      try {
        if (typeof window !== 'undefined') {
          const t = Date.now();

          // If the worst residual came from a Spot operand, link it to Spot debug snapshots.
          let spotDebugKey = null;
          let spotDebug = null;
          let isSpotWorst = false;
          try {
            if (worst && worst.operand && String(worst.operand).startsWith('SPOT_SIZE')) {
              isSpotWorst = true;
              spotDebugKey = `operand:${String(worst.operand ?? '')}|cfg:${String(worst.configId ?? '')}`
                + `|p1:${String(worst.param1 ?? '')}|p2:${String(worst.param2 ?? '')}`
                + `|p3:${String(worst.param3 ?? '')}|p4:${String(worst.param4 ?? '')}`;
              const fastByKey = getSpotSizeDebugFastByKeyMap();
              const anyByKey = (window.__cooptSpotSizeDebugByKey && typeof window.__cooptSpotSizeDebugByKey === 'object')
                ? window.__cooptSpotSizeDebugByKey
                : null;
              spotDebug = (fastByKey && spotDebugKey && fastByKey[spotDebugKey])
                ? fastByKey[spotDebugKey]
                : (anyByKey && spotDebugKey && anyByKey[spotDebugKey])
                  ? anyByKey[spotDebugKey]
                  : null;
            }
          } catch (_) {
            isSpotWorst = false;
            spotDebugKey = null;
            spotDebug = null;
          }

          const prevDbg = getLastOptimizerResidualDebug();
          const shouldForceUpdateForSpot = isSpotWorst && (spotDebugKey && (!prevDbg || prevDbg.spotDebugKey !== spotDebugKey || !prevDbg.spotDebug));
          const shouldUpdate = shouldForceUpdateForSpot || (t - __cooptLastResidualDebugAt >= __cooptResidualDebugThrottleMs);
          if (shouldUpdate) {
            __cooptLastResidualDebugAt = t;
            setLastOptimizerResidualDebug({
              at: t,
              method,
              residualCount: residuals.length,
              nonFiniteCount,
              cost,
              worst,
              spotDebugKey,
              spotDebug
            });
          }
        }
      } catch (_) {}
      return { cost, residuals, breakdown: null, composite };
    };

    const evalResidualsNowProfiled = __profile
      ? async () => {
        const tBucket = nowMs();
        const t = nowMs();
        try {
          __profile.counts.evalResidualsNowCalls++;
          const value = await evalResidualsNow();
          observeEvaluation?.('residuals', value.composite);
          return value;
        } catch (error) {
          observeEvaluation?.('residuals', undefined, error);
          throw error;
        } finally {
          const dt = nowMs() - t;
          __profile.counts.evalResidualsNowMs += dt;
          __profAdd('evalResidualsNow', dt);

          const bucketDt = Math.max(0, nowMs() - tBucket);
          const buckets = __profile.timingBuckets || (__profile.timingBuckets = {
            time_objective_eval: 0,
            time_wasm_call: 0,
            time_js_overhead: 0
          });
          buckets.time_objective_eval = (Number(buckets.time_objective_eval) || 0) + bucketDt;
          __profile.counts.timeObjectiveEvalCalls = (Number(__profile.counts.timeObjectiveEvalCalls) || 0) + 1;
        }
      }
      : evalResidualsNow;
    return evalResidualsNowProfiled;
  };

  // DLS/LM mode
  if (method === 'lm') {
    const t0 = nowMs();

    let __prevOpticalSystemRowsOverride;
    try {
      __prevOpticalSystemRowsOverride = (typeof globalThis !== 'undefined') ? globalThis.__cooptOpticalSystemRowsOverride : undefined;
    } catch (_) {
      __prevOpticalSystemRowsOverride = undefined;
    }

    try {
    const evalResidualsNowProfiled = createResidualEvaluator();

    const snapshotX = () => {
      return vars.map(v => ({
        id: v.id,
        value: Number(getJointCurrentValue(jointState, v.id))
      })).filter(e => Number.isFinite(e.value));
    };

    const setX = (x) => {
      for (const e of x) {
        setJointDesignVariableValue(jointState, e.id, e.value);
      }
    };

    const splitVariableId = (variableId) => {
      const id = String(variableId ?? '').trim();
      const dot = id.indexOf('.');
      if (dot <= 0) return { blockId: '', key: '' };
      return { blockId: id.slice(0, dot), key: id.slice(dot + 1) };
    };

    const maybeSave = (_why) => {
      // No-op in multi-config mode: evaluator reads from window.__cooptPrescriptionOverride.
    };


    const initialDamping = opts.lmLambda0 != null ? lmLambda0 : lmTau;
    let lambda = initialDamping;
    let completedIterations = 0;
    let best = Infinity;
    let before = Infinity;
    let bestCost = Infinity;
    let trustRegionDeltaEff = trustRegionDelta;
    let bestXSnapshot = null;
    let rejectStreak = 0;
    let restartCount = 0;

    const evalStateLM = () => evalCompositeFromRequirementsProfiled();

    // If a previous run ever set material(V)=AIR, fix it up before starting LM.
    await sanitizeAirMaterialsInDesignIntent({
      activeCfg,
      systemConfig,
      jointState,
      categoricalVars: catVars,
      evalState: evalStateLM,
      onProgress,
      shouldStop,
      multiScenario,
      method: 'lm'
    });

    try {
      const ab = groupsByConfigId[String(activeConfigId)];
      if (Array.isArray(ab)) updateActivePrescriptionOverride(ab,configsById?.[String(activeConfigId)]?.source);
    } catch (_) {}
    let initial = await evaluateBoxStart(evalResidualsNowProfiled, state => state.cost);
    if (escapeCount) {
      const start = escapePosition();
      for (const point of escapeDepartures(start,vars.map(v=>resolveBoundsForVarId(v.id)))) {
        setX(point.map((value,i)=>({id:vars[i].id,value})));
        try {
          const candidate=await evalResidualsNowProfiled();
          if (Number.isFinite(candidate.cost) && candidate.residuals.every(v=>Number.isFinite(v) && Math.abs(v)<1e8)) {
            initial=candidate;
            bumpOptimizerProfileCount('escapeDeparturesTraced');
            break;
          }
        } catch(error) {
          if (!rejectOpticalProbe(error)) throw error;
        }
        setX(start.map((value,i)=>({id:vars[i].id,value})));
      }
    }
    const initialEval = (initial && initial.composite) ? initial.composite : evalCompositeFromRequirementsProfiled();
    recordEval(initialEval);
    before = initialEval.score;
    best = (getBestEvalSoFar() || initialEval).score;
    bestCost = Number.isFinite(initial?.cost) ? initial.cost : Infinity;
    bestXSnapshot = snapshotX();

    if (initialEval.feasible && before <= 0) {
      if (onProgress) {
        try {
          onProgress({
            phase: 'done',
            iter: 0,
            current: before,
            best,
            method: 'lm',
            multiScenario,
            requirementCount,
            residualCount: Array.isArray(initial?.residuals) ? initial.residuals.length : 0,
            feasible: true,
            violationScore: 0,
            softPenalty: 0,
            ms: 0
          });
        } catch (_) {}
        await nextFrame();
      }

      return {
        ok: true,
        aborted: false,
        before,
        best,
        iterations: 0,
        variables: vars.length + catVars.length,
        method: 'lm',
        feasible: true,
        violationScore: 0,
        softPenalty: 0,
        hardViolations: [],
        softViolations: []
      };
    }

    // Optional: categorical material sweep (discrete) before LM.
    // This keeps LM on numeric vars but allows Material to change.
    if (catVars && catVars.length > 0) {
      const sweep = await sweepMaterials({
        evalState: evalStateLM,
        iter: 0,
        bestEval: getBestEvalSoFar() || initialEval
      });
      if (sweep && sweep.bestEval) {
        recordEval(sweep.bestEval);
        // Recompute residuals baseline after discrete change.
        const re = await evalResidualsNowProfiled();
        const reEval = (re && re.composite) ? re.composite : evalCompositeFromRequirementsProfiled();
        recordEval(reEval);
        before = reEval.score;
        best = (getBestEvalSoFar() || reEval).score;
      }
    }

    // If there are only categorical vars (e.g. Doublet.material1/material2),
    // we can still optimize via discrete sweep.
    if (vars.length === 0) {
      const before0Eval = getBestEvalSoFar() || initialEval;
      const before0 = before;
      let best0 = (getBestEvalSoFar() || before0Eval).score;
      let stall0 = 0;
      let completed0 = 0;

      if (onProgress) {
        try {
          onProgress({
            phase: 'start',
            iter: 0,
            current: before0,
            best: best0,
            method: 'lm',
            multiScenario,
            requirementCount,
            residualCount: Array.isArray(initial?.residuals) ? initial.residuals.length : 0,
            feasible: before0Eval ? before0Eval.feasible : undefined,
            violationScore: before0Eval ? before0Eval.violationScore : undefined,
            softPenalty: before0Eval ? before0Eval.softPenalty : undefined
          });
        } catch (_) {}
        await nextFrame();
      }

      for (const { index, run } of iterations(Core, maxIterations)) {
        const iter = index + 1;
        if (run) bumpOptimizerProfileCount('rustIterations');
        if (shouldStop && shouldStop()) break;
        completed0 = iter;

        const sweep = await sweepMaterials({
          evalState: evalStateLM,
          iter,
          bestEval: getBestEvalSoFar() || before0Eval
        });

        if (sweep && sweep.bestEval) recordEval(sweep.bestEval);

        if (sweep && sweep.changed && sweep.bestEval) {
          best0 = (getBestEvalSoFar() || sweep.bestEval).score;
          stall0 = 0;
        } else {
          stall0++;
          if (!runUntilStopped && stall0 >= stallLimit) break;
        }

      }

      // Final sync to tables
      try {
        const finalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
        restoreBestSnapshotAndPersist({ finalEval, jointState, systemConfig, configsById, targetConfigIds });
      } catch (_) {}

      restorePreOptimizationGlobalsForUiSync();
      publishLatestSystemConfigForUiSync();

      try {
        if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
          await window.ConfigurationManager.loadActiveConfigurationToTables({
            applyToUI: true,
            suppressOpticalSystemDataChanged: true,
          });
        }
      } catch (_) {}
      try {
        if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
          recalculateMeritIfSurfaceRangesValid();
        }
      } catch (_) {}
      try {
        if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
          window.systemRequirementsEditor.evaluateAndUpdateNow();
        }
      } catch (_) {}

      const aborted0 = shouldStop ? !!shouldStop() : false;
      const finalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
      const finalCompositeEval0 = evalCompositeFromRequirementsProfiled();
      const finalViolationScore0 = Number.isFinite(finalCompositeEval0?.violationScore)
        ? finalCompositeEval0.violationScore
        : (finalEval ? finalEval.violationScore : 0);
      const finalSoftPenalty0 = Number.isFinite(finalCompositeEval0?.softPenalty)
        ? finalCompositeEval0.softPenalty
        : (finalEval ? finalEval.softPenalty : 0);
      const finalFeasible0 = (finalCompositeEval0?.feasible !== undefined)
        ? !!finalCompositeEval0.feasible
        : (finalEval ? finalEval.feasible : true);
      const finalBestScore0 = Number.isFinite(finalEval?.score)
        ? finalEval.score
        : best0;
      const finalObjectiveScore0 = Number.isFinite(finalBestScore0)
        ? finalBestScore0
        : (Number.isFinite(finalCompositeEval0?.score)
          ? finalCompositeEval0.score
          : best0);
      if (onProgress) {
        try {
          onProgress({
            phase: 'done',
            iter: completed0,
              current: finalObjectiveScore0,
              best: finalBestScore0,
            method: 'lm',
            multiScenario,
            requirementCount,
            ms: Math.round(nowMs() - t0),
            feasible: finalFeasible0,
            violationScore: finalViolationScore0,
            softPenalty: finalSoftPenalty0
          });
        } catch (_) {}
        await nextFrame();
      }

      return {
        ok: true,
        aborted: aborted0,
        before: before0,
          best: finalBestScore0,
        iterations: completed0,
        variables: catVars.length,
        method: 'lm',
        feasible: finalFeasible0,
        violationScore: finalViolationScore0,
        softPenalty: finalSoftPenalty0,
        objectiveScore: finalObjectiveScore0,
        ...buildOptimizerResultSnapshotForUi(),
        hardViolations: finalEval ? finalEval.hardViolations : [],
        softViolations: finalEval ? finalEval.softViolations : []
      };
    }

    if (onProgress) {
      const be = getBestEvalSoFar();
      try {
        onProgress({
          phase: 'start',
          iter: 0,
          current: before,
          requirementScore: initialEval.tableScore,
            ...progressMeasurements(initialEval),
          best,
          method: 'lm',
          multiScenario,
          requirementCount,
          residualCount: Array.isArray(initial?.residuals) ? initial.residuals.length : 0,
          feasible: be ? be.feasible : undefined,
          violationScore: be ? be.violationScore : undefined,
          softPenalty: be ? be.softPenalty : undefined
        });
      } catch (_) {}
      await nextFrame();
    }

    // Reset aspheric coefficients at the start if option is enabled (helps avoid local minima)
    if (resetAsphericCoefs) {
      const resetCount = resetAsphericCoefficientsToZero({ configsById, targetConfigIds });
      if (resetCount > 0) {
        // Sync to tables after reset
        try {
          if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
            await window.ConfigurationManager.loadActiveConfigurationToTables({
              applyToUI: false,
              suppressOpticalSystemDataChanged: true,
            });
          }
        } catch (_) {}
        // Re-evaluate initial state after reset
        before0Eval = await evalStateLM();
        before = before0Eval.cost;
        best = before;
      }
    }

    let stageIndex = 0;
    let stageNoImprove = 0;
    const lastStageIndex = Math.max(0, stageMaxCoefList.length - 1);

    // User preference: once rho hits 0 (flat/degenerate LM model), do not inject random perturbations.
    let __lmExploreDisabledAfterZeroRho = false;

    for (const { index, run } of iterations(Core, maxIterations)) {
      const iter = index + 1;
      if (run) bumpOptimizerProfileCount('rustIterations');
      // Stage-dependent trust region: only Stage 0 uses smaller steps
      // Stage 0: moderate steps (0.05) for base optimization
      // Stage 1+: full steps (trustRegionDelta=0.15) for fast convergence
      const stageBaseTrustDelta = stageIndex === 0 ? 0.05 : trustRegionDelta;
      if (iter === 1 || trustRegionDeltaEff > stageBaseTrustDelta * 1.5) {
        trustRegionDeltaEff = stageBaseTrustDelta;
      }
      if (shouldStop && shouldStop()) {
        if (onProgress) {
          try { onProgress({ phase: 'stopped', iter, current: best, best, method: 'lm', multiScenario, requirementCount }); } catch (_) {}
          await nextFrame();
        }
        break;
      }

      completedIterations = iter;

      const curVarsAll = vars.map(v => ({ ...v, value: Number(getJointCurrentValue(jointState, v.id)) }))
        .filter(v => v && typeof v.value === 'number' && Number.isFinite(v.value));
      const maxCoef = stageMaxCoefList[Math.min(stageIndex, lastStageIndex)];
      let curVars = staged
        ? curVarsAll.filter(v => stageAllowsVariable(v.key, maxCoef))
        : curVarsAll;

      // Safety + staging correctness: if the stage filter yields no variables (common when only
      // coef vars are marked V and maxCoef=0), try enabling the lowest-order coef first.
      if (curVars.length === 0 && curVarsAll.length > 0) {
        const relaxedMax = Math.max(1, Number.isFinite(Number(maxCoef)) ? Number(maxCoef) : 1);
        const partial = curVarsAll.filter(v => stageAllowsVariable(v.key, relaxedMax));
        curVars = (partial.length > 0) ? partial : curVarsAll;
      }

      const n = curVars.length;
      const x0 = curVars.map(v => v.value);
      const ids = curVars.map(v => v.id);
      const keys = curVars.map(v => v.key);
      const scales = curVars.map(v => getScaleForVar(v));
      const hasAsphereVars = curVars.some((v) => isAsphereCoefKey(v?.key) || /conic$/i.test(String(v?.key || '')));

      // Evaluate base residuals
      const base = await evalResidualsNowProfiled();
      const r0 = base.residuals;
      const m = r0.length;
      const cost0 = base.cost;
      if (!Number.isFinite(cost0)) {
        return { ok: false, reason: 'Requirements residual evaluation returned non-finite value.' };
      }
      const baseEval = (base && base.composite) ? base.composite : evalCompositeFromRequirementsProfiled();
      recordEval(baseEval);
      best = (getBestEvalSoFar() || baseEval).score;
      if (Number.isFinite(cost0) && cost0 < bestCost) bestCost = cost0;

      if (onProgress) {
        try {
          // Debug info: track aspheric coefficient values during optimization
          const asphericVars = curVars.filter(v => isAsphereCoefKey(v.key) || /conic$/i.test(v.key));
          const asphericDebug = asphericVars.length > 0 ? {
            count: asphericVars.length,
            values: asphericVars.map(v => ({ key: v.key, value: v.value }))
          } : undefined;

          onProgress({
            phase: 'iter',
            iter,
            current: baseEval.score,
            best,
            lambda,
            method: 'lm',
            multiScenario,
            requirementCount,
            residualCount: m,
            feasible: baseEval.feasible,
            violationScore: baseEval.violationScore,
            softPenalty: baseEval.softPenalty,
            bestFeasibleFound: !!bestFeasibleEval,
            stageIndex,
            stageMaxCoef: maxCoef,
            activeVariables: n,
            asphericDebug
          });
        } catch (_) {}
        await nextFrame();
      }

      // Build Jacobian J (m x n) via forward differences.
      if (onProgress) {
        try { onProgress({ phase: 'jacobian', iter, current: baseEval.score, best, lambda, method: 'lm', multiScenario, requirementCount, residualCount: m }); } catch (_) {}
        await nextFrame();
      }

      const lmJacobianStart = __profile ? nowMs() : 0;
      /** @type {number[][]} */
      const J = Array.from({ length: m }, () => Array(n).fill(0));

      for (let j = 0; j < n; j++) {
        if (shouldStop && shouldStop()) break;

        const xj = x0[j];
        const h = finiteDifferenceStepForVar({ id: ids[j], key: keys[j], value: xj });
        const bounds = resolveBoundsForVarId(ids[j]);
        const steps = [boundedDifferenceStep(xj, h, bounds)];
        if (!steps[0]) continue;
        // Restore the base even if a surface cannot be aimed on this side.
        const br = await probeDifference([xj], [0], steps, [bounds], async ([probe]) => {
          if (!setJointDesignVariableValue(jointState, ids[j], probe)) throw new Error('Invalid variable ' + ids[j]);
          try { return await evalResidualsNowProfiled(); }
          finally { setJointDesignVariableValue(jointState, ids[j], xj); }
        }, rejectOpticalProbe);
        updateColumns(Core, J, r0, br.residuals, { [j]: steps[0] }, [j]);
        if (Core) bumpOptimizerProfileCount('rustFdColumns');
        if (__profile) bumpOptimizerProfileCount('lmColumns');
        
        if (onProgress) {
          try { onProgress({ phase: 'jacobian-col', iter, col: j + 1, cols: n, current: baseEval.score, best, lambda, method: 'lm', multiScenario, requirementCount, residualCount: m }); } catch (_) {}
          await nextFrame();
        }
      }

      if (escapeCount) {
        const columns = ids.map(id => vars.findIndex(v => v.id===id));
        const slopes = escapeJacobian(escapePosition());
        for(let i=0;i<escapeCount;i++) J[m-escapeCount+i]=columns.map(k=>slopes[i][k]);
      }
      if (__profile) {
        bumpOptimizerProfileCount('lmJacobianCalls');
        bumpOptimizerProfileCount('lmJacobianMs', nowMs() - lmJacobianStart);
      }

      if (shouldStop && shouldStop()) break;

      // Compute normal equations: A = J^T J, g = J^T r
      const ne = buildNormalEquationsWithOptionalWasm(J, r0, m, n);
      const A = ne.A;
      const g = ne.g;

      // Add Tikhonov regularization for aspheric coefficients (if enabled)
      // Adds alphaReg to diagonal elements for aspheric coefficient variables
      // This penalizes large coefficient magnitudes, improving manufacturability
      if (asphericRegularization > 0) {
        for (let i = 0; i < n; i++) {
          const key = keys[i];
          if (isAsphereCoefKey(key)) {
            A[i][i] += asphericRegularization;
          }
        }
      }

      // Numerical stability: ensure all diagonal elements are positive
      // This prevents singular or near-singular matrices
      const minDiag = 1e-30;
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(A[i][i]) || A[i][i] < minDiag) {
          A[i][i] = minDiag;
        }
      }

      const b = g.map(v => -v);
      const packedA = Core ? Float64Array.from(A.flat()) : null;
      const packedG = Core ? Float64Array.from(g) : null;
      const packedScales = Core ? Float64Array.from(scales) : null;
      const lmSolve = (rhs: number[], radius = Infinity) => {
        if (Core) {
          const sol = Core.lm_step(packedA, Float64Array.from(rhs), lambda, packedScales, radius);
          if (sol.length === n) {
            bumpOptimizerProfileCount('rustLmSolves');
            return Array.from(sol);
          }
        }
        const Ad = A.map((row, i) => {
          const copy = row.slice();
          const d = row[i];
          copy[i] = d + lambda * (Number.isFinite(d) && d > 0 ? d : 1) + lambda;
          return copy;
        });
        const result = solveLinearSystemWithOptionalWasm(Ad, rhs, true);
        if (result && Number.isFinite(radius)) {
          const norm = result.reduce((v, d, i) => Math.max(v, Math.abs(d / (scales[i] || 1))), 0);
          if (norm > radius && Number.isFinite(norm)) return result.map(d => d * (radius / norm));
        }
        return result;
      };

      if (onProgress) {
        try { onProgress({ phase: 'solve', iter, current: baseEval.score, best, lambda, method: 'lm', multiScenario, requirementCount, residualCount: m, lmCost: cost0 }); } catch (_) {}
        await nextFrame();
      }

      let dx = lmSolve(b, trustRegion ? trustRegionDeltaEff : Infinity);
      if (!dx) {
        // Stability tuning: linear solver failed, increase damping
        lambda *= lmLambdaUp;
        // Safety check: if lambda becomes too large, the problem may be ill-conditioned
        if (lambda > 1e10) {
          lambda = initialDamping;
          trustRegionDeltaEff = trustRegionDelta * 0.5;
        }
        continue;
      }


      // Numerical stability check: detect NaN or Inf in step
      let stepValid = true;
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(dx[i])) {
          stepValid = false;
          break;
        }
      }
      if (!stepValid) {
        // Numerical instability detected, increase damping significantly
        lambda *= lmLambdaUp * lmLambdaUp;
        trustRegionDeltaEff = Math.max(trustRegionDelta, trustRegionDeltaEff * 0.5);
        continue;
      }

      // Detect a near-zero step in scaled coordinates.
      let dxScaledMaxAbs = 0;
      for (let i = 0; i < n; i++) {
        const si = scales[i] || 1;
        const di = dx[i] / si;
        const a = Math.abs(di);
        if (a > dxScaledMaxAbs) dxScaledMaxAbs = a;
      }
      const flatLmStep = !(Number.isFinite(dxScaledMaxAbs)) || dxScaledMaxAbs < 1e-12;

      const exploreThisIter = (lmExploreWhenFlat && flatLmStep && !__lmExploreDisabledAfterZeroRho);

      const makeRandomStep = (alpha) => {
        const step = new Array(n);
        const baseDelta = trustRegion ? trustRegionDeltaEff : 0.2;
        const maxScaled = Math.max(1e-12, Math.min(1.0, Number(alpha) || 1) * baseDelta);
        for (let i = 0; i < n; i++) {
          const si = scales[i] || 1;
          const u = (Math.random() * 2 - 1);
          step[i] = u * maxScaled * si;
        }
        return step;
      };

      const defaultAlphas = backtracking
        ? Array.from({ length: backtrackingMaxTries }, (_, i) => Math.pow(0.5, i))
        : [1];
      const alphas = exploreThisIter
        ? Array.from({ length: Math.max(1, lmExploreTries) }, (_, i) => defaultAlphas[Math.min(i, defaultAlphas.length - 1)] ?? 1)
        : factors(run, defaultAlphas.length, false, () => false, () => false);

      let accepted = false;
      let acceptedEval = null;
      let acceptedCost = Infinity;
      let acceptedAlpha = 1;
      let acceptedRho = 0;
      let acceptedDxStep = null;

      const predictedReductionForStep = (dxStep) => {
        if (Core) return Core.predict(packedA, packedG, Float64Array.from(dxStep));
        // Predicted decrease using the linearized model: m(0) - m(dx)
        // For LM method: pred = dx^T * g + 0.5 * dx^T * A * dx
        // where g = -J^T * r (gradient) and A = J^T * J
        // This is more accurate than the simplified version
        try {
          // Linear term: dx^T * g
          let linearTerm = 0;
          for (let i = 0; i < n; i++) {
            linearTerm += dxStep[i] * g[i];
          }
          
          // Quadratic term: 0.5 * dx^T * A * dx
          let quadTerm = 0;
          for (let i = 0; i < n; i++) {
            let sum = 0;
            for (let k = 0; k < n; k++) {
              sum += A[i][k] * dxStep[k];
            }
            quadTerm += dxStep[i] * sum;
          }
          quadTerm *= 0.5;
          
          const pred = -(linearTerm + quadTerm); // Negative because g points downhill
          return Number.isFinite(pred) ? pred : NaN;
        } catch (_) {
          return NaN;
        }
      };

      const computeLmGeodesicStep = async (baseStep) => {
        if (!lmGeodesicAcceleration) return null;
        if (lmGeodesicAsphereOnly && !hasAsphereVars) return null;
        if (!Array.isArray(baseStep) || baseStep.length !== n) return null;

        let velocityNormScaled = 0;
        for (let i = 0; i < n; i++) {
          const si = scales[i] || 1;
          const vi = baseStep[i] / si;
          velocityNormScaled += vi * vi;
        }
        velocityNormScaled = Math.sqrt(Math.max(0, velocityNormScaled));
        if (!Number.isFinite(velocityNormScaled) || velocityNormScaled < 1e-12) return null;

        const probeAlpha = lmGeodesicProbeAlpha;
        const xProbe = x0.map((v, i) => v + probeAlpha * baseStep[i]);
        for (let k = 0; k < n; k++) {
          setJointDesignVariableValue(jointState, ids[k], xProbe[k]);
        }
        maybeSave('candidate');

        let probeResiduals = null;
        try {
          const probeEval = await evalResidualsNowProfiled();
          probeResiduals = Array.isArray(probeEval?.residuals) ? probeEval.residuals : null;
        } finally {
          for (let k = 0; k < n; k++) {
            setJointDesignVariableValue(jointState, ids[k], x0[k]);
          }
          maybeSave('restore');
        }

        if (!Array.isArray(probeResiduals) || probeResiduals.length < m) return null;

        const fvv = new Array(m).fill(0);
        for (let row = 0; row < m; row++) {
          let jv = 0;
          const jRow = J[row];
          for (let col = 0; col < n; col++) {
            jv += Number(jRow?.[col]) * Number(baseStep[col]);
          }
          const probeResidual = Number(probeResiduals[row]);
          const baseResidual = Number(r0[row]);
          const numerator = probeResidual - baseResidual - probeAlpha * jv;
          const secondDirectional = (2 * numerator) / (probeAlpha * probeAlpha);
          fvv[row] = Number.isFinite(secondDirectional) ? secondDirectional : 0;
        }

        const rhsAccel = buildNormalEquationsWithOptionalWasm(J, fvv, m, n).g.map((v) => -v);
        const accel = lmSolve(rhsAccel);
        if (!Array.isArray(accel) || accel.length !== n) return null;

        let accelNormScaled = 0;
        for (let i = 0; i < n; i++) {
          const si = scales[i] || 1;
          const ai = Number(accel[i]) / si;
          accelNormScaled += ai * ai;
        }
        accelNormScaled = Math.sqrt(Math.max(0, accelNormScaled));
        if (!Number.isFinite(accelNormScaled)) return null;

        const accelRatio = (2 * accelNormScaled) / Math.max(1e-12, velocityNormScaled);
        if (!Number.isFinite(accelRatio) || accelRatio > lmGeodesicAccelLimit) {
          return null;
        }

        const corrected = baseStep.map((v, i) => v + 0.5 * Number(accel[i]));
        if (trustRegion) {
          let maxAbs = 0;
          for (let i = 0; i < n; i++) {
            const si = scales[i] || 1;
            const di = corrected[i] / si;
            const a = Math.abs(di);
            if (a > maxAbs) maxAbs = a;
          }
          const delta = trustRegionDeltaEff;
          if (Number.isFinite(maxAbs) && maxAbs > delta && maxAbs > 0) {
            const factor = delta / maxAbs;
            for (let i = 0; i < n; i++) corrected[i] *= factor;
          }
        }

        for (const value of corrected) {
          if (!Number.isFinite(value)) return null;
        }

        return {
          step: corrected,
          accelRatio,
          velocityNormScaled,
          accelNormScaled
        };
      };

      let geodesicBaseStep = null;
      if (!exploreThisIter) {
        try {
          geodesicBaseStep = await computeLmGeodesicStep(dx);
        } catch (_) {
          geodesicBaseStep = null;
        }
      }

      for (const alpha of alphas) {
        const dxStep = exploreThisIter
          ? makeRandomStep(alpha)
          : ((alpha === 1 && geodesicBaseStep && Array.isArray(geodesicBaseStep.step))
            ? geodesicBaseStep.step.slice()
            : dx.map(v => alpha * v));
        // Candidate x
        const xCand = Core ? Array.from(Core.trial(Float64Array.from(x0), Float64Array.from(dxStep), 1))
          : x0.map((v, i) => v + dxStep[i]);
        for (let k = 0; k < n; k++) {
          setJointDesignVariableValue(jointState, ids[k], xCand[k]);
        }
        maybeSave('candidate');

        const cand = await evalResidualsNowProfiled().catch(error => {
          if (!rejectOpticalProbe(error)) throw error;
          return null;
        });
        if (!cand) {
          for (let k = 0; k < n; k++) setJointDesignVariableValue(jointState, ids[k], x0[k]);
          continue;
        }
        const cost1 = cand.cost;
        const candEval = (cand && cand.composite) ? cand.composite : evalCompositeFromRequirementsProfiled();

        const pred = predictedReductionForStep(dxStep);
        const act = (Number.isFinite(cost0) && Number.isFinite(cost1)) ? (cost0 - cost1) : NaN;
        const rho = (Number.isFinite(act) && Number.isFinite(pred) && pred > 1e-30) ? (act / pred) : 0;

        if (onProgress) {
          try {
            onProgress({
              phase: 'candidate',
              iter,
              current: candEval.score,
              best,
              lambda,
              method: 'lm',
              multiScenario,
              requirementCount,
              residualCount: m,
              feasible: candEval.feasible,
              violationScore: candEval.violationScore,
              softPenalty: candEval.softPenalty,
              alpha,
              rho,
              geodesicAccelRatio: (alpha === 1 && geodesicBaseStep) ? Number(geodesicBaseStep.accelRatio) : undefined,
              stageIndex,
              stageMaxCoef: maxCoef
            });
          } catch (_) {}
          await nextFrame();
        }

        // Accept based on the LM objective we actually minimized (squared residual cost).
        // Use rho only for damping adaptation; do not reject true improvements.
        if (Core) bumpOptimizerProfileCount('rustTrialChecks');
        let improved = Core ? Core.lm_accept(cost0, cost1) : Number.isFinite(cost1) && cost1 < cost0;
        let winner = candEval, winnerCost = cost1;
        if (improved && autoRadii) {
          const stage = stageApertures();
          if (!stage) improved = false;
          else if (stage.changed) {
            const measured = await evalResidualsNowProfiled().catch(error => {
              if (!rejectOpticalProbe(error)) throw error;
              return null;
            });
            improved = !!measured && Number.isFinite(measured.cost) && measured.cost < cost0;
            if (!improved) stage.rollback();
            else {
              winner = measured.composite ?? evalCompositeFromRequirementsProfiled();
              winnerCost = measured.cost;
            }
          }
        }
        if (improved) {
          accepted = true;
          acceptedEval = winner;
          acceptedCost = winnerCost;
          acceptedAlpha = alpha;
          acceptedRho = autoRadii && pred > 1e-30 ? (cost0 - winnerCost) / pred : rho;
          acceptedDxStep = dxStep.slice();
          break;
        }

        // Restore before trying smaller alpha
        for (let k = 0; k < n; k++) {
          setJointDesignVariableValue(jointState, ids[k], x0[k]);
        }
        maybeSave('restore');
      }

      if (accepted && acceptedEval) {
        recordEval(acceptedEval);
        const bestBefore = best;
        best = (getBestEvalSoFar() || acceptedEval).score;
        const costBefore = bestCost;
        if (Number.isFinite(acceptedCost) && acceptedCost < bestCost) bestCost = acceptedCost;
        if (Number.isFinite(acceptedCost) && acceptedCost <= bestCost) {
          bestXSnapshot = snapshotX();
        }

        rejectStreak = 0;

        // Adaptive trust region: if rho is high, allow larger steps; otherwise decay back to base.
        // Stability tuning: prevents trust region from becoming too small or too large
        // This is especially helpful for spot-size hinge constraints where the quadratic model is
        // only reliable intermittently.
        if (trustRegion) {
          const minDelta = trustRegionDelta * 0.1; // Prevent collapse to zero
          const actualReduction = Number.isFinite(cost0) && Number.isFinite(acceptedCost) ? (cost0 - acceptedCost) : 0;
          const predictedReduction = acceptedDxStep ? predictedReductionForStep(acceptedDxStep) : Number.NaN;
          const wasmRadius = updateTrustRegionRadiusWithOptionalWasm({
            predictedReduction,
            actualReduction,
            currentRadius: trustRegionDeltaEff,
            minRadius: minDelta,
            maxRadius: trustRegionDeltaMax,
            gammaDec: 0.95,
            gammaInc: 1.25
          });
          if (Number.isFinite(wasmRadius)) {
            trustRegionDeltaEff = wasmRadius;
          } else if (acceptedRho > 0.75) {
            trustRegionDeltaEff = Math.min(trustRegionDeltaMax, Math.max(trustRegionDelta, trustRegionDeltaEff * 1.25));
          } else if (acceptedRho > 0.25) {
            trustRegionDeltaEff = Math.min(trustRegionDeltaMax, Math.max(trustRegionDelta, trustRegionDeltaEff * 1.05));
          } else {
            trustRegionDeltaEff = Math.max(minDelta, trustRegionDeltaEff * 0.95);
          }
        }

        // Nielsen/Marquardt adaptive lambda update based on gain ratio.
        // This uses a smooth function rather than discrete thresholds for better behavior.
        // Reference: Nielsen, H.B. (1999), "Damping Parameter in Marquardt's Method"
        // factor = max(1/3, 1 - (2*rho - 1)^3) when rho > threshold
        if (Core) {
          lambda = Core.lm_damping(lambda, acceptedRho, lmLambdaUp, lmLambdaDown);
        } else {
          const factor = acceptedRho > 1e-4
            ? Math.max(lmLambdaDown, Math.min(1, Math.max(1/3, 1 - (2 * acceptedRho - 1) ** 3)))
            : lmLambdaUp;
          lambda = Math.max(1e-18, lambda * factor);
        }

        // Once rho is 0 (degenerate/flat model), permanently disable random exploration steps.
        // This matches the requested behavior: no perturbation after rho=0.
        if (!__lmExploreDisabledAfterZeroRho && Number.isFinite(acceptedRho) && acceptedRho === 0) {
          __lmExploreDisabledAfterZeroRho = true;
        }
        // Drive continuation on the LM objective (cost), not the composite linear score.
        stageNoImprove = (bestCost < costBefore) ? 0 : (stageNoImprove + 1);

        if (onProgress) {
          try {
            await onProgress({
              phase: 'accept',
              ...(autoRadii ? acceptedPrescription() : {}),
              iter,
              current: acceptedEval.score,
              requirementScore: acceptedEval.tableScore,
              ...progressMeasurements(acceptedEval),
              best,
              lambda,
              method: 'lm',
              multiScenario,
              requirementCount,
              residualCount: m,
              feasible: acceptedEval.feasible,
              violationScore: acceptedEval.violationScore,
              softPenalty: acceptedEval.softPenalty,
              alpha: acceptedAlpha,
              rho: acceptedRho,
              stageIndex,
              stageMaxCoef: maxCoef
            });
          } catch (_) {}
          await nextFrame();
        }
      } else {
        // Reject: ensure we are restored and increase damping.
        for (let k = 0; k < n; k++) {
          setJointDesignVariableValue(jointState, ids[k], x0[k]);
        }
        maybeSave('reject');

        lambda *= lmLambdaUp;
        stageNoImprove++;
        rejectStreak++;

        if (trustRegion) {
          // Stability tuning: On rejection, shrink toward base with minimum threshold
          const minDelta = trustRegionDelta * 0.1;
          const rejectedPred = predictedReductionForStep(dx);
          const wasmRadius = updateTrustRegionRadiusWithOptionalWasm({
            predictedReduction: rejectedPred,
            actualReduction: 0,
            currentRadius: trustRegionDeltaEff,
            minRadius: minDelta,
            maxRadius: trustRegionDeltaMax,
            gammaDec: 0.9,
            gammaInc: 1.1
          });
          trustRegionDeltaEff = Number.isFinite(wasmRadius) ? wasmRadius : Math.max(minDelta, trustRegionDeltaEff * 0.9);
        }
        
        // Stability check: if lambda is becoming extremely large, reset
        if (lambda > 1e12) {
          lambda = initialDamping * 100;
          trustRegionDeltaEff = trustRegionDelta * 0.5;
        }

        // If we're stuck rejecting, try a controlled restart: restore best state and jitter coef vars.
        if (
          restartMaxCount > 0
          && restartJitterScaled > 0
          && rejectStreak >= restartOnRejectStreak
          && restartCount < restartMaxCount
          && bestXSnapshot
        ) {
          restartCount++;
          rejectStreak = 0;
          stageNoImprove = 0;
          lambda = initialDamping;
          trustRegionDeltaEff = trustRegionDelta;

          try {
            setX(bestXSnapshot);
          } catch (_) {
            try {
              for (const e of bestXSnapshot) setJointDesignVariableValue(jointState, e.id, e.value);
            } catch (_) {}
          }

          const varsNow = vars.map(v => ({ ...v, value: Number(getJointCurrentValue(jointState, v.id)) }))
            .filter(v => v && typeof v.value === 'number' && Number.isFinite(v.value));
          const coefLike = (v) => {
            const k = String(v?.key ?? '');
            return /^coef\d+$/i.test(k) || /^asphcoef\d+$/i.test(k) || k.toLowerCase().includes('coef');
          };
          const maxCoefNow = stageMaxCoefList[Math.min(stageIndex, lastStageIndex)];
          const stageAllowed = varsNow.filter(v => (!staged || stageAllowsVariable(v.key, maxCoefNow)));
          const coefCandidates = stageAllowed.filter(v => coefLike(v));
          const jitterable = (coefCandidates.length > 0) ? coefCandidates : stageAllowed;
          for (const v of jitterable) {
            const scale = getScaleForVar(v);
            const u = (Math.random() * 2 - 1);
            const dv = u * restartJitterScaled * scale;
            const next = Number(v.value) + dv;
            if (Number.isFinite(next)) setJointDesignVariableValue(jointState, v.id, next);
          }
          maybeSave('restart');

          if (onProgress) {
            try {
              const rr = await evalResidualsNowProfiled();
              const ee = (rr && rr.composite) ? rr.composite : evalCompositeFromRequirementsProfiled();
              onProgress({
                phase: 'restart',
                iter,
                current: ee.score,
                best,
                lambda,
                method: 'lm',
                multiScenario,
                requirementCount,
                residualCount: Array.isArray(rr?.residuals) ? rr.residuals.length : undefined,
                stageIndex,
                stageMaxCoef: maxCoefNow,
                activeVariables: jitterable.length,
                restartCount
              });
            } catch (_) {}
            await nextFrame();
          }
        }
        if (onProgress) {
          try {
            onProgress({
              phase: 'reject',
              iter,
              current: baseEval.score,
              best,
              lambda,
              method: 'lm',
              multiScenario,
              requirementCount,
              residualCount: m,
              feasible: baseEval.feasible,
              violationScore: baseEval.violationScore,
              softPenalty: baseEval.softPenalty,
              stageIndex,
              stageMaxCoef: maxCoef
            });
          } catch (_) {}
          await nextFrame();
        }
      }

      // Stage advancement on stall (continuation): if we are not improving, unlock more coef.
      if (staged && stageIndex < lastStageIndex && stageNoImprove >= stageStallLimit) {
        stageIndex++;
        stageNoImprove = 0;
        if (onProgress) {
          try {
            onProgress({
              phase: 'stage',
              iter,
              current: best,
              best,
              lambda,
              method: 'lm',
              multiScenario,
              requirementCount,
              stageIndex,
              stageMaxCoef: stageMaxCoefList[Math.min(stageIndex, lastStageIndex)]
            });
          } catch (_) {}
          await nextFrame();
        }
      }

    }

    // Final sync to tables (push expanded rows into Tabulator without requiring a reload)
    try {
      const finalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
      restoreBestSnapshotAndPersist({ finalEval, jointState, systemConfig, configsById, targetConfigIds });
    } catch (_) {}

    restorePreOptimizationGlobalsForUiSync();
    publishLatestSystemConfigForUiSync();

    try {
      if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
        await window.ConfigurationManager.loadActiveConfigurationToTables({
          applyToUI: true,
          suppressOpticalSystemDataChanged: true,
        });
      }
    } catch (_) {}
    try {
      if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
        recalculateMeritIfSurfaceRangesValid();
      }
    } catch (_) {}
    try {
      if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
        window.systemRequirementsEditor.evaluateAndUpdateNow();
      }
    } catch (_) {}

    const t1 = nowMs();

    const finalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
    const finalCompositeEval = evalCompositeFromRequirementsProfiled();
    const finalViolationScore = Number.isFinite(finalCompositeEval?.violationScore)
      ? finalCompositeEval.violationScore
      : (finalEval ? finalEval.violationScore : 0);
    const finalSoftPenalty = Number.isFinite(finalCompositeEval?.softPenalty)
      ? finalCompositeEval.softPenalty
      : (finalEval ? finalEval.softPenalty : 0);
    const finalFeasible = (finalCompositeEval?.feasible !== undefined)
      ? !!finalCompositeEval.feasible
      : (finalEval ? finalEval.feasible : true);
    const finalBestScore = Number.isFinite(finalEval?.score)
      ? finalEval.score
      : best;
    const finalObjectiveScore = Number.isFinite(finalBestScore)
      ? finalBestScore
      : (Number.isFinite(finalCompositeEval?.score)
        ? finalCompositeEval.score
        : best);

    if (onProgress) {
      try {
        onProgress({
          phase: 'done',
          iter: completedIterations,
            current: finalObjectiveScore,
            best: finalBestScore,
          method: 'lm',
          multiScenario,
          requirementCount,
          ms: Math.round(t1 - t0),
          feasible: finalFeasible,
          violationScore: finalViolationScore,
          softPenalty: finalSoftPenalty
        });
      } catch (_) {}
      await nextFrame();
    }

    const aborted = shouldStop ? !!shouldStop() : false;
    return {
      ok: true,
      aborted,
      before,
        best: finalBestScore,
      iterations: completedIterations,
      variables: vars.length + catVars.length,
      method: 'lm',
      feasible: finalFeasible,
      violationScore: finalViolationScore,
      softPenalty: finalSoftPenalty,
      objectiveScore: finalObjectiveScore,
      ...buildOptimizerResultSnapshotForUi(),
      rawRequirementScore: Number.isFinite(finalEval?.tableScore) ? finalEval.tableScore
        : finalEval?.requirementScore ?? finalCompositeEval?.requirementScore,
      unpenalizedCost: finalEval?.unpenalizedCost,
      escapePenalty: finalEval?.escapePenalty,
      hardViolations: finalEval ? finalEval.hardViolations : [],
      softViolations: finalEval ? finalEval.softViolations : []
    };
    } finally {
      try {
        if (typeof globalThis !== 'undefined') {
          globalThis.__cooptOpticalSystemRowsOverride = __prevOpticalSystemRowsOverride;
        }
      } catch (_) {}
    }
  }

  // Constrained methods share optical evaluation, not solver state.
  if (method === 'kkt' || method === 'kkt-sqp' || method === 'slsqp') {
    const t0 = nowMs();
    const useSlsqp = method === 'slsqp';
    const useKktSqp = method === 'kkt-sqp' || useSlsqp;
    const isRequirementLimit = (row) => enforceRequiredLimits
      && ['=', '<=', '>='].includes(row?.op) && requirementRole(row) === 'constraint';
    const projectedAl = !useKktSqp && enforceRequiredLimits;
    // Compare all constrained escape rounds in the same units. The
    // artificial escape penalty is removed before selecting the winner.
    const rmsWeight = hasHeavyAsyncRequirementOperands
      ? spotRmsWeight(residualItems, isRequirementLimit) : 0;
    // Use the editor total for the filter, best snapshot and final result.
    // The local least-squares model still needs each individual residual.
    const pooledRows = residualItems.some(({req})=>req?.conditionIndex!=null && displayRms(req));
    const collectScores = useSlsqp || !!onProgress || (pooledRows && !requirementWasm()?.requirement_table_sweep);
    const kktAllowNonmonotoneScore = opts?.kktAllowNonmonotoneScore === true;
    const kktSqpExactScaledModelPrediction = opts?.kktSqpExactScaledModelPrediction !== false;
    const kktSqpShrinkTrustOnBacktrack = opts?.kktSqpShrinkTrustOnBacktrack === true;
    const kktSqpUseBfgs = opts?.kktSqpUseBfgs !== false;
    const kktSqpBfgsBlend = Number.isFinite(Number(opts?.kktSqpBfgsBlend))
      ? Math.max(0, Math.min(1, Number(opts.kktSqpBfgsBlend)))
      : 0.25;
    const kktSqpBfgsMinBlend = Number.isFinite(Number(opts?.kktSqpBfgsMinBlend))
      ? Math.max(0, Math.min(kktSqpBfgsBlend, Number(opts.kktSqpBfgsMinBlend)))
      : Math.min(0.25, kktSqpBfgsBlend);
    const kktSqpBfgsAdaptiveBlend = opts?.kktSqpBfgsAdaptiveBlend === true;
    const kktSqpBfgsConservativeScoreRatio = Number.isFinite(Number(opts?.kktSqpBfgsConservativeScoreRatio))
      ? Math.max(0, Math.min(1, Number(opts.kktSqpBfgsConservativeScoreRatio)))
      : 0.25;
    const constrainedMethod = method;
    const constrainedLabel = useSlsqp ? 'SLSQP' : useKktSqp ? 'KKT-SQP' : 'AL-GN';

    const evalStateKKT = () => evalCompositeFromRequirementsProfiled();
    const shouldStopKKT = () => shouldStop(constrainedLabel);

    await sanitizeAirMaterialsInDesignIntent({
      activeCfg,
      systemConfig,
      jointState,
      categoricalVars: catVars,
      evalState: evalStateKKT,
      onProgress,
      shouldStop,
      multiScenario,
      method: constrainedMethod
    });

    if (vars.length === 0 && catVars.length === 0) {
      return { ok: false, reason: formatNoVariableReason(activeCfg) };
    }

    // Allow KKT runs with only categorical material variables.
    if (vars.length === 0) {
      const before0Eval = evalStateKKT();
      recordEval(before0Eval);
      const before0 = before0Eval.score;
      let best0 = (getBestEvalSoFar() || before0Eval).score;
      let stall0 = 0;
      let completed0 = 0;

      if (onProgress) {
        try {
          onProgress({
            phase: 'start',
            iter: 0,
            current: before0,
            best: best0,
            method: constrainedMethod,
            multiScenario,
            requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
            feasible: before0Eval.feasible,
            violationScore: before0Eval.violationScore,
            softPenalty: before0Eval.softPenalty
          });
        } catch (_) {}
        await nextFrame();
      }

      for (const { index, run } of iterations(Core, maxIterations)) {
        const iter = index + 1;
        if (run) bumpOptimizerProfileCount('rustIterations');
        if (shouldStopKKT()) break;
        completed0 = iter;

        const sweep = await sweepMaterials({
          evalState: evalStateKKT,
          iter,
          bestEval: getBestEvalSoFar() || before0Eval
        });

        if (sweep && sweep.bestEval) {
          recordEval(sweep.bestEval);
          best0 = (getBestEvalSoFar() || sweep.bestEval).score;
        }

        if (sweep && sweep.changed) {
          stall0 = 0;
        } else {
          stall0++;
          if (!runUntilStopped && stall0 >= stallLimit) break;
        }
      }

      const finalEval0 = getBestScoreEvalSoFar() || getBestEvalSoFar();
      try {
        restoreBestSnapshotAndPersist({ finalEval: finalEval0, jointState, systemConfig, configsById, targetConfigIds });
      } catch (_) {}

      restorePreOptimizationGlobalsForUiSync();
      publishLatestSystemConfigForUiSync();

      try {
        if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
          await window.ConfigurationManager.loadActiveConfigurationToTables({
            applyToUI: true,
            suppressOpticalSystemDataChanged: true,
          });
        }
      } catch (_) {}


      try {
        if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
          recalculateMeritIfSurfaceRangesValid();
        }
      } catch (_) {}

      try {
        if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
          window.systemRequirementsEditor.evaluateAndUpdateNow();
        }
      } catch (_) {}

      return {
        ok: true,
        aborted: shouldStopKKT(),
        before: before0,
        best: finalEval0 ? finalEval0.score : best0,
        iterations: completed0,
        variables: catVars.length,
        method: constrainedMethod,
        feasible: finalEval0 ? finalEval0.feasible : true,
        violationScore: finalEval0 ? finalEval0.violationScore : 0,
        softPenalty: finalEval0 ? finalEval0.softPenalty : 0,
        objectiveScore: finalEval0 ? finalEval0.score : best0,
        hardViolations: finalEval0?.hardViolations ?? [],
        softViolations: finalEval0?.softViolations ?? []
      };
    }
    
    let completedIterations = 0;
    let initialScore = Number.NaN;
    let savedPupilBefore: number | undefined;
    let bestScore = Number.NaN;
    let restoreBestStateAndPersist: ((source: any) => any) | undefined;
    try {
      // Map variables to indices
      const varIds = vars.map(v => v.id);
      const initialX = vars.map(v => jointState
        ? Number(getJointCurrentValue(jointState, v.id))
        : Number(v.value) || 0
      );

      // Report start immediately, before heavy initial scoring, so Chrome can paint
      // and avoid "page unresponsive" warnings while initial evaluation is running.
      if (onProgress) {
        try {
          onProgress({
            phase: 'start',
            iter: 0,
            current: Number.NaN,
            best: Number.NaN,
            method: constrainedMethod,
            multiScenario,
            requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
            feasible: false
          });
        } catch (_) {}
        await nextFrame();
      }

      let initialStateEval = hasHeavyAsyncRequirementOperands || escapeCount || globalRestart ? null : evalStateKKT();
      if (initialStateEval) recordEval(initialStateEval);

      if (catVars.length > 0 && !hasHeavyAsyncRequirementOperands && !escapeCount && !globalRestart) {
        const sweep = await sweepMaterials({
          evalState: evalStateKKT,
          iter: 0,
          bestEval: getBestEvalSoFar() || initialStateEval
        });

        if (sweep && sweep.bestEval) {
          recordEval(sweep.bestEval);
          initialStateEval = evalStateKKT();
          recordEval(initialStateEval);
        }
      }

      initialScore = initialStateEval?.score ?? 1e9;

      // Refresh start phase with actual initial score once available.
      if (onProgress && !hasHeavyAsyncRequirementOperands && !escapeCount && !globalRestart) {
        try {
          const initialRequirementScore = Number(initialStateEval?.requirementScore);
          const initialProgressScore = Number.isFinite(initialRequirementScore)
            ? initialRequirementScore
            : initialScore;
          onProgress({
            phase: 'start',
            iter: 0,
            current: initialProgressScore,
            best: initialProgressScore,
            method: constrainedMethod,
            multiScenario,
            requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
            feasible: initialStateEval?.feasible ?? false,
            violationScore: initialStateEval?.violationScore,
            softPenalty: initialStateEval?.softPenalty,
            requirementScore: Number.isFinite(initialRequirementScore) ? initialRequirementScore : Number.NaN,
            ...progressMeasurements(initialStateEval)
          });
        } catch (_) {}
        await nextFrame();
      }

      const resolveScaleForVarId = (varId: string, fallbackKey?: string) => {
        try {
          const parsed = parseJointVariableId(varId);
          const cfgId = parsed.configId ? String(parsed.configId) : String(activeConfigId ?? '');
          const blocks = (jointState && jointState.groupsByConfigId && cfgId)
            ? jointState.groupsByConfigId[cfgId]
            : activeCfg?.opticalSubsystems;
          const entry = groupVariableOptions(blocks, parsed.baseId);
          const opt = (entry && typeof entry === 'object') ? entry.optimize : null;
          const key = String((entry && typeof entry === 'object' && entry.key) ? entry.key : (fallbackKey ?? '')).trim();
          const blockId = String(parsed.baseId ?? '').split('.')[0];
          const block = findPrescriptionParameter({opticalSubsystems:blocks}, parsed.baseId)?.row;
          const scaleRaw = Number(opt?.scale ?? opt?.stepScale ?? opt?.stepScaleAbs ?? opt?.stepScaleRel);
          if (!isQconCoefficientVariable(block, key) && Number.isFinite(scaleRaw) && scaleRaw > 0) return scaleRaw;

          const keyScale = defaultScaleForSurfaceField(block, key);
          const scale = Number.isFinite(keyScale) && keyScale > 0 ? keyScale : 1;
          return scale;
        } catch (_) {
          return 1;
        }
      };

      const varBounds = varIds.map(resolveBoundsForVarId);
      const discrete = hasDiscrete ? discreteDomain(varIds.map((id,i)=>{
        const {configId,baseId}=parseJointVariableId(id);
        const limits=(!configId && jointVars.sharedLimits.get(baseId)) || getJointVariableEntry(jointState,id)?.optimize;
        return limits?.allowedValues===undefined ? undefined : {...varBounds[i], allowedValues:limits.allowedValues};
      })) : null;
      const checkAllowedSnapshot = (blocks=groupsByConfigId, assembly=assemblyByConfigId) => {
        if (!discrete) return;
        for (const {i,values} of discrete.axes) {
          const {configId,baseId}=parseJointVariableId(varIds[i]);
          for (const cid of configId ? [configId] : targetConfigIds) {
            const value=Number(getJointCurrentValue({groupsByConfigId:blocks,assemblyByConfigId:assembly,activeConfigId:cid},baseId));
            if (!values.includes(value)) throw Error('Outside allowed values / 許容値外 '+cid+' / '+baseId+' = '+value);
          }
        }
      };
      globalStarts?.begin(varIds,initialX,vars.map((v,i)=>getScaleForVar({...v,value:initialX[i]})));
      const varScales = varIds.map((id, i) => resolveScaleForVarId(id, vars[i]?.key));
      const qconVariableFlags = varIds.map((id, i) => {
        try {
          const parsed = parseJointVariableId(id);
          const cfgId = parsed.configId ? String(parsed.configId) : String(activeConfigId ?? '');
          const blocks = ((jointState && jointState.groupsByConfigId && cfgId)
            ? jointState.groupsByConfigId[cfgId]
            : null) ?? activeCfg?.opticalSubsystems;
          const blockId = String(parsed.baseId ?? '').split('.')[0];
          const block = findPrescriptionParameter({opticalSubsystems:blocks}, parsed.baseId)?.row;
          return isQconCoefficientVariable(block, vars[i]?.key);
        } catch (_) {
          return false;
        }
      });
      const qconFamilyScaleByBlock = new Map<string, number>();
      for (let i = 0; i < varIds.length; i++) {
        if (!qconVariableFlags[i]) continue;
        const parsed = parseJointVariableId(varIds[i]);
        const familyKey = `${String(parsed.configId || activeConfigId || '')}|${String(parsed.baseId || '').split('.')[0]}`;
        const coefficientMagnitude = Math.abs(Number(vars[i]?.value ?? initialX[i]) || 0);
        qconFamilyScaleByBlock.set(
          familyKey,
          Math.max(qconFamilyScaleByBlock.get(familyKey) || 0, coefficientMagnitude)
        );
      }
      const trustScales = varScales.map((scale, i) =>
        qconVariableFlags[i]
          ? (() => {
            if (qconInitialStepScale !== null) return qconInitialStepScale;
            const parsed = parseJointVariableId(varIds[i]);
            const familyKey = `${String(parsed.configId || activeConfigId || '')}|${String(parsed.baseId || '').split('.')[0]}`;
            const familyScale = qconFamilyScaleByBlock.get(familyKey) || 0;
            return Math.max(scale, familyScale);
          })()
          : scale
      );
      const clampToBounds = (x: number[]) => x.map((v, i) => {
        const b = varBounds[i];
        if (!b || (!Number.isFinite(b.min ?? NaN) && !Number.isFinite(b.max ?? NaN))) return v;
        if (!Number.isFinite(v)) return v;
        let out = v;
        if (b.min !== null && Number.isFinite(b.min)) out = Math.max(b.min, out);
        if (b.max !== null && Number.isFinite(b.max)) out = Math.min(b.max, out);
        return out;
      });

      const kktEvalCacheMax = Number.isFinite(Number(opts?.kktEvalCacheMax))
        ? Math.max(64, Math.floor(Number(opts.kktEvalCacheMax)))
        : 512;
      const kktEvalCache = new Map<string, any>();
      // Coarse buckets can merge adjacent line-search trials and even the
      // finite-difference pair. An expression must see its own candidate.
      const hasArithmetic = expandedRequirements.some(r => r.operand === 'REQMATH');
      const directLimits = residualItems.filter(it=>isRequirementLimit(it.req));
      const limitInputs = hasArithmetic ? constraintInputs(residualItems,isRequirementLimit) : directLimits;
      const usesFieldTable = expandedRequirements.some(r => r.operand === 'HFOV' || r.operand === 'REAY' || r.operand === 'ENPD_REAL' || usesWavefrontReference(r.operand));
      const kktApproxEvalCacheEnabled = !discrete && !escapeCount && !enforceRequiredLimits && !hasArithmetic && !usesFieldTable
        && opts?.kktApproxEvalCache === true;
      const kktApproxEvalCacheMax = Number.isFinite(Number(opts?.kktApproxEvalCacheMax))
        ? Math.max(64, Math.floor(Number(opts.kktApproxEvalCacheMax)))
        : 1024;
      const kktApproxEvalCache = new Map<string, any>();
      const kktApproxEvalStepScale = Number.isFinite(Number(opts?.kktApproxEvalStepScale))
        ? Math.max(1e-6, Math.min(1e-1, Number(opts.kktApproxEvalStepScale)))
        : 1e-3;
      const kktPriorityOperandTopK = Number.isFinite(Number(opts?.kktPriorityOperandTopK))
        ? Math.max(1, Math.floor(Number(opts.kktPriorityOperandTopK)))
        : 12;
      const kktNeighborOperandCacheEnabled = !discrete && !hasArithmetic && !usesFieldTable && !autoRadii && opts?.kktNeighborOperandCache !== false;
      const kktNeighborOperandCacheMax = Number.isFinite(Number(opts?.kktNeighborOperandCacheMax))
        ? Math.max(64, Math.floor(Number(opts.kktNeighborOperandCacheMax)))
        : 2048;
      const kktNeighborOperandCache = new Map<string, {point:string; sampling:unknown; value:number}>();
      const kktOperandPriorityScores = new Map<string, number>();
      let kktPriorityOperandKeys = new Set<string>();
      let kktForceFullOperandSweep = true;
      const kktFdMtfOperandTopK = Number.isFinite(Number(opts?.kktFdMtfOperandTopK))
        ? Math.max(1, Math.floor(Number(opts.kktFdMtfOperandTopK)))
        : 4;
      const kktMtfResidualItems = (Array.isArray(residualItems) ? residualItems : []).filter((item: any) => (
        ['MTFT', 'MTFS', 'MTFA'].includes(String(item?.req?.operand ?? '').trim().toUpperCase())
      ));
      const kktUseSelectiveMtfFiniteDifferences = opts?.kktUseSelectiveMtfFiniteDifferences !== false
        && kktMtfResidualItems.length > kktFdMtfOperandTopK;
      const getFiniteDifferenceMtfOperandKeys = (): Set<string> | null => {
        if (!kktUseSelectiveMtfFiniteDifferences) return null;
        return new Set(
          kktMtfResidualItems
            .map((item: any, index: number) => ({
              key: optimizerOperandCacheKey(item),
              // The initial full evaluation seeds this score map.  Retain a
              // stable declaration-order tie break for the first iteration.
              score: Number(kktOperandPriorityScores.get(optimizerOperandCacheKey(item))) || 0,
              index,
            }))
            .sort((left, right) => (right.score - left.score) || (left.index - right.index))
            .slice(0, kktFdMtfOperandTopK)
            .map(entry => entry.key),
        );
      };
      const getFiniteDifferencePriorityOperandKeys = (mtfOperandKeys: Set<string> | null): Set<string> | null => {
        if (!(mtfOperandKeys instanceof Set)) return kktPriorityOperandKeys;
        const keys = new Set<string>();
        for (const item of (Array.isArray(residualItems) ? residualItems : [])) {
          const operand = String(item?.req?.operand ?? '').trim().toUpperCase();
          const key = optimizerOperandCacheKey(item);
          // Re-evaluate every non-MTF operand.  Only non-priority MTF values
          // are reused from the current full-resolution evaluation.
          if (!['MTFT', 'MTFS', 'MTFA'].includes(operand) || mtfOperandKeys.has(key)) {
            keys.add(key);
          }
        }
        return keys;
      };
      const kktCachePrecision = Number.isFinite(Number(opts?.kktEvalCachePrecision))
        ? Math.max(6, Math.min(16, Math.floor(Number(opts.kktEvalCachePrecision))))
        : 16;
      const kktTaCachePrecision = Number.isFinite(Number(opts?.kktTaCachePrecision))
        ? Math.max(3, Math.min(12, Math.floor(Number(opts.kktTaCachePrecision))))
        : ((spotFastMode || kktUseMatrixFreeCore) ? 4 : 6);
      const kktCategoricalSweepInterval = Number.isFinite(Number(opts?.kktCategoricalSweepInterval))
        ? Math.max(1, Math.floor(Number(opts.kktCategoricalSweepInterval)))
        : 3;

      // Two designs can have identical numeric vectors but different refractive indices.
      const withGlassKey = (key:string) => !catVars.length ? key : key + '|' + JSON.stringify(
        catVars.map(v => jointState ? getJointCurrentValue(jointState,v.id) : getCurrentDesignValueByVariableId(activeCfg,v.id))
      );
      const buildKktXKey = (x: number[]) => {
        const clamped = clampToBounds(x);
        const parts = new Array(clamped.length);
        for (let i = 0; i < clamped.length; i++) {
          const v = Number(clamped[i]);
          parts[i] = !useSlsqp && !discrete && Number.isFinite(v) ? v.toExponential(kktCachePrecision) : String(v);
        }
        return withGlassKey(parts.join('|'));
      };

      const buildKktApproxXKey = (x: number[]) => {
        const clamped = clampToBounds(x);
        const parts = new Array(clamped.length);
        for (let i = 0; i < clamped.length; i++) {
          const value = Number(clamped[i]);
          const scale = Math.max(Math.abs(Number(varScales?.[i]) || 0), 1);
          const quantum = Math.max(1e-9, scale * kktApproxEvalStepScale);
          if (!Number.isFinite(value) || !Number.isFinite(quantum) || quantum <= 0) {
            parts[i] = String(value);
            continue;
          }
          const bucket = Math.round(value / quantum);
          parts[i] = String(bucket);
        }
        return withGlassKey(parts.join('|'));
      };

      const cloneKktEval = (src: any) => {
        const out = src && typeof src === 'object' ? src : {};
        return {
          objective: Number(out.objective),
          requirementScore: Number(out.requirementScore),
          escapePenalty: Number(out.escapePenalty) || 0,
          rawRequirementScore:out.rawRequirementScore,
          unpenalizedCost:out.unpenalizedCost,
          readings: out.readings,
          constraints: Array.isArray(out.constraints) ? out.constraints.slice() : [],
          feasible: !!out.feasible,
          residuals: Array.isArray(out.residuals) ? out.residuals.slice() : []
        };
      };

      // Objective function: minimize composite score of residuals
      // Saves/restores state to avoid side effects
      let evalCallCount = 0;
      const objectiveForKKT = (x: number[]) => {
        evalCallCount++;
        // Save current values
        const saved = vars.map(v => jointState 
          ? Number(getJointCurrentValue(jointState, v.id))
          : Number(v.value) || 0
        );
        try {
          // Set variables to x values
          for (let i = 0; i < varIds.length && i < x.length; i++) {
            const varId = varIds[i];
            const newVal = x[i];
            const setOk = jointState
              ? setJointDesignVariableValue(jointState, varId, newVal)
              : setDesignVariableValue(activeCfg, varId, newVal);
          }
          // Evaluate and return score
          const state = evalCompositeFromRequirementsProfiled();
          const score = state?.score ?? 1e9;
          return score;
        } finally {
          // Restore to saved state
          for (let i = 0; i < varIds.length && i < saved.length; i++) {
            if (jointState) {
              setJointDesignVariableValue(jointState, varIds[i], saved[i]);
            } else {
              setDesignVariableValue(activeCfg, varIds[i], saved[i]);
            }
          }
        }
      };

      // Progress callback
      const onProgressKKT = async (p: any) => {
        if (onProgress && typeof onProgress === 'function') {
          try {
            onProgress({
              ...p,
              phase: p.phase || 'kkt-iter',
              iter: p.iter ?? 0,
              current: p.current,  // Pass actual current score, not default to initialScore
              best: p.best,        // Pass actual best score
              method: constrainedMethod,
              multiScenario,
              requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
              feasible: p.feasible ?? false,
              violationScore: p.violationScore,
              softPenalty: p.softPenalty,
              requirementSnapshots: Array.isArray(p.requirementSnapshots) ? p.requirementSnapshots : [],
              dampingFactor: p.dampingFactor ?? p.lmDamp,
              requirementScore: p.requirementScore
            });
          } catch (_) {}
        }
        await nextFrame();
      };

      // Cooperative yield for long KKT CPU loops (especially FD Jacobian loops in Chrome).
      // This prevents "page unresponsive" warnings by returning to the event loop regularly.
      let __lastKktCoopYieldMs = nowMs();
      const maybeYieldKktCpu = async (force = false): Promise<void> => {
        const now = nowMs();
        if (!force && (now - __lastKktCoopYieldMs) < 4) return;
        __lastKktCoopYieldMs = now;
        await nextFrame();
      };

      const withTemporaryMeritSampling = async <T>(samplingOverride: Record<string, any>, callback: () => Promise<T>): Promise<T> => {
        let previousFastMode: any = null;
        let hadFastMode = false;
        try {
          if (typeof globalThis !== 'undefined') {
            hadFastMode = Object.prototype.hasOwnProperty.call(globalThis, '__cooptMeritFastMode');
            previousFastMode = (globalThis as any).__cooptMeritFastMode;
            const baseMode = (previousFastMode && typeof previousFastMode === 'object') ? previousFastMode : {};
            (globalThis as any).__cooptMeritFastMode = {
              ...baseMode,
              ...samplingOverride,
            };
          }
        } catch (_) {}
        try {
          return await callback();
        } finally {
          try {
            if (typeof globalThis === 'undefined') return;
            if (hadFastMode) {
              (globalThis as any).__cooptMeritFastMode = previousFastMode;
            } else {
              delete (globalThis as any).__cooptMeritFastMode;
            }
          } catch (_) {}
        }
      };

      // This is also used by the first KKT base evaluation below.  Keep its
      // initialization before that evaluation: a later lexical declaration
      // leaves the initial MTF prefetch in the temporal dead zone.
      // Ordering is shared by the progress preview, native batch evaluation,
      // full evaluations and scalar differences. Each wavelength/field is a
      // distinct condition. Alternatives in a scenario share a worst value.
      const meritSweep = (capacity:number) => {
        const groups = new Map<string,number>();
        const kernel=requirementWasm();
        const table=pooledRows && kernel?.requirement_table_sweep;
        const rowIds = new Map<string,number>();
        const width = table ? 9 : 7;
        const data = new Float64Array(capacity*width);
        const slots:{index:number,key?:string}[]=[];
        return {
          add(index:number,r:any,configId:string,current:number,weight:number,key?:string){
            const group=conditionKey(r,configId);
            if (!groups.has(group)) groups.set(group,groups.size);
            data.set([current,limitCode(r.op),toFiniteNumber(r.target,0),
              Math.max(0,toFiniteNumber(r.tol,0)),weight,Number(isRequirementLimit(r)),groups.get(group)!],slots.length*width);
            if (table) {
              const id=String(r.id ?? group);
              if (!rowIds.has(id)) rowIds.set(id,rowIds.size);
              data[slots.length*width+7]=rowIds.get(id)!;
              data[slots.length*width+8]=displayRms(r) ? toFiniteNumber(r.weight,1) : -1;
            }
            slots.push({index,key});
          },
          finish(readings?:Float64Array){
            const buffer=data.subarray(0,slots.length*width);
            const run=table || kernel?.requirement_sweep;
            const measured=run && slots.length ? run(buffer,__INVALID_OPERAND_PENALTY_AMOUNT) : null;
            const firstLimit=2+slots.length*3;
            const constraints:number[]=[];
            const residuals:number[]=[];
            const worst=new Map<number,number>();
            let objective=0, requirementScore=0;
            if (measured) {
              if(measured.length<firstLimit) throw Error('Invalid Rust merit sweep');
              bumpOptimizerProfileCount('rustMeritSweeps');
              if (table) bumpOptimizerProfileCount('rustTableSweeps');
              bumpOptimizerProfileCount('rustMeritRows',slots.length);
              objective=measured[0];
              requirementScore=measured[1];
              for(let i=firstLimit;i<measured.length;i++) constraints.push(measured[i]);
            }
            for(let i=0;i<slots.length;i++){
              const {index,key}=slots[i], current=buffer[width*i];
              const valid=Number.isFinite(current);
              let amount:number, contribution:number;
              if(measured){
                amount=measured[2+3*i];
                contribution=measured[3+3*i];
                residuals.push(measured[4+3*i]);
              }else{
                // Reference evaluator retained for explicit Rust-off comparisons.
                const op=['=','<=','>='][buffer[width*i+1]];
                const target=buffer[width*i+2],tol=buffer[width*i+3],weight=buffer[width*i+4],group=buffer[width*i+6];
                amount=valid ? computeViolationAmount(op,current,target,tol) : __INVALID_OPERAND_PENALTY_AMOUNT;
                contribution=weight*amount;
                const residual=Math.sqrt(weight)*(valid ? amount/Math.max(1,tol) : amount);
                residuals.push(residual);
                objective+=residual*residual;
                worst.set(group,Math.max(worst.get(group)??0,contribution));
                if(buffer[width*i+5]) {
                  for(const limit of requirementConstraintResiduals(op,current,target,tol))
                    constraints.push(valid ? Math.sqrt(weight)*limit : __INVALID_OPERAND_PENALTY_AMOUNT);
                }
              }
              if(!valid) continue;
              if(readings){readings[2*index]=current;readings[2*index+1]=amount;}
              if(key!=null) kktOperandPriorityScores.set(key,Math.max(kktOperandPriorityScores.get(key)||0,contribution));
            }
            for (const v of worst.values()) requirementScore+=v;
            // A legacy kernel, or the explicit Rust-off comparison, still
            // needs the same pooled score when ranking a complete trial.
            if (!table && pooledRows && readings) {
              const score=progressMeasurements({readings}).requirementScore;
              if (typeof score==='number' && Number.isFinite(score)) requirementScore=score;
            }
            return {objective,requirementScore,residuals,constraints};
          },
        };
      };

      const buildNativeCandidateRows = (candidateX: number[]): Record<string, any[]> | null => {
        try {
          const candidateGroupsByConfigId = snapshotGroupsByConfigId(groupsByConfigId);
          const candidateState = {
            groupsByConfigId: candidateGroupsByConfigId,
            assemblyByConfigId: snapshotAssemblyByConfigId(assemblyByConfigId),
            sharedLimits: jointVars.sharedLimits,
            targetConfigIds,
            // Never install a partly updated trial in the active editor. Resolve
            // pickups and the paraxial image distance once after all V cells.
            activeConfigId:null,
          };
          for (let index = 0; index < varIds.length && index < candidateX.length; index++) {
            setJointDesignVariableValue(candidateState, varIds[index], candidateX[index]);
          }
          const rowsByConfig: Record<string, any[]> = {};
          for (const configId of targetConfigIds) {
            const configBlocks = candidateGroupsByConfigId[String(configId)];
            const expanded = projectedPrescription(configBlocks,configsById[String(configId)]?.source);
            if (!Array.isArray(expanded?.rows)) return null;
            rowsByConfig[String(configId)] = expanded.rows;
          }
          return rowsByConfig;
        } catch (_) {
          return null;
        }
      };

      const evalSQPAtXStrict = async (x: number[], savedPupil = false): Promise<any> => {
        return withTemporaryMeritSampling(
          {
            enabled: true,
            reuseNativeOperands: false,
            spotRayCount: kktStrictSpotRayCount,
            spotAnnularRingCount: activeSpotAnnularRingCount(),
            mtfSamplingSize: kktStrictMtfSamplingSize,
            spotEarlyAbortEnabled: false,
            spotEarlyAbortMaxHits: 0,
            spotEarlyAbortStreakMaxHits: 0,
          },
          () => evalSQPAtXUncached(x, null, { savedPupil, forceFullOperandEval: true, priorityOperandKeys: null }),
        );
      };

      let evaluations = 0;
      // The UI globals (including the ambient profiler) are restored before
      // strict verification. Keep measurement ownership with this run until
      // that last evaluation returns, including a rejected or stopped trial.
      const countKkt = (key: string, delta = 1) => {
        if (__profile) __profile.counts[key] = (__profile.counts[key] || 0) + delta;
      };
      const checkpoint = async () => {
        await nextFrame();
        if (shouldStopKKT()) throw Object.assign(new Error("stop"), { __cooptStop: true });
      };
      // Enqueue the full finite-difference matrix in column order. Only spot
      // values are evaluated off-thread. All constraints and residual weights
      // still pass through evalSQPAtXUncached on the original design state.
      if (!hasOpticalHost() && opticalWorkersEnabled() && navigator.hardwareConcurrency > 1
          && !(window as any).__cooptDisableRequirementRustFirst
          && residualItems.filter(it => it.req?.enabled && it.req.operand === 'TA_RMS_UM').length > 1) {
        taPool = new OptimizerSpotPool(new Map());
        taStopTimer = setInterval(() => {
          if (shouldStopKKT() && !taPool?.closed) taPool?.dispose('stop');
        }, 50);
      }
      const spotRequests = Array.from(optimizerSpotGroups(residualItems, new Map()).values());
      // Keep unsupported launches in the ordinary merit evaluator. A
      // single angle or intermediate target must not close the pool for
      // all eligible image-height conditions of that wavelength.
      const singleTrain=targetConfigIds.length===1 && !multiScenario && groupsByConfigId[targetConfigIds[0]]?.length===1;
      const spotGroups = (commonSpots || !singleTrain) ? spotRequests : spotRequests.map(group=>group.filter(({item})=>{
        const cfgId=String(item.configId);
        const data=groupsByConfigId[cfgId]?.[0]?.rows;
        return window.meritFunctionEditor?.supportsLegacySpotBatch?.({...item.req,configId:cfgId},data);
      })).filter(group=>group.length);
      const deferredSpots=spotRequests.reduce((n,g)=>n+g.length,0)-spotGroups.reduce((n,g)=>n+g.length,0);
      if (deferredSpots) bumpOptimizerProfileCount('spotCompatibilityRows',deferredSpots);
      const parallelOperands = new Set<string>([...primaryMetricKeys, ...Object.keys(dimensionOperations),
        'EFFL', 'PP1', 'PP2', 'DIST', 'SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT',
        'TA_RMS_UM', 'TOT3_PETZ', 'TOT_LCA']);
      const fastSampling = (globalThis as any).__cooptMeritFastMode;
      const nativeSpotHost = hasOpticalHost() || !!cliKernel();
      // For short Web runs the in-process surface kernel has the same AD
      // but costs less than starting workers. Keep the native batch and
      // the legacy angle solver (which requires a worker for AD).
      const spotJobs = spotGroups.reduce((sum,g)=>sum+g.length,0);
      const smallWebSweep = !nativeSpotHost && commonSpots && spotJobs>0
        && spotJobs*activeSpotRayCount*maxIterations<=2048;
      if (smallWebSweep) countKkt('singleThreadSpotSweeps');
      if ((nativeSpotHost || (!smallWebSweep && opticalWorkersEnabled() && navigator.hardwareConcurrency > 1))
          && fastSampling?.enabled && singleTrain
          && (groupsByConfigId[targetConfigIds[0]][0]?.rows?.every(row => String(row.surfType).toLowerCase() === 'spherical')
            || commonSpots)
          && !(window as any).__cooptDisableRequirementRustFirst
          // Only the optical jobs enter the pool. An unrelated row (or a
          // single-field wavelength) must not disable the other pupils.
          && spotGroups.length > 0 && (nativeSpotHost || !commonSpots || spotJobs>1)
          && spotGroups.every(g=>g.every(({item})=>!item.scenarioId))) {
        openSpotPool(fastSampling.imageHeightAngleSeeds);
      }
      let checkReferences = false;
      let lastBlockedReference = -1;
      const parallelSpots = async (candidates: Array<Record<string, any[]> | undefined>) => {
        const pool = sqpSpotPool;
        if (!pool || pool.closed || !candidates.length) return null;
        const started = nowMs();
        const editor = window.meritFunctionEditor;
        const savedSeeds = new Map(fastSampling.imageHeightAngleSeeds);
        const stopTimer = setInterval(() => { if (shouldStopKKT()) pool.dispose('stop'); }, 50);
        try {
          // Once a trial loses its chief ray, test those references before
          // tracing entire pupils on the following line search candidates.
          if (checkReferences && candidates.length===1 && !candidates[0]) {
            const chiefStarted = nowMs();
            countKkt('kktChiefChecks');
            try {
              await editor.checkSpotReferences(spotGroups.flatMap(group=>group.map(({item})=>
                ({...item.req,configId:String(item.configId)}))),pool,lastBlockedReference, index => {
                  if (index === lastBlockedReference) countKkt('kktRepeatedChiefBlocks');
                  lastBlockedReference = index;
                });
              checkReferences = false;
            } finally {
              countKkt('kktChiefCheckMs', nowMs()-chiefStarted);
            }
          }
          const columns = await Promise.all(candidates.map(async candidate => {
            const cache = new Map<string, number>();
            const trial = { skipped: () => countKkt('skippedSpotFields') };
            await Promise.all(spotGroups.map(async group => {
              const configId = String(group[0].item.configId);
              const candidateRows = candidate?.[configId];
              if (candidate && !candidateRows) throw new Error('Missing candidate');
              const values = await editor.calculateSpotSizeBatchViaNativeAsync(
                group.map(entry => ({ ...entry.item.req, configId })), { spotPool: pool, candidateRows, trial });
              if (values.length !== group.length || !values.every(Number.isFinite)) throw new Error('Missing spot value');
              group.forEach((entry, index) => cache.set(entry.cacheKey, values[index]));
            }));
            return cache;
          }));
          if (!pool.native) countKkt('kktParallelSpotColumns', columns.length);
          countKkt('spotRequirementBatchCalls', columns.length * spotGroups.length);
          return columns;
        } catch (error) {
          // A different step can be traced by the same workers. No failed
          // optical result is stored or substituted with a zero residual.
          if (rejectedSpotTrial(error)) throw error;
          if (__profile) __profile.lastSpotBatchError = String(error instanceof Error ? error.message : error);
          // A native request is independent. One invalid prescription cannot
          // leave queued web worker messages in the native solver.
          if (!pool.native) pool.dispose();
          // A partial batch must not seed the serial retry with a later column.
          fastSampling.imageHeightAngleSeeds.clear();
          savedSeeds.forEach((v, k) => fastSampling.imageHeightAngleSeeds.set(k, v));
          if (shouldStopKKT()) throw Object.assign(new Error('stop'), { __cooptStop: true });
          countKkt('kktParallelSpotFallbacks', 1);
          return null;
        } finally {
          clearInterval(stopTimer);
          const ms = nowMs() - started;
          countKkt('spotRequirementBatchMs', ms);
          countKkt('spotBatchTimings');
          __profAdd('spotRequirementBatch', ms);
        }
      };
      const evalSQPAtXUncached = async (
        x: number[],
        seededOperandValues: Map<string, number> | null = null,
        evalPolicy: {
          forceFullOperandEval?: boolean;
          savedPupil?: boolean;
          constraintsOnly?: boolean;
          nonSpotRows?: typeof residualItems;
          formulaInputs?: ReadonlyMap<object,number>;
          glassCeiling?: number;
          priorityOperandKeys?: Set<string> | null;
          mtfOperandKeys?: Set<string> | null;
        } | null = null,
      ) => {
        const editor = (typeof window !== 'undefined') ? window.meritFunctionEditor : null;
        if (!editor || typeof editor.calculateOperandValue !== 'function') {
          return { objective: 1e9, requirementScore: 1e3, constraints: [], feasible: false, residuals: [] };
        }

        await checkpoint();
        const evalStarted = __profile ? nowMs() : 0;
        evaluations++;
        if (__profile) __profile.counts.evaluations = evaluations;
        onProgress?.({phase: "evaluating", evaluations, iter: completedIterations, method: constrainedMethod});
        const xClamped = clampToBounds(x);
        const saved = vars.map(v => jointState
          ? Number(getJointCurrentValue(jointState, v.id))
          : Number(v.value) || 0
        );
        let __prevTaEvalXKey: any = null;
        let __prevTaEvalXKeyApprox: any = null;

        const prev = getScenarioOverrideGlobal();
        const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};
        let __prevRuntimeCache = null;
        const useKktRuntimeCache = opts?.kktRuntimeCache !== false;

        let objective = 0;
        let requirementScore = 0;
        let constraints: number[] = [];
        let residuals: number[] = [];
        const trialKind = evalPolicy?.constraintsOnly ? 'limits' : evalPolicy?.forceFullOperandEval ? 'full' : 'objective';
        // OPD and Zernike sample an entrance pupil that changes with the
        // prescription. Derive it just as save does, once per configuration
        // per sweep. Never update the live configuration for a probe.
        const trialPupils = wavefrontTrials && !evalPolicy?.savedPupil ? new Map() : null;
        const attachTrialPupil = trialPupils ? (operand, scenarioId) => {
          if (!usesWavefrontReference(operand.operand)) return;
          const id = String(operand.configId);
          const data = configsById[id]?.systemData;
          if (!data?.opdReferenceMode && data?.imageSpace !== 'afocal') return;
          const key = JSON.stringify([id, scenarioId || '']);
          if (!trialPupils.has(key)) {
            const trial = {systemData:data, opticalSystem:editor.getOpticalSystemDataByConfigId(id)};
            syncDerivedSystemDataFromOpticalSystem(trial);
            trialPupils.set(key, trial.systemData);
          }
          operand.__trialWavefrontSystem = trialPupils.get(key);
        } : undefined;
        const readings = collectScores && !evalPolicy?.constraintsOnly && !evalPolicy?.nonSpotRows
          ? new Float64Array(2 * residualItems.length).fill(NaN) : undefined;

        try {
          try {
            if (typeof globalThis !== 'undefined') {
              __prevTaEvalXKey = (globalThis as any).__cooptEvalXKey;
              __prevTaEvalXKeyApprox = (globalThis as any).__cooptEvalXKeyApproxTa;
              (globalThis as any).__cooptEvalXKey = buildKktXKey(xClamped);

              const approxParts = new Array(xClamped.length);
              for (let i = 0; i < xClamped.length; i++) {
                const v = Number(xClamped[i]);
                approxParts[i] = !useSlsqp && Number.isFinite(v) ? v.toExponential(kktTaCachePrecision) : String(v);
              }
              (globalThis as any).__cooptEvalXKeyApproxTa = withGlassKey(approxParts.join('|'));
            }
          } catch (_) {}

          if (useKktRuntimeCache) {
            try {
              __prevRuntimeCache = (editor && editor._runtimeCache !== undefined) ? editor._runtimeCache : null;
              if (editor) {
                editor._runtimeCache = new Map();
                if (__profile && __profile.counts) {
                  __profile.counts.meritRuntimeCacheEnabled = (Number(__profile.counts.meritRuntimeCacheEnabled) || 0) + 1;
                }
              }
            } catch (_) {
              __prevRuntimeCache = null;
            }
          }

          for (let i = 0; i < varIds.length && i < xClamped.length; i++) {
            const varId = varIds[i];
            const newVal = xClamped[i];
            if (jointState) setJointDesignVariableValue(jointState, varId, newVal);
            else setDesignVariableValue(activeCfg, varId, newVal);
          }

          // The low-priority tail must not carry a value from a different
          // prescription. A rounded key erases small finite differences.
          const cachePoint = kktNeighborOperandCacheEnabled && !evalPolicy?.nonSpotRows
            ? withGlassKey(xClamped.join('|')) : null;
          const sampling = (globalThis as any).__cooptMeritFastMode;
          const refs = hasArithmetic ? referencePass(expandedRequirements) : null;
          const items = evalPolicy?.nonSpotRows ?? (evalPolicy?.constraintsOnly ? limitInputs : residualItems);
          if (evalPolicy?.constraintsOnly && hasArithmetic && limitInputs.length<residualItems.length) {
            countKkt('kktSkippedFormulaProbeRows',residualItems.length-limitInputs.length);
          }
          const totals = meritSweep(items.length);
          const operandValueCache = seededOperandValues instanceof Map
            ? new Map<string, number>(seededOperandValues)
            : new Map<string, number>();
          const forceFullOperandEval = !!evalPolicy?.forceFullOperandEval;
          const priorityOperandKeys = (evalPolicy?.priorityOperandKeys instanceof Set)
            ? evalPolicy.priorityOperandKeys
            : null;
          const mtfOperandKeys = (evalPolicy?.mtfOperandKeys instanceof Set)
            ? evalPolicy.mtfOperandKeys
            : null;
          const hasMtfResidualItems = items.some((item: any) => {
            const requirement = item?.req;
            const operand = String(requirement?.operand ?? '').trim().toUpperCase();
            const weight = Math.max(0, toFiniteNumber(requirement?.weight, 1))
              * Math.max(0, toFiniteNumber(item?.scenarioWeight, 1));
            return !!(requirement?.enabled
              && ['MTFT', 'MTFS', 'MTFA'].includes(operand)
              && weight > 0);
          });
          const prefetchSpots=async()=>{
            // Legacy spherical launches may use different pupil retries.
            // Use their slopes only after the nominal rows match. Retain
            // the editor's ray selection for every candidate and check.
            if (commonSpots && !evalPolicy?.constraintsOnly && !evalPolicy?.nonSpotRows && sqpSpotPool && !sqpSpotPool.closed
                && spotGroups.every(g=>g.every(e=>!operandValueCache.has(e.cacheKey)))) {
              const columns = await parallelSpots([undefined]);
              columns?.[0].forEach((value, key) => operandValueCache.set(key, value));
            }
            await prefetchOptimizerSpotRequirementGroups(editor, items, operandValueCache, checkpoint);
          };
          // If the required pupil cannot be traced, the candidate cannot
          // be accepted. Do not start expensive MTF, wavefront or fan work
          // on it. Glass screening still gets its inexpensive bound first.
          const checkPupilFirst=commonSpots && evalPolicy?.glassCeiling===undefined
            && !evalPolicy?.nonSpotRows && !evalPolicy?.constraintsOnly && spotGroups.length>0;
          const mtfSeeded=operandValueCache.size>0;
          if (checkPupilFirst) await prefetchSpots();
          const prefetchMtf = async () => {
            if (!hasMtfResidualItems || mtfSeeded) return;
            const mtfPrefetchStartedAt = nowMs();
            try {
              const candidateRowsByConfig = buildNativeCandidateRows(xClamped);
              if (candidateRowsByConfig) {
                const mtfSeededValues = await evalMtfOperandValuesNativeBatch(
                  [candidateRowsByConfig],
                  evalPolicy?.constraintsOnly ? new Set(items.map(optimizerOperandCacheKey)) : mtfOperandKeys,
                );
                const mtfMap = Array.isArray(mtfSeededValues) ? mtfSeededValues[0] : null;
                if (mtfMap instanceof Map && mtfMap.size > 0) {
                  let seededCount = 0;
                  for (const [key, value] of mtfMap) {
                    if (!Number.isFinite(Number(value))) continue;
                    operandValueCache.set(key, Number(value));
                    seededCount++;
                  }
                  if (__profile?.counts) {
                    __profile.counts.kktMtfPrefetchCalls = (Number(__profile.counts.kktMtfPrefetchCalls) || 0) + 1;
                    __profile.counts.kktMtfPrefetchSeededValues = (Number(__profile.counts.kktMtfPrefetchSeededValues) || 0) + seededCount;
                  }
                }
              }
            } catch (error) {
              if (__profile?.counts) {
                __profile.counts.kktMtfPrefetchFailures = (Number(__profile.counts.kktMtfPrefetchFailures) || 0) + 1;
                __profile.kktMtfPrefetchError = String(error instanceof Error ? error.message : error);
              }
            } finally {
              const elapsedMs = Math.max(0, nowMs() - mtfPrefetchStartedAt);
              __profAdd('kktMtfPrefetch', elapsedMs);
              countKkt('kktMtfPrefetchMs', elapsedMs);
            }
          };
          // MTF uses a snapshot of this candidate. While its workers trace,
          // the UI thread can evaluate the same candidate's spot operands.
          // Other operand families retain their sequential editor/cache access.
          const overlapSpot = hasMtfResidualItems && !hasOpticalHost()
            && opticalWorkersEnabled() && Number(navigator.hardwareConcurrency) > 1
            && items.every(item => !item.req?.enabled || ['MTFT', 'MTFS', 'MTFA',
              'SPOT_SIZE_RECT', 'SPOT_SIZE_ANNULAR', 'SPOT_SIZE_CURRENT'].includes(item.req.operand));
          const mtfDone = prefetchMtf();
          if (!overlapSpot) await mtfDone;
          try {
            await prefetchOptimizerAsyncRequirementGroups(editor, items, operandValueCache, taPool, checkpoint, attachTrialPupil);
            // For a sum of non-negative contributions, the measured fan
            // score alone can rule out a candidate before any spot tracing.
            // Reuse only this trial's prefetched values and the normal scorer.
            if (evalPolicy?.glassCeiling !== undefined) {
              const bound=meritSweep(items.length);
              let scanned=0;
              for (const it of items) {
                const r=it.req;
                if (!r.enabled || r.operand!=='TA_RMS_UM') continue;
                const value=sanitizeOperandCurrentForScore(operandValueCache.get(optimizerOperandCacheKey(it)));
                const weight=Math.max(0,toFiniteNumber(r.weight,1))*Math.max(0,toFiniteNumber(it.scenarioWeight,1));
                if (value.ok && weight>0) bound.add(scanned++,r,String(it.configId??''),value.current,weight);
              }
              if (scanned && bound.finish().requirementScore>evalPolicy.glassCeiling) {
                countKkt('glassFanRejections');
                return null;
              }
            }
            // Other operands (e.g. DIST) may already have been prefetched.
            // Only a seeded spot column should bypass the worker batch.
            if (!checkPupilFirst) await prefetchSpots();
          } finally {
            // All work on this candidate must finish before restoring its tables.
            if (overlapSpot) await mtfDone;
          }
          // Only finite-difference probes may carry tangent values. Feed
          // them to REQMATH in the original order, without counting their
          // weighted residuals a second time or tracing their rays again.
          const sources = refs && evalPolicy?.nonSpotRows && evalPolicy.formulaInputs;
          const included = sources?.size ? new Set(items) : null;
          const ordered = included ? residualItems.filter(it=>included.has(it) || sources!.has(it)) : items;
          for (const [index, it] of ordered.entries()) {
            await checkpoint();
            const r = it?.req;
            if (!r || !r.enabled || !r.operand) continue;

            const w = Math.max(0, toFiniteNumber(r.weight, 1)) * Math.max(0, toFiniteNumber(it?.scenarioWeight, 1));
            if (!(w > 0)) continue;

            if (sources && sources.has(it)) {
              const raw=sources.get(it)!;
              refs!.record(r,it.scenarioId,raw,Number.isFinite(raw) ? computeViolationAmount(r.op,raw,r.target,r.tol) : null);
              countKkt('kktFormulaAdInputs');
              continue;
            }
            const cfgId = String(it?.configId ?? '');
            if (it?.scenarioId) overrideMap[cfgId] = String(it.scenarioId);
            else delete overrideMap[cfgId];
            setScenarioOverrideGlobal(overrideMap);

            const opObj = {
              operand: r.operand,
              configId: String(r.configId),
              param1: r.param1,
              param2: r.param2,
              param3: r.param3,
              param4: r.param4,
              param5: r.param5,
              routeFieldIndex: r.routeFieldIndex,
              routeSpectrumIndex: r.routeSpectrumIndex,
              __reqOp: r.op,
              target: r.target,
              weight: r.weight
            };
            attachTrialPupil?.(opObj, it.scenarioId);
            refs?.bind(r, opObj, it.scenarioId);

            const opCacheKey = optimizerOperandCacheKey(it);
            const prior = cachePoint===null ? undefined : kktNeighborOperandCache.get(opCacheKey);
            const canUseNeighborCache = prior && prior.point===cachePoint && prior.sampling===sampling
              && !(enforceRequiredLimits && isRequirementLimit(r))
              && !forceFullOperandEval
              && priorityOperandKeys instanceof Set
              && !priorityOperandKeys.has(opCacheKey)
              && !operandValueCache.has(opCacheKey);
            let currentRaw = operandValueCache.has(opCacheKey)
              ? operandValueCache.get(opCacheKey)
              : canUseNeighborCache
                ? prior.value
                : hasHeavyAsyncRequirementOperands && typeof editor.calculateOperandValueAsync === 'function'
                  ? await editor.calculateOperandValueAsync(opObj)
                  : editor.calculateOperandValue(opObj);
            const s = sanitizeOperandCurrentForScore(currentRaw);
            if (refs) {
              refs.record(r, it.scenarioId, s.current,
                s.ok ? computeViolationAmount(r.op, s.current, r.target, r.tol) : null);
              if (evalPolicy?.constraintsOnly && !isRequirementLimit(r)) continue;
            }
            if (!s.ok) kktNeighborOperandCache.delete(opCacheKey);
            else if (cachePoint!==null) kktNeighborOperandCache.set(opCacheKey,{point:cachePoint,sampling,value:s.current});
            totals.add(index,r,cfgId,s.current,w,opCacheKey);
          }
          ({objective,requirementScore,residuals,constraints}=totals.finish(readings));
          while (kktNeighborOperandCache.size > kktNeighborOperandCacheMax) {
            const first = kktNeighborOperandCache.keys().next();
            if (!first || first.done) break;
            kktNeighborOperandCache.delete(first.value);
          }
        } catch (error) {
          observeEvaluation?.(trialKind, undefined, error);
          throw error;
        } finally {
          if (__profile) countKkt('evaluationMs', nowMs() - evalStarted);
          try {
            if (typeof globalThis !== 'undefined') {
              if (__prevTaEvalXKey !== undefined) (globalThis as any).__cooptEvalXKey = __prevTaEvalXKey;
              else delete (globalThis as any).__cooptEvalXKey;
              if (__prevTaEvalXKeyApprox !== undefined) (globalThis as any).__cooptEvalXKeyApproxTa = __prevTaEvalXKeyApprox;
              else delete (globalThis as any).__cooptEvalXKeyApproxTa;
            }
          } catch (_) {}

          if (useKktRuntimeCache) {
            try {
              if (editor) editor._runtimeCache = __prevRuntimeCache;
            } catch (_) {}
          }
          setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
          for (let i = 0; i < varIds.length && i < saved.length; i++) {
            if (jointState) setJointDesignVariableValue(jointState, varIds[i], saved[i]);
            else setDesignVariableValue(activeCfg, varIds[i], saved[i]);
          }
        }

        const feasible = constraints.every(c => c <= 0);
        const probe = evalPolicy?.constraintsOnly || evalPolicy?.nonSpotRows;
        const escapePenalty = probe ? 0 : escapeCost(xClamped,residuals);
        if (!evalPolicy?.nonSpotRows) observeEvaluation?.(trialKind, {readings, feasible});
        const raw = requirementScore;
        const score = !escapeCount || probe ? raw
          : Math.sqrt((objective+escapePenalty)/(rmsWeight || 1));
        return { objective:objective+escapePenalty, requirementScore:score,
          rawRequirementScore:raw, unpenalizedCost:objective,
          constraints, feasible, residuals, readings, escapePenalty };
      };

      // A catalog substitution changes the optical indices, not the mapping
      // of independent cells on a single sequential lens. Only this subset can
      // build a new, verified projection at each change of active material.
      const limitConfig = String(targetConfigIds[0]);
      const glassProjection = !discrete && catVars.length > 0 && commonSpots && !hasFreeform
        && !multiScenario && !hasArithmetic && targetConfigIds.length === 1
        && groupsByConfigId[limitConfig]?.length === 1
        && groupsByConfigId[limitConfig][0]?.id === 'sequential'
        && catVars.every(v => {
          const {configId,baseId} = parseJointVariableId(v.id);
          return (!configId || String(configId) === limitConfig)
            && !!findPrescriptionParameter({opticalSubsystems:groupsByConfigId[limitConfig]},baseId)?.row;
        });
      // When both passes call the same surface kernel with the same pupil,
      // evaluate every operand strictly on the first pass. Only a fresh full
      // evaluation may serve the line search twice. No cache entry (even an
      // exact hit) carries this flag. Final verification always traces again.
      const singlePassSpots = commonSpots && hasHeavyAsyncRequirementOperands && !multiScenario
        && residualItems.some(({req}) => !isRequirementLimit(req) && isRmsSpot(req))
        && targetConfigIds.length === 1 && (!catVars.length || glassProjection)
        && residualItems.every(({req}) => isRequirementLimit(req)
          ? (primaryMetricKeys.includes(req.operand) || req.operand === 'DIST'
            // With fixed apertures these are calculated from the current
            // prescription alone. Adaptive apertures require their own trace.
            || (!autoRadii && Object.prototype.hasOwnProperty.call(dimensionOperations,req.operand)))
          : isRmsSpot(req) || req.operand === 'DIST');
      const restoreEdgeLimit = useKktSqp && singlePassSpots
        && residualItems.some(({req}) => req.operand === 'DIST' && isRequirementLimit(req));
      let noFeasibleStep = false;
    let triedStopSeed = false;
      // Use a private copy only for a single, directly mapped prescription.
      // Check the first projected point against the complete evaluator before
      // enabling this path. All line search and final scores remain independent.
      let trialLimits: TrialLimits | null = null;
      const dynamicEdges = autoRadii && useKktSqp && !multiScenario && targetConfigIds.length===1 &&
        residualItems.some(({req})=>isRequirementLimit(req) && req.operand==='ALL_EDGE_ELEMENT');
      const dimensionChecks = commonSpots && !multiScenario && targetConfigIds.length===1
        && !catVars.length && residualItems.some(({req}) => isRequirementLimit(req)
          && Object.prototype.hasOwnProperty.call(dimensionOperations,req.operand));
      const spotLimits = commonSpots && !multiScenario && !hasFreeform && !autoRadii &&
        targetConfigIds.length===1 && !catVars.length && directLimits.some(({req})=>isRmsSpot(req));
      const allowLimits = (singlePassSpots || dimensionChecks || dynamicEdges || spotLimits || glassProjection)
        && enforceRequiredLimits && !hasArithmetic && directLimits.length > 0
        && groupsByConfigId[limitConfig]?.length === 1 && opts?.kktDirectLimits !== false;
      let canPrepareLimits = allowLimits;
      // Keep at most one projection. A rejected exchange, a restored snapshot
      // and a changed personal catalog must all invalidate its optical train.
      const materialKey = () => glassProjection ? glassRevision() + withGlassKey('') : '';
      let verifiedMaterials = materialKey();
      const syncTrialMedia = () => {
        if (!glassProjection || !allowLimits) return;
        const key = materialKey();
        if (key === verifiedMaterials) return;
        verifiedMaterials = key;
        trialLimits = null;
        canPrepareLimits = true;
        countKkt('glassProjectionChanges');
      };
      const projectLimits = async (candidate: number[], glassSeed=false): Promise<number[]> => {
        const full = async () => (await evalSQPAtXUncached(candidate,null,{
          constraintsOnly:true, forceFullOperandEval:true,
        })).constraints;
        syncTrialMedia();
        const verify = canPrepareLimits;
        let proposed = trialLimits;
        if (canPrepareLimits) {
          canPrepareLimits = false;
          const request: Parameters<typeof prepareTrialLimits>[1] = {
            variables:vars, config:String(targetConfigIds[0]), project:buildNativeCandidateRows,
            limits:directLimits,
            series:(!catVars.length || glassProjection) && groupsByConfigId[limitConfig]?.[0]?.id==='sequential'
              && opts?.kktBatchLimits!==false ? {
                train:(rows,dist)=>window.meritFunctionEditor.trialTrain(String(targetConfigIds[0]),rows,dist),
                live:()=>groupsByConfigId[String(targetConfigIds[0])]?.[0]?.rows,
                bounds:varBounds, count:bumpOptimizerProfileCount, includePowerOnly:glassProjection,
              } : undefined,
            dimensions:rows=>window.meritFunctionEditor.trialDimensions(rows),
            measure:(req,rows)=>window.meritFunctionEditor.surfaceFirstOrder(req,rows),
            distortion:(req,rows)=>window.meritFunctionEditor.calculateDistortionAtMaxFieldAsync(
              req, rows, undefined, {candidate:true,projectionOnly:true}),
          };
          proposed = spotLimits ? prepareSpotLimits(candidate,request,{
            editor:window.meritFunctionEditor, checkpoint, count:bumpOptimizerProfileCount,
            pool:()=>sqpSpotPool && !sqpSpotPool.closed ? sqpSpotPool : null,
            autoDiff:opts?.kktUseAutoDiff!==false,
          }) : prepareTrialLimits(candidate,request);
        }
        if (!proposed) return full();
        await checkpoint();
        const direct = await proposed(candidate,false,glassSeed);
        if (glassSeed && direct?.length===0) {
          // An unreachable chief or undefined element rim needs a shorter
          // seed. Retry validation on that point before accepting a batch.
          // Null still delegates unsupported cases to the full evaluator.
          if (verify) canPrepareLimits=true;
          countKkt('glassUntraceableSeeds');
          return [];
        }
        if (direct?.length===0 && !verify) bumpOptimizerProfileCount('kktUntraceableProjections');
        if (!direct) {
          // A singular trial (e.g. a vanishing pupil) need not invalidate
          // a cell mapping already verified at a regular point.
          bumpOptimizerProfileCount('kktLimitProjectionFallbacks');
          return full();
        }
        if (verify) {
          const values = await full();
          // Commit the mapping only after both evaluations succeeded. An
          // aim failure caught by the line search must never bypass the gate.
          if (values.length===direct.length && direct.every((v,i)=>v===values[i])) {
            trialLimits=proposed;
            if (glassProjection) countKkt('glassProjectionChecks');
          } else {
            bumpOptimizerProfileCount('kktLimitProjectionMismatches');
          }
          return values;
        }
        bumpOptimizerProfileCount('kktDirectLimitTrials');
        return direct;
      };
      if (spotLimits) projectLimits.linearize=async (point:number[],steps:number[],signed:number[])=>
        trialLimits?.linearize?.(point,steps,signed) ?? null;
      projectLimits.batch=async (points:number[][])=>{
        syncTrialMedia();
        if(!trialLimits) return null;
        await checkpoint();
        const result=trialLimits.batch(points);
        if(result) bumpOptimizerProfileCount('kktDirectLimitTrials',result.filter(Boolean).length);
        return result;
      };

      if (dynamicEdges) projectLimits.edgeBatch=async (points:number[][])=>{
        syncTrialMedia();
        if (!trialLimits) return null;
        await checkpoint();
        const result=trialLimits.batch(points,false,true);
        if (result) {
          countKkt('kktEdgeBatches');
          countKkt('kktDirectLimitTrials',result.filter(Boolean).length);
        }
        return result;
      };
      projectLimits.restore=async (...args:Parameters<import('./trial-series').Restoration>)=>{
        syncTrialMedia();
        if (glassProjection && canPrepareLimits) await projectLimits(args[0]);
        if (!trialLimits) return;
        await checkpoint();
        return trialLimits?.restore(...args);
      };

      const evalSQPAtX = async (x: number[]) => {
        const key = buildKktXKey(x);
        if (kktEvalCache.has(key)) {
          if (__profile && __profile.counts) {
            __profile.counts.kktEvalCacheHits = (Number(__profile.counts.kktEvalCacheHits) || 0) + 1;
          }
          return cloneKktEval(kktEvalCache.get(key));
        }

        if (kktApproxEvalCacheEnabled) {
          const approxKey = buildKktApproxXKey(x);
          if (kktApproxEvalCache.has(approxKey)) {
            if (__profile && __profile.counts) {
              __profile.counts.kktEvalCacheApproxHits = (Number(__profile.counts.kktEvalCacheApproxHits) || 0) + 1;
            }
            const cached = cloneKktEval(kktApproxEvalCache.get(approxKey));
            if (kktEvalCache.size >= kktEvalCacheMax) {
              const oldest = kktEvalCache.keys().next();
              if (oldest && !oldest.done) kktEvalCache.delete(oldest.value);
            }
            kktEvalCache.set(key, cached);
            return cloneKktEval(cached);
          }
        }

        if (__profile && __profile.counts) {
          __profile.counts.kktEvalCacheMisses = (Number(__profile.counts.kktEvalCacheMisses) || 0) + 1;
        }
        const __evalT0 = (__profile) ? nowMs() : 0;
        const strictSpot = (singlePassSpots || (dynamicEdges && commonSpots && !hasArithmetic &&
          residualItems.every(it=>parallelOperands.has(it.req.operand)))) && kktStrictRefineAcceptedCandidates
          && activeSpotRayCount === kktStrictSpotRayCount;
        const value = strictSpot ? await evalSQPAtXStrict(x) : await evalSQPAtXUncached(x, null, {
          forceFullOperandEval: kktForceFullOperandSweep,
          priorityOperandKeys: kktPriorityOperandKeys,
        });
        if (__profile) {
          const dt = Math.max(0, nowMs() - __evalT0);
          const buckets = __profile.timingBuckets || (__profile.timingBuckets = { time_objective_eval: 0, time_wasm_call: 0, time_js_overhead: 0 });
          buckets.time_objective_eval = (Number(buckets.time_objective_eval) || 0) + dt;
          if (__profile.counts) __profile.counts.timeObjectiveEvalCalls = (Number(__profile.counts.timeObjectiveEvalCalls) || 0) + 1;
        }
        const storable = cloneKktEval(value);
        if (kktEvalCache.size >= kktEvalCacheMax) {
          const oldest = kktEvalCache.keys().next();
          if (oldest && !oldest.done) kktEvalCache.delete(oldest.value);
        }
        kktEvalCache.set(key, storable);
        if (kktApproxEvalCacheEnabled) {
          const approxKey = buildKktApproxXKey(x);
          if (kktApproxEvalCache.size >= kktApproxEvalCacheMax) {
            const oldest = kktApproxEvalCache.keys().next();
            if (oldest && !oldest.done) kktApproxEvalCache.delete(oldest.value);
          }
          kktApproxEvalCache.set(approxKey, storable);
        }
        const evaluated = cloneKktEval(storable);
        if (strictSpot) Object.assign(evaluated, {freshStrictSpot: true});
        return evaluated;
      };

      // Opt-in diagnostics only. Capture before summation so tests can check
      // individual condition coverage independently of the displayed merit.
      const captureResiduals = (key: 'initialConditions' | 'strictConditions', base: any) => {
        if (!__profile || !(globalThis as any).__COOPT_SPOT_PROFILE ||
            base.residuals?.length !== residualItems.length) return;
        (__profile as any)[key] = residualItems.map(({ req }, i) => ({
          operand: req.operand, wavelength: req.param1, field: req.param2, residual: base.residuals[i],
        }));
      };

      const kktEvaluationToComposite = (evaluation: any) => {
        const score = Number.isFinite(Number(evaluation?.requirementScore))
          ? Number(evaluation.requirementScore)
          : Number(evaluation?.objective);
        const constraints = Array.isArray(evaluation?.constraints) ? evaluation.constraints : [];
        return {
          score,
          requirementScore: evaluation?.rawRequirementScore ?? score,
          unpenalizedCost: evaluation?.unpenalizedCost ?? evaluation?.objective,
          escapePenalty: evaluation?.escapePenalty ?? 0,
          feasible: evaluation?.feasible !== false,
          violationScore: constraints.reduce((sum, value) => {
            const violation = Math.max(0, Number(value) || 0);
            return sum + violation * violation;
          }, 0),
          softPenalty: 0,
          hardViolations: [],
          softViolations: [],
          readings: evaluation?.readings
        };
      };

      // Smoothmax function: smooth approximation of Math.max(0, x) for differentiability
      const smoothMax = (val: number, beta: number = 100) => {
        // Prevent overflow: for large val*beta, approximate linearly
        if (val * beta > 20) return val;
        return Math.log(1 + Math.exp(beta * val)) / beta;
      };

      const buildAugmentedResidualsFromBase = (baseEval: any, lambda: number[], penaltyMu: number, maxViol: number) => {
        const residualVector = useKktSqp
          ? (Array.isArray(baseEval?.residuals) ? baseEval.residuals.slice() : [])
          : Array.isArray(baseEval?.residuals) && baseEval.residuals.length > 0
          ? baseEval.residuals.slice()
          : (baseEval?.objective > 0 ? [Math.sqrt(baseEval.objective)] : []);
        const constraints = Array.isArray(baseEval?.constraints) ? baseEval.constraints : [];
        // Constrained AL updates multipliers inside its linearized subproblem.
        // The projection also needs signed normals of the inactive limits.
        if (useKktSqp || projectedAl) {
          return { base: baseEval, residuals: residualVector.concat(constraints), baseResidualCount: residualVector.length };
        }
        if (Core) {
          bumpOptimizerProfileCount('rustAugmentedResiduals');
          const shifted = Core.augmented(Float64Array.from(constraints), Float64Array.from(lambda ?? []), penaltyMu, maxViol);
          return { base: baseEval, residuals: residualVector.concat(Array.from(shifted)) };
        }
        const rConstr = new Array(constraints.length);
        const muScale = Math.sqrt(Math.max(1, penaltyMu));
        const adaptiveBeta = maxViol < 0.01 ? 10 : (maxViol < 0.1 ? 30 : 100);
        for (let i = 0; i < constraints.length; i++) {
          const lambdaI = Math.max(0, Number(lambda?.[i]) || 0);
          const shiftedConstraint = constraints[i] + lambdaI / Math.max(1, penaltyMu);
          rConstr[i] = muScale * smoothMax(shiftedConstraint, adaptiveBeta);
        }
        return { base: baseEval, residuals: residualVector.concat(rConstr) };
      };

      // Only trial designs can backtrack. A failure in the starting lens,
      // the accepted state, a derivative or the final check remains an error.
      const tryOpticalStep = async <T>(evaluate: () => Promise<T>): Promise<T | null> => {
        try { return await evaluate(); } catch (error) {
          if (!untraceableTrial(error) || shouldStopKKT()) throw error;
          bumpOptimizerProfileCount('kktUntraceableTrials');
          if ((error as any).diagnostic?.code === 'REFERENCE_UNAVAILABLE') checkReferences = true;
          if (__profile) __profile.lastRejectedSpot = (error as any).diagnostic;
          return null;
        }
      };

      // A hard spot limit traces rays while projecting a proposed step,
      // before the merit evaluation. Reject only that proposal when the
      // chief ray is lost, including during a local re-linearization.
      const restoreSqpFeasibility: typeof restoreFeasibility = (x, j, scales, bounds, evaluate, pairs, passes) =>
        tryOpticalStep(() => restoreFeasibility(x, j, scales, bounds, evaluate, pairs, passes,
          Core?.project_limits && ((...args) => {
            bumpOptimizerProfileCount('rustProjectedSteps');
            return Core.project_limits(...args);
          })));

      const evalAugmentedResiduals = async (x: number[], lambdaVec: number[], mu: number, maxViolContext: number = 1.0) => {
        const base = await evalSQPAtX(x);
        return buildAugmentedResidualsFromBase(base, lambdaVec, mu, maxViolContext);
      };

      // A finite-difference Jacobian needs a self-consistent pair of values,
      // not the production-resolution MTF at every perturbation.  Keep this
      // separate from evalSQPAtX: its cache contains production evaluations
      // and must never be reused as the coarse finite-difference reference.
      const withKktFiniteDifferenceMtfSampling = async <T>(callback: () => Promise<T>): Promise<T> => {
        if (!kktUseCoarseMtfFiniteDifferences) return callback();
        return withTemporaryMeritSampling(
          {
            enabled: true,
            mtfSamplingSize: kktFdMtfSamplingSize,
          },
          callback,
        );
      };

      const evalAugmentedResidualsForFiniteDifference = async (
        x: number[],
        lambdaVec: number[],
        mu: number,
        maxViolContext: number = 1.0,
      ) => withKktFiniteDifferenceMtfSampling(async () => {
        const mtfOperandKeys = getFiniteDifferenceMtfOperandKeys();
        const priorityOperandKeys = getFiniteDifferencePriorityOperandKeys(mtfOperandKeys);
        let seededOperandValues: Map<string, number> | null = null;
        if (mtfOperandKeys instanceof Set && mtfOperandKeys.size > 0) {
          const candidateRows = buildNativeCandidateRows(x);
          const mtfValues = candidateRows
            ? await evalMtfOperandValuesNativeBatch([candidateRows], mtfOperandKeys)
            : null;
          seededOperandValues = (Array.isArray(mtfValues) && mtfValues[0] instanceof Map)
            ? mtfValues[0]
            : null;
        }
        const base = await evalSQPAtXUncached(x, seededOperandValues, {
          // Unselected MTF operands use the current full-resolution cache;
          // all non-MTF operands and selected MTF operands are recalculated.
          forceFullOperandEval: mtfOperandKeys instanceof Set ? false : kktForceFullOperandSweep,
          priorityOperandKeys,
          mtfOperandKeys,
        });
        if (__profile?.counts) {
          if (kktUseCoarseMtfFiniteDifferences) {
            __profile.counts.kktCoarseMtfFdEvaluations = (Number(__profile.counts.kktCoarseMtfFdEvaluations) || 0) + 1;
            __profile.counts.kktCoarseMtfFdSamplingSize = kktFdMtfSamplingSize;
          }
          if (mtfOperandKeys instanceof Set) {
            __profile.counts.kktSelectiveMtfFdEvaluations = (Number(__profile.counts.kktSelectiveMtfFdEvaluations) || 0) + 1;
            __profile.counts.kktSelectiveMtfFdOperands = mtfOperandKeys.size;
          }
        }
        return buildAugmentedResidualsFromBase(base, lambdaVec, mu, maxViolContext);
      });

      const evaluateSqpFilterMerit = (evaluation: any, penalty: number) => {
        const objectiveResiduals = Array.isArray(evaluation?.residuals) ? evaluation.residuals : [];
        const constraints = Array.isArray(evaluation?.constraints) ? evaluation.constraints : [];
        if (Core) return Core.merit(Float64Array.from(objectiveResiduals), Float64Array.from(constraints), penalty);
        const objectiveCost = objectiveResiduals.reduce((sum, value) => sum + value * value, 0);
        const violationCost = constraints.reduce((sum, value) => {
          const violation = Math.max(0, Number(value) || 0);
          return sum + violation * violation;
        }, 0);
        // g = Jᵀr and H = JᵀJ predict changes in ½||r||². Compare on the
        // same scale or the gain ratio is doubled and damping decays too fast.
        return 0.5 * (objectiveCost + Math.max(1, penalty) * violationCost);
      };

      const kktUseAnalyticAsphereConstraintJacobian = opts?.kktUseAnalyticAsphereConstraintJacobian !== false;
      const oppositeEqualityLimit = new Map<number, number>();
      const exactEqualityStarts = new Set<number>();
      const apertureLimits:ApertureLimit[]=[];
      let kktRequirementIneqCount = 0;
      for (const item of residualItems) {
        const row = item.req;
        if (!row?.enabled || !row.operand || !isRequirementLimit(row)
            || toFiniteNumber(row.weight, 1) <= 0 || toFiniteNumber(item.scenarioWeight, 1) <= 0) continue;
        if (autoRadii && enforceRequiredLimits && followsAperture(row)) {
          const scale = Math.sqrt(toFiniteNumber(row.weight,1)*toFiniteNumber(item.scenarioWeight,1));
          apertureLimits.push({index:kktRequirementIneqCount,scale,req:row});
          if (row.op==='=') apertureLimits.push({index:kktRequirementIneqCount+1,scale});
        }
        if (row.op === '=') {
          if (toFiniteNumber(row.tol, 0) <= 0) exactEqualityStarts.add(kktRequirementIneqCount);
          oppositeEqualityLimit.set(kktRequirementIneqCount, kktRequirementIneqCount + 1);
          oppositeEqualityLimit.set(kktRequirementIneqCount + 1, kktRequirementIneqCount);
          kktRequirementIneqCount += 2;
        } else {
          kktRequirementIneqCount++;
        }
      }

      // Changing a radius also shifts the footprint. During edge restoration
      // give thickness a useful share of the correction instead of repeatedly
      // flattening the same pair and following its intersection outwards.
      const edgeScales=trustScales.map((s,i)=>vars[i]?.key==='radius'?s/4:s);

      const buildActiveAsphereMonotonicConstraints = (_xClamped: number[]): Array<{ prevIdx: number; currIdx: number; value: number }> => {
        return [];
      };

      const smoothMaxDerivative = (val: number, beta: number): number => {
        const vb = Number(val) * Number(beta);
        if (!Number.isFinite(vb)) return 0;
        if (vb > 20) return 1;
        if (vb < -20) return 0;
        const e = Math.exp(vb);
        return e / (1 + e);
      };

      const applyAnalyticAsphereConstraintJacobianOverlay = (
        J: number[][],
        x: number[],
        lambdaVec: number[],
        mu: number,
        maxViol: number,
        baseResidualCount: number
      ): number => {
        if (!kktUseAnalyticAsphereConstraintJacobian) return 0;
        if (!(Array.isArray(J) && J.length > 0)) return 0;
        const n = x.length;
        if (!(n > 0)) return 0;

        const active = buildActiveAsphereMonotonicConstraints(x);
        if (!Array.isArray(active) || active.length === 0) return 0;

        const adaptiveBeta = maxViol < 0.01 ? 10 : (maxViol < 0.1 ? 30 : 100);
        const muSafe = Math.max(1e-12, Number(mu) || 0);
        const muScale = Math.sqrt(Math.max(1, Number(mu) || 0));
        const rowOffset = Math.max(0, Number(baseResidualCount) || 0) + Math.max(0, Number(kktRequirementIneqCount) || 0);

        let touched = 0;
        for (let q = 0; q < active.length; q++) {
          const row = rowOffset + q;
          if (!(row >= 0 && row < J.length)) continue;
          const item = active[q];
          const prevIdx = item.prevIdx;
          const currIdx = item.currIdx;
          if (!(prevIdx >= 0 && prevIdx < n && currIdx >= 0 && currIdx < n)) continue;

          const li = Number(lambdaVec?.[Math.max(0, Number(kktRequirementIneqCount) || 0) + q]) || 0;
          const adj = item.value + li / muSafe;
          const dsmooth = smoothMaxDerivative(adj, adaptiveBeta);
          const common = muScale * dsmooth;
          const dcdPrev = -28.8 * (Number(x[prevIdx]) || 0);
          const dcdCurr = 20 * (Number(x[currIdx]) || 0);

          J[row][prevIdx] = Number.isFinite(common * dcdPrev) ? (common * dcdPrev) : 0;
          J[row][currIdx] = Number.isFinite(common * dcdCurr) ? (common * dcdCurr) : 0;
          touched++;
        }
        return touched;
      };

      const kktUseAnalyticEqualityCtctJacobian = opts?.kktUseAnalyticEqualityCtctJacobian === true;
      const kktAnalyticEqCalibrationMaxCandidates = Number.isFinite(Number(opts?.kktAnalyticEqCalibrationMaxCandidates))
        ? Math.max(4, Math.floor(Number(opts.kktAnalyticEqCalibrationMaxCandidates)))
        : 24;
      const kktAnalyticEqMinAbsSlope = Number.isFinite(Number(opts?.kktAnalyticEqMinAbsSlope))
        ? Math.max(1e-14, Number(opts.kktAnalyticEqMinAbsSlope))
        : 1e-10;
      const equalityResidualMeta: Array<{ rowIndex: number; configId: string; req: any }> = [];
      {
        const items = Array.isArray(residualItems) ? residualItems : [];
        for (const it of items) {
          const req = it?.req;
          if (!req || !req.enabled || !req.operand) continue;
          if (String(req.op || '').trim() !== '=') continue;
          equalityResidualMeta.push({
            rowIndex: equalityResidualMeta.length,
            configId: String(it?.configId ?? req.configId ?? ''),
            req
          });
        }
      }
      let analyticEqualityRowSpecs: Array<{ rowIndex: number; terms: Array<{ varIdx: number; slope: number }> }> = [];
      let analyticEqualityCalibrated = false;

      const collectThicknessVariableIndexesForConfig = (cfgId: string): number[] => {
        const out: number[] = [];
        for (let vi = 0; vi < varIds.length; vi++) {
          const parsed = parseJointVariableId(varIds[vi]);
          const varCfg = String(parsed.configId || activeConfigId || '');
          const key = String(vars?.[vi]?.key || parsed.baseId || '').toLowerCase();
          if (cfgId && varCfg && cfgId !== varCfg) continue;
          if (!key.includes('thickness')) continue;
          out.push(vi);
        }
        return out;
      };

      const buildAnalyticEqualityTermsForRequirement = (req: any, cfgId: string): Array<{ varIdx: number; slope: number }> => {
        const operand = String(req?.operand || '').trim().toUpperCase();
        const tol = Math.max(0, toFiniteNumber(req?.tol, 0));
        const scale = Math.max(1, Math.abs(tol));
        const weight = Math.max(0, toFiniteNumber(req?.weight, 1));
        if (!(weight > 0)) return [];
        const slopeUnit = Math.sqrt(weight) / scale;
        if (!Number.isFinite(slopeUnit) || slopeUnit === 0) return [];

        if (operand === 'TSL') {
          return collectThicknessVariableIndexesForConfig(cfgId).map((varIdx) => ({ varIdx, slope: slopeUnit }));
        }

        return [];
      };

      const applyAnalyticEqualityCtctJacobianOverlay = (
        J: number[][],
        n: number,
        baseResidualCount: number
      ): number => {
        if (!kktUseAnalyticEqualityCtctJacobian) return 0;
        if (!Array.isArray(analyticEqualityRowSpecs) || analyticEqualityRowSpecs.length === 0) return 0;
        const rowCap = Math.max(0, Math.min(baseResidualCount, J.length));
        let touched = 0;
        for (const spec of analyticEqualityRowSpecs) {
          const row = Number(spec?.rowIndex);
          if (!(row >= 0 && row < rowCap)) continue;
          const terms = Array.isArray(spec?.terms) ? spec.terms : [];
          if (terms.length === 0) continue;
          for (let j = 0; j < n; j++) J[row][j] = 0;
          let rowTouched = false;
          for (const term of terms) {
            const col = Number(term?.varIdx);
            const slope = Number(term?.slope);
            if (!(col >= 0 && col < n)) continue;
            if (!Number.isFinite(slope)) continue;
            J[row][col] = slope;
            rowTouched = true;
          }
          if (!rowTouched) continue;
          touched++;
        }
        return touched;
      };

      const kktUseSparseFdGrouping = opts?.kktUseSparseFdGrouping !== false;
      const kktFdSupportThreshold = Number.isFinite(Number(opts?.kktFdSupportThreshold))
        ? Math.max(0, Number(opts.kktFdSupportThreshold))
        : 1e-10;
      const kktFdGroupingMaxCols = Number.isFinite(Number(opts?.kktFdGroupingMaxCols))
        ? Math.max(1, Math.floor(Number(opts.kktFdGroupingMaxCols)))
        : 8;
      let jacobianColumnSupports: number[][] | null = null;

      const buildSupportsFromJacobian = (J: number[][], rowCount: number, colCount: number, threshold: number): number[][] => {
        const supports: number[][] = Array.from({ length: colCount }, () => []);
        const t = Math.max(0, Number(threshold) || 0);
        for (let col = 0; col < colCount; col++) {
          const rows: number[] = [];
          for (let row = 0; row < rowCount; row++) {
            const value = Math.abs(Number(J?.[row]?.[col]) || 0);
            if (value > t) rows.push(row);
          }
          supports[col] = rows;
        }
        return supports;
      };

      const updateSupportsForColumns = (J: number[][], rowCount: number, columns: number[], threshold: number): void => {
        if (!Array.isArray(jacobianColumnSupports)) return;
        const t = Math.max(0, Number(threshold) || 0);
        for (const col of columns) {
          if (!(col >= 0 && col < jacobianColumnSupports.length)) continue;
          const rows: number[] = [];
          for (let row = 0; row < rowCount; row++) {
            const value = Math.abs(Number(J?.[row]?.[col]) || 0);
            if (value > t) rows.push(row);
          }
          jacobianColumnSupports[col] = rows;
        }
      };

      const buildDisjointColumnGroups = (columns: number[], supports: number[][], maxGroupCols: number): number[][] => {
        const groups: number[][] = [];
        const sorted = (Array.isArray(columns) ? columns.slice() : [])
          .filter((col) => Number.isFinite(col))
          .map((col) => Math.max(0, Math.floor(Number(col))))
          .sort((a, b) => a - b);
        const maxCols = Math.max(1, Math.floor(Number(maxGroupCols) || 1));

        for (const col of sorted) {
          const supportRows = Array.isArray(supports?.[col]) ? supports[col] : [];
          if (supportRows.length === 0) {
            groups.push([col]);
            continue;
          }
          let placed = false;
          for (const group of groups) {
            if (!Array.isArray(group) || group.length >= maxCols) continue;
            let conflict = false;
            for (const existingCol of group) {
              const existingRows = Array.isArray(supports?.[existingCol]) ? supports[existingCol] : [];
              if (existingRows.length === 0) {
                conflict = true;
                break;
              }
              const small = supportRows.length <= existingRows.length ? supportRows : existingRows;
              const largeSet = new Set(supportRows.length <= existingRows.length ? existingRows : supportRows);
              for (const row of small) {
                if (largeSet.has(row)) {
                  conflict = true;
                  break;
                }
              }
              if (conflict) break;
            }
            if (!conflict) {
              group.push(col);
              placed = true;
              break;
            }
          }
          if (!placed) groups.push([col]);
        }
        return groups;
      };

      const collectAnalyticEqualityVariableIndexes = (nVars: number): Set<number> => {
        const out = new Set<number>();
        const specs = Array.isArray(analyticEqualityRowSpecs) ? analyticEqualityRowSpecs : [];
        for (const spec of specs) {
          const terms = Array.isArray(spec?.terms) ? spec.terms : [];
          for (const term of terms) {
            const col = Number(term?.varIdx);
            if (Number.isFinite(col) && col >= 0 && col < nVars) {
              out.add(Math.floor(col));
            }
          }
        }
        return out;
      };

      const kktHasMtfResidualItems = (Array.isArray(residualItems) ? residualItems : [])
        .some((item: any) => ['MTFT', 'MTFS', 'MTFA'].includes(String(item?.req?.operand ?? '').trim().toUpperCase()));
      // The native candidate evaluator is still valuable for non-MTF operands.
      // For MTF workloads it has to call back into the Web/WASM evaluator anyway;
      // if the native subset then fails the strict parity check, that first batch
      // is pure overhead.  Use the already-parity-validated Web batch by default
      // and retain the native route only as an explicit diagnostic opt-in.
      const kktNativeBatchFdEnabled = useKktSqp && !commonSpots && !escapeCount
        && hasOpticalHost()
        && (opts?.kktUseNativeBatchFd === true
          || (opts?.kktUseNativeBatchFd !== false && !kktHasMtfResidualItems));
      const nativeBatchResidualItems = Array.isArray(residualItems)
        ? residualItems.filter((item: any) => {
            const requirement = item?.req;
            const weight = Math.max(0, toFiniteNumber(requirement?.weight, 1))
              * Math.max(0, toFiniteNumber(item?.scenarioWeight, 1));
            return !!(requirement?.enabled
              && isNativeOptimizerRequirementOperand(requirement?.operand)
              && weight > 0);
          })
        : [];
      const nativeBatchCoversAllResidualItems = nativeBatchResidualItems.length === residualItems.length;
      const nativeBatchRequirementRows = nativeBatchResidualItems.map((item: any) => {
        const requirement = item.req;
        return {
          id: requirement.id,
          configId: String(requirement.configId ?? activeConfigId ?? ''),
          enabled: true,
          operand: requirement.operand,
          op: requirement.op,
          target: requirement.target,
          tol: requirement.tol,
          weight: requirement.weight,
          param1: requirement.param1,
          param2: requirement.param2,
          param3: requirement.param3,
          param4: requirement.param4,
          param5: requirement.param5,
        };
      });
      const nativeBatchSourceRows = (() => {
        if (Array.isArray(opts?.sourceRows)) return opts.sourceRows;
        try {
          const rows = (window as any)?.tableSource?.getData?.();
          return Array.isArray(rows) ? rows : [];
        } catch (_) {
          return [];
        }
      })();
      const nativeBatchObjectRows = (() => {
        if (Array.isArray(opts?.objectRows)) return opts.objectRows;
        try {
          const rows = (window as any)?.tableObject?.getData?.();
          return Array.isArray(rows) ? rows : [];
        } catch (_) {
          return [];
        }
      })();
      const resolveScenarioTablesForConfig = (
        configIdRaw: any,
        scenarioIdRaw: any,
      ): { sourceRows: any[]; objectRows: any[] } => {
        const configId = String(configIdRaw ?? '');
        const editor = (typeof window !== 'undefined') ? (window as any).meritFunctionEditor : null;
        if (!editor || typeof editor.getConfigTablesByConfigId !== 'function') {
          return {
            sourceRows: nativeBatchSourceRows,
            objectRows: nativeBatchObjectRows,
          };
        }

        const prev = getScenarioOverrideGlobal();
        const overrideMap = (prev && typeof prev === 'object') ? { ...prev } : {};
        try {
          if (scenarioIdRaw) overrideMap[configId] = String(scenarioIdRaw);
          else delete overrideMap[configId];
          setScenarioOverrideGlobal(overrideMap);
          const tables = editor.getConfigTablesByConfigId(configId) || {};
          return {
            sourceRows: Array.isArray(tables.source) ? tables.source : nativeBatchSourceRows,
            objectRows: Array.isArray(tables.object) ? tables.object : nativeBatchObjectRows,
          };
        } catch (_) {
          return {
            sourceRows: nativeBatchSourceRows,
            objectRows: nativeBatchObjectRows,
          };
        } finally {
          setScenarioOverrideGlobal((prev && typeof prev === 'object') ? prev : null);
        }
      };
      let nativeBatchFdParityStatus: 'unchecked' | 'passed' | 'failed' = 'unchecked';
      // The Rust/Rayon MTF route is deliberately experimental.  On the current
      // desktop workload it has measured slower than the established WASM path,
      // so it must never be selected merely because Tauri is available.  It can
      // be enabled for a controlled benchmark with the global flag below; the
      // first compact batch is still compared with the WASM result.
      let nativeMtfBatchParityStatus: 'unchecked' | 'passed' | 'failed' = 'unchecked';
      const nativeBatchEvaluatorSessionId = `kkt-candidates-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
      let nativeBatchBaseRowsByConfig: Record<string, any[]> | null = null;
      let nativeBatchSessionInitialized = false;
      let nativeBatchVariableBindings: Array<{
        variableIndex: number;
        configId: string;
        rowIndex: number;
        fieldKey: string;
        inputBaseline: number;
        outputBaseline: number;
        slope: number;
      }> | null | undefined;

      const buildNativeCandidateDeltas = (
        baseRowsByConfig: Record<string, any[]>,
        candidateRowsByConfig: Record<string, any[]>,
      ): Array<{ configId: string; rowIndex: number; fieldKey: string; remove?: boolean; value: any }> | null => {
        const updates: Array<{ configId: string; rowIndex: number; fieldKey: string; remove?: boolean; value: any }> = [];
        for (const configId of targetConfigIds) {
          const key = String(configId);
          const baseRows = baseRowsByConfig[key];
          const candidateRows = candidateRowsByConfig[key];
          if (!Array.isArray(baseRows) || !Array.isArray(candidateRows) || baseRows.length !== candidateRows.length) {
            return null;
          }
          for (let rowIndex = 0; rowIndex < baseRows.length; rowIndex++) {
            const baseRow = baseRows[rowIndex];
            const candidateRow = candidateRows[rowIndex];
            if (!baseRow || typeof baseRow !== 'object' || !candidateRow || typeof candidateRow !== 'object') {
              if (JSON.stringify(baseRow) !== JSON.stringify(candidateRow)) return null;
              continue;
            }
            const fieldKeys = new Set([...Object.keys(baseRow), ...Object.keys(candidateRow)]);
            for (const fieldKey of fieldKeys) {
              const baseHasField = Object.prototype.hasOwnProperty.call(baseRow, fieldKey);
              const candidateHasField = Object.prototype.hasOwnProperty.call(candidateRow, fieldKey);
              const baseValue = baseRow[fieldKey];
              const candidateValue = candidateRow[fieldKey];
              if (baseHasField === candidateHasField
                && (Object.is(baseValue, candidateValue)
                  || JSON.stringify(baseValue) === JSON.stringify(candidateValue))) {
                continue;
              }
              updates.push({
                configId: key,
                rowIndex,
                fieldKey,
                remove: !candidateHasField,
                value: candidateHasField ? candidateValue : null,
              });
            }
          }
        }
        return updates;
      };

      const calibrateNativeVariableBindings = () => {
        const baselineRows = buildNativeCandidateRows(initialX);
        if (!baselineRows) return null;
        const bindings: Array<{
          variableIndex: number;
          configId: string;
          rowIndex: number;
          fieldKey: string;
          inputBaseline: number;
          outputBaseline: number;
          slope: number;
        }> = [];
        const occupiedCells = new Set<string>();
        for (let variableIndex = 0; variableIndex < initialX.length; variableIndex++) {
          const inputBaseline = Number(initialX[variableIndex]);
          const scale = Math.abs(Number(varScales[variableIndex])) || 1;
          const probeStep = Math.max(1e-7, scale * 1e-4, Math.abs(inputBaseline) * 1e-6);
          const plusX = initialX.slice();
          const minusX = initialX.slice();
          plusX[variableIndex] = inputBaseline + probeStep;
          minusX[variableIndex] = inputBaseline - probeStep;
          const plusRows = buildNativeCandidateRows(plusX);
          const minusRows = buildNativeCandidateRows(minusX);
          if (!plusRows || !minusRows) return null;
          const plusUpdates = buildNativeCandidateDeltas(baselineRows, plusRows);
          const minusUpdates = buildNativeCandidateDeltas(baselineRows, minusRows);
          if (!plusUpdates || !minusUpdates || plusUpdates.length === 0) return null;
          const minusByCell = new Map(minusUpdates.map(update => [
            `${update.configId}|${update.rowIndex}|${update.fieldKey}`,
            update,
          ]));
          if (minusByCell.size !== plusUpdates.length) return null;
          for (const plusUpdate of plusUpdates) {
            const cellKey = `${plusUpdate.configId}|${plusUpdate.rowIndex}|${plusUpdate.fieldKey}`;
            const minusUpdate = minusByCell.get(cellKey);
            const baseValue = baselineRows[plusUpdate.configId]?.[plusUpdate.rowIndex]?.[plusUpdate.fieldKey];
            const outputBaseline = Number(baseValue);
            const plusValue = Number(plusUpdate.value);
            const minusValue = Number(minusUpdate?.value);
            if (plusUpdate.remove || minusUpdate?.remove
              || !Number.isFinite(outputBaseline)
              || !Number.isFinite(plusValue)
              || !Number.isFinite(minusValue)
              || occupiedCells.has(cellKey)) {
              return null;
            }
            const slopePlus = (plusValue - outputBaseline) / probeStep;
            const slopeMinus = (outputBaseline - minusValue) / probeStep;
            const slopeTolerance = 1e-7 * Math.max(1, Math.abs(slopePlus), Math.abs(slopeMinus));
            if (!Number.isFinite(slopePlus)
              || !Number.isFinite(slopeMinus)
              || Math.abs(slopePlus - slopeMinus) > slopeTolerance) {
              return null;
            }
            occupiedCells.add(cellKey);
            bindings.push({
              variableIndex,
              configId: plusUpdate.configId,
              rowIndex: plusUpdate.rowIndex,
              fieldKey: plusUpdate.fieldKey,
              inputBaseline,
              outputBaseline,
              slope: 0.5 * (slopePlus + slopeMinus),
            });
          }
        }
        return { baselineRows, bindings };
      };

      const buildKktEvaluationFromNativeCurrents = (currents: Array<number | null>) => {
        const totals=meritSweep(nativeBatchResidualItems.length);
        const readings = collectScores && nativeBatchCoversAllResidualItems
          ? new Float64Array(2 * currents.length).fill(NaN) : undefined;

        for (let index = 0; index < nativeBatchResidualItems.length; index++) {
          const item = nativeBatchResidualItems[index];
          const requirement = item.req;
          const weight = Math.max(0, toFiniteNumber(requirement.weight, 1))
            * Math.max(0, toFiniteNumber(item?.scenarioWeight, 1));
          const {current}=sanitizeOperandCurrentForScore(currents[index]);
          totals.add(index,requirement,item.configId,current,weight);
        }
        const {objective,requirementScore,residuals,constraints}=totals.finish(readings);
        return {
          objective,
          requirementScore,
          constraints,
          readings,
          feasible: constraints.every(value => value <= 0),
          residuals,
        };
      };

      const buildNativeOperandValueCache = (currents: Array<number | null>): Map<string, number> | null => {
        if (!Array.isArray(currents) || currents.length !== nativeBatchResidualItems.length) return null;
        const cache = new Map<string, number>();
        for (let index = 0; index < nativeBatchResidualItems.length; index++) {
          const value = currents[index];
          if (value == null || !Number.isFinite(value)) continue;
          cache.set(optimizerOperandCacheKey(nativeBatchResidualItems[index]), value);
        }
        return cache.size > 0 ? cache : null;
      };

      const evalMtfOperandValuesNativeBatch = async (
        candidateRows: Array<Record<string, any[]>>,
        allowedOperandKeys: Set<string> | null = null,
      ): Promise<Array<Map<string, number>> | null> => {
        const editor = (typeof window !== 'undefined') ? (window as any).meritFunctionEditor : null;
        if (!editor || typeof editor.getConfigTablesByConfigId !== 'function') {
          if (__profile?.counts) {
            __profile.counts.kktMtfBatchMissingEditor = (Number(__profile.counts.kktMtfBatchMissingEditor) || 0) + 1;
          }
          return null;
        }
        const mtfItems = (Array.isArray(residualItems) ? residualItems : []).filter((item: any) => {
          const requirement = item?.req;
          const operand = String(requirement?.operand ?? '').trim().toUpperCase();
          const weight = Math.max(0, toFiniteNumber(requirement?.weight, 1))
            * Math.max(0, toFiniteNumber(item?.scenarioWeight, 1));
          return !!(requirement?.enabled
            && ['MTFT', 'MTFS', 'MTFA'].includes(operand)
            && (!(allowedOperandKeys instanceof Set) || allowedOperandKeys.has(optimizerOperandCacheKey(item)))
            && weight > 0);
        });
        if (mtfItems.length === 0 || candidateRows.length === 0) {
          if (__profile?.counts) {
            __profile.counts.kktMtfBatchNoEligibleItems = (Number(__profile.counts.kktMtfBatchNoEligibleItems) || 0) + 1;
          }
          return null;
        }

        const groups = new Map<string, any>();
        const weightedItemsWithoutUsableSource = new Set<any>();
        // The legacy batch returns magnitudes only. Route a mixed batch through the
        // same complex OTF calculation as the requirement table and field analysis.
        if (mtfItems.some(item => String(item.req.param1).toUpperCase() === 'ALL_WEIGHTED'
            || /^geometric/i.test(String(item.req.param3 ?? '')))) {
          const {evaluateTransfer, operandTransferRequest, operandMtfValue} = await import('../evaluation/pupil-transfer');
          const batches = new Map<string, any>();
          for (const item of mtfItems) {
            const req = item.req;
            const cid = String(item.configId ?? req.configId ?? activeConfigId);
            const scenario = item.scenarioId ? String(item.scenarioId) : null;
            const {sourceRows, objectRows} = resolveScenarioTablesForConfig(cid, scenario);
            const fast = (globalThis as any).__cooptMeritFastMode;
            const primary = editor.getSystemWavelengthFromOperandOrPrimary(req, sourceRows);
            const request = operandTransferRequest(req, [], sourceRows, objectRows, primary,
              fast?.enabled ? fast.mtfSamplingSize : undefined);
            const key = JSON.stringify([cid, scenario, request.field, request.spectrum, request.model, request.sampling]);
            if (!batches.has(key)) batches.set(key, {cid, request, entries: []});
            const group = batches.get(key);
            const freq = request.frequencies[0];
            if (!group.request.frequencies.includes(freq)) group.request.frequencies.push(freq);
            group.entries.push({item, index:group.request.frequencies.indexOf(freq)});
          }
          const started = nowMs();
          bumpOptimizerProfileCount('kktMtfBatchCalls');
          try {
            const values: Array<Map<string,number>> = [];
            for (const candidate of candidateRows) {
              const results = new Map<string,number>();
              for (const {cid, request, entries} of batches.values()) {
                if (!candidate[cid]?.length) return null;
                const result = await evaluateTransfer({...request, rows:candidate[cid]});
                bumpOptimizerProfileCount('kktMtfBatchJobs');
                bumpOptimizerProfileCount('wasmTransferJobs');
                for (const {item, index} of entries) results.set(optimizerOperandCacheKey(item),
                  operandMtfValue(item.req, result.tangential.mtf[index], result.sagittal.mtf[index]));
              }
              values.push(results);
            }
            return values;
          } catch (error) {
            bumpOptimizerProfileCount('kktMtfBatchFailures');
            throw error;
          } finally {
            bumpOptimizerProfileCount('kktMtfBatchMs', nowMs() - started);
          }
        }
        for (const item of mtfItems) {
          const requirement = item.req;
          const configId = String(item?.configId ?? requirement?.configId ?? activeConfigId ?? '');
          const scenarioId = item?.scenarioId ? String(item.scenarioId) : null;
          const { sourceRows, objectRows } = resolveScenarioTablesForConfig(configId, scenarioId);
          const objectIndex = Math.max(0, Math.floor(Number(requirement?.param2 || 1)) - 1);
          const frequency = Math.max(0, Number(requirement?.param4) || 10);
          const requestedSampling = Math.floor(Number(requirement?.param5) || 32);
          const samplingOptions = new Set([8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096]);
          const configuredSampling = samplingOptions.has(requestedSampling) ? requestedSampling : 32;
          const meritFast = (typeof globalThis !== 'undefined' && (globalThis as any).__cooptMeritFastMode) || null;
          const fastSampling = Math.floor(Number(meritFast?.mtfSamplingSize));
          const sampling = meritFast?.enabled === true && samplingOptions.has(fastSampling)
            ? Math.max(8, fastSampling)
            : Math.max(16, configuredSampling);
          const isAllWeighted = String(requirement?.param1 ?? '').trim().toUpperCase() === 'ALL_WEIGHTED';
          const wavelengthEntries = isAllWeighted
            ? sourceRows.map((sourceRow: any) => ({
              wavelength: Number(sourceRow?.wavelength ?? sourceRow?.Wavelength),
              weight: Number(sourceRow?.weight ?? sourceRow?.Weight),
            })).filter((entry: any) => Number.isFinite(entry.wavelength) && entry.wavelength > 0
              && Number.isFinite(entry.weight) && entry.weight > 0)
            : [{
              wavelength: Number(editor.getSystemWavelengthFromOperandOrPrimary?.(requirement, sourceRows)),
              weight: null,
            }];
          if (wavelengthEntries.length === 0 || !objectRows[objectIndex]) {
            if (__profile?.counts) {
              __profile.counts.kktMtfBatchInvalidGroupInputs = (Number(__profile.counts.kktMtfBatchInvalidGroupInputs) || 0) + 1;
              if (!Array.isArray(__profile.mtfBatchInvalidGroupInputs)) __profile.mtfBatchInvalidGroupInputs = [];
              __profile.mtfBatchInvalidGroupInputs.push({
                configId,
                param1: requirement?.param1,
                param2: requirement?.param2,
                wavelength: Number(editor.getSystemWavelengthFromOperandOrPrimary?.(requirement, sourceRows)),
                sourceCount: sourceRows.length,
                objectIndex,
                objectCount: objectRows.length,
              });
            }
            if (isAllWeighted) weightedItemsWithoutUsableSource.add(item);
            continue;
          }
          for (const wavelengthEntry of wavelengthEntries) {
            const wavelength = Number(wavelengthEntry.wavelength);
            if (!(Number.isFinite(wavelength) && wavelength > 0)) continue;
            const groupKey = [configId, scenarioId || '', wavelength, objectIndex, sampling].join('|');
            const group = groups.get(groupKey) || {
              configId,
              scenarioId,
              wavelength,
              objectIndex,
              sampling,
              sourceRows,
              objectRows,
              items: [],
              frequencies: new Set<number>(),
              itemFrequencies: [] as Array<{ item: any; frequency: number; wavelengthWeight: number | null }>,
            };
            group.items.push(item);
            group.frequencies.add(frequency);
            group.itemFrequencies.push({
              item,
              frequency,
              wavelengthWeight: isAllWeighted ? Number(wavelengthEntry.weight) : null,
            });
            groups.set(groupKey, group);
          }
        }
        if (groups.size === 0) {
          if (__profile?.counts) {
            __profile.counts.kktMtfBatchEmptyGroups = (Number(__profile.counts.kktMtfBatchEmptyGroups) || 0) + 1;
          }
          return null;
        }

        const jobs: any[] = [];
        for (let candidateIndex = 0; candidateIndex < candidateRows.length; candidateIndex++) {
          for (const [groupKey, group] of groups) {
            const rows = candidateRows[candidateIndex]?.[group.configId];
            if (!Array.isArray(rows) || rows.length === 0) {
              if (__profile?.counts) {
                __profile.counts.kktMtfBatchMissingCandidateRows = (Number(__profile.counts.kktMtfBatchMissingCandidateRows) || 0) + 1;
              }
              continue;
            }
            const objectRow = group.objectRows[group.objectIndex] || {};
            const position = String(objectRow?.position ?? objectRow?.object ?? '').toLowerCase();
            const isAngle = /\bangle\b/.test(position);
            let fieldX = Number(isAngle
              ? (objectRow?.xHeightAngle ?? objectRow?.x ?? 0)
              : (objectRow?.x ?? objectRow?.xHeight ?? objectRow?.xHeightAngle ?? 0));
            let fieldY = Number(isAngle
              ? (objectRow?.yHeightAngle ?? objectRow?.y ?? 0)
              : (objectRow?.y ?? objectRow?.yHeight ?? objectRow?.yHeightAngle ?? 0));
            if (!Number.isFinite(fieldX)) fieldX = 0;
            if (!Number.isFinite(fieldY)) fieldY = 0;
            const fieldNorm = Math.hypot(fieldX, fieldY);
            const tangentialDir = fieldNorm > 1e-12
              ? { x: fieldX / fieldNorm, y: fieldY / fieldNorm }
              : { x: 1, y: 0 };
            const diffraction = calculateImageSpaceDiffractionParams(rows, group.wavelength);
            const fNumber = Number(diffraction?.fNumberWorking);
            if (!(Number.isFinite(fNumber) && fNumber > 0)) {
              if (__profile?.counts) {
                __profile.counts.kktMtfBatchInvalidFNumber = (Number(__profile.counts.kktMtfBatchInvalidFNumber) || 0) + 1;
              }
              continue;
            }
            const sampleFrequencies = Array.from(group.frequencies)
              .map((value: number) => Number(value))
              .filter((value: number) => Number.isFinite(value) && value >= 0)
              .sort((lhs: number, rhs: number) => lhs - rhs);
            if (sampleFrequencies.length === 0) {
              if (__profile?.counts) {
                __profile.counts.kktMtfBatchEmptySampleFrequencies = (Number(__profile.counts.kktMtfBatchEmptySampleFrequencies) || 0) + 1;
              }
              continue;
            }
            if (!Array.isArray(group.sampleFrequencyKeys) || !(group.frequencyToIndex instanceof Map)) {
              group.sampleFrequencyKeys = sampleFrequencies.map((value: number) => value.toFixed(9));
              group.frequencyToIndex = new Map<string, number>();
              for (let sampleIndex = 0; sampleIndex < group.sampleFrequencyKeys.length; sampleIndex++) {
                group.frequencyToIndex.set(group.sampleFrequencyKeys[sampleIndex], sampleIndex);
              }
              group.itemFrequencyKeys = group.itemFrequencies.map((entry: { frequency: number }) => Number(entry.frequency).toFixed(9));
            }
            jobs.push({
              opdRequest: {
                opticalSystemRows: rows,
                sourceRows: group.sourceRows,
                objectRows: group.objectRows,
                objectIndex: group.objectIndex,
                gridSize: group.sampling,
                wavelengthUm: group.wavelength,
                pupilSamplingMode: isAngle && fieldNorm > 1e-12 ? 'entrance' : undefined,
                opdDisplayMode: 'pistonTiltRemoved',
              },
              wavelengthUm: group.wavelength,
              fNumber,
              pupilRange: 1,
              maxFrequencyLpmm: sampleFrequencies[sampleFrequencies.length - 1],
              points: Math.max(2, sampleFrequencies.length),
              sampleFrequenciesLpmm: sampleFrequencies,
              directEvalOnly: true,
              slimResults: true,
              method: 'malacara-wasm-required',
              tangentialDir,
              sagittalDir: { x: -tangentialDir.y, y: tangentialDir.x },
              meta: { candidateIndex, groupKey, onAxis: fieldNorm <= 1e-12, sampleFrequencyKeys: group.sampleFrequencyKeys },
            });
          }
        }
        if (jobs.length === 0) {
          if (__profile?.counts) {
            __profile.counts.kktMtfBatchEmptyJobs = (Number(__profile.counts.kktMtfBatchEmptyJobs) || 0) + 1;
          }
          return null;
        }

        const mtfBatchStartedAt = nowMs();
        if (__profile?.counts) {
          __profile.counts.kktMtfBatchCalls = (Number(__profile.counts.kktMtfBatchCalls) || 0) + 1;
          __profile.counts.kktMtfBatchJobs = (Number(__profile.counts.kktMtfBatchJobs) || 0) + jobs.length;
        }
        let response: any;
        try {
          // A finite-difference step evaluates independent candidate systems.
          // As few as two candidates justify the persistent pool; only the
          // one-candidate/base evaluation stays on the already-warm main WASM
          // instance, where worker dispatch would be pure overhead.
          const useMtfWorkerPool = jobs.length >= 2;
          const runCompatibleWasmMtfBatch = () => useMtfWorkerPool
            ? runMtfBatchViaWasmWorkerPool({ jobs })
            : runMtfBatchViaWasm({ jobs });
          const nativeMtfBatchExplicitlyEnabled = hasOpticalHost()
            && (globalThis as any).__COOPT_ENABLE_NATIVE_OPTIMIZER_MTF_BATCH === true;
          const nativeJobs = nativeMtfBatchExplicitlyEnabled
            ? jobs.map((job: any) => ({
              opticalSystemRows: job?.opdRequest?.opticalSystemRows,
              sourceRows: job?.opdRequest?.sourceRows,
              objectRows: job?.opdRequest?.objectRows,
              objectIndex: job?.opdRequest?.objectIndex,
              gridSize: job?.opdRequest?.gridSize,
              wavelengthUm: job?.wavelengthUm,
              fNumber: job?.fNumber,
              pupilRange: job?.pupilRange,
              sampleFrequenciesLpmm: job?.sampleFrequenciesLpmm,
              directEvalOnly: job?.directEvalOnly === true,
              pupilSamplingMode: job?.opdRequest?.pupilSamplingMode,
              tangentialDir: job?.tangentialDir,
              sagittalDir: job?.sagittalDir,
              meta: job?.meta || {},
            }))
            : [];
          const nativeEligible = nativeMtfBatchExplicitlyEnabled
            && nativeMtfBatchParityStatus !== 'failed'
            && nativeJobs.length === jobs.length;
          if (!nativeEligible) {
            response = await runCompatibleWasmMtfBatch();
          } else {
            try {
              const nativeResponse = await runNativeOptimizerMtfBatch({ jobs: nativeJobs });
              if (nativeMtfBatchParityStatus === 'unchecked') {
                // Validate just one job against the established Web/WASM route.
                // This costs one extra MTF once per optimization run, but avoids
                // replacing a known-good local/web result with a merely faster one.
                const wasmProbe = await runMtfBatchViaWasm({ jobs: [jobs[0]] });
                const nativeProbe = Array.isArray(nativeResponse?.results)
                  ? nativeResponse.results.find((entry: any) => Number(entry?.jobIndex) === 0)
                  : null;
                const wasmResult = Array.isArray(wasmProbe?.results) ? wasmProbe.results[0] : null;
                const nativeMtf = nativeProbe?.mtf || {};
                const wasmMtf = wasmResult?.mtf || {};
                const pairs = [
                  [nativeMtf?.sampledMtfTangential, wasmMtf?.sampledMtfTangential],
                  [nativeMtf?.sampledMtfSagittal, wasmMtf?.sampledMtfSagittal],
                ];
                const parityOk = pairs.every(([actual, expected]) => Array.isArray(actual)
                  && Array.isArray(expected)
                  && actual.length === expected.length
                  && actual.every((value: any, index: number) => {
                    const a = Number(value);
                    const b = Number(expected[index]);
                    return Number.isFinite(a)
                      && Number.isFinite(b)
                      && Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(b));
                  }));
                nativeMtfBatchParityStatus = parityOk ? 'passed' : 'failed';
                if (__profile?.counts) {
                  const counter = parityOk
                    ? 'kktNativeMtfBatchParityPassed'
                    : 'kktNativeMtfBatchParityFailed';
                  __profile.counts[counter] = (Number(__profile.counts[counter]) || 0) + 1;
                }
                response = parityOk ? nativeResponse : await runCompatibleWasmMtfBatch();
              } else {
                response = nativeResponse;
              }
              if (__profile?.counts && nativeMtfBatchParityStatus === 'passed') {
                __profile.counts.kktNativeMtfBatchCalls = (Number(__profile.counts.kktNativeMtfBatchCalls) || 0) + 1;
                __profile.counts.kktNativeMtfBatchWorkers = Math.max(
                  Number(__profile.counts.kktNativeMtfBatchWorkers) || 0,
                  Number(nativeResponse?.workerCount) || 0,
                );
              }
            } catch (nativeError) {
              nativeMtfBatchParityStatus = 'failed';
              if (__profile?.counts) {
                __profile.counts.kktNativeMtfBatchFailures = (Number(__profile.counts.kktNativeMtfBatchFailures) || 0) + 1;
                __profile.nativeMtfBatchError = String(nativeError instanceof Error ? nativeError.message : nativeError);
              }
              response = await runCompatibleWasmMtfBatch();
            }
          }
          if (__profile?.counts && String(response?.backend || '').includes('worker-pool')) {
            __profile.counts.kktMtfWorkerPoolCalls = (Number(__profile.counts.kktMtfWorkerPoolCalls) || 0) + 1;
            __profile.counts.kktMtfWorkerPoolJobs = (Number(__profile.counts.kktMtfWorkerPoolJobs) || 0) + jobs.length;
            __profile.counts.kktMtfWorkerSharedBatches = (Number(__profile.counts.kktMtfWorkerSharedBatches) || 0)
              + Math.max(0, Math.floor(Number(response?.sharedBatchCount) || 0));
            __profile.counts.kktMtfWorkerPoolWorkers = Math.max(
              Number(__profile.counts.kktMtfWorkerPoolWorkers) || 0,
              Number(response?.workerCount) || 0,
            );
          }
        } catch (error) {
          if (__profile?.counts) {
            __profile.counts.kktMtfBatchFailures = (Number(__profile.counts.kktMtfBatchFailures) || 0) + 1;
            __profile.counts.kktMtfBatchMs = (Number(__profile.counts.kktMtfBatchMs) || 0) + (nowMs() - mtfBatchStartedAt);
          }
          throw error;
        }
        if (__profile?.counts) {
          __profile.counts.kktMtfBatchMs = (Number(__profile.counts.kktMtfBatchMs) || 0) + (nowMs() - mtfBatchStartedAt);
          if (Number(response?.rayonWorkersObserved) > 0) {
            const counter = String(response.backend).startsWith('native-rust-') ? 'kktMtfBatchRayonCalls' : 'wasmMtfRayonCalls';
            __profile.counts[counter] = (Number(__profile.counts[counter]) || 0) + 1;
            __profile.counts.maxMtfRayonWorkers = Math.max(Number(__profile.counts.maxMtfRayonWorkers) || 0, response.rayonWorkersObserved);
          }
        }
        const results = Array.isArray(response?.results) ? response.results : [];
        if (results.length !== jobs.length) return null;
        const seeded = candidateRows.map(() => new Map<string, number>());
        const weightedTotals = candidateRows.map(() => new Map<string, { sum: number; weight: number }>());
        for (const result of results) {
          const meta = result?.meta || {};
          const candidateIndex = Number(meta.candidateIndex);
          const group = groups.get(String(meta.groupKey ?? ''));
          if (!Number.isInteger(candidateIndex) || !seeded[candidateIndex] || !group) continue;
          const mtf = result?.mtf || {};
          const tangentialSamples = Array.isArray(mtf?.sampledMtfTangential) ? mtf.sampledMtfTangential : [];
          const sagittalSamples = Array.isArray(mtf?.sampledMtfSagittal) ? mtf.sampledMtfSagittal : [];
          const sampleFrequencyKeys = Array.isArray(meta?.sampleFrequencyKeys)
            ? meta.sampleFrequencyKeys.map((value: any) => String(value))
            : [];
          if (sampleFrequencyKeys.length === 0) {
            continue;
          }
          const frequencyToIndex = (group.frequencyToIndex instanceof Map)
            ? group.frequencyToIndex
            : new Map<string, number>(sampleFrequencyKeys.map((key: string, index: number) => [key, index]));
          for (let entryIndex = 0; entryIndex < group.itemFrequencies.length; entryIndex++) {
            const entry = group.itemFrequencies[entryIndex];
            const item = entry.item;
            const frequencyKey = Array.isArray(group.itemFrequencyKeys)
              ? String(group.itemFrequencyKeys[entryIndex])
              : Number(entry.frequency).toFixed(9);
            const sampleIndex = Number(frequencyToIndex.get(frequencyKey));
            if (!Number.isInteger(sampleIndex) || sampleIndex < 0) continue;
            let tangential = Number(tangentialSamples[sampleIndex]);
            let sagittal = Number(sagittalSamples[sampleIndex]);
            if (meta.onAxis === true && Number.isFinite(tangential) && Number.isFinite(sagittal)) {
              tangential = sagittal = Math.max(0, Math.min(1, 0.5 * (tangential + sagittal)));
            }
            const operand = String(item?.req?.operand ?? '').trim().toUpperCase();
            const value = operand === 'MTFT'
              ? tangential
              : operand === 'MTFS'
                ? sagittal
                : (Number.isFinite(tangential) && Number.isFinite(sagittal)
                  ? 0.5 * (tangential + sagittal)
                  : Number.isFinite(tangential) ? tangential : sagittal);
            if (!Number.isFinite(value)) continue;
            const cacheKey = optimizerOperandCacheKey(item);
            const wavelengthWeight = Number((entry as any)?.wavelengthWeight);
            if (Number.isFinite(wavelengthWeight) && wavelengthWeight > 0) {
              const total = weightedTotals[candidateIndex].get(cacheKey) || { sum: 0, weight: 0 };
              total.sum += wavelengthWeight * value;
              total.weight += wavelengthWeight;
              weightedTotals[candidateIndex].set(cacheKey, total);
            } else {
              seeded[candidateIndex].set(cacheKey, value);
            }
          }
        }
        for (let candidateIndex = 0; candidateIndex < seeded.length; candidateIndex++) {
          for (const [cacheKey, total] of weightedTotals[candidateIndex]) {
            seeded[candidateIndex].set(cacheKey, total.weight > 0 ? total.sum / total.weight : 0);
          }
          for (const item of weightedItemsWithoutUsableSource) {
            seeded[candidateIndex].set(optimizerOperandCacheKey(item), 0);
          }
        }
        return seeded;
      };

      // The initial KKT state needs the same batched MTF evaluator as all
      // later residual evaluations.  Initialize it only after the evaluator
      // and its native-batch dependencies above exist; doing this earlier
      // silently fell back from the first MTF batch through a TDZ error.
      // The optimizer vector and its IDs share one order. This helper also runs
      // outside the iteration body, e.g. when restoring a rejected trial.
      const applyXToDesignState = (x: number[] | null | undefined) => {
        if (!Array.isArray(x) || x.length !== varIds.length || !x.every(Number.isFinite)) {
          throw new Error('Invalid optimizer design vector (expected ' + varIds.length + ' finite values)');
        }
        for (let k = 0; k < varIds.length; k++) {
          if (!setJointDesignVariableValue(jointState, varIds[k], x[k])) {
            throw new Error('Unable to apply optimizer variable ' + varIds[k]);
          }
        }
        bumpOptimizerProfileCount('kktDesignWrites');
        return true;
      };

      const correctApertureLimits = async (nextX:number[]) =>
        !apertureLimits.length ? nextX : await tryOpticalStep(() =>
          restoreTracedEdges(nextX,apertureLimits,edgeScales,discrete ? discrete.pin(varBounds,nextX) : varBounds,exactEqualityStarts,
            projectLimits, candidate=>{
              bumpOptimizerProfileCount('kktEdgeRetraces');
              applyXToDesignState(candidate);
              return !!stageApertures();
            }, (x,req)=>{
              const rows=buildNativeCandidateRows(x)?.[String(req.configId || targetConfigIds[0])];
              return rows ? window.meritFunctionEditor.elementEdges(req,rows).map(edge=>edge.current) : [];
            },restoreSqpFeasibility));
      // Opening the stop can invalidate an element edge or even its sag domain.
    // Refresh the actual footprints on each proposal. The enclosing aperture
    // transaction rolls all of them back on failure, cancellation or rejection.
    const retraceStopSeed = async (point:number[]) => {
      for (let pass=0;pass<=6;pass++) {
        await checkpoint();
        const signed=await projectLimits(point);
        if (signed.length!==kktRequirementIneqCount) return null;
        if (signed.every(v=>Number.isFinite(v) && v<=0)) return point;
        if (pass===6) break;
        const next=trialLimits?.stopSeed(point,edgeScales,0.35)
          ?? trialLimits?.stopSeed(point,edgeScales,0);
        if (!next || next.every((v,i)=>v===point[i])) return null;
        bumpOptimizerProfileCount('kktStopEdgeRetraces');
        applyXToDesignState(next);
        if (!stageApertures()) return null;
        point=next;
      }
      return null;
    };
    let repairingAperture = false;

    // Keep the UI baseline from the file. Imported designs may still
    // contain a diameter from an earlier prescription. It must not enter
    // the finite differences, feasible set or line search.
    if (wavefrontTrials && targetConfigIds.some(id => {
      const d = configsById[id]?.systemData;
      return d?.opdReferenceMode || d?.imageSpace === 'afocal';
    })) {
      const baseline = await tryOpticalStep(() => evalSQPAtXStrict(initialX, true));
      if (Number.isFinite(baseline?.requirementScore)) savedPupilBefore = baseline.requirementScore;
    }

    if (useSlsqp) {
      // Use exactly the same ordered (expanded) rows as meritSweep. A
      // tolerance band is two inequalities, a zero-width band one equality.
      const rows = residualItems.flatMap(({req, scenarioWeight}, index) => {
        if (!req?.enabled || !req.operand || toFiniteNumber(req.weight,1) <= 0 ||
            toFiniteNumber(scenarioWeight,1) <= 0) return [];
        const kind = !isRequirementLimit(req) ? 'objective' : req.op !== '=' ? 'inequality'
          : toFiniteNumber(req.tol,0) > 0 ? 'band' : 'equality';
        return [{index, kind}];
      });
      const install = (point: number[]) => {
        applyXToDesignState(point);
        return autoRadii ? stageApertures() : {rollback() {}};
      };
      const {first, best, stats} = await runSlsqp({
        x: clampToBounds(initialX), bounds: varBounds, scales: trustScales, rows, iterations: maxIterations,
        stopped: shouldStopKKT,
        async evaluate(point, trial) {
          const stage = install(point);
          if (!stage) return null;
          try {
            return await (trial ? tryOpticalStep(() => evalSQPAtXStrict(point)) : evalSQPAtXStrict(point));
          } finally {
            stage.rollback();
          }
        },
        async publish(sample, winner, iter) {
          completedIterations = iter;
          if (iter && !install(sample.x)) throw Error('SLSQP: accepted aperture update failed');
          if (!onProgress) return;
          const e = kktEvaluationToComposite(sample.evaluation);
          await onProgress({
            phase: iter ? 'iter' : 'start', iter, method, multiScenario, requirementCount: rows.length,
            current: e.score, best: winner?.evaluation.requirementScore ?? e.score, feasible: e.feasible,
            violationScore: e.violationScore, requirementScore: e.requirementScore,
            ...progressMeasurements(e),
            ...(iter ? {accepted: true, ...acceptedPrescription()} : {})
          });
          await nextFrame();
        }
      });
      completedIterations = stats.iteration;
      let aborted = stats.mode === 12 || shouldStopKKT();
      const report = {method, slsqp: stats, aborted, iterations: completedIterations, variables: vars.length,
        evaluations, before: savedPupilBefore ?? first?.evaluation.requirementScore, termination: stats.reason};
      if (!best || (!stats.accepted && !aborted && ![0,9].includes(stats.mode))) {
        const reason = slsqpMessage(stats.reason, false);
        return {...report, ok: aborted, feasible: false, converged: false, reason, best: report.before};
      }
      // Remeasure the winning point with fresh image-height seeds. Stop
      // uses the already full-resolution accepted sweep, never a probe.
      if (!install(best.x)) throw Error('SLSQP: final aperture update failed');
      sqpSpotPool?.dispose();
      let checked = best;
      if (!aborted) {
        try {
          const verified = await withTemporaryMeritSampling({imageHeightAngleSeeds:null},
            () => evalSQPAtXStrict(best.x));
          checked = slsqpSample(rows, best.x, verified);
        } catch (error) {
          if (!error?.__cooptStop) throw error;
          // An interrupt during the last trace has the same semantics
          // as a stop in a difference column. Keep the verified sample.
          aborted = report.aborted = true;
          report.termination = 'stopped';
        }
      }
      if (!checked?.evaluation.feasible) {
        return {...report, termination:'final-check-failed', ok:false, feasible:false, converged:false,
          reason:'SLSQP: 最終検証で必須制約を満たしません。 / Final feasibility check failed.'};
      }
      const finalEval = {...kktEvaluationToComposite(checked.evaluation),
        blocksSnapshot:snapshotGroupsByConfigId(groupsByConfigId),
        assemblySnapshot:snapshotAssemblyByConfigId(assemblyByConfigId)};
      if (!restoreBestSnapshotAndPersist({finalEval,jointState,systemConfig,configsById,targetConfigIds})) {
        throw Error('SLSQP: 検証済みの設計を反映できません。 / Cannot save the verified design.');
      }
      __persistedOptimizerResultForUi = true;
      __lastOptimizerResultSnapshotForUi = buildOptimizerResultSnapshotForUi();
      return {...report, ok:true, converged:!aborted && stats.mode === 0, best:finalEval.score, evaluations,
        feasible:true, violationScore:0, objectiveScore:checked.objective, rawRequirementScore:finalEval.score,
        strictValidation:{executed:!aborted, feasible:true, score:finalEval.score, objective:checked.objective},
        ...__lastOptimizerResultSnapshotForUi};
    }


      if (hasHeavyAsyncRequirementOperands || escapeCount || globalRestart) {
        // A box projection creates a trial design, not the user's lens.
        // If it cannot be aimed, try an interior point or feasibility repair.
        // An in-bounds start, a worker failure or a bad model must still fail.
        const boundedStart = clampToBounds(initialX);
        const projected = discrete ? discrete.project(boundedStart) : boundedStart;
        const moved = projected.some((v, i) => v !== initialX[i]);
        let projectionError: unknown;
        // Keep the loaded prescription intact until a list member has
        // actually traced. Never use an off-list start as the best design.
        const initialDiscrete = async () => {
          for (const point of discrete.candidates(boundedStart)) {
            await checkpoint();
            applyXToDesignState(point);
            const stage = autoRadii ? stageApertures() : null;
            if (autoRadii && !stage) continue;
            const trial = await tryOpticalStep(()=>evalSQPAtXStrict(point));
            if (trial && Number.isFinite(trial.requirementScore) &&
                trial.residuals.every(v=>Number.isFinite(v) && Math.abs(v)<1e8)) {
              point.forEach((v,i)=>{initialX[i]=v;});
              checkAllowedSnapshot();
              countKkt('discreteStartProjections',Number(moved));
              return trial;
            }
            stage?.rollback();
          }
          throw Error('許容値の候補を評価できません。 / No traceable starting combination of allowed values.');
        };
        let initialBase = discrete ? await initialDiscrete() : await evalSQPAtX(initialX).catch(error => {
          if (!moved || !untraceableTrial(error) || shouldStopKKT()) throw error;
          projectionError = error;
          bumpOptimizerProfileCount('kktUntraceableProjection');
          if (__profile) __profile.lastRejectedSpot = error.diagnostic;
          return null;
        });
        const center = !discrete && (rmsWeight > 0 || !initialBase)
          ? interiorStart(initialX, varBounds, initialBase ? 2 : 1) : null;
        // Preserve both guesses: ranking them before satisfying the EFL/F#
        // constraints can discard the better feasible lens at a bound.
        if (center) {
          const trialX = clampToBounds(center);
          const trial = await tryOpticalStep(() => evalSQPAtX(trialX));
          bumpOptimizerProfileCount('kktInteriorStartTrials');
          if (trial && (!initialBase || ((trial.feasible || !initialBase.feasible) && trial.objective < initialBase.objective))) {
            for (let i = 0; i < varIds.length; i++) {
              setJointDesignVariableValue(jointState, varIds[i], trialX[i]);
              initialX[i] = trialX[i];
            }
            initialBase = trial;
            bumpOptimizerProfileCount('kktInteriorStartSelected');
          }
        }
        // A projected start can sit far outside the feasible region (e.g.
        // the vertex power is fixed after converting the first lens to XY).
        // Restore only the cheap first-order constraints before spending a
        // full spot Jacobian at an infeasible point. Keep the user's bounds.
        if (!discrete && commonSpots && enforceRequiredLimits && rmsWeight>0 && !initialBase?.feasible
            && (!initialBase || initialBase.constraints.length === kktRequirementIneqCount) && kktRequirementIneqCount>0
            && residualItems.every(it => !isRequirementLimit(it.req) || primaryMetricKeys.includes(it.req.operand))) {
          const seeds = [projected];
          const mid = center && clampToBounds(center);
          if (mid && mid.some((v,i) => v !== projected[i])) seeds.push(mid);
          if (useKktSqp && !multiScenario && targetConfigIds.length===1 &&
              vars.some((v,i)=>v.key?.startsWith('shape/') && projected[i]===0)) {
            const config=String(targetConfigIds[0]);
            const limits=residualItems.filter(it=>isRequirementLimit(it.req));
            for (const start of seeds.slice()) {
              const proposed=await tryOpticalStep(async()=>curvatureStart({
                vars,config,start,bounds:varBounds,limits,project:buildNativeCandidateRows,
                measure:(req,rows)=>window.meritFunctionEditor.surfaceFirstOrder({...req,configId:config},rows),
              }));
              if (proposed && !seeds.some(seed=>seed.every((v,i)=>v===proposed[i]))) {
                seeds.push(proposed);
                bumpOptimizerProfileCount('kktCurvatureStartTrials');
              }
            }
          }
          let selected: number[] | null = null;
          for (const seed of seeds) {
            await checkpoint();
            const point = await restoreSqpFeasibility(seed,null,trustScales,varBounds,projectLimits,
              exactEqualityStarts,32);
            if (!point) continue;
            const trial = await tryOpticalStep(() => evalSQPAtX(point));
            if (!trial || !trial.feasible || trial.constraints.length!==kktRequirementIneqCount
                || !Number.isFinite(trial.objective) || !trial.residuals.every(v=>Number.isFinite(v)&&Math.abs(v)<1e8)) continue;
            bumpOptimizerProfileCount('kktFeasibleStartTrials');
            if (!selected || !initialBase || trial.objective < initialBase.objective) {
              selected = point;
              initialBase = trial;
            }
          }
          if (selected) {
            for (let i=0;i<varIds.length;i++) {
              setJointDesignVariableValue(jointState,varIds[i],selected[i]);
              initialX[i]=selected[i];
            }
            bumpOptimizerProfileCount('kktInitialFeasibilityRestored');
          }
        }
        if (!initialBase) throw projectionError;
        // Map the supported train on the measured design. A wide proposal
        // can reverse a gap or lose a chief ray even with valid box bounds.
        if (canPrepareLimits && kktRequirementIneqCount && initialBase && (dynamicEdges || spotLimits || (globalStarts && globalRestart))) {
          await projectLimits(clampToBounds(initialX));
        }
        // A near-zero or crossed edge can release an entire bundle when
        // the clear apertures next move. Limit the first proposed change
        // until the fully traced model is feasible. Explicit trust settings win.
        repairingAperture = dynamicEdges && !initialBase.feasible &&
          apertureLimits.some(b=>initialBase.constraints[b.index]>0);
        if (!discrete && globalStarts && globalRestart) {
          // Project variable bounds and cheap geometric constraints before
          // the strict ray trace. Only an actually measured point may win.
          const selected=await globalStarts.choose(varBounds,enforceRequiredLimits,
            proposal=>tryOpticalStep(async()=>enforceRequiredLimits && kktRequirementIneqCount
              ? restoreSqpFeasibility(proposal,null,trustScales,varBounds,projectLimits,exactEqualityStarts,8)
              : proposal),
            point=>tryOpticalStep(()=>evalSQPAtXStrict(point)),checkpoint);
          if (selected) {
            for (let i=0;i<varIds.length;i++) {
              if (!setJointDesignVariableValue(jointState,varIds[i],selected.x[i]))
                throw new Error('Unable to apply global variable '+varIds[i]);
              initialX[i]=selected.x[i];
            }
            initialBase=selected.measured;
          }
          if (__profile?.counts) {
            const {proposed,checked,usable}=globalStarts.summary;
            Object.assign(__profile.counts,{rustGlobalProposals:proposed,globalTraces:checked,
              globalUsableStarts:usable,globalSelectedStarts:selected?1:0});
          }
        }
        if (!discrete && escapeCount) {
          const x = clampToBounds(initialX);
          for (const proposed of escapeDepartures(x,varBounds)) {
            await checkpoint();
            const point = enforceRequiredLimits && kktRequirementIneqCount
              ? await restoreSqpFeasibility(proposed,null,trustScales,varBounds,projectLimits,exactEqualityStarts,8)
              : proposed;
            if (!point || point.every((v,i)=>v===x[i])) continue;
            const trial = await tryOpticalStep(()=>evalSQPAtXStrict(point));
            if (!trial || (enforceRequiredLimits && !trial.feasible)
                || !Number.isFinite(trial.objective) || !trial.residuals.every(v=>Number.isFinite(v)&&Math.abs(v)<1e8)) continue;
            for (let i=0;i<varIds.length;i++) {
              setJointDesignVariableValue(jointState,varIds[i],point[i]);
              initialX[i]=point[i];
            }
            initialBase=trial;
            bumpOptimizerProfileCount('escapeDeparturesTraced');
            break;
          }
        }
        captureResiduals('initialConditions', initialBase);
        initialStateEval = kktEvaluationToComposite(initialBase);
        initialScore = initialStateEval.score;
        recordEval(initialStateEval);
        if (onProgress) {
          try {
            onProgress({
              phase: 'start',
              iter: 0,
              current: initialScore,
              best: initialScore,
              method: constrainedMethod,
              multiScenario,
              requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
              feasible: initialStateEval.feasible,
              violationScore: initialStateEval.violationScore,
              softPenalty: initialStateEval.softPenalty,
              requirementScore: initialStateEval.requirementScore,
              ...progressMeasurements(initialStateEval)
            });
          } catch (_) {}
          await nextFrame();
        }
      }

      const evalAugmentedResidualsNativeBatch = async (
        candidatePoints: number[][],
        lambdaVec: number[],
        penaltyMu: number,
        maxViolContext: number,
        onBaseEvalBatch?: ((baseEvals: any[]) => void) | null,
      ): Promise<number[][] | null> => {
        const hasMtfResidualItems = kktHasMtfResidualItems;

        const evalAugmentedResidualsWebBatch = async (): Promise<number[][] | null> => {
          if (kktNativeBatchFdEnabled) return null;
          if (candidatePoints.length < 2) return null;
          if (!hasMtfResidualItems) return null;

          const webBatchStartedAt = nowMs();
          const candidateRows = candidatePoints.map(buildNativeCandidateRows).filter(Boolean) as Array<Record<string, any[]>>;
          if (candidateRows.length !== candidatePoints.length) return null;

          const mtfOperandKeys = getFiniteDifferenceMtfOperandKeys();
          const priorityOperandKeys = getFiniteDifferencePriorityOperandKeys(mtfOperandKeys);
          const mtfSeededValues = await evalMtfOperandValuesNativeBatch(candidateRows, mtfOperandKeys);
          if (!Array.isArray(mtfSeededValues) || mtfSeededValues.length !== candidatePoints.length) return null;

          const toAugmentedResiduals = (baseEval: any): number[] =>
            buildAugmentedResidualsFromBase(baseEval, lambdaVec, penaltyMu, maxViolContext).residuals;

          const residuals: number[][] = [];
          const baseEvals: any[] = [];
          for (let candidateIndex = 0; candidateIndex < candidatePoints.length; candidateIndex++) {
            const seededValues = (mtfSeededValues[candidateIndex] instanceof Map)
              ? mtfSeededValues[candidateIndex]
              : null;
            const baseEval = await evalSQPAtXUncached(
              candidatePoints[candidateIndex],
              seededValues && seededValues.size > 0 ? seededValues : null,
              {
                forceFullOperandEval: mtfOperandKeys instanceof Set ? false : kktForceFullOperandSweep,
                priorityOperandKeys,
                mtfOperandKeys,
              },
            );
            baseEvals.push(baseEval);
            residuals.push(toAugmentedResiduals(baseEval));
          }

          if (typeof onBaseEvalBatch === 'function') {
            onBaseEvalBatch(baseEvals);
          }

          if (__profile?.counts) {
            __profile.counts.kktWebBatchFdCalls = (Number(__profile.counts.kktWebBatchFdCalls) || 0) + 1;
            __profile.counts.kktWebBatchFdCandidates = (Number(__profile.counts.kktWebBatchFdCandidates) || 0) + candidatePoints.length;
            __profile.counts.kktWebBatchFdMs = (Number(__profile.counts.kktWebBatchFdMs) || 0) + (nowMs() - webBatchStartedAt);
            if (mtfOperandKeys instanceof Set) {
              __profile.counts.kktSelectiveMtfFdBatches = (Number(__profile.counts.kktSelectiveMtfFdBatches) || 0) + 1;
              __profile.counts.kktSelectiveMtfFdCandidates = (Number(__profile.counts.kktSelectiveMtfFdCandidates) || 0) + candidatePoints.length;
              __profile.counts.kktSelectiveMtfFdOperands = mtfOperandKeys.size;
            }
          }

          return residuals;
        };

        // Native candidate evaluation currently evaluates every MTF operand.
        // Keep selective FD on the Web/WASM path until the native batch accepts
        // an operand subset; otherwise an explicit native flag would silently
        // reintroduce the full MTF sweep we are avoiding here.
        if (!kktNativeBatchFdEnabled || kktUseSelectiveMtfFiniteDifferences) {
          return evalAugmentedResidualsWebBatch();
        }

        if (!kktNativeBatchFdEnabled
          || nativeBatchFdParityStatus === 'failed'
          || candidatePoints.length < 2
          || (nativeBatchRequirementRows.length === 0 && !hasMtfResidualItems)) {
          return null;
        }
        const batchStartedAt = nowMs();
        if (__profile?.counts) {
          __profile.counts.kktNativeBatchFdCalls = (Number(__profile.counts.kktNativeBatchFdCalls) || 0) + 1;
          __profile.counts.kktNativeBatchFdCandidates = (Number(__profile.counts.kktNativeBatchFdCandidates) || 0) + candidatePoints.length;
        }

        const evaluateNativeCurrentsSingleOrScenarioBatches = async (
          useVectorCandidates: boolean,
          candidateDeltas: any[][],
          baseRowsByConfig: Record<string, any[]>,
          hasNativeRequirementRows: boolean,
        ): Promise<any> => {
          if (!hasNativeRequirementRows) {
            return {
              currentsPerCandidate: candidatePoints.map(() => []),
              appliedUpdateCount: 0,
              sessionReused: false,
            };
          }

          if (!multiScenario) {
            return evaluateOptimizerCandidates({
              candidateDeltas: useVectorCandidates ? undefined : candidateDeltas,
              candidateVectors: useVectorCandidates ? candidatePoints : undefined,
              variableBindings: initializeNativeSession && useVectorCandidates
                ? nativeBatchVariableBindings as any[]
                : undefined,
              sessionId: nativeBatchEvaluatorSessionId,
              resetSession: initializeNativeSession,
              baseRowsByConfig: initializeNativeSession ? baseRowsByConfig : undefined,
              sourceRows: initializeNativeSession ? nativeBatchSourceRows : undefined,
              objectRows: initializeNativeSession ? nativeBatchObjectRows : undefined,
              systemRequirementsRows: initializeNativeSession ? nativeBatchRequirementRows : undefined,
              activeConfigId: initializeNativeSession ? String(activeConfigId ?? '') : undefined,
            });
          }

          const groups = new Map<string, {
            configId: string;
            scenarioId: string | null;
            indexes: number[];
            sourceRows: any[];
            objectRows: any[];
            requirementRows: any[];
          }>();
          for (let index = 0; index < nativeBatchResidualItems.length; index++) {
            const item = nativeBatchResidualItems[index];
            const requirement = item?.req || {};
            const configId = String(item?.configId ?? requirement?.configId ?? activeConfigId ?? '');
            const scenarioId = item?.scenarioId ? String(item.scenarioId) : null;
            const groupKey = `${configId}|${scenarioId || ''}`;
            const scenarioTables = resolveScenarioTablesForConfig(configId, scenarioId);
            const group = groups.get(groupKey) || {
              configId,
              scenarioId,
              indexes: [],
              sourceRows: scenarioTables.sourceRows,
              objectRows: scenarioTables.objectRows,
              requirementRows: [],
            };
            group.indexes.push(index);
            group.requirementRows.push({
              id: requirement.id,
              configId,
              enabled: true,
              operand: requirement.operand,
              op: requirement.op,
              target: requirement.target,
              tol: requirement.tol,
              weight: requirement.weight,
              param1: requirement.param1,
              param2: requirement.param2,
              param3: requirement.param3,
              param4: requirement.param4,
              param5: requirement.param5,
            });
            groups.set(groupKey, group);
          }

          const groupedScenarios = Array.from(groups.values());
          if (groupedScenarios.length === 0) {
            return {
              currentsPerCandidate: candidatePoints.map(() => []),
              appliedUpdateCount: 0,
              sessionReused: false,
            };
          }

          if (__profile?.counts) {
            __profile.counts.kktNativeBatchMultiScenarioIpcCalls = (Number(__profile.counts.kktNativeBatchMultiScenarioIpcCalls) || 0) + 1;
            __profile.counts.kktNativeBatchMultiScenarioGroups = (Number(__profile.counts.kktNativeBatchMultiScenarioGroups) || 0) + groupedScenarios.length;
          }

          const multiScenarioResponse = await evaluateOptimizerCandidatesMultiScenario({
            candidateDeltas: useVectorCandidates ? undefined : candidateDeltas,
            candidateVectors: useVectorCandidates ? candidatePoints : undefined,
            variableBindings: useVectorCandidates
              ? nativeBatchVariableBindings as any[]
              : undefined,
            baseRowsByConfig,
            scenarioBatches: groupedScenarios.map((group) => ({
              sourceRows: group.sourceRows,
              objectRows: group.objectRows,
              systemRequirementsRows: group.requirementRows,
              activeConfigId: group.configId,
            })),
          });

          const mergedCurrentsRows = Array.isArray(multiScenarioResponse?.currentsPerCandidate)
            ? multiScenarioResponse.currentsPerCandidate
            : [];
          if (mergedCurrentsRows.length !== candidatePoints.length) return null;

          const mergedCurrents = candidatePoints.map(
            () => new Array<number | null>(nativeBatchResidualItems.length).fill(null),
          );
          for (let candidateIndex = 0; candidateIndex < mergedCurrentsRows.length; candidateIndex++) {
            const candidateCurrents = Array.isArray(mergedCurrentsRows[candidateIndex])
              ? mergedCurrentsRows[candidateIndex]
              : [];
            let offset = 0;
            for (const group of groupedScenarios) {
              for (let localIndex = 0; localIndex < group.indexes.length; localIndex++) {
                const globalIndex = group.indexes[localIndex];
                mergedCurrents[candidateIndex][globalIndex] = candidateCurrents[offset + localIndex] ?? null;
              }
              offset += group.indexes.length;
            }
          }

          return {
            currentsPerCandidate: mergedCurrents,
            appliedUpdateCount: Number(multiScenarioResponse?.appliedUpdateCount) || 0,
            sessionReused: !!multiScenarioResponse?.sessionReused,
          };
        };

        if (nativeBatchVariableBindings === undefined) {
          const calibration = calibrateNativeVariableBindings();
          nativeBatchVariableBindings = calibration?.bindings || null;
          nativeBatchBaseRowsByConfig = calibration?.baselineRows || null;
        }
        const useVectorCandidates = Array.isArray(nativeBatchVariableBindings)
          && nativeBatchVariableBindings.length > 0
          && nativeBatchBaseRowsByConfig !== null;
        const initializeNativeSession = nativeBatchBaseRowsByConfig !== null
          && !nativeBatchSessionInitialized;
        let candidates: Array<Record<string, any[]>> = [];
        let candidateDeltas: any[][] = [];
        const needsMtfCandidateRows = hasMtfResidualItems;
        if (!useVectorCandidates || needsMtfCandidateRows) {
          candidates = candidatePoints.map(buildNativeCandidateRows).filter(Boolean) as Array<Record<string, any[]>>;
          if (candidates.length !== candidatePoints.length) return null;
        }
        if (!useVectorCandidates) {
          const baseRowsByConfig = nativeBatchBaseRowsByConfig || candidates[0];
          nativeBatchBaseRowsByConfig = baseRowsByConfig;
          candidateDeltas = candidates.map(candidate => buildNativeCandidateDeltas(baseRowsByConfig, candidate) as any[]);
          if (candidateDeltas.some(updates => !Array.isArray(updates))) return null;
        }
        const baseRowsByConfig = nativeBatchBaseRowsByConfig as Record<string, any[]>;
        try {
          const hasNativeRequirementRows = nativeBatchRequirementRows.length > 0;
          const response = await evaluateNativeCurrentsSingleOrScenarioBatches(
            useVectorCandidates,
            candidateDeltas,
            baseRowsByConfig,
            hasNativeRequirementRows,
          );
          if (!response) {
            if (__profile?.counts) {
              __profile.counts.kktNativeBatchFdFallbacks = (Number(__profile.counts.kktNativeBatchFdFallbacks) || 0) + 1;
              __profile.counts.kktNativeBatchFdMs = (Number(__profile.counts.kktNativeBatchFdMs) || 0) + (nowMs() - batchStartedAt);
            }
            return null;
          }
          if (initializeNativeSession && hasNativeRequirementRows) {
            nativeBatchSessionInitialized = true;
            if (__profile?.counts) {
              __profile.counts.kktNativeBatchFdSessionInitializations = 1;
            }
          }
          if (__profile?.counts) {
            __profile.counts.kktNativeBatchFdDeltaUpdates = (Number(__profile.counts.kktNativeBatchFdDeltaUpdates) || 0)
              + (Number(response?.appliedUpdateCount) || 0);
            if (response?.sessionReused) {
              __profile.counts.kktNativeBatchFdSessionReuses = (Number(__profile.counts.kktNativeBatchFdSessionReuses) || 0) + 1;
            }
            if (useVectorCandidates) {
              __profile.counts.kktNativeBatchFdVectorCandidates = (Number(__profile.counts.kktNativeBatchFdVectorCandidates) || 0)
                + candidatePoints.length;
            }
          }
          if (!Array.isArray(response?.currentsPerCandidate)
            || response.currentsPerCandidate.length !== candidatePoints.length) {
            if (__profile?.counts) {
              __profile.counts.kktNativeBatchFdFallbacks = (Number(__profile.counts.kktNativeBatchFdFallbacks) || 0) + 1;
              __profile.counts.kktNativeBatchFdMs = (Number(__profile.counts.kktNativeBatchFdMs) || 0) + (nowMs() - batchStartedAt);
            }
            return null;
          }
          const mtfSeededValues = needsMtfCandidateRows
            ? await evalMtfOperandValuesNativeBatch(candidates)
            : null;
          let residuals: number[][];
          const baseEvals: any[] = [];
          if (nativeBatchCoversAllResidualItems) {
            residuals = response.currentsPerCandidate.map((currents) => {
                if (!Array.isArray(currents) || currents.length !== nativeBatchResidualItems.length) return [];
                const base = buildKktEvaluationFromNativeCurrents(currents);
                baseEvals.push(base);
                const residualVector = Array.isArray(base.residuals) ? base.residuals.slice() : [];
                return residualVector.concat(base.constraints);
              });
          } else {
            residuals = [];
            if (__profile?.counts) {
              __profile.counts.kktNativeBatchFdPartialCalls = (Number(__profile.counts.kktNativeBatchFdPartialCalls) || 0) + 1;
              __profile.counts.kktNativeBatchFdPartialCandidates = (Number(__profile.counts.kktNativeBatchFdPartialCandidates) || 0)
                + response.currentsPerCandidate.length;
              __profile.counts.kktNativeBatchFdNativeRows = (Number(__profile.counts.kktNativeBatchFdNativeRows) || 0)
                + response.currentsPerCandidate.length * nativeBatchResidualItems.length;
            }
            for (let candidateIndex = 0; candidateIndex < response.currentsPerCandidate.length; candidateIndex++) {
              const currents = response.currentsPerCandidate[candidateIndex];
              const seededValues = buildNativeOperandValueCache(currents) || new Map<string, number>();
              const mtfValues = mtfSeededValues?.[candidateIndex];
              if (mtfValues instanceof Map) {
                for (const [key, value] of mtfValues) seededValues.set(key, value);
              }
              if (seededValues.size === 0) {
                residuals.push([]);
                continue;
              }
              const base = await evalSQPAtXUncached(candidatePoints[candidateIndex], seededValues, {
                forceFullOperandEval: kktForceFullOperandSweep,
                priorityOperandKeys: kktPriorityOperandKeys,
              });
              baseEvals.push(base);
              const residualVector = Array.isArray(base.residuals) ? base.residuals.slice() : [];
              residuals.push(residualVector.concat(Array.isArray(base.constraints) ? base.constraints : []));
            }
          }
          if (typeof onBaseEvalBatch === 'function') {
            onBaseEvalBatch(baseEvals);
          }
          if (nativeBatchFdParityStatus === 'unchecked') {
            const reference = await evalAugmentedResidualsForFiniteDifference(
              candidatePoints[0],
              lambdaVec,
              penaltyMu,
              maxViolContext,
            );
            const expected = Array.isArray(reference?.residuals) ? reference.residuals : [];
            const actual = residuals[0] || [];
            const parityOk = expected.length === actual.length && expected.every((value, index) => {
              const candidateValue = Number(actual[index]);
              const referenceValue = Number(value);
              if (!Number.isFinite(candidateValue) || !Number.isFinite(referenceValue)) {
                return candidateValue === referenceValue;
              }
              const tolerance = 1e-8 * Math.max(1, Math.abs(referenceValue));
              return Math.abs(candidateValue - referenceValue) <= tolerance;
            });
            nativeBatchFdParityStatus = parityOk ? 'passed' : 'failed';
            if (__profile?.counts) {
              const parityCounter = parityOk
                ? 'kktNativeBatchFdParityPassed'
                : 'kktNativeBatchFdParityFailed';
              __profile.counts[parityCounter] = (Number(__profile.counts[parityCounter]) || 0) + 1;
            }
            if (!parityOk) {
              nativeBatchBaseRowsByConfig = null;
              nativeBatchSessionInitialized = false;
              nativeBatchVariableBindings = null;
              try { await dropOptimizerSession(nativeBatchEvaluatorSessionId); } catch (_) {}
              if (__profile?.counts) {
                __profile.counts.kktNativeBatchFdFallbacks = (Number(__profile.counts.kktNativeBatchFdFallbacks) || 0) + 1;
                __profile.counts.kktNativeBatchFdMs = (Number(__profile.counts.kktNativeBatchFdMs) || 0) + (nowMs() - batchStartedAt);
              }
              return null;
            }
          }
          if (__profile?.counts) {
            __profile.counts.kktNativeBatchFdHits = (Number(__profile.counts.kktNativeBatchFdHits) || 0) + 1;
            __profile.counts.kktNativeBatchFdMs = (Number(__profile.counts.kktNativeBatchFdMs) || 0) + (nowMs() - batchStartedAt);
          }
          return residuals;
        } catch (error) {
          nativeBatchBaseRowsByConfig = null;
          nativeBatchSessionInitialized = false;
          nativeBatchVariableBindings = undefined;
          try { await dropOptimizerSession(nativeBatchEvaluatorSessionId); } catch (_) {}
          if (__profile?.counts) {
            __profile.nativeBatchFdError = String(error instanceof Error ? error.message : error);
            __profile.counts.kktNativeBatchFdErrors = (Number(__profile.counts.kktNativeBatchFdErrors) || 0) + 1;
            __profile.counts.kktNativeBatchFdFallbacks = (Number(__profile.counts.kktNativeBatchFdFallbacks) || 0) + 1;
            __profile.counts.kktNativeBatchFdMs = (Number(__profile.counts.kktNativeBatchFdMs) || 0) + (nowMs() - batchStartedAt);
          }
          return null;
        }
      };

      const evalAugmentedResidualsNativeBatchForFiniteDifference = async (
        candidatePoints: number[][],
        lambdaVec: number[],
        penaltyMu: number,
        maxViolContext: number,
      ): Promise<number[][] | null> => withKktFiniteDifferenceMtfSampling(async () => {
        if (commonSpots && sqpSpotPool && !sqpSpotPool.closed && candidatePoints.length) {
          const designs = candidatePoints.map(point => buildNativeCandidateRows(clampToBounds(point)));
          if (designs.every(Boolean)) {
            const columns = await parallelSpots(designs);
            if (columns) {
              const results: number[][] = [];
              for (let i = 0; i < candidatePoints.length; i++) {
                const base = await evalSQPAtXUncached(candidatePoints[i], columns[i], {
                  forceFullOperandEval: kktForceFullOperandSweep,
                  priorityOperandKeys: getFiniteDifferencePriorityOperandKeys(null),
                });
                results.push(buildAugmentedResidualsFromBase(base, lambdaVec, penaltyMu, maxViolContext).residuals);
              }
              bumpOptimizerProfileCount('kktParallelFdColumns', columns.length);
              return results;
            }
          }
        }
        const residuals = await evalAugmentedResidualsNativeBatch(
          candidatePoints,
          lambdaVec,
          penaltyMu,
          maxViolContext,
        );
        if (__profile?.counts && kktUseCoarseMtfFiniteDifferences && Array.isArray(residuals)) {
          __profile.counts.kktCoarseMtfFdBatches = (Number(__profile.counts.kktCoarseMtfFdBatches) || 0) + 1;
          __profile.counts.kktCoarseMtfFdCandidates = (Number(__profile.counts.kktCoarseMtfFdCandidates) || 0) + candidatePoints.length;
        }
        return residuals;
      });

      const boundedSqpSteps = (x: number[]) => x.map((xi, i) => {
        const step = finiteDifferenceStepForVar({ id: varIds[i], key: vars[i]?.key, value: xi }, true);
        const eps = Number.isFinite(step) && xi + step !== xi ? step : Math.max(1e-8, Math.abs(xi) * 1e-6);
        return Core
          ? Core.bounded_step(xi, eps, varBounds[i]?.min ?? -Infinity, varBounds[i]?.max ?? Infinity)
          : boundedDifferenceStep(xi, eps, varBounds[i]);
      });
      const finiteDiffJacobian = async (x: number[], r0: number[], lambdaVec: number[], mu: number, maxViol: number = 1.0, baseResidualCount: number = 0) => {
        const __fdT0 = nowMs();
        const n = x.length;
        const m = r0.length;
        const coarseBase = kktUseCoarseMtfFiniteDifferences
          ? await evalAugmentedResidualsForFiniteDifference(x, lambdaVec, mu, maxViol)
          : null;
        const r0ForFiniteDifference = Array.isArray(coarseBase?.residuals)
          && coarseBase.residuals.length === m
          ? coarseBase.residuals
          : r0;
        const J = Array.from({ length: m }, () => Array(n).fill(0));
        const analyticEqCols = collectAnalyticEqualityVariableIndexes(n);
        const useWasmBatchFd = opts?.kktUseWasmBatchFd !== false;
        const canUseGrouping = kktUseSparseFdGrouping
          && Array.isArray(jacobianColumnSupports)
          && jacobianColumnSupports.length === n;
        const fdSteps = boundedSqpSteps(x);

        let effectiveEvals = 0;
        let groupCount = 0;
        const activeCols = Array.from({ length: n }, (_, i) => i).filter((col) => !analyticEqCols.has(col) && fdSteps[col] !== 0);
        const nativeGroups = canUseGrouping
          ? buildDisjointColumnGroups(activeCols, jacobianColumnSupports || [], kktFdGroupingMaxCols)
          : activeCols.map((col) => [col]);
        const nativeCandidatePoints = nativeGroups.map((group) => {
          const xp = x.slice();
          for (const col of group) xp[col] = x[col] + fdSteps[col];
          return xp;
        });
        const nativeBatchResiduals = await tryOpticalStep(() =>
          evalAugmentedResidualsNativeBatchForFiniteDifference(nativeCandidatePoints, lambdaVec, mu, maxViol));
        const nativeBatchComplete = Array.isArray(nativeBatchResiduals)
          && nativeBatchResiduals.length === nativeGroups.length
          && nativeBatchResiduals.every((residuals) => Array.isArray(residuals) && residuals.length === m);

        groupCount = nativeGroups.length;
        for (let gi = 0; gi < nativeGroups.length; gi++) {
          if (shouldStopKKT()) throw Object.assign(new Error('stop'), { __cooptStop: true });
          const group = nativeGroups[gi];
          let probe: number[];
          if (nativeBatchComplete) {
            probe = nativeBatchResiduals[gi];
          } else {
            await maybeYieldKktCpu();
            const e1 = await probeDifference(x,group,fdSteps,varBounds,
              point=>evalAugmentedResidualsForFiniteDifference(point,lambdaVec,mu,maxViol),rejectOpticalProbe);
            probe = e1?.residuals ?? [];
            await maybeYieldKktCpu();
          }
          effectiveEvals++;
          const kernel = useWasmBatchFd ? Core : undefined;
          updateColumns(kernel, J, r0ForFiniteDifference, probe, fdSteps, group,
            (nativeBatchComplete || canUseGrouping) ? jacobianColumnSupports : null);
          if (kernel) bumpOptimizerProfileCount('rustFdColumns', group.length);
        }

        const analyticRows = applyAnalyticAsphereConstraintJacobianOverlay(J, x, lambdaVec, mu, maxViol, baseResidualCount);
        const analyticEqRows = applyAnalyticEqualityCtctJacobianOverlay(J, n, baseResidualCount);
        jacobianColumnSupports = buildSupportsFromJacobian(J, m, n, kktFdSupportThreshold);

        if (__profile && __profile.counts) {
          __profile.counts.kktFiniteDiffJacobianCalls = (Number(__profile.counts.kktFiniteDiffJacobianCalls) || 0) + 1;
          __profile.counts.kktFiniteDiffColumns = (Number(__profile.counts.kktFiniteDiffColumns) || 0) + n;
          __profile.counts.kktFiniteDiffColumnsRaw = (Number(__profile.counts.kktFiniteDiffColumnsRaw) || 0) + n;
          __profile.counts.kktFiniteDiffColumnsEffective = (Number(__profile.counts.kktFiniteDiffColumnsEffective) || 0) + effectiveEvals;
          __profile.counts.kktFiniteDiffGroups = (Number(__profile.counts.kktFiniteDiffGroups) || 0) + groupCount;
          __profile.counts.kktFiniteDiffResidualEvals = (Number(__profile.counts.kktFiniteDiffResidualEvals) || 0) + effectiveEvals;
          __profile.counts.kktAnalyticConstraintRows = (Number(__profile.counts.kktAnalyticConstraintRows) || 0) + analyticRows;
          __profile.counts.kktAnalyticEqualityRows = (Number(__profile.counts.kktAnalyticEqualityRows) || 0) + analyticEqRows;
          __profile.counts.kktFiniteDiffJacobianMs = (Number(__profile.counts.kktFiniteDiffJacobianMs) || 0) + (nowMs() - __fdT0);
          __profile.counts.kktJacobianFullCalls = (Number(__profile.counts.kktJacobianFullCalls) || 0) + 1;
        }
        return J;
      };

      const pickJacobianRefreshColumns = (xNow: number[], xPrev: number[] | null, maxColsRaw: number): number[] => {
        const nn = xNow.length;
        const maxCols = Math.max(1, Math.min(nn, Math.floor(Number(maxColsRaw) || nn)));
        if (maxCols >= nn) {
          return Array.from({ length: nn }, (_, i) => i);
        }
        if (!xPrev || xPrev.length !== nn) {
          if (maxCols === 1) return [0];
          const picked = new Set<number>();
          for (let k = 0; k < maxCols; k++) {
            const idx = Math.round((k * (nn - 1)) / (maxCols - 1));
            picked.add(Math.max(0, Math.min(nn - 1, idx)));
          }
          return Array.from(picked).sort((a, b) => a - b);
        }
        const scored: Array<{ idx: number; score: number }> = new Array(nn);
        for (let i = 0; i < nn; i++) {
          const s = Number.isFinite(varScales[i]) && Math.abs(varScales[i]) > 1e-18 ? Math.abs(varScales[i]) : 1;
          const d = Math.abs(Number(xNow[i]) - Number(xPrev[i]));
          scored[i] = { idx: i, score: d / s };
        }
        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, maxCols).map(v => v.idx).sort((a, b) => a - b);
      };

      const finiteDiffJacobianPartial = async (
        x: number[],
        r0: number[],
        lambdaVec: number[],
        mu: number,
        maxViol: number,
        baseJ: number[][],
        refreshCols: number[],
        baseResidualCount: number = 0
      ) => {
        const __fdT0 = nowMs();
        const n = x.length;
        const m = r0.length;
        const coarseBase = kktUseCoarseMtfFiniteDifferences
          ? await evalAugmentedResidualsForFiniteDifference(x, lambdaVec, mu, maxViol)
          : null;
        const r0ForFiniteDifference = Array.isArray(coarseBase?.residuals)
          && coarseBase.residuals.length === m
          ? coarseBase.residuals
          : r0;
        const J = Array.from({ length: m }, () => Array(n).fill(0));
        const useWasmBatchFd = opts?.kktUseWasmBatchFd !== false;
        if (Array.isArray(baseJ) && baseJ.length > 0) {
          const copyRows = Math.min(m, baseJ.length);
          for (let rowIndex = 0; rowIndex < copyRows; rowIndex++) {
            const srcRow = Array.isArray(baseJ[rowIndex]) ? baseJ[rowIndex] : null;
            if (!srcRow) continue;
            for (let colIndex = 0; colIndex < n; colIndex++) {
              const value = Number(srcRow[colIndex]);
              J[rowIndex][colIndex] = Number.isFinite(value) ? value : 0;
            }
          }
        }

        const stepByCol: Record<number, number> = {};
        for (const col of refreshCols) {
          if (!(col >= 0 && col < n)) continue;
          const vObj = { id: varIds[col], key: vars[col]?.key, value: x[col] };
          let eps = finiteDifferenceStepForVar(vObj, true);
          const xi = Number(x[col]);
          if (!Number.isFinite(eps) || eps === 0 || xi + eps === xi) {
            eps = Math.max(1e-8, Math.abs(xi) * 1e-6);
          }
          stepByCol[col] = Core
            ? Core.bounded_step(xi, eps, varBounds[col]?.min ?? -Infinity, varBounds[col]?.max ?? Infinity)
            : boundedDifferenceStep(xi, eps, varBounds[col]);
        }

        const analyticEqCols = collectAnalyticEqualityVariableIndexes(n);

        const validCols = refreshCols.filter((col) => col >= 0 && col < n && !analyticEqCols.has(col) && Number.isFinite(stepByCol[col]) && stepByCol[col] !== 0);
        const canUseGrouping = kktUseSparseFdGrouping
          && Array.isArray(jacobianColumnSupports)
          && jacobianColumnSupports.length === n;
        const groups = canUseGrouping
          ? buildDisjointColumnGroups(validCols, jacobianColumnSupports || [], kktFdGroupingMaxCols)
          : validCols.map((col) => [col]);

        let effectiveEvals = 0;
        const nativeCandidatePoints = groups.map((group) => {
          const xp = x.slice();
          for (const col of group) xp[col] = x[col] + stepByCol[col];
          return xp;
        });
        const nativeBatchResiduals = await tryOpticalStep(() =>
          evalAugmentedResidualsNativeBatchForFiniteDifference(nativeCandidatePoints, lambdaVec, mu, maxViol));
        const nativeBatchComplete = Array.isArray(nativeBatchResiduals)
          && nativeBatchResiduals.length === groups.length
          && nativeBatchResiduals.every((residuals) => Array.isArray(residuals) && residuals.length === m);

        for (let gi = 0; gi < groups.length; gi++) {
          if (shouldStopKKT()) throw Object.assign(new Error('stop'), { __cooptStop: true });
          const group = groups[gi];
          let probe: number[];
          if (nativeBatchComplete) {
            probe = nativeBatchResiduals[gi];
          } else {
            await maybeYieldKktCpu();
            const e1 = await probeDifference(x,group,stepByCol,varBounds,
              point=>evalAugmentedResidualsForFiniteDifference(point,lambdaVec,mu,maxViol),rejectOpticalProbe);
            probe = e1?.residuals ?? [];
            await maybeYieldKktCpu();
          }
          effectiveEvals++;
          const kernel = useWasmBatchFd ? Core : undefined;
          updateColumns(kernel, J, r0ForFiniteDifference, probe, stepByCol, group,
            (nativeBatchComplete || canUseGrouping) ? jacobianColumnSupports : null);
          if (kernel) bumpOptimizerProfileCount('rustFdColumns', group.length);
        }

        const analyticRows = applyAnalyticAsphereConstraintJacobianOverlay(J, x, lambdaVec, mu, maxViol, baseResidualCount);
        const analyticEqRows = applyAnalyticEqualityCtctJacobianOverlay(J, n, baseResidualCount);
        updateSupportsForColumns(J, m, validCols, kktFdSupportThreshold);

        if (__profile && __profile.counts) {
          __profile.counts.kktFiniteDiffJacobianCalls = (Number(__profile.counts.kktFiniteDiffJacobianCalls) || 0) + 1;
          __profile.counts.kktFiniteDiffColumns = (Number(__profile.counts.kktFiniteDiffColumns) || 0) + refreshCols.length;
          __profile.counts.kktFiniteDiffColumnsRaw = (Number(__profile.counts.kktFiniteDiffColumnsRaw) || 0) + refreshCols.length;
          __profile.counts.kktFiniteDiffColumnsEffective = (Number(__profile.counts.kktFiniteDiffColumnsEffective) || 0) + effectiveEvals;
          __profile.counts.kktFiniteDiffGroups = (Number(__profile.counts.kktFiniteDiffGroups) || 0) + groups.length;
          __profile.counts.kktFiniteDiffResidualEvals = (Number(__profile.counts.kktFiniteDiffResidualEvals) || 0) + effectiveEvals;
          __profile.counts.kktAnalyticConstraintRows = (Number(__profile.counts.kktAnalyticConstraintRows) || 0) + analyticRows;
          __profile.counts.kktAnalyticEqualityRows = (Number(__profile.counts.kktAnalyticEqualityRows) || 0) + analyticEqRows;
          __profile.counts.kktFiniteDiffJacobianMs = (Number(__profile.counts.kktFiniteDiffJacobianMs) || 0) + (nowMs() - __fdT0);
          __profile.counts.kktJacobianPartialCalls = (Number(__profile.counts.kktJacobianPartialCalls) || 0) + 1;
        }
        return J;
      };

      let bestX = clampToBounds(initialX.slice());
      bestScore = initialScore;
      let bestEval = initialStateEval || null;
      let bestScoreXSnapshot = bestX.slice();
      let currentX = bestX.slice();

      // Each caller has already applied the vector. Capture both parts together
      // without overwriting the same coefficients again during snapshot/restore.
      const snapshotAppliedDesign = (evaluation: any) => ({
        ...evaluation,
        blocksSnapshot: snapshotGroupsByConfigId(groupsByConfigId),
        assemblySnapshot: snapshotAssemblyByConfigId(assemblyByConfigId),
      });

      restoreBestStateAndPersist = (sourceEval: any) => {
        try {
          const sourceBlocksSnapshot = (sourceEval && sourceEval.blocksSnapshot && typeof sourceEval.blocksSnapshot === 'object')
            ? sourceEval.blocksSnapshot
            : null;
          const preferredBlocksSnapshot = sourceBlocksSnapshot || bestScoreBlocksSnapshot;
          if (sourceEval?.assemblySnapshot) {
            restoreAssemblyByConfigId(assemblyByConfigId, sourceEval.assemblySnapshot);
          }
          if (preferredBlocksSnapshot && typeof preferredBlocksSnapshot === 'object') {
            const snapshot = snapshotGroupsByConfigId(preferredBlocksSnapshot);
            const restored = restoreGroupsByConfigId(groupsByConfigId, snapshot);
            if (restored) {
              try {
                const activeId = String(jointState?.activeConfigId ?? activeConfigId ?? '').trim();
                const activeBlocks = activeId && groupsByConfigId ? groupsByConfigId[activeId] : null;
                if (Array.isArray(activeBlocks)) updateActivePrescriptionOverride(activeBlocks,configsById[activeId]?.source);
              } catch (_) {}
            } else if (!applyXToDesignState(bestX)) {
              return sourceEval || null;
            }
          } else if (!applyXToDesignState(bestX)) {
            return sourceEval || null;
          }
          let restoredEval = hasHeavyAsyncRequirementOperands
            ? sourceEval
            : evalCompositeFromRequirementsProfiled();
          const __diagSnapshotRestoredScore = Number(restoredEval?.score);
          let __diagFallbackApplied = false;
          let __diagFallbackScore: number | undefined;
          let __diagFallbackCondition = false;
          let __diagFallbackAppliedByX = false;
          let __diagBestXAppliedOk = false;
          let __diagTrackedBest = Number.NaN;
          let __diagRestoredScore = Number.NaN;
          let __diagBestXLength = Array.isArray(bestX) ? bestX.length : -1;
          let __diagUsedSourceBlocksSnapshot = !!sourceBlocksSnapshot;
          // Verify the restored state actually matches the tracked best score.
          // The block snapshot can occasionally correspond to a slightly different
          // iterate than `bestScore`; if the restored score is worse than the
          // tracked best, fall back to applying the best variable vector (bestX)
          // directly so the applied optical system / Requirement score truly
          // reflect the minimum-score state.
          try {
            const trackedBest = Number.isFinite(Number(bestScore))
              ? Number(bestScore)
              : Number(sourceEval?.score);
            const restoredScore = Number(restoredEval?.score);
            __diagTrackedBest = trackedBest;
            __diagRestoredScore = restoredScore;
            __diagFallbackCondition = !discrete && (
              Number.isFinite(trackedBest)
              && Number.isFinite(restoredScore)
              && restoredScore > (trackedBest + 1e-9)
              && Array.isArray(bestX)
              && bestX.length > 0
            );
            if (__diagFallbackCondition) {
              __diagBestXAppliedOk = applyXToDesignState(bestX);
              if (__diagBestXAppliedOk) {
                __diagFallbackAppliedByX = true;
                const reEval = evalCompositeFromRequirementsProfiled();
                __diagFallbackApplied = true;
                __diagFallbackScore = Number(reEval?.score);
                if (reEval && Number(reEval.score) <= restoredScore + 1e-12) {
                  restoredEval = reEval;
                }
              }
            }
          } catch (_) {}
          const sourceScore = Number(sourceEval?.score);
          const restoredScore = Number(restoredEval?.score);
          const preferSourceEval = Number.isFinite(sourceScore)
            && (!Number.isFinite(restoredScore) || sourceScore <= (restoredScore + 1e-12));
          const scoreEval = preferSourceEval
            ? (sourceEval || restoredEval)
            : (restoredEval || sourceEval);
          const finalEval = {
            ...scoreEval,
            restoredBestScore: Number.isFinite(Number(restoredEval?.score)) ? Number(restoredEval.score) : undefined,
            sourceBestScore: Number.isFinite(Number(sourceEval?.score)) ? Number(sourceEval.score) : undefined,
            blocksSnapshot: snapshotGroupsByConfigId(groupsByConfigId)
          };
          checkAllowedSnapshot();
          const persisted = restoreBestSnapshotAndPersist({ finalEval, jointState, systemConfig, configsById, targetConfigIds });
          if (discrete && !persisted) throw Error('Unable to save the verified list values / 許容値を保存できません。');
          if (persisted) {
            __persistedOptimizerResultForUi = true;
            __lastOptimizerResultSnapshotForUi = buildOptimizerResultSnapshotForUi();
          }
          try {
            if (!(typeof window !== 'undefined' && (window as any).__COOPT_AL_DIAG === true)) throw new Error('AL diag disabled');
            const __diagActiveId = String(jointState?.activeConfigId ?? activeConfigId ?? '').trim();
            const __diagSnap = __lastOptimizerResultSnapshotForUi as any;
            const __diagRows = __diagSnap && Array.isArray(__diagSnap.opticalSystemRowsSnapshot)
              ? __diagSnap.opticalSystemRowsSnapshot
              : null;
            console.log('🩺 [AL-DIAG] restoreBestStateAndPersist', {
              trackedBestScore: Number(bestScore),
              sourceBestScore: Number(sourceEval?.score),
              snapshotRestoredScore: __diagSnapshotRestoredScore,
              usedSourceBlocksSnapshot: __diagUsedSourceBlocksSnapshot,
              fallbackCondition: __diagFallbackCondition,
              fallbackTrackedBest: __diagTrackedBest,
              fallbackRestoredScore: __diagRestoredScore,
              bestXLength: __diagBestXLength,
              bestXAppliedOk: __diagBestXAppliedOk,
              fallbackAppliedByX: __diagFallbackAppliedByX,
              fallbackApplied: __diagFallbackApplied,
              fallbackScore: __diagFallbackScore,
              preferSourceEval,
              finalRestoredScore: Number(restoredEval?.score),
              finalReturnedScore: Number(finalEval?.score),
              persisted,
              hasUiSnapshot: !!__diagSnap,
              uiSnapshotRowCount: __diagRows ? __diagRows.length : null,
              uiSnapshotHasConfigs: !!(__diagSnap && __diagSnap.systemConfigSnapshot
                && Array.isArray(__diagSnap.systemConfigSnapshot.configurations)
                && __diagSnap.systemConfigSnapshot.configurations.length),
              activeConfigId: __diagActiveId,
            });
          } catch (_) {}
          return finalEval;
        } catch (error) {
          if (discrete) throw error;
          return sourceEval || null;
        }
      };

      const calibrateAnalyticEqualityCtctRows = async (xRef: number[]) => {
        if (!kktUseAnalyticEqualityCtctJacobian) {
          analyticEqualityCalibrated = true;
          return;
        }
        if (analyticEqualityCalibrated) return;
        analyticEqualityCalibrated = true;
        analyticEqualityRowSpecs = [];

        try {
          const baseEval = await evalSQPAtX(xRef);
          const baseResiduals = Array.isArray(baseEval?.residuals) ? baseEval.residuals : [];
          if (baseResiduals.length === 0) return;

          const candidateRows = equalityResidualMeta
            .filter((meta) => {
              const operand = String(meta?.req?.operand || '').trim().toUpperCase();
              return operand === 'CTCT' || operand === 'OBJD' || operand === 'TSL';
            })
            .filter((meta) => meta.rowIndex >= 0 && meta.rowIndex < baseResiduals.length);

          if (__profile && __profile.counts) {
            __profile.counts.kktAnalyticEqualityCandidateRows = (Number(__profile.counts.kktAnalyticEqualityCandidateRows) || 0) + candidateRows.length;
          }

          if (candidateRows.length === 0) return;

          for (const meta of candidateRows) {
            const row = meta.rowIndex;
            const cfgId = String(meta.configId || '');
            const operand = String(meta?.req?.operand || '').trim().toUpperCase();

            const directTerms = buildAnalyticEqualityTermsForRequirement(meta?.req, cfgId);
            if (directTerms.length > 0) {
              analyticEqualityRowSpecs.push({ rowIndex: row, terms: directTerms });
              continue;
            }

            const candidateVarIdxs = collectThicknessVariableIndexesForConfig(cfgId);

            const limitedCandidates = candidateVarIdxs.slice(0, kktAnalyticEqCalibrationMaxCandidates);
            if (limitedCandidates.length === 0) continue;

            let best: { idx: number; slope: number; absSlope: number } | null = null;
            let secondAbs = 0;

            for (const vi of limitedCandidates) {
              const xv = Number(xRef[vi]);
              const vObj = { id: varIds[vi], key: vars[vi]?.key, value: xv };
              let eps = finiteDifferenceStepForVar(vObj);
              if (!Number.isFinite(eps) || eps === 0 || xv + eps === xv) {
                eps = Math.max(1e-8, Math.abs(xv) * 1e-6);
              }
              if (!Number.isFinite(eps) || eps === 0) continue;

              const xp = xRef.slice();
              xp[vi] = xv + eps;
              const e1 = await evalSQPAtX(xp);
              const r1 = Array.isArray(e1?.residuals) ? e1.residuals : [];
              if (!(row < r1.length)) continue;
              const slope = (Number(r1[row]) - Number(baseResiduals[row])) / eps;
              const absSlope = Math.abs(slope);
              if (!Number.isFinite(absSlope)) continue;

              if (!best || absSlope > best.absSlope) {
                secondAbs = best ? best.absSlope : secondAbs;
                best = { idx: vi, slope, absSlope };
              } else if (absSlope > secondAbs) {
                secondAbs = absSlope;
              }
            }

            if (!best || best.absSlope < kktAnalyticEqMinAbsSlope) continue;
            const dominance = secondAbs > 0 ? (best.absSlope / secondAbs) : Number.POSITIVE_INFINITY;
            if (!(dominance >= 3)) continue;
            if (operand === 'CTCT' || operand === 'OBJD') {
              analyticEqualityRowSpecs.push({ rowIndex: row, terms: [{ varIdx: best.idx, slope: best.slope }] });
            }
          }

          if (__profile && __profile.counts) {
            __profile.counts.kktAnalyticEqualityCalibratedRows = (Number(__profile.counts.kktAnalyticEqualityCalibratedRows) || 0) + analyticEqualityRowSpecs.length;
          }
        } catch (_) {
          analyticEqualityRowSpecs = [];
        }
      };

      if (hasHeavyAsyncRequirementOperands) {
        analyticEqualityCalibrated = true;
      } else {
        await calibrateAnalyticEqualityCtctRows(currentX);
      }
      
      // 【重要】初期評価を recordEval() に記録（LMメソッドと同様）
      // これにより getBestEvalSoFar() が null を返さず、正しくベスト追跡できる
      if (initialStateEval) {
        recordEval(initialStateEval);
      }
      
      // 【修正】ペナルティを含めた総合評価（メリット関数）でベストを追跡する
      // これにより、完全に feasible でなくても、十分に改善された解を保存できる
      const initConstraintEval = await evalSQPAtX(initialX);
      const initViolationVector = (initConstraintEval.constraints || []).map(c => Math.max(0, c));
      const initViolation = Math.sqrt(initViolationVector.reduce((acc, v) => acc + v * v, 0));
      const initialObjective = Number(initConstraintEval.objective);
      let bestMerit = (Number.isFinite(initialObjective) ? initialObjective : Number.POSITIVE_INFINITY)
        + initViolation * 10000;

      let mu = Math.max(1, Number.isFinite(Number(opts?.kktPenalty)) ? Number(opts.kktPenalty) : 1);
      let lambdaVec: number[] = [];
      let lmDamp = Number.isFinite(Number(opts?.kktSqpInitialDamping))
        ? Math.max(1e-12, Number(opts.kktSqpInitialDamping))
        : 2e-4;
      let lmDampRejectMultiplier = 2;
      let lmDampHessianScale = 1;
      let lastMaxViol = Infinity;  // Track maxViol for stagnation detection
      let violStagnationIter = 0;  // Count iterations without improvement
      let kktRejectStreak = 0;  // 【追加】Auto soft-restart: detect if stuck in reject-repeat cycle
      let consecutiveRestarts = 0;  // 【追加】連続リスタート回数をカウント
      let softRestartBestScore = Number.POSITIVE_INFINITY;
      let lastAcceptedScore = initialScore;  // 【追加】最後にアクセプトされたスコアを追跡
      let nonmonotoneAcceptStreak = 0;
      const kktNonmonotoneLocalScoreRel = Number.isFinite(Number(opts?.kktNonmonotoneLocalScoreRel))
        ? Math.max(0, Number(opts.kktNonmonotoneLocalScoreRel))
        : 1e-3;
      const kktNonmonotoneBestScoreRel = Number.isFinite(Number(opts?.kktNonmonotoneBestScoreRel))
        ? Math.max(0, Number(opts.kktNonmonotoneBestScoreRel))
        : 2e-3;
      const kktRollbackRejectStreak = Number.isFinite(Number(opts?.kktRollbackRejectStreak))
        ? Math.max(2, Math.floor(Number(opts.kktRollbackRejectStreak)))
        : 3;
      let prevConvCost = Number.POSITIVE_INFINITY;
      let feasibleConvStreak = 0;
      let stagnationIter = 0;
      const stagnationIterLimit = Number.isFinite(Number(opts?.kktStagnationIterLimit))
        ? Math.max(20, Math.floor(Number(opts.kktStagnationIterLimit)))
        : 80;
      const stagnationImproveEps = Number.isFinite(Number(opts?.kktStagnationImproveEps))
        ? Math.max(1e-10, Number(opts.kktStagnationImproveEps))
        : 1e-6;
      const kktAutoStopConfigKeys = [
        'kktPlateauStopMinIter',
        'kktPlateauStopWindow',
        'kktPlateauRelaxedMinIter',
        'kktTailStopMinIter',
        'kktTailStopWindow',
        'kktWindowTailStopMinIter',
        'kktWindowTailStopWindow',
        'kktWindowNoGainMinIter',
        'kktWindowNoGainWindow',
        'kktGoodEnoughStopMinIter',
        'kktGoodEnoughStopWindow',
        'kktHardIterCap',
        'kktMaxWallMs',
        'kktNoBestImproveMinIter',
        'kktNoBestImproveWindow',
        'kktPostBestDivergenceMinIter',
        'kktPostBestNoImproveWindow',
        'kktPostBestPatienceMinIter',
        'kktPostBestPatienceWindow'
      ];
      const hasExplicitKktAutoStopConfig = kktAutoStopConfigKeys.some((key) => opts?.[key] != null);
      const kktAutoStopEnabled = opts?.kktAutoStop === true || hasExplicitKktAutoStopConfig;
      const kktPlateauStopMinIter = Number.isFinite(Number(opts?.kktPlateauStopMinIter))
        ? Math.max(5, Math.floor(Number(opts.kktPlateauStopMinIter)))
        : 45;
      const kktPlateauStopWindow = Number.isFinite(Number(opts?.kktPlateauStopWindow))
        ? Math.max(5, Math.floor(Number(opts.kktPlateauStopWindow)))
        : 45;
      const kktPlateauBestRelImproveEps = Number.isFinite(Number(opts?.kktPlateauBestRelImproveEps))
        ? Math.max(0, Number(opts.kktPlateauBestRelImproveEps))
        : 5e-4;
      const kktPlateauMaxViol = Number.isFinite(Number(opts?.kktPlateauMaxViol))
        ? Math.max(0, Number(opts.kktPlateauMaxViol))
        : 5e-3;
      const kktPlateauViolImproveEps = Number.isFinite(Number(opts?.kktPlateauViolImproveEps))
        ? Math.max(0, Number(opts.kktPlateauViolImproveEps))
        : 1e-3;
      const kktPlateauRelaxedMaxViol = Number.isFinite(Number(opts?.kktPlateauRelaxedMaxViol))
        ? Math.max(0, Number(opts.kktPlateauRelaxedMaxViol))
        : 2e-1;
      const kktPlateauRelaxedMinIter = Number.isFinite(Number(opts?.kktPlateauRelaxedMinIter))
        ? Math.max(kktPlateauStopMinIter, Math.floor(Number(opts.kktPlateauRelaxedMinIter)))
        : Math.max(kktPlateauStopMinIter, 35);
      const kktTailStopMinIter = Number.isFinite(Number(opts?.kktTailStopMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktTailStopMinIter)))
        : 120;
      const kktTailStopWindow = Number.isFinite(Number(opts?.kktTailStopWindow))
        ? Math.max(10, Math.floor(Number(opts.kktTailStopWindow)))
        : 60;
      const kktTailStopBestRelImproveEps = Number.isFinite(Number(opts?.kktTailStopBestRelImproveEps))
        ? Math.max(0, Number(opts.kktTailStopBestRelImproveEps))
        : 3e-4;
      const kktWindowTailStopMinIter = Number.isFinite(Number(opts?.kktWindowTailStopMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktWindowTailStopMinIter)))
        : 60;
      const kktWindowTailStopWindow = Number.isFinite(Number(opts?.kktWindowTailStopWindow))
        ? Math.max(10, Math.floor(Number(opts.kktWindowTailStopWindow)))
        : 20;
      const kktWindowTailStopRelImproveEps = Number.isFinite(Number(opts?.kktWindowTailStopRelImproveEps))
        ? Math.max(0, Number(opts.kktWindowTailStopRelImproveEps))
        : 8e-4;
      const kktWindowTailStopMaxViol = Number.isFinite(Number(opts?.kktWindowTailStopMaxViol))
        ? Math.max(0, Number(opts.kktWindowTailStopMaxViol))
        : 1.0;
      const kktWindowNoGainMinIter = Number.isFinite(Number(opts?.kktWindowNoGainMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktWindowNoGainMinIter)))
        : 110;
      const kktWindowNoGainWindow = Number.isFinite(Number(opts?.kktWindowNoGainWindow))
        ? Math.max(10, Math.floor(Number(opts.kktWindowNoGainWindow)))
        : 50;
      const kktWindowNoGainRelImproveEps = Number.isFinite(Number(opts?.kktWindowNoGainRelImproveEps))
        ? Math.max(0, Number(opts.kktWindowNoGainRelImproveEps))
        : 2e-3;
      const kktWindowNoGainMaxViol = Number.isFinite(Number(opts?.kktWindowNoGainMaxViol))
        ? Math.max(0, Number(opts.kktWindowNoGainMaxViol))
        : 1.0;
      const kktGoodEnoughStopMinIter = Number.isFinite(Number(opts?.kktGoodEnoughStopMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktGoodEnoughStopMinIter)))
        : 90;
      const kktGoodEnoughStopWindow = Number.isFinite(Number(opts?.kktGoodEnoughStopWindow))
        ? Math.max(10, Math.floor(Number(opts.kktGoodEnoughStopWindow)))
        : 35;
      const kktGoodEnoughStopRecentRelImproveEps = Number.isFinite(Number(opts?.kktGoodEnoughStopRecentRelImproveEps))
        ? Math.max(0, Number(opts.kktGoodEnoughStopRecentRelImproveEps))
        : 5e-3;
      const kktGoodEnoughStopMaxViol = Number.isFinite(Number(opts?.kktGoodEnoughStopMaxViol))
        ? Math.max(0, Number(opts.kktGoodEnoughStopMaxViol))
        : 2e-1;
      const kktTailStopMaxViol = Number.isFinite(Number(opts?.kktTailStopMaxViol))
        ? Math.max(0, Number(opts.kktTailStopMaxViol))
        : 1.0;
      const kktStopWhenBestLeqRaw = Number(opts?.kktStopWhenBestLeq);
      const kktStopWhenBestLeq = Number.isFinite(kktStopWhenBestLeqRaw)
        ? kktStopWhenBestLeqRaw
        : null;
      const kktStopWhenBestLeqMinIter = Number.isFinite(Number(opts?.kktStopWhenBestLeqMinIter))
        ? Math.max(0, Math.floor(Number(opts.kktStopWhenBestLeqMinIter)))
        : 0;
      const kktHighViolThreshold = Number.isFinite(Number(opts?.kktHighViolThreshold))
        ? Math.max(0, Number(opts.kktHighViolThreshold))
        : 20;
      const kktHighViolImproveRatio = Number.isFinite(Number(opts?.kktHighViolImproveRatio))
        ? Math.max(0.5, Math.min(0.999, Number(opts.kktHighViolImproveRatio)))
        : 0.95;
      const kktHighViolStallWindow = Number.isFinite(Number(opts?.kktHighViolStallWindow))
        ? Math.max(5, Math.floor(Number(opts.kktHighViolStallWindow)))
        : 20;
      const kktHardIterCap = Number.isFinite(Number(opts?.kktHardIterCap))
        ? Math.max(20, Math.floor(Number(opts.kktHardIterCap)))
        : maxIterations;
      const kktMaxWallMs = Number.isFinite(Number(opts?.kktMaxWallMs))
        ? Math.max(1000, Math.floor(Number(opts.kktMaxWallMs)))
        : Number.POSITIVE_INFINITY;
      const kktNoBestImproveMinIter = Number.isFinite(Number(opts?.kktNoBestImproveMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktNoBestImproveMinIter)))
        : 180;
      const kktNoBestImproveWindow = Number.isFinite(Number(opts?.kktNoBestImproveWindow))
        ? Math.max(10, Math.floor(Number(opts.kktNoBestImproveWindow)))
        : 120;
      const kktNoBestImproveRelEps = Number.isFinite(Number(opts?.kktNoBestImproveRelEps))
        ? Math.max(0, Number(opts.kktNoBestImproveRelEps))
        : 2e-4;
      const kktNoBestImproveMaxViol = Number.isFinite(Number(opts?.kktNoBestImproveMaxViol))
        ? Math.max(0, Number(opts.kktNoBestImproveMaxViol))
        : 20;
      const kktPostBestDivergenceMinIter = Number.isFinite(Number(opts?.kktPostBestDivergenceMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktPostBestDivergenceMinIter)))
        : 45;
      const kktPostBestNoImproveWindow = Number.isFinite(Number(opts?.kktPostBestNoImproveWindow))
        ? Math.max(5, Math.floor(Number(opts.kktPostBestNoImproveWindow)))
        : 16;
      const kktPostBestDivergenceRatio = Number.isFinite(Number(opts?.kktPostBestDivergenceRatio))
        ? Math.max(2, Number(opts.kktPostBestDivergenceRatio))
        : 1.6;
      const kktPostBestDivergenceMaxViol = Number.isFinite(Number(opts?.kktPostBestDivergenceMaxViol))
        ? Math.max(0, Number(opts.kktPostBestDivergenceMaxViol))
        : 25;
      const kktPostBestPatienceMinIter = Number.isFinite(Number(opts?.kktPostBestPatienceMinIter))
        ? Math.max(20, Math.floor(Number(opts.kktPostBestPatienceMinIter)))
        : 38;
      const kktPostBestPatienceWindow = Number.isFinite(Number(opts?.kktPostBestPatienceWindow))
        ? Math.max(5, Math.floor(Number(opts.kktPostBestPatienceWindow)))
        : 16;
      const kktPostBestPatienceMaxViol = Number.isFinite(Number(opts?.kktPostBestPatienceMaxViol))
        ? Math.max(0, Number(opts.kktPostBestPatienceMaxViol))
        : 25;
      const kktPostBestRequiredImprovePct = Number.isFinite(Number(opts?.kktPostBestRequiredImprovePct))
        ? Math.max(0, Number(opts.kktPostBestRequiredImprovePct))
        : 95;
      const kktSoftRestartRejectStreak = Number.isFinite(Number(opts?.kktSoftRestartRejectStreak))
        ? Math.max(4, Math.floor(Number(opts.kktSoftRestartRejectStreak)))
        : 12;
      const kktSoftRestartRejectStreakHighViol = Number.isFinite(Number(opts?.kktSoftRestartRejectStreakHighViol))
        ? Math.max(4, Math.floor(Number(opts.kktSoftRestartRejectStreakHighViol)))
        : 8;
      const kktSoftRestartHighViolThreshold = Number.isFinite(Number(opts?.kktSoftRestartHighViolThreshold))
        ? Math.max(0, Number(opts.kktSoftRestartHighViolThreshold))
        : 40;
      let plateauNoImproveIters = 0;
      let plateauBestRef = bestScore;
      let plateauViolRef = Number.POSITIVE_INFINITY;
      let tailNoImproveIters = 0;
      let tailBestRef = bestScore;
      let windowTailRefIter = 0;
      let windowTailRefBest = bestScore;
      let noBestImproveRef = bestScore;
      let noBestImproveIters = 0;
      let lastBestIter = 0;
      let highViolRef = Number.POSITIVE_INFINITY;
      let highViolStallIters = 0;
      const bestScoreHistory: number[] = [];
      
      // 【追加】LM法と同様に、予測精度に応じて歩幅の上限を伸縮させる適応的トラスト領域
      const kktInitialTrustRegion = Number.isFinite(Number(opts?.kktInitialTrustRegion))
        ? Math.max(0.01, Math.min(2.0, Number(opts.kktInitialTrustRegion)))
        : repairingAperture ? 0.25 : 0.5;
      let trustRegionDeltaEff = kktInitialTrustRegion;
      const powerObjectives = targetConfigIds.length===1 && !multiScenario &&
        residualItems.some(({req})=>isZoneMetric(req?.operand));
      let lastAnalytic = false;
      // One exact local model for a retry at the same point. No ray buffers
      // or surface traces survive a step or leave this optimization call.
      let retryModel: {x:number[]; r:number[]; J:number[][]; H:number[][]|null; analytic:boolean} | null = null;
      let qconStagnationRestartIndex = 0;
      
      // 【重要】Stop後のRun時に現在のシステム状態から再開するため、
      // 現在の設計変数値をcurrentXに読み込む（これがStop→Runで良く収束する理由）
      for (let i = 0; i < varIds.length; i++) {
        if (jointState) {
          const val = getJointCurrentValue(jointState, varIds[i]);
          if (Number.isFinite(val)) currentX[i] = val;
        } else if (activeCfg) {
          const val = getDesignVariableValue(activeCfg, varIds[i]);
          if (Number.isFinite(val)) currentX[i] = val;
        }
      }

      // 初期値が悪いケース向け: AL開始前に軽量な近傍探索で開始点を補正
      // The initial coordinate probes use fixed apertures. They cannot
      // become the saved best design without retracing the stop: a small
      // thickness change can move the limiting rim to another element.
      const kktInitProbeEnabled = !globalRestart && !apertureLimits.length && !hasHeavyAsyncRequirementOperands && opts?.kktInitProbe !== false;
      if (kktInitProbeEnabled && currentX.length > 0) {
        const kktInitProbeMaxVars = Number.isFinite(Number(opts?.kktInitProbeMaxVars))
          ? Math.max(1, Math.floor(Number(opts.kktInitProbeMaxVars)))
          : Math.min(16, currentX.length);
        const kktInitProbeStepScale = Number.isFinite(Number(opts?.kktInitProbeStepScale))
          ? Math.max(0.5, Number(opts.kktInitProbeStepScale))
          : 3.0;
        const kktInitProbePenalty = Number.isFinite(Number(opts?.kktInitProbePenalty))
          ? Math.max(100, Number(opts.kktInitProbePenalty))
          : 10000;

        const evalInitProbeMerit = async (xProbe: number[]) => {
          const s = await evalSQPAtX(xProbe);
          const vv = (s.constraints || []).map(c => Math.max(0, c));
          const viol = Math.sqrt(vv.reduce((acc, v) => acc + v * v, 0));
          const merit = Number(s.objective) + viol * kktInitProbePenalty;
          return {
            merit: Number.isFinite(merit) ? merit : Number.POSITIVE_INFINITY,
            objective: Number(s.objective),
            violation: viol
          };
        };

        const candidateOrder = Array.from({ length: currentX.length }, (_, idx) => ({
          idx,
          scale: Number.isFinite(Number(varScales[idx])) ? Math.abs(Number(varScales[idx])) : 1
        }))
          .sort((a, b) => b.scale - a.scale)
          .slice(0, Math.min(currentX.length, kktInitProbeMaxVars));

        const probeOriginX = currentX.slice();
        let probeBestX = currentX.slice();
        let probeBest = await evalInitProbeMerit(probeBestX);

        for (const item of candidateOrder) {
          const col = item.idx;
          const vObj = { id: varIds[col], key: vars[col]?.key, value: probeBestX[col] };
          let eps = finiteDifferenceStepForVar(vObj) * kktInitProbeStepScale;
          if (!Number.isFinite(eps) || eps <= 0) {
            eps = Math.max(1e-6, Math.abs(probeBestX[col]) * 1e-4);
          }

          for (const dir of [1, -1]) {
            const trial = probeBestX.slice();
            trial[col] += dir * eps;
            trial[col] = clampToBounds(trial)[col];
            if (!Number.isFinite(trial[col]) || trial[col] === probeBestX[col]) continue;
            const trialEval = await evalInitProbeMerit(trial);
            if (trialEval.merit + 1e-12 < probeBest.merit) {
              probeBest = trialEval;
              probeBestX = trial;
            }
          }
        }

        const qconProbeColumns = candidateOrder
          .map(item => item.idx)
          .filter(col => qconVariableFlags[col]);
        if (qconProbeColumns.length > 1 && opts?.kktInitCoupledQconProbe !== false) {
          const qconNaturalScale = Math.max(
            ...qconProbeColumns.map(col => Math.abs(Number(varScales[col])) || 0)
          );
          const qconFdScale = Math.max(
            ...qconProbeColumns.map(col => {
              const variable = { id: varIds[col], key: vars[col]?.key, value: probeOriginX[col] };
              return finiteDifferenceStepForVar(variable);
            })
          );
          const amplitudeCandidates = [
            qconFdScale,
            Math.sqrt(qconFdScale * qconNaturalScale),
            qconNaturalScale,
          ]
            .filter(value => Number.isFinite(value) && value > 0)
            .filter((value, index, values) => values.findIndex(other => Math.abs(other - value) <= value * 1e-12) === index);

          for (let mode = 0; mode < qconProbeColumns.length; mode++) {
            const direction = qconProbeColumns.map((_, order) => (
              Math.cos(Math.PI * (order + 0.5) * mode / qconProbeColumns.length)
            ));
            const directionNorm = Math.max(...direction.map(value => Math.abs(value)), 1e-12);
            for (const amplitude of amplitudeCandidates) {
              for (const sign of [1, -1]) {
                const trial = probeOriginX.slice();
                for (let order = 0; order < qconProbeColumns.length; order++) {
                  const col = qconProbeColumns[order];
                  trial[col] += sign * amplitude * direction[order] / directionNorm;
                }
                const boundedTrial = clampToBounds(trial);
                const trialEval = await evalInitProbeMerit(boundedTrial);
                if (trialEval.merit + 1e-12 < probeBest.merit) {
                  probeBest = trialEval;
                  probeBestX = boundedTrial;
                }
              }
            }
          }
        }

        if (probeBest.merit + 1e-12 < bestMerit) {
          currentX = probeBestX.slice();
          bestX = probeBestX.slice();
          bestScoreXSnapshot = probeBestX.slice();
          bestMerit = probeBest.merit;
          try {
            applyXToDesignState(probeBestX);
            const seededEval = evalCompositeFromRequirementsProfiled();
            if (seededEval) {
              const seededEvalWithSnapshot = snapshotAppliedDesign(seededEval);
              bestEval = seededEvalWithSnapshot;
              bestScore = Number.isFinite(Number(seededEvalWithSnapshot.score)) ? Number(seededEvalWithSnapshot.score) : bestScore;
              recordEval(seededEvalWithSnapshot);
            }
          } catch (_) {}
        }
      }

      // 【Broyden準Newton更新】前回のJacobian、変位dx、残差変化drを保存
      let lastJ: number[][] | null = null;
      let lastX: number[] | null = null;
      let lastR: number[] | null = null;
      let broydenSkipCount = 0;  // Broyden更新を連続で何回使ったか

      // Unified 1-loop: iterate with immediate multiplier updates (SQP-like behavior)
      const kktBroydenMaxSkips = Number.isFinite(Number(opts?.kktBroydenMaxSkips))
        ? Math.max(2, Math.floor(Number(opts.kktBroydenMaxSkips)))
        : 40;
      const kktBroydenMaxRejectStreak = Number.isFinite(Number(opts?.kktBroydenMaxRejectStreak))
        ? Math.max(1, Math.floor(Number(opts.kktBroydenMaxRejectStreak)))
        : 8;
      const kktJacobianRefreshInterval = Number.isFinite(Number(opts?.kktJacobianRefreshInterval))
        ? Math.max(2, Math.floor(Number(opts.kktJacobianRefreshInterval)))
        : 18;
      const kktJacobianMaxReuseWithoutRefresh = Number.isFinite(Number(opts?.kktJacobianMaxReuseWithoutRefresh))
        ? Math.max(1, Math.floor(Number(opts.kktJacobianMaxReuseWithoutRefresh)))
        : 36;
      const kktJacobianRejectRefreshInterval = Number.isFinite(Number(opts?.kktJacobianRejectRefreshInterval))
        ? Math.max(2, Math.floor(Number(opts.kktJacobianRejectRefreshInterval)))
        : 10;
      const kktForceRefreshOnRejectStreak = Number.isFinite(Number(opts?.kktForceRefreshOnRejectStreak))
        ? Math.max(2, Math.floor(Number(opts.kktForceRefreshOnRejectStreak)))
        : 8;
      const kktJacobianFullRefreshInterval = Number.isFinite(Number(opts?.kktJacobianFullRefreshInterval))
        ? Math.max(8, Math.floor(Number(opts.kktJacobianFullRefreshInterval)))
        : 24;
      const kktJacobianPoorModelRho = Number.isFinite(Number(opts?.kktJacobianPoorModelRho))
        ? Math.max(0, Number(opts.kktJacobianPoorModelRho))
        : 0.02;
      const kktJacobianPoorModelRelImprove = Number.isFinite(Number(opts?.kktJacobianPoorModelRelImprove))
        ? Math.max(0, Number(opts.kktJacobianPoorModelRelImprove))
        : 2e-4;
      const kktJacobianPoorModelStreakForRefresh = Number.isFinite(Number(opts?.kktJacobianPoorModelStreakForRefresh))
        ? Math.max(1, Math.floor(Number(opts.kktJacobianPoorModelStreakForRefresh)))
        : 3;
      const kktSqpScoreProbeRejectStreak = Number.isFinite(Number(opts?.kktSqpScoreProbeRejectStreak))
        ? Math.max(1, Math.floor(Number(opts.kktSqpScoreProbeRejectStreak)))
        : 1;
      const kktSqpScoreProbeMaxIter = Number.isFinite(Number(opts?.kktSqpScoreProbeMaxIter))
        ? Math.max(0, Math.floor(Number(opts.kktSqpScoreProbeMaxIter)))
        : 10;
      const kktSqpScoreProbeMinViolation = Number.isFinite(Number(opts?.kktSqpScoreProbeMinViolation))
        ? Math.max(0, Number(opts.kktSqpScoreProbeMinViolation))
        : 0.02;
      const kktSqpScoreProbeMaxVariables = Number.isFinite(Number(opts?.kktSqpScoreProbeMaxVariables))
        ? Math.max(1, Math.floor(Number(opts.kktSqpScoreProbeMaxVariables)))
        : 12;
      const kktSqpScoreProbeMinColumns = Number.isFinite(Number(opts?.kktSqpScoreProbeMinColumns))
        ? Math.max(1, Math.floor(Number(opts.kktSqpScoreProbeMinColumns)))
        : 2;
      const kktSqpScoreProbeEarlyExitDxRatio = Number.isFinite(Number(opts?.kktSqpScoreProbeEarlyExitDxRatio))
        ? Math.max(0, Math.min(1, Number(opts.kktSqpScoreProbeEarlyExitDxRatio)))
        : 0.35;
      const kktSqpScoreProbeEarlyAcceptRelImprove = Number.isFinite(Number(opts?.kktSqpScoreProbeEarlyAcceptRelImprove))
        ? Math.max(0, Number(opts.kktSqpScoreProbeEarlyAcceptRelImprove))
        : 0.002;
      const kktSqpScoreProbeAutoCap = opts?.kktSqpScoreProbeAutoCap !== false;
      const kktSqpLookaheadRejectStreakLimit = Number.isFinite(Number(opts?.kktSqpLookaheadRejectStreakLimit))
        ? Math.max(0, Math.floor(Number(opts.kktSqpLookaheadRejectStreakLimit)))
        : 0;
      const kktStrictRefineTailStartIter = Number.isFinite(Number(opts?.kktStrictRefineTailStartIter))
        ? Math.max(0, Math.floor(Number(opts.kktStrictRefineTailStartIter)))
        : 8;
      const kktStrictRefineTailMaxViolation = Number.isFinite(Number(opts?.kktStrictRefineTailMaxViolation))
        ? Math.max(0, Number(opts.kktStrictRefineTailMaxViolation))
        : 1.0;
      const kktStrictRefineTailRejectStreak = Number.isFinite(Number(opts?.kktStrictRefineTailRejectStreak))
        ? Math.max(0, Math.floor(Number(opts.kktStrictRefineTailRejectStreak)))
        : 1;
      let jacobianReuseSinceRefresh = 0;
      let forceJacobianRefreshNextIter = false;
      let poorModelStreak = 0;
      let sqpBfgsHessian: number[][] | null = null;
      let sqpBfgsPreviousX: number[] | null = null;
      let sqpBfgsPreviousObjectiveGradient: number[] | null = null;
      let sqpBfgsPreviousConstraintJacobian: number[][] | null = null;
      let sqpBfgsUpdatePending = false;
      const resetSqpBfgsState = () => {
        sqpBfgsHessian = null;
        sqpBfgsPreviousX = null;
        sqpBfgsPreviousObjectiveGradient = null;
        sqpBfgsPreviousConstraintJacobian = null;
        sqpBfgsUpdatePending = false;
      };

      // Keep the existing fixed-geometry search during SQP. Only try coupled
      // glass and radius changes once, starting from its best accepted design.
      const inexpensiveLimits = residualItems.filter(it => isRequirementLimit(it.req));
      const canScreenGlass = !hasArithmetic && inexpensiveLimits.length > 0 &&
        inexpensiveLimits.every(({req}) => primaryMetricKeys.includes(req.operand)
          || Object.prototype.hasOwnProperty.call(dimensionOperations,req.operand) || req.operand === 'DIST');
      const canBoundGlass = glassProjection && !pooledRows && !escapeCount && spotGroups.length>0 &&
        residualItems.some(it=>it.req.operand==='TA_RMS_UM');
      const measureGlass = async (x, incumbent) => {
        bumpOptimizerProfileCount('kktGlassEvaluations');
        // compareEval always prefers feasibility, then squared violation.
        // Only skip the heavy objectives when no score could win. A tie
        // still requires the complete measurement and all field conditions.
        if (incumbent && canScreenGlass) {
          if (glassProjection && incumbent.feasible && enforceRequiredLimits) {
            const rows=buildNativeCandidateRows(x)?.[limitConfig];
            if (rows && violatesGlassPower(inexpensiveLimits,limitConfig,
                req=>window.meritFunctionEditor.surfaceFirstOrder(req,rows))) {
              countKkt('glassPowerRejections');
              countKkt('kktGlassLimitRejections');
              return null;
            }
          }
          const limits = kktEvaluationToComposite(await evalSQPAtXUncached(
            x, null, {constraintsOnly:true, forceFullOperandEval:true}));
          if (!limits.feasible && (incumbent.feasible ||
            limits.violationScore > incumbent.violationScore + 1e-12)) {
            bumpOptimizerProfileCount('kktGlassLimitRejections');
            return null;
          }
        }
        const glassCeiling = canBoundGlass && incumbent?.feasible && Number.isFinite(incumbent.score)
          ? incumbent.score + 1e-10*Math.max(1,Math.abs(incumbent.score)) : undefined;
        const trial = await evalSQPAtXUncached(x, null, {forceFullOperandEval:true,glassCeiling});
        if (!trial) return null;
        countKkt('glassFullEvaluations');
        return kktEvaluationToComposite(trial);
      };
      const evaluateGlassAtBest = async (id:string, from:string, to:string, incumbent) => {
        const {configId,baseId} = parseJointVariableId(id);
        const cfgId = String(configId || activeConfigId);
        const param = findPrescriptionParameter({opticalSubsystems:groupsByConfigId[cfgId]},baseId);
        const group = param?.group;
        const seed = group && param.row ? glassRadiusSeed(group,group.rows.indexOf(param.row),from,to,bestScoreXSnapshot,row => {
          const owner = prescriptionRowOwner(group.id,surfaceIdentity(row));
          return varIds.findIndex(key => {
            const variable = parseJointVariableId(key);
            return variable.baseId === owner+'.radius' && (!variable.configId || variable.configId === cfgId);
          });
        }) : bestScoreXSnapshot;
        const bounded = clampToBounds(seed);
        const projectionStarted = nowMs();
        // Bind the new media and validate the numerical train once per
        // glass. Do not differentiate a missing chief ray's penalty.
        const start = glassProjection && allowLimits
          ? await traceableGlassSeed(bounded,bestScoreXSnapshot,
              async x=>(await projectLimits(x,true)).length>0)
          : bounded;
        if (start && start!==bounded) countKkt('glassSeedRecoveries');
        const projected = start && kktRequirementIneqCount
          ? await restoreSqpFeasibility(start, null, trustScales, varBounds,
              // Rebind the numerical train before restoring a different glass.
              glassProjection || (dynamicEdges && trialLimits) ? projectLimits : async candidate =>
                (await evalSQPAtXUncached(candidate, null, {constraintsOnly:true, forceFullOperandEval:true})).constraints,
              exactEqualityStarts)
          : start;
        countKkt('glassProjectionCalls');
        countKkt('glassProjectionMs', nowMs() - projectionStarted);
        const glassX = discrete ? discrete.project(projected ?? bestScoreXSnapshot) : projected ?? bestScoreXSnapshot;
        const trial = await measureGlass(glassX, incumbent);
        return trial ? { ...trial, glassX } : null;
      };

      const kktLimit = kktAutoStopEnabled ? Math.min(maxIterations, kktHardIterCap) : maxIterations;
      for (const {index: iter, run} of iterations(Core, kktLimit, shouldStopKKT, () => nowMs() - t0,
        kktAutoStopEnabled ? kktMaxWallMs : Infinity)) {
        if (run) bumpOptimizerProfileCount('rustIterations');
        completedIterations = iter + 1;
        const __iterT0 = nowMs();
        let postEvalCached: any = null;
        let samplingTransitionEval: any = null;
        // 【高速化】受理時に評価した composite を反復末尾の進捗評価で再利用するためのキャッシュ。
        // 設計変数が変化する経路（stagnation auto-restart）では null に戻して無効化する。
        let iterAcceptedCompositeEval: any = null;
        let publishedBeforeGlass = false;
        try {
          await maybeYieldKktCpu();
          if (shouldStopKKT()) {
            break;
          }

          const desiredSpotRayCount = adaptiveSpotRayCountAtIteration(spotSamplingPlan, iter);
          if (desiredSpotRayCount !== activeSpotRayCount) {
            activeSpotRayCount = desiredSpotRayCount;
            try {
              const fastMode = (globalThis as any).__cooptMeritFastMode;
              if (fastMode && typeof fastMode === 'object') {
                fastMode.spotRayCount = activeSpotRayCount;
                fastMode.spotAnnularRingCount = activeSpotAnnularRingCount();
              }
            } catch (_) {}

            lastJ = null;
            lastX = null;
            lastR = null;
            broydenSkipCount = 0;
            jacobianReuseSinceRefresh = 0;
            forceJacobianRefreshNextIter = true;
            poorModelStreak = 0;
            resetSqpBfgsState();
            kktRejectStreak = 0;
            nonmonotoneAcceptStreak = 0;
            trustRegionDeltaEff = kktInitialTrustRegion;
            lambdaVec = [];

            bestFeasibleEval = null;
            bestInfeasibleEval = null;
            bestScoreEval = null;
            bestScoreBlocksSnapshot = null;
            applyXToDesignState(currentX);
            samplingTransitionEval = await evalSQPAtX(currentX);
            const rebasedEval = snapshotAppliedDesign(kktEvaluationToComposite(samplingTransitionEval));
            recordEval(rebasedEval);
            bestX = currentX.slice();
            bestScoreXSnapshot = currentX.slice();
            bestScore = Number.isFinite(Number(rebasedEval?.score))
              ? Number(rebasedEval.score)
              : Number.POSITIVE_INFINITY;
            bestEval = rebasedEval;
            lastAcceptedScore = bestScore;
            const rebasedConstraints = (samplingTransitionEval?.constraints || []).map(c => Math.max(0, Number(c) || 0));
            const rebasedViolation = Math.sqrt(rebasedConstraints.reduce((acc, value) => acc + value * value, 0));
            const rebasedObjective = Number(samplingTransitionEval?.objective);
            bestMerit = (Number.isFinite(rebasedObjective) ? rebasedObjective : Number.POSITIVE_INFINITY)
              + rebasedViolation * 10000;
            lastMaxViol = Number.POSITIVE_INFINITY;
            violStagnationIter = 0;
            prevConvCost = Number.POSITIVE_INFINITY;
            feasibleConvStreak = 0;
            stagnationIter = 0;
            plateauNoImproveIters = 0;
            plateauBestRef = bestScore;
            plateauViolRef = Number.POSITIVE_INFINITY;
            tailNoImproveIters = 0;
            tailBestRef = bestScore;
            windowTailRefIter = iter;
            windowTailRefBest = bestScore;
            noBestImproveRef = bestScore;
            noBestImproveIters = 0;
            lastBestIter = iter;
            highViolRef = Number.POSITIVE_INFINITY;
            highViolStallIters = 0;
            bestScoreHistory.length = 0;
          }

        // Check current feasibility
        const preEval = samplingTransitionEval || await evalSQPAtX(currentX);
        const preFeasible = preEval.feasible || (preEval.constraints || []).every(c => c <= 1e-3);
        
        // 【追加】現在の最大制約違反を計算（適応的beta用）
        const currentConstraints = preEval.constraints || [];
        const currentMaxViol = currentConstraints.length > 0 
          ? Math.max(0, ...currentConstraints) 
          : 0;

        const periodicFullSweepDue = (iter % kktPeriodicFullSweepEvery) === 0;
        kktForceFullOperandSweep = periodicFullSweepDue;
        if (periodicFullSweepDue) {
          kktPriorityOperandKeys = new Set<string>();
        } else {
          const sortedPriorityKeys = Array.from(kktOperandPriorityScores.entries())
            .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
            .slice(0, kktPriorityOperandTopK)
            .map(([key]) => key);
          kktPriorityOperandKeys = new Set<string>(sortedPriorityKeys);
        }
        if (__profile?.counts) {
          if (periodicFullSweepDue) {
            __profile.counts.kktPriorityFullSweeps = (Number(__profile.counts.kktPriorityFullSweeps) || 0) + 1;
          } else {
            __profile.counts.kktPrioritySelectiveSweeps = (Number(__profile.counts.kktPrioritySelectiveSweeps) || 0) + 1;
            __profile.counts.kktPriorityOperandKeys = (Number(__profile.counts.kktPriorityOperandKeys) || 0) + kktPriorityOperandKeys.size;
          }
        }

        // --- 1. Compute residuals and Jacobian ---
        const aug0 = await evalAugmentedResiduals(currentX, lambdaVec, mu, currentMaxViol);
        const r0 = aug0.residuals;
        const cost0 = useKktSqp || projectedAl
          ? evaluateSqpFilterMerit(preEval, mu)
          : 0.5 * r0.reduce((acc, v) => acc + v * v, 0);
        const score0 = Number.isFinite(Number(preEval.requirementScore)) ? Number(preEval.requirementScore) : objectiveForKKT(currentX);
        if (!Number.isFinite(cost0)) break;
        if (useKktSqp && powerObjectives && !escapeMinima.length && score0===0 &&
            !currentConstraints.length && r0.length && r0.every(value=>value===0)) break;

        const n = currentX.length;
        const m = r0.length;
        
        // 【Broyden準Newton更新】条件：前回のデータがある、連続6回未満、ステップが十分に受け入れられている
        // 【修正】連続適用回数を増やし、積極的にヤコビアン計算をスキップする
        const hasReusableJacobian = !!(lastJ && lastJ[0] && lastJ[0].length === n);
        const prevJ = hasReusableJacobian ? lastJ : null;
        const prevX = Array.isArray(lastX) ? lastX : null;
        const prevR = Array.isArray(lastR) ? lastR : null;
        const canUseBroyden = !!(prevJ && prevX && prevR &&
                  prevX.length === n && prevR.length === m &&
                  broydenSkipCount < kktBroydenMaxSkips &&
                  kktRejectStreak < kktBroydenMaxRejectStreak);

        const jacobianRefreshMaxCols = Number.isFinite(Number(opts?.kktJacobianRefreshMaxCols))
          ? Math.max(1, Math.floor(Number(opts.kktJacobianRefreshMaxCols)))
          : Math.max(3, Math.floor(n / 5));
        const reuseDue = jacobianReuseSinceRefresh >= kktJacobianMaxReuseWithoutRefresh;
        // The feasibility projection needs fresh normals after a nonlinear correction.
        // The full AD pass is cheaper than even a partial set of finite differences.
        // Refresh the pupil and constraint derivatives after every accepted step.
        const mode = lastAnalytic || (projectedAl && currentConstraints.length) ? 0 : run?.jacobian_mode(hasReusableJacobian, canUseBroyden, forceJacobianRefreshNextIter,
          kktJacobianRefreshInterval, kktJacobianFullRefreshInterval, reuseDue,
          kktRejectStreak, kktJacobianRejectRefreshInterval) ?? (() => {
          if (!hasReusableJacobian) return 0;
          if (forceJacobianRefreshNextIter || iter % kktJacobianRefreshInterval === 0 || reuseDue ||
              (kktRejectStreak > 0 && kktRejectStreak % kktJacobianRejectRefreshInterval === 0)) {
            return iter > 0 && iter % kktJacobianFullRefreshInterval === 0 ? 0 : 1;
          }
          return canUseBroyden ? 3 : 2;
        })();
        let J: number[][] | null = null;
        let rayNormal: number[][] | null = null;
        let powerAd = false;
        let center: {residuals:number[]; jacobian:number[][]}|undefined;
        let zoneModel: ReturnType<typeof zoneProfileModel>;
        const refineFans = dynamicEdges && kktRejectStreak>0 && residualItems.some(it=>it.req.operand==='TA_RMS_UM');
        const retry = refineFans && kktRejectStreak===1 ? null : retryModel;
        if (retry && kktRejectStreak > 0 && !samplingTransitionEval &&
            retry.x.length === n && retry.r.length === m &&
            currentX.every((v,i)=>v === retry.x[i]) && r0.every((v,i)=>v === retry.r[i])) {
          J = retry.J;
          rayNormal = retry.H;
          lastAnalytic = retry.analytic;
          bumpOptimizerProfileCount(lastAnalytic ? 'kktAdRetryReuses' : 'kktFdRetryReuses');
        }
        retryModel = null;
        if (!J && mode === 3 && prevJ && prevX && prevR) {
          const dx = currentX.map((v,i)=>v-prevX[i]);
          const dr = r0.map((v,i)=>v-prevR[i]);
          const flat = Core?.broyden(Float64Array.from(prevJ.flat()), Float64Array.from(dx), Float64Array.from(dr));
          if (flat?.length === m * n && flat.length) {
            J = Array.from({length:m}, (_,i)=>Array.from(flat.subarray(i*n, (i+1)*n)));
            bumpOptimizerProfileCount('rustBroydenUpdates');
          } else if (!Core) {
            const norm = dx.reduce((sum,v)=>sum+v*v,0);
            if (norm > 1e-18) J = prevJ.map((row,i)=>{
              const error = dr[i] - row.reduce((sum,a,j)=>sum+a*dx[j],0);
              return row.map((a,j)=>a+error*dx[j]/norm);
            });
          }
        }
        if (J) {
          if (!rayNormal) broydenSkipCount++;
        } else {
          const baseCount = aug0.base?.residuals?.length || 0;
          if (mode >= 2 && prevJ) {
            J = prevJ.map(row => row.slice());
            jacobianReuseSinceRefresh++;
            bumpOptimizerProfileCount('kktJacobianReuseCalls');
          } else {
            lastAnalytic = false;
            const surfaceAd = commonSpots && targetConfigIds.length===1 && !multiScenario && spotGroups.length>0;
            // Without signed limits AL-GN has exactly the same residual rows.
            // No multiplier or penalty transform is needed in that case.
            if ((useKktSqp || projectedAl || !currentConstraints.length) && opts?.kktUseAutoDiff !== false
                && (powerObjectives || surfaceAd || (sqpSpotPool && !sqpSpotPool.closed))) {
              const t = nowMs();
              let reason = 'error';
              const pool = sqpSpotPool?.closed ? null : sqpSpotPool;
              const cancel = pool ? setInterval(() => { if (shouldStopKKT() && !pool.closed) pool.dispose('stop'); }, 50) : undefined;
              try {
                syncTrialMedia();
                const opticalRowCount=baseCount-escapeCount;
                const opticalR=escapeCount ? r0.slice(0,opticalRowCount).concat(r0.slice(baseCount)) : r0;
                const result = await spotJacobian({
                  vars, x: currentX, config: String(targetConfigIds[0]), project: buildNativeCandidateRows,
                  items: residualItems, groups: spotGroups, pool, editor: window.meritFunctionEditor,
                  refineFans, r0:opticalR, limit: isRequirementLimit, steps: () => boundedSqpSteps(currentX), checkpoint,
                  otherBatch:async (points,rows)=>{
                    if (!trialLimits || rows.length!==directLimits.length || rows.some((row,i)=>row!==directLimits[i])) return null;
                    await checkpoint();
                    const batch=trialLimits.batch(points,true);
                    if (batch) bumpOptimizerProfileCount('kktScalarProbes',batch.filter(Boolean).length);
                    return batch;
                  },
                  otherRows: targetConfigIds.length===1 && !multiScenario
                    ? async (point,rows,refine=false,formulaInputs)=>{
                        // Reuse only the verified mapping of the same hard rows.
                        // Never reuse a value between two projected prescriptions.
                        if (trialLimits && rows.length===directLimits.length && rows.every((row,i)=>row===directLimits[i])) {
                          await checkpoint();
                          const vector=await trialLimits(point,true);
                          if (vector?.length) {
                            bumpOptimizerProfileCount('kktScalarProbes');
                            return vector;
                          }
                        }
                        let seeded:Map<string,number> | null = null;
                        if (refine) {
                          await checkpoint();
                          const train=buildNativeCandidateRows(point)?.[limitConfig];
                          if (!train) return [];
                          const fans=rows.filter(it=>it.req.operand==='TA_RMS_UM');
                          const values=await window.meritFunctionEditor.calculateTransverseAberrationRmsBatchViaNativeAsync(
                            fans.map(it=>({...it.req,configId:limitConfig})), undefined, checkpoint, train);
                          if (!values || values.length!==fans.length || !values.every(Number.isFinite)) {
                            countKkt('kktTaRefinementMisses');
                            return [];
                          }
                          seeded=new Map(fans.map((it,i)=>[optimizerOperandCacheKey(it),values[i]]));
                          countKkt('kktTaRefinedColumns');
                        }
                        const scalar=await evalSQPAtXUncached(point,seeded,{nonSpotRows:rows,formulaInputs,forceFullOperandEval:true});
                        return scalar.residuals.concat(scalar.constraints);
                      } : undefined,
                });
                if (!commonSpots && pool && (result.subsetReason ?? result.reason)==='nominal-mismatch') {
                  pool.dispose();
                  countKkt('spotLaunchMismatches');
                }
                if (result.jacobian) {
                  J = result.jacobian;
                  rayNormal = result.normal ?? null;
                  if (escapeCount) {
                    const grad=escapeJacobian(currentX);
                    J.splice(opticalRowCount,0,...grad);
                    // The optical block may use signed rays for JᵀJ. Add
                    // only the missing rank-one Gaussian terms to that block.
                    if (rayNormal) for (const row of grad) for(let i=0;i<n;i++)
                      for(let j=0;j<n;j++) rayNormal[i][j]+=row[i]*row[j];
                  }
                  lastAnalytic = true;
                  // A mixed scalar model still needs the ordinary damping
                  // and lookahead. Reserve the power step for optical-only AD.
                  powerAd = !!result.adPowerRows && !result.fdScalarRows;
                  if (!kktRejectStreak) {
                    center = result.center;
                    if (result.adPowerRows) {
                      // Preserve the existing centre-of-band model for the
                      // other power equalities, including paraxial defocus.
                      const root=center?.residuals.length===baseCount ? center : undefined;
                      zoneModel=zoneProfileModel(residualItems,result.values,
                        root?.jacobian??J,root?.residuals??r0,baseCount,opticalRowCount);
                      if (zoneModel) {
                        rayNormal=null;
                        bumpOptimizerProfileCount('zoneProfileSteps');
                      }
                    }
                  }
                  if (result.adPowerRows) bumpOptimizerProfileCount('kktAdPowerRows',result.adPowerRows);
                  jacobianColumnSupports = buildSupportsFromJacobian(J, m, n, kktFdSupportThreshold);
                  bumpOptimizerProfileCount('kktAdJacobianCalls');
                  bumpOptimizerProfileCount('kktAdColumns', n);
                  bumpOptimizerProfileCount('kktAdSpotRows', result.adSpotRows);
                  bumpOptimizerProfileCount('kktFdSpotRows', result.fdSpotRows);
                  if (result.fdDistortionRows) bumpOptimizerProfileCount('kktFdDistortionRows', result.fdDistortionRows);
                  if (result.fdScalarRows) bumpOptimizerProfileCount('kktScalarFdRows',result.fdScalarRows);
                  if (result.fdSpotRows || result.fdDistortionRows || result.fdScalarRows) bumpOptimizerProfileCount('kktMixedJacobianCalls');
                  if (surfaceAd) bumpOptimizerProfileCount('kktAdSurfaceRows', result.adSpotRows);
                  else if (result.adSpotRows && pool && !pool.native) bumpOptimizerProfileCount('kktAdWasmJobs', spotGroups.length);
                } else {
                  reason = result.reason || 'unavailable';
                }
              } catch (error) {
                if (shouldStopKKT()) throw Object.assign(new Error('stop'), { __cooptStop: true });
                reason = 'kernel';
                if (__profile) __profile.adKernelError = String(error instanceof Error ? error.message : error);
              } finally {
                clearInterval(cancel);
                bumpOptimizerProfileCount('kktAdJacobianMs', nowMs() - t);
                if (!J) {
                  bumpOptimizerProfileCount('kktAdFallbacks');
                  if (__profile) __profile.adFallbackReason = reason;
                }
              }
              if (shouldStopKKT()) throw Object.assign(new Error('stop'), { __cooptStop: true });
            }
            if (!J) J = mode === 1 && prevJ
              ? await finiteDiffJacobianPartial(currentX, r0, lambdaVec, mu, currentMaxViol, prevJ,
                  pickJacobianRefreshColumns(currentX, prevX, jacobianRefreshMaxCols), baseCount)
              : await finiteDiffJacobian(currentX, r0, lambdaVec, mu, currentMaxViol, baseCount);
            jacobianReuseSinceRefresh = 0;
            if (hasReusableJacobian) forceJacobianRefreshNextIter = false;
          }
          broydenSkipCount = 0;
          lastJ = J;
        }
        
        J = sanitizeJacobianRows(J, m, n);
        const hardConstraintRows = enforceRequiredLimits ? J.slice(aug0.base.residuals.length) : [];

        // Save current state for next Broyden update
        lastX = currentX.slice();
        lastR = r0.slice();
        
        const useWasmPilotOptimizer = opts?.kktUseWasmPilotOptimizer !== false;
        let dx: number[] | null = null;
        let predictedReductionPilot = Number.NaN;
        let sqpActiveConstraintIndices: number[] = [];
        let sqpCandidateMultipliers: number[] | null = null;
        let sqpModelHessian: number[][] | null = null;
        let sqpModelGradient: number[] | null = null;
        // An exact Jacobian of the power operands also supplies a fresh
        // Gauss-Newton model, including the physical area of moving zones.
        const freshModel = !!rayNormal || powerAd;
        const useBfgs = kktSqpUseBfgs && (!freshModel || opts?.kktSqpUseBfgs === true);

        if (useKktSqp) {
          const objectiveRowCount = Math.max(0, Math.min(m, Number(aug0.baseResidualCount) || 0));
          const interior = zoneModel ?? (center?.residuals.length===objectiveRowCount ? center : undefined);
          const objectiveJacobian = interior?.jacobian ?? J.slice(0, objectiveRowCount);
          const objectiveResiduals = interior?.residuals ?? r0.slice(0, objectiveRowCount);
          const { A: scalarHessian, g: gradient } = buildNormalEquationsWithOptionalWasm(
            objectiveJacobian, objectiveResiduals, objectiveResiduals.length, n);
          const hessian=rayNormal ?? scalarHessian;
          if (rayNormal) bumpOptimizerProfileCount('kktAdRayNormalCalls');

          const constraints = Array.isArray(aug0.base?.constraints) ? aug0.base.constraints : [];
          const activeTolerance = Number.isFinite(Number(opts?.kktSqpActiveTolerance))
            ? Math.max(0, Number(opts.kktSqpActiveTolerance))
            : 1e-5;
          const violatedConstraintCount = constraints.reduce(
            (count, value) => count + (Number(value) > activeTolerance ? 1 : 0),
            0
          );
          const useElasticRestorationStep = violatedConstraintCount > n;
          sqpActiveConstraintIndices = constraints
            .map((value, index) => ({ index, value: Number(value) || 0, multiplier: Math.max(0, Number(lambdaVec?.[index]) || 0) }))
            .filter(item => !useElasticRestorationStep && (item.value >= -activeTolerance
              || (!enforceRequiredLimits && item.multiplier > 1e-10)))
            .filter(item => {
              const other = oppositeEqualityLimit.get(item.index);
              return other === undefined || item.value > constraints[other]
                || (item.value === constraints[other] && item.index < other);
            })
            .sort((a, b) => b.value - a.value)
            .slice(0, n)
            .map(item => item.index);

          const constraintJacobian = sqpActiveConstraintIndices.map(index =>
            J[objectiveRowCount + index]?.slice() || new Array(n).fill(0)
          );
          const constraintValues = sqpActiveConstraintIndices.map(index => Number(constraints[index]) || 0);
          const lagrangianGradient = gradient.slice();
          for (let constraintIndex = 0; constraintIndex < constraints.length; constraintIndex++) {
            const multiplier = Math.max(0, Number(lambdaVec?.[constraintIndex]) || 0);
            const jacobianRow = J[objectiveRowCount + constraintIndex] || [];
            for (let col = 0; col < n; col++) {
              lagrangianGradient[col] += multiplier * (Number(jacobianRow[col]) || 0);
            }
          }

          if (useBfgs) {
            const canApplyBfgsUpdate = sqpBfgsUpdatePending
              && sqpBfgsHessian?.length === n
              && sqpBfgsPreviousX?.length === n
              && sqpBfgsPreviousObjectiveGradient?.length === n
              && Array.isArray(sqpBfgsPreviousConstraintJacobian);
            if (canApplyBfgsUpdate) {
              const previousLagrangianGradient = sqpBfgsPreviousObjectiveGradient!.slice();
              for (let constraintIndex = 0; constraintIndex < constraints.length; constraintIndex++) {
                const multiplier = Math.max(0, Number(lambdaVec?.[constraintIndex]) || 0);
                const previousJacobianRow = sqpBfgsPreviousConstraintJacobian![constraintIndex] || [];
                for (let col = 0; col < n; col++) {
                  previousLagrangianGradient[col] += multiplier * (Number(previousJacobianRow[col]) || 0);
                }
              }
              const step = currentX.map((value, index) => value - Number(sqpBfgsPreviousX?.[index]));
              const gradientDelta = lagrangianGradient.map((value, index) => (
                value - Number(previousLagrangianGradient[index])
              ));
              const updatedHessian = updatePowellDampedBfgs(sqpBfgsHessian!, step, gradientDelta);
              if (updatedHessian) {
                const normalizedScore = Number.isFinite(score0) && Number.isFinite(initialScore) && Math.abs(initialScore) > 1e-12
                  ? Math.max(0, Math.min(1, Math.abs(score0) / Math.abs(initialScore)))
                  : 1;
                const effectiveBfgsBlend = kktSqpBfgsAdaptiveBlend
                  ? (normalizedScore <= kktSqpBfgsConservativeScoreRatio
                    ? kktSqpBfgsMinBlend
                    : kktSqpBfgsBlend)
                  : kktSqpBfgsBlend;
                sqpBfgsHessian = updatedHessian.map((row, rowIndex) => row.map((value, colIndex) => (
                  effectiveBfgsBlend * value
                  + (1 - effectiveBfgsBlend) * hessian[rowIndex][colIndex]
                )));
              }
            } else {
              sqpBfgsHessian = hessian.map(row => row.slice());
            }
            sqpBfgsPreviousX = currentX.slice();
            sqpBfgsPreviousObjectiveGradient = gradient.slice();
            sqpBfgsPreviousConstraintJacobian = constraints.map((_, constraintIndex) => (
              J[objectiveRowCount + constraintIndex]?.slice() || new Array(n).fill(0)
            ));
            sqpBfgsUpdatePending = false;
          }

          const model = useBfgs && sqpBfgsHessian
            ? sqpBfgsHessian
            : hessian;
          lmDampHessianScale = sqpHessianDiagonalScale(model);
          // Match damping to the scale of J^T J on the very first solve, too.
          if (iter === 0 && opts?.kktSqpInitialDamping == null) {
            lmDamp = initializeAdaptiveSqpDamping(lmDamp, lmDampHessianScale, lmTau).damping;
          }
          sqpModelHessian = model;
          sqpModelGradient = gradient;
          // A single damping based on curvature's diagonal can freeze all the
          // lengths. Regularize in units of the column norms instead. Retain
          // the undamped matrix for the predicted reduction.
          const scaleDamping = freshModel && opts?.kktSqpInitialDamping == null;
          const qpHessian = scaleDamping
            ? withColumnDamping(model, lmDamp, lmDampHessianScale)
            : model;
          const qpDamping = scaleDamping ? 1e-12 : Math.max(1e-12, lmDamp);
          // A multiplier from the previous point cannot keep a now slack bound
          // active. In particular, the two sides of an EFL interval are dependent.
          const inactiveLimits = enforceRequiredLimits && !useElasticRestorationStep
            ? constraints.flatMap((offset, i) => offset < -activeTolerance && !sqpActiveConstraintIndices.includes(i)
              ? [{ row: J[objectiveRowCount + i], offset }] : [])
            : [];
          const boxStep = rustBoxStep(Core, currentX, varBounds, qpHessian, gradient,
            constraintJacobian, constraintValues, inactiveLimits, qpDamping);
          if (boxStep) bumpOptimizerProfileCount('rustBoxSteps');
          const qpResult = boxStep ?? solveBoxSqpStep(currentX, varBounds, constraintJacobian, constraintValues, inactiveLimits,
            (rows, offsets) => {
              let qpResult = rows.length > 0
                ? solveQpSubproblemKktEqualityWasm(qpHessian, gradient, rows, offsets, qpDamping)
                : solveQpSubproblemUnconstrainedWasm(qpHessian, gradient, qpDamping);

              if (!qpResult) {
                const constraintCount = rows.length;
                const systemSize = n + constraintCount;
                const kktMatrix = Array.from({ length: systemSize }, () => Array(systemSize).fill(0));
                const rhs = new Array(systemSize).fill(0);
                for (let row = 0; row < n; row++) {
                  rhs[row] = -gradient[row];
                  for (let col = 0; col < n; col++) {
                    kktMatrix[row][col] = qpHessian[row][col] + (row === col ? qpDamping : 0);
                  }
                  for (let active = 0; active < constraintCount; active++) {
                    kktMatrix[row][n + active] = Number(rows[active]?.[row]) || 0;
                  }
                }
                for (let active = 0; active < constraintCount; active++) {
                  rhs[n + active] = -offsets[active];
                  for (let col = 0; col < n; col++) {
                    kktMatrix[n + active][col] = Number(rows[active]?.[col]) || 0;
                  }
                }
                const solution = solveLinearSystemWithOptionalWasm(kktMatrix, rhs, false);
                if (Array.isArray(solution) && solution.length === systemSize) {
                  const fallbackDx = solution.slice(0, n);
                  let modelChange = 0;
                  for (let row = 0; row < n; row++) {
                    modelChange += gradient[row] * fallbackDx[row];
                    for (let col = 0; col < n; col++) {
                      modelChange += 0.5 * fallbackDx[row] * model[row][col] * fallbackDx[col];
                    }
                  }
                  qpResult = { dx: fallbackDx, predictedReduction: -modelChange };
                }
              }
              return qpResult;
            });

          if (qpResult && Array.isArray(qpResult.dx) && qpResult.dx.length === n) {
            dx = qpResult.dx.slice();
            predictedReductionPilot = Number(qpResult.predictedReduction);

            sqpCandidateMultipliers = new Array(constraints.length).fill(0);
            if (constraintJacobian.length > 0) {
              const stationarityWithoutMultipliers = new Array(n).fill(0);
              for (let row = 0; row < n; row++) {
                let value = gradient[row];
                for (let col = 0; col < n; col++) {
                  value += model[row][col] * dx[col];
                }
                stationarityWithoutMultipliers[row] = value;
              }
              const multiplierMatrix = Array.from(
                { length: constraintJacobian.length },
                () => Array(constraintJacobian.length).fill(0)
              );
              const multiplierRhs = new Array(constraintJacobian.length).fill(0);
              for (let active = 0; active < constraintJacobian.length; active++) {
                for (let col = 0; col < n; col++) {
                  multiplierRhs[active] -= constraintJacobian[active][col] * stationarityWithoutMultipliers[col];
                }
                for (let active2 = 0; active2 < constraintJacobian.length; active2++) {
                  let dotProduct = 0;
                  for (let col = 0; col < n; col++) {
                    dotProduct += constraintJacobian[active][col] * constraintJacobian[active2][col];
                  }
                  multiplierMatrix[active][active2] = dotProduct + (active === active2 ? 1e-12 : 0);
                }
              }
              const activeMultipliers = solveLinearSystemWithOptionalWasm(multiplierMatrix, multiplierRhs, true);
              if (Array.isArray(activeMultipliers)) {
                for (let active = 0; active < activeMultipliers.length; active++) {
                  const constraintIndex = sqpActiveConstraintIndices[active];
                  sqpCandidateMultipliers[constraintIndex] = Math.max(0, Number(activeMultipliers[active]) || 0);
                }
              }
            }
          }
        }

        if (useKktSqp && !dx) {
          const failedSolveDamping = adjustDamping(
            { damping: lmDamp, rejectMultiplier: lmDampRejectMultiplier },
            {
              accepted: false,
              gainRatio: 0,
              hessianScale: lmDampHessianScale,
            },
          );
          lmDamp = failedSolveDamping.damping;
          lmDampRejectMultiplier = failedSolveDamping.rejectMultiplier;
          forceJacobianRefreshNextIter = true;
          lastJ = null;
          lastX = null;
          lastR = null;
          resetSqpBfgsState();
          continue;
        }

        if (!useKktSqp && iter === 0 && opts?.kktSqpInitialDamping == null) {
          // The GN pilot adds damping directly to JᵀJ, whose units depend
          // on the operands. A fixed 2e-4 is nearly zero for RMS in microns.
          lmDampHessianScale = Math.max(...currentX.map((_, i) =>
            J.reduce((sum, row) => sum + row[i] ** 2, 0)));
          lmDamp = initializeAdaptiveSqpDamping(lmDamp, lmDampHessianScale, lmTau).damping;
        }
        if ((projectedAl && hardConstraintRows.length) || (!useKktSqp && zoneModel && !currentConstraints.length)) {
          const count = aug0.base.residuals.length;
          const modelJ=zoneModel?.jacobian ?? J.slice(0, count);
          const modelR=zoneModel?.residuals ?? r0.slice(0, count);
          const { A, g } = buildNormalEquationsWithOptionalWasm(modelJ, modelR, modelR.length, n);
          // Scale damping in the units of each variable. In a ray-coordinate
          // model the RMS gradient is the same but the curvature is better
          // resolved near the minimum. Keep user-specified damping literal.
          const hessian = rayNormal ?? A;
          const scale = opts?.kktSqpInitialDamping == null;
          const system = scale ? withColumnDamping(hessian, lmDamp, lmDampHessianScale) : hessian;
          if (rayNormal || zoneModel) {
            if (rayNormal) bumpOptimizerProfileCount('kktAdRayNormalCalls');
            sqpModelHessian = hessian;
            sqpModelGradient = g;
          }
          dx = boundedAlStep(currentX, varBounds, system, g, scale ? 1e-12 : lmDamp, hardConstraintRows,
            currentConstraints, exactEqualityStarts, solveLinearSystemWithOptionalWasm, Core?.bounded_al);
          if (Core?.bounded_al) bumpOptimizerProfileCount('rustBoundedAlCalls');
          if (!dx) {
            lmDamp = Math.min(1e12, lmDamp * 10);
            continue;
          }
          bumpOptimizerProfileCount('boundedAlSteps');
        }
        if (!useKktSqp && !dx && kktUseMatrixFreeCore && kktMatrixFreePriority) {
          try {
            const matrixFree = solveNormalEqMatrixFreeWithOptionalWasm(J, r0, lmDamp, n);
            if (matrixFree && Array.isArray(matrixFree.dx) && matrixFree.dx.length === n) {
              dx = matrixFree.dx.slice();
              predictedReductionPilot = Number(matrixFree.predictedReduction);
            }
          } catch (_) {
            // reason classification is handled in solveNormalEqMatrixFreeWithOptionalWasm
          }
        }

        if (!useKktSqp && useWasmPilotOptimizer && !dx) {
          if (__profile && __profile.counts) {
            __profile.counts.kktWasmPilotCalls = (Number(__profile.counts.kktWasmPilotCalls) || 0) + 1;
          }
          try {
            const fdSteps = new Float64Array(n);
            for (let col = 0; col < n; col++) {
              if ((col & 7) === 0) await maybeYieldKktCpu();
              const vObj = { id: varIds[col], key: vars[col]?.key, value: currentX[col] };
              let h = finiteDifferenceStepForVar(vObj);
              const xcol = Number(currentX[col]);
              if (!Number.isFinite(h) || h === 0 || xcol + h === xcol) {
                h = Math.max(1e-8, Math.abs(xcol) * 1e-6);
              }
              fdSteps[col] = h;
            }

            // Phase B残り2: 等式行対応列のFD評価スキップ
            const analyticEqualityUsedVarIdxs = new Set<number>();
            for (const spec of (analyticEqualityRowSpecs || [])) {
              const terms = Array.isArray(spec?.terms) ? spec.terms : [];
              for (const term of terms) {
                const col = Number(term?.varIdx);
                if (col >= 0 && col < n) {
                  analyticEqualityUsedVarIdxs.add(col);
                }
              }
            }

            const residualsPerturbedFlat = new Float64Array(m * n);
            let fdEvaluatedCols = 0;
            for (let col = 0; col < n; col++) {
              if ((col & 7) === 0) await maybeYieldKktCpu();
              const base = col * m;
              if (analyticEqualityUsedVarIdxs.has(col)) {
                // 等式行対応列: FD予測値をスキップ（基準値のまま）
                for (let row = 0; row < m; row++) {
                  residualsPerturbedFlat[base + row] = r0[row];
                }
              } else {
                const h = Number(fdSteps[col]);
                for (let row = 0; row < m; row++) {
                  residualsPerturbedFlat[base + row] = r0[row] + J[row][col] * h;
                }
                fdEvaluatedCols++;
              }
            }
            if (__profile && __profile.counts) {
              __profile.counts.kktFiniteDiffColumnsEvaluated = (Number(__profile.counts.kktFiniteDiffColumnsEvaluated) || 0) + fdEvaluatedCols;
            }

            const currentXVec = Float64Array.from(currentX);
            const residual0Vec = Float64Array.from(r0);
            const varScalesVec = Float64Array.from(trustScales);

            const pilotResult = __profileBucketWrap('time_wasm_call', () => optimizeSystemOneIterationWasm({
              x: currentXVec,
              steps: fdSteps,
              residual0: residual0Vec,
              residualsPerturbed: residualsPerturbedFlat,
              damping: lmDamp,
              trustRegionRadius: Math.max(1e-4, trustRegionDeltaEff),
              varScales: varScalesVec
            }));

            if (__profile && __profile.counts) {
              try {
                const dbg = getOptimizerWasmBridgeDebugInfo();
                const bufferAttempted = dbg?.lastPilotBufferAttempted === true;
                const bufferPath = String(dbg?.lastPilotPath || 'none');
                const bufferStatusRaw = dbg?.lastPilotBufferStatus;
                const bufferStatus = bufferStatusRaw == null ? null : String(bufferStatusRaw);
                if (bufferAttempted) {
                  __profile.counts.kktWasmBufferCalls = (Number(__profile.counts.kktWasmBufferCalls) || 0) + 1;
                  if (bufferPath === 'buffer') {
                    __profile.counts.kktWasmBufferHits = (Number(__profile.counts.kktWasmBufferHits) || 0) + 1;
                  } else {
                    __profile.counts.kktWasmBufferFallbacks = (Number(__profile.counts.kktWasmBufferFallbacks) || 0) + 1;
                    const histogram = (__profile.counts.kktWasmBufferStatusHistogram && typeof __profile.counts.kktWasmBufferStatusHistogram === 'object')
                      ? __profile.counts.kktWasmBufferStatusHistogram
                      : (__profile.counts.kktWasmBufferStatusHistogram = {});
                    const key = String(bufferStatus || 'unknown');
                    histogram[key] = (Number(histogram[key]) || 0) + 1;
                  }
                }
              } catch (_) {}
            }

            if (pilotResult && pilotResult.ok && Array.isArray(pilotResult.dx) && pilotResult.dx.length === n) {
              dx = pilotResult.dx.slice();
              predictedReductionPilot = Number(pilotResult.predictedReduction);
              if (__profile && __profile.counts) {
                __profile.counts.kktWasmPilotHits = (Number(__profile.counts.kktWasmPilotHits) || 0) + 1;
              }
            }
          } catch (_) {}
        }

        if (!useKktSqp && useWasmPilotOptimizer && !dx && __profile && __profile.counts) {
          __profile.counts.kktWasmPilotFallbacks = (Number(__profile.counts.kktWasmPilotFallbacks) || 0) + 1;
          try {
            const dbg = getOptimizerWasmBridgeDebugInfo();
            const reason = String(dbg?.lastPilotReason || 'unknown');
            const detail = dbg?.lastPilotErrorDetail;
            __profile.counts.kktWasmPilotLastReason = detail ? `${reason}: ${String(detail)}` : reason;
            if (!kktWasmPilotFallbackLogged) {
              kktWasmPilotFallbackLogged = true;
              console.warn('[WASM-PILOT] Falling back to JS/TS step solve', {
                iter,
                reason,
                detail: detail ? String(detail) : null,
                lastPilotPath: dbg?.lastPilotPath || 'none',
                lastPilotBufferAttempted: dbg?.lastPilotBufferAttempted === true,
                lastPilotBufferStatus: dbg?.lastPilotBufferStatus ?? null,
              });
            }
          } catch (_) {
            __profile.counts.kktWasmPilotLastReason = 'reason-read-failed';
          }
        }

        if (!useKktSqp && !dx && kktUseMatrixFreeCore) {
          try {
            const matrixFree = solveNormalEqMatrixFreeWithOptionalWasm(J, r0, lmDamp, n);
            if (matrixFree && Array.isArray(matrixFree.dx) && matrixFree.dx.length === n) {
              dx = matrixFree.dx.slice();
              predictedReductionPilot = Number(matrixFree.predictedReduction);
            }
          } catch (_) {
            // reason classification is handled in solveNormalEqMatrixFreeWithOptionalWasm
          }
        }

        // --- 2. Build normal equations: A = J^T J, g = J^T r ---
        let A: number[][] | null = null;
        let g: number[] | null = null;
        let Ad: number[][] | null = null;
        if (!dx) {
          const ne = buildNormalEquationsWithOptionalWasm(J, r0, m, n);
          A = ne.A;
          g = ne.g;
        }
        
        // 【追加】LM法と同様に、非球面係数の暴走を防ぐティコノフ正則化を導入
        // これにより、高次非球面がノイズに過剰反応してストールするのを防ぎます
        if (!dx && A && asphericRegularization > 0) {
          for (let i = 0; i < n; i++) {
            if (isAsphereCoefKey(vars[i]?.key)) {
              A[i][i] += asphericRegularization;
            }
          }
        }
        
        // --- 3. Apply Levenberg-Marquardt damping with Jacobi Preconditioning ---
        // 【修正】Aの要素が10^24等になるような場合、浮動小数点精度（約16桁）を完全に超えて破綻するため、
        // 対角成分が1.0になるように行列をスケール（事前処理）してから解く
        if (!dx) {
          const scaleD = new Array(n);
          for (let i = 0; i < n; i++) {
            const d = A![i][i];
            scaleD[i] = (d > 1e-30) ? 1.0 / Math.sqrt(Math.abs(d)) : 1.0;
          }
        
          Ad = Array.from({ length: n }, () => Array(n).fill(0));
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              Ad[i][j] = A![i][j] * scaleD[i] * scaleD[j];
            }
            // 対角成分は 1.0 になるので、そこにダンピングを足す
            Ad[i][i] = 1.0 + lmDamp;  
          }
        
          const b_scaled = g!.map((v, i) => -v * scaleD[i]);
        
          // Validate preconditioned matrix before solving
          let isMatrixGood = true;
          for (let i = 0; i < n; i++) {
            const d = Ad[i][i];
            if (!Number.isFinite(d) || d <= 0) {
              isMatrixGood = false;
              break;
            }
          }
        
          let dx_scaled = null;
          if (isMatrixGood) {
            dx_scaled = solveLinearSystemWithOptionalWasm(Ad, b_scaled, true);
          }
          if (!dx_scaled) {
            // Matrix solver failed: increase damping significantly and retry
            lmDamp = Math.min(1e12, lmDamp * 20);  // Increased multiplier from 10
            continue;
          }

          // スケールを元に戻して、元の変数空間の探索方向 dx を得る
          dx = new Array(n);
          let dxHasNaN = false;
          for (let i = 0; i < n; i++) {
            const scaled = dx_scaled[i] * scaleD[i];
            dx[i] = scaled;
            if (!Number.isFinite(scaled)) {
              dxHasNaN = true;
            }
          }
          
          if (dxHasNaN) {
            // Step contains NaN/Inf: increase damping and retry
            lmDamp = Math.min(1e12, lmDamp * 15);
            continue;
          }
        }

        if (!dx || dx.length !== n) {
          lmDamp = Math.min(1e12, lmDamp * 5);
          continue;
        }

        // --- 4. Apply trust region ---
        let maxAbs = 0;
        for (let i = 0; i < n; i++) {
          const si = trustScales[i] || 1;
          const di = dx[i] / si;
          maxAbs = Math.max(maxAbs, Math.abs(di));
        }
        
        if (maxAbs < 1e-8 && lmDamp > 1e-3) {
          const resetDamping = initializeAdaptiveSqpDamping(
            2e-4,
            lmDampHessianScale,
            2e-4,
          );
          lmDamp = resetDamping.damping;
          lmDampRejectMultiplier = resetDamping.rejectMultiplier;
          forceJacobianRefreshNextIter = true;
          continue;
        }
        
        // 【修正】固定の delta ではなく、適応的トラスト領域を適用する
        // 予測精度（ρ）に応じて歩幅の限界を動的に伸縮させることで、細かい谷底でも進める
        const delta = trustRegionDeltaEff;
        if (Number.isFinite(maxAbs) && maxAbs > delta && maxAbs > 0) {
          const f = delta / maxAbs;
          for (let i = 0; i < n; i++) dx[i] *= f;
        }

        if (dynamicEdges && preFeasible && currentConstraints.length && !hasFreeform
            && Math.min(maxAbs, delta) > 1e-8 && directLimits.some(({req}) => req.operand === 'DIST')) {
          stabilizeProjectedDirection(dx, trustScales);
        }

        // Line search requests one optical evaluation at a time.
        // With physical constraints, try a second, independently regularized
        // direction before spending more optical evaluations on the first.
        const canRecoverSqp = useKktSqp && !!Core?.sqp_recovery && commonSpots && preFeasible
          && hardConstraintRows.length > 0 && hardConstraintRows.length === currentConstraints.length
          && !!sqpModelHessian && !!sqpModelGradient;
        // A smaller step on the same line may keep the actual edge envelope
        // feasible when clear apertures are recomputed at every trial.
        const earlyRecovery = canRecoverSqp && !autoRadii && singlePassSpots;
        const kktSqpLineSearchMaxBacktrack = Number.isFinite(Number(opts?.kktSqpLineSearchMaxBacktrack))
          ? Math.max(1, Math.floor(Number(opts.kktSqpLineSearchMaxBacktrack)))
          : Math.min(earlyRecovery || (rayNormal && kktRejectStreak > 0) ? 2 : 5, lineSearchMaxBacktrack);
        // With signed ray coordinates, accept a successful Newton step.
        // Rejected proposals still use the normal backtracking checks.
        const kktSqpStepLookahead = useKktSqp && (opts?.kktSqpStepLookahead ?? !freshModel);
        const backtrackLimit = useKktSqp ? kktSqpLineSearchMaxBacktrack
          : projectedAl ? Math.min(5, lineSearchMaxBacktrack) : lineSearchMaxBacktrack;
        const recoveryAlphas = [1, 0.5];
        
        let accepted = false;
        let nextX = currentX.slice();
        let acceptedCost = cost0;
        let acceptedScore = score0;
        let acceptedRho = 0;
        let acceptedAlpha = 1;
        let acceptedDxStep: number[] | null = null;
        let acceptedSqpModelStep = false;
        let acceptedMaxViolation = currentMaxViol;
        let acceptedBaseEval: any = null;
        let allowSqpLookahead = false;
        // 【追加】LM法と同じく、二次モデルによる予測減少量(pred)を計算する関数
        const predictedReductionForStep = (dxStep: number[]) => {
          try {
            if ((useKktSqp || projectedAl) && kktSqpExactScaledModelPrediction && sqpModelHessian && sqpModelGradient) {
              let linearTerm = 0;
              let quadraticTerm = 0;
              for (let row = 0; row < n; row++) {
                linearTerm += dxStep[row] * sqpModelGradient[row];
                for (let col = 0; col < n; col++) {
                  quadraticTerm += 0.5 * dxStep[row] * sqpModelHessian[row][col] * dxStep[col];
                }
              }
              const predicted = -(linearTerm + quadraticTerm);
              return Number.isFinite(predicted) ? predicted : Number.NaN;
            }
            if (projectedAl) {
              // Clipping and restoring focal constraints can rotate a step.
              // Evaluate the linearized least-squares model along the step actually taken.
              let reduction = 0;
              for (let row = 0; row < aug0.base.residuals.length; row++) {
                const change = J[row].reduce((sum, v, i) => sum + v * dxStep[i], 0);
                reduction -= change * (r0[row] + 0.5 * change);
              }
              return reduction;
            }
            if (Number.isFinite(predictedReductionPilot)) {
              const baseNorm = Math.sqrt(dx.reduce((acc, v) => acc + v * v, 0));
              const stepNorm = Math.sqrt(dxStep.reduce((acc, v) => acc + v * v, 0));
              if (Number.isFinite(baseNorm) && baseNorm > 1e-20 && Number.isFinite(stepNorm)) {
                return predictedReductionPilot * (stepNorm / baseNorm);
              }
              return predictedReductionPilot;
            }
            if (!A || !g) return NaN;
            let linearTerm = 0;
            for (let i = 0; i < n; i++) linearTerm += dxStep[i] * g[i];
            
            let quadTerm = 0;
            for (let i = 0; i < n; i++) {
              let sum = 0;
              for (let k = 0; k < n; k++) sum += A[i][k] * dxStep[k];
              quadTerm += dxStep[i] * sum;
            }
            quadTerm *= 0.5;
            
            const pred = -(linearTerm + quadTerm);
            return Number.isFinite(pred) ? pred : NaN;
          } catch (_) {
            return NaN;
          }
        };

        let lastAlpha = 0; // Track last alpha tried for progress reporting
        const lineSearchCurrentXKey = buildKktXKey(currentX);
        const repairLimits = (restoreEdgeLimit || (useKktSqp && spotLimits && !!trialLimits)) &&
          !preFeasible && currentConstraints.length===kktRequirementIneqCount;
        let triedStarts = false;
        let reachedLimits = false;
        // Mixed discrete/continuous proposals are shortlisted as complete
        // vectors. Keep the list coordinates fixed during equality repair.
        // Score each vector with the full optical model, including REQMATH.
        const measuredLists = new Map<string,any>();
        const allowedTrial = async (bounded:number[]) => {
          let winner:number[]|null=null, best=Infinity;
          for (const proposed of discrete.candidates(bounded,currentX)) {
            const key=buildKktXKey(proposed);
            if (key===lineSearchCurrentXKey || measuredLists.has(key)) continue;
            measuredLists.set(key,null);
            await checkpoint();
            let point=proposed;
            if (enforceRequiredLimits && currentConstraints.length && discrete.continuous) {
              const repaired=await restoreSqpFeasibility(proposed,null,trustScales,discrete.pin(varBounds,proposed),
                projectLimits,exactEqualityStarts,8);
              if (repaired && discrete.contains(repaired)) point=repaired;
            }
            const actual=buildKktXKey(point);
            if (actual===lineSearchCurrentXKey || (actual!==key && measuredLists.has(actual))) continue;
            countKkt('discreteCandidates');
            const measured=await tryOpticalStep(()=>evalSQPAtXStrict(point));
            if (!measured || !respectsLimits(measured) ||
                !measured.residuals.every(v=>Number.isFinite(v) && Math.abs(v)<1e8)) continue;
            reachedLimits=true;
            measuredLists.set(actual,measured);
            const score=measured.requirementScore;
            if (Number.isFinite(score) && score<best) {
              best=score;
              winner=point;
            }
          }
          return winner;
        };
        const feasibleTrial = async (x: number[]) => {
          const bounded = clampToBounds(x);
          if (discrete) return allowedTrial(bounded);
          if (!enforceRequiredLimits || !currentConstraints.length) return bounded;
          let point = await restoreSqpFeasibility(bounded, hardConstraintRows, trustScales, varBounds, projectLimits,
            exactEqualityStarts);
          if (!point && repairLimits && !triedStarts) {
            // A poor local linearization at a box face can miss a valid
            // start. Recompute the hard rows at the current design and at
            // the box centre, without accepting either until the full check.
            triedStarts = true;
            const mid = interiorStart(currentX,varBounds,0);
            const starts = mid && mid.some((v,i)=>v!==currentX[i]) ? [currentX,mid] : [currentX];
            for (const seed of starts) {
              bumpOptimizerProfileCount('kktLimitRestarts');
              point = await restoreSqpFeasibility(seed,null,trustScales,varBounds,projectLimits,
                exactEqualityStarts,24);
              if (point) break;
            }
          }
          if (point) reachedLimits = true;
          return point;
        };
        const respectsLimits = (base) => !enforceRequiredLimits || (base?.constraints?.length === currentConstraints.length
          && base.constraints.every(value => Number.isFinite(value) && value <= 0));
        const recoveryScore = (base) => respectsLimits(base) ? Number(base?.requirementScore) : Infinity;
        const lineSearchTriedKeys = new Set<string>([lineSearchCurrentXKey]);
        const ceiling = Math.min(score0 + Math.max(1, Math.abs(score0)) * kktNonmonotoneLocalScoreRel,
          bestScore + Math.max(1, Math.abs(bestScore)) * kktNonmonotoneBestScoreRel);
        const passesFilter = (base, cost, score, violation) => {
          const limitsOk = respectsLimits(base);
          const allow = kktAllowNonmonotoneScore && nonmonotoneAcceptStreak < 2;
          if (Core) {
            bumpOptimizerProfileCount('rustTrialChecks');
            return Core.accept(cost0, score0, currentMaxViol, cost, score, violation, currentConstraints.length > 0,
              preFeasible, enforceRequiredLimits, limitsOk, allow, ceiling);
          }
          if (!limitsOk || ![cost, score, violation].every(Number.isFinite)) return false;
          if (enforceRequiredLimits && currentMaxViol > 0) return true;
          if (Number.isFinite(score0) && score < score0 - 1e-12) return true;
          if (!currentConstraints.length) return false;
          const costOk = Number.isFinite(cost0) && cost <= cost0 + 1e-12;
          const scoreOk = Number.isFinite(score0) && score <= score0 + 1e-12;
          return (allow && Number.isFinite(cost0) && cost < cost0 - 1e-12 && score <= ceiling)
            || (!preFeasible && ((violation <= 1e-6 && (costOk || scoreOk))
              || (violation < currentMaxViol - 1e-9 && costOk && scoreOk)));
        };
        // A valid design may be very close to the edge of the clear pupil.
        // Try smaller steps only while all projected candidates are blocked.
        const edgeSteps = useKktSqp && (commonSpots || realRayTrials) && preFeasible && opts?.kktSqpLineSearchMaxBacktrack == null;
        const searchCount = edgeSteps ? Math.min(lineSearchMaxBacktrack, Math.max(backtrackLimit,12)) : backtrackLimit;
        let blockedTrials = 0;
        for (const alpha of factors(run, searchCount, kktSqpStepLookahead, () => accepted, () => allowSqpLookahead)) {
          if (alpha < 2 ** (1-backtrackLimit) && (!blockedTrials || blockedTrials < lineSearchTriedKeys.size-1)) break;
          const isLookaheadAlpha = useKktSqp && alpha > 1;
          if (isLookaheadAlpha && !allowSqpLookahead) continue;
          const trialX = await feasibleTrial(Core
            ? Array.from(Core.trial(Float64Array.from(currentX), Float64Array.from(dx), alpha))
            : currentX.map((x, i) => x + alpha * dx[i]));
          if (!trialX) continue;
          const trialKey = buildKktXKey(trialX);
          if (lineSearchTriedKeys.has(trialKey)) {
            if (__profile?.counts) {
              __profile.counts.kktLineSearchDedupSkips = (Number(__profile.counts.kktLineSearchDedupSkips) || 0) + 1;
            }
            continue;
          }
          lineSearchTriedKeys.add(trialKey);
          if (__profile && __profile.counts) {
            __profile.counts.kktCandidateEvalCount = (Number(__profile.counts.kktCandidateEvalCount) || 0) + 1;
            if (alpha < 1) {
              __profile.counts.kktLineSearchBacktracks = (Number(__profile.counts.kktLineSearchBacktracks) || 0) + 1;
            }
          }
          const actualDxStep = trialX.map((value, index) => value - currentX[index]);
          const measuredList=measuredLists.get(trialKey);
          let aug1 = measuredList ? buildAugmentedResidualsFromBase(measuredList,lambdaVec,mu,currentMaxViol)
            : await tryOpticalStep(() => evalAugmentedResiduals(trialX, lambdaVec, mu, currentMaxViol));
          if (!aug1) { blockedTrials++; continue; }
          let r1 = aug1.residuals;
          let cost1 = useKktSqp || projectedAl
            ? evaluateSqpFilterMerit(aug1.base, mu)
            : 0.5 * r1.reduce((acc, v) => acc + v * v, 0);
          let score1 = Number.isFinite(Number(aug1?.base?.requirementScore)) ? Number(aug1.base.requirementScore) : objectiveForKKT(trialX);
          let trialConstraints = Array.isArray(aug1?.base?.constraints) ? aug1.base.constraints : [];
          let trialMaxViol = trialConstraints.length > 0 ? Math.max(0, ...trialConstraints) : 0;
          
          lastAlpha = alpha; // Track for progress report
          
          const improvedScore = Number.isFinite(score0) && score1 < score0 - 1e-12;
          const nonWorsenedViolation = trialMaxViol <= currentMaxViol + 1e-9;
          const acceptTrial = passesFilter(aug1.base, cost1, score1, trialMaxViol);

          if (acceptTrial) {
            const strictRefineForcedSweep = (iter % kktPeriodicFullSweepEvery) === 0;
            const strictRefineTailThrottle = useKktSqp
              && iter >= kktStrictRefineTailStartIter
              && currentMaxViol <= kktStrictRefineTailMaxViolation
              && kktRejectStreak >= kktStrictRefineTailRejectStreak;
            const shouldRunStrictRefine = !measuredList && kktStrictRefineAcceptedCandidates
              && (preFeasible || strictRefineForcedSweep || alpha <= 1)
              && (!strictRefineTailThrottle || strictRefineForcedSweep);
            if (shouldRunStrictRefine) {
              const strictBase = aug1.base.freshStrictSpot ? aug1.base
                : await tryOpticalStep(() => evalSQPAtXStrict(trialX));
              if (aug1.base.freshStrictSpot) bumpOptimizerProfileCount('kktStrictSpotReuses');
              if (!strictBase) continue;
              const strictAug = buildAugmentedResidualsFromBase(strictBase, lambdaVec, mu, currentMaxViol);
              const strictResiduals = Array.isArray(strictAug?.residuals) ? strictAug.residuals : [];
              const strictCost = useKktSqp || projectedAl
                ? evaluateSqpFilterMerit(strictBase, mu)
                : 0.5 * strictResiduals.reduce((acc, v) => acc + v * v, 0);
              const strictScore = Number.isFinite(Number(strictBase?.requirementScore))
                ? Number(strictBase.requirementScore)
                : score1;
              const strictConstraints = Array.isArray(strictBase?.constraints) ? strictBase.constraints : [];
              const strictMaxViol = strictConstraints.length > 0 ? Math.max(0, ...strictConstraints) : 0;

              const strictAccept = passesFilter(strictBase, strictCost, strictScore, strictMaxViol);

              if (!strictAccept) {
                if (__profile?.counts) {
                  __profile.counts.kktStrictRefineRejectedCandidates = (Number(__profile.counts.kktStrictRefineRejectedCandidates) || 0) + 1;
                }
                continue;
              }

              aug1 = strictAug;
              r1 = strictResiduals;
              cost1 = strictCost;
              score1 = strictScore;
              trialConstraints = strictConstraints;
              trialMaxViol = strictMaxViol;
              if (__profile?.counts) {
                __profile.counts.kktStrictRefineAcceptedCandidates = (Number(__profile.counts.kktStrictRefineAcceptedCandidates) || 0) + 1;
              }
            }

            const replaceAccepted = !accepted || !isLookaheadAlpha || (Core
              ? Core.better(acceptedScore, acceptedMaxViolation, score1, trialMaxViol)
              : isBetterSqpLookaheadCandidate({score: acceptedScore, maxViolation: acceptedMaxViolation},
                  {score: score1, maxViolation: trialMaxViol}));
            if (isLookaheadAlpha && !replaceAccepted) break;
            accepted = true;
            acceptedSqpModelStep = useKktSqp;
            nextX = trialX;
            acceptedCost = cost1;
            acceptedScore = score1;
            acceptedAlpha = alpha;
            acceptedDxStep = actualDxStep;
            acceptedMaxViolation = trialMaxViol;
            acceptedBaseEval = aug1?.base || null;
            
            // 【追加】予測と実際の減少量の比 (rho) を計算
            const pred = predictedReductionForStep(actualDxStep);
            const act = cost0 - cost1;
            acceptedRho = (Number.isFinite(act) && Number.isFinite(pred) && pred > 1e-30) ? (act / pred) : 0;
            
            // Broyden状態の更新：次回のイテレーションで使用
            lastJ = J.map(row => row.slice()); // Deep copy
            lastX = currentX.slice();
            lastR = r0.slice();
            
            if (useKktSqp && alpha === 1) {
              allowSqpLookahead = kktSqpStepLookahead
                && improvedScore
                && nonWorsenedViolation
                && kktRejectStreak <= kktSqpLookaheadRejectStreakLimit;
              if (allowSqpLookahead) {
                if (__profile && __profile.counts) {
                  __profile.counts.kktSqpLookaheadEligible = (Number(__profile.counts.kktSqpLookaheadEligible) || 0) + 1;
                }
                continue;
              }
            }
            if (isLookaheadAlpha && __profile && __profile.counts) {
              __profile.counts.kktSqpLookaheadAccepted = (Number(__profile.counts.kktSqpLookaheadAccepted) || 0) + 1;
            }
            if (isLookaheadAlpha && alpha < 2) continue;
            break;
          }
          if (isLookaheadAlpha) break;
        }

        if (!accepted && useKktSqp && n > 0) {
          const currentXKey = lineSearchCurrentXKey;
          const recoveryTriedKeys = new Set<string>(lineSearchTriedKeys);
          // Both steps use the same linearization and trust radius. A change
          // of direction must pass the full nonlinear feasibility and score
          // checks below. No successful trial is inferred from the AL solve.
          const alternate = canRecoverSqp
            ? Core.sqp_recovery(Float64Array.from(currentX),
                Float64Array.from(currentX.flatMap((_,i)=>[varBounds[i]?.min ?? -Infinity,varBounds[i]?.max ?? Infinity])),
                Float64Array.from(sqpModelHessian.flat()), Float64Array.from(sqpModelGradient),
                lmDamp, Float64Array.from(hardConstraintRows.flat()), Float64Array.from(currentConstraints),
                Uint32Array.from(exactEqualityStarts), Float64Array.from(trustScales), trustRegionDeltaEff)
            : null;
          if (alternate?.length === n) bumpOptimizerProfileCount('rustSqpRecoveryDirections');
          const scoreDirection = alternate?.length === n ? Array.from(alternate) : buildSqpModelGradientFallbackDirection(
            sqpModelGradient,
            trustScales,
            trustRegionDeltaEff,
          );
          if (__profile && __profile.counts && alternate?.length !== n) {
            __profile.counts.kktSqpModelGradientFallbacks = (Number(__profile.counts.kktSqpModelGradientFallbacks) || 0) + 1;
            __profile.counts.kktSqpCentralDifferenceProbesAvoided = (Number(__profile.counts.kktSqpCentralDifferenceProbesAvoided) || 0) + 2 * n;
          }
          if (scoreDirection) {
            for (const alpha of recoveryAlphas) {
              const dxStep = scoreDirection.map(value => alpha * value);
              const trialX = await feasibleTrial(currentX.map((value, col) => value + dxStep[col]));
              if (!trialX) continue;
              const trialKey = buildKktXKey(trialX);
              if (recoveryTriedKeys.has(trialKey)) {
                if (__profile?.counts) {
                  __profile.counts.kktSqpRecoveryDedupSkips = (Number(__profile.counts.kktSqpRecoveryDedupSkips) || 0) + 1;
                }
                continue;
              }
              recoveryTriedKeys.add(trialKey);
              const aug1 = await tryOpticalStep(() => evalAugmentedResiduals(trialX, lambdaVec, mu, currentMaxViol));
              if (!aug1) continue;
              const score1 = recoveryScore(aug1.base);
              lastAlpha = alpha;
              if (Core ? !Core.lm_accept(score0 - 1e-12, score1) : !Number.isFinite(score1) || score1 >= score0 - 1e-12) continue;
              if (alternate?.length === n) bumpOptimizerProfileCount('rustSqpRecoveryAccepts');
              accepted = true;
              nextX = trialX;
              acceptedCost = evaluateSqpFilterMerit(aug1.base, mu);
              acceptedScore = score1;
              acceptedAlpha = alpha;
              acceptedDxStep = trialX.map((value, i) => value - currentX[i]);
              acceptedRho = 0;
              lastJ = null;
              lastX = null;
              lastR = null;
              forceJacobianRefreshNextIter = true;
              break;
            }
          }
          // Every score probe requires a feasible point first. If the
          // constrained direction, backtracking, two restarts and gradient
          // recovery all missed, probing both sides of each coordinate at
          // the unchanged design can repeat thousands of failed projections.
          noFeasibleStep = repairLimits && triedStarts && !reachedLimits && !accepted;
          const allowExpensiveScoreProbe = !discrete && !noFeasibleStep && (iter < kktSqpScoreProbeMaxIter
            || currentMaxViol >= kktSqpScoreProbeMinViolation);
          if (!accepted && (kktRejectStreak + 1) >= kktSqpScoreProbeRejectStreak && allowExpensiveScoreProbe) {
            const scoreGradient = new Array(n).fill(0);
            let coordinateBestScore = score0;
            let coordinateBestX: number[] | null = null;
            const scoreProbeRankedColumns = Array.from({ length: n }, (_, index) => ({
              index,
              absDx: Math.abs(Number(dx?.[index]) || 0),
            })).sort((lhs, rhs) => rhs.absDx - lhs.absDx);
            const maxProbeAbsDx = scoreProbeRankedColumns.length > 0
              ? Math.abs(Number(scoreProbeRankedColumns[0]?.absDx) || 0)
              : 0;
            const scoreProbeVariableOrder = scoreProbeRankedColumns.map(item => item.index);
            const autoScoreProbeCap = kktSqpScoreProbeAutoCap
              ? Math.max(
                kktSqpScoreProbeMinColumns,
                Math.min(kktSqpScoreProbeMaxVariables, Math.max(4, Math.ceil(Math.sqrt(Math.max(1, n)) * 2))),
              )
              : kktSqpScoreProbeMaxVariables;
            const scoreProbeColumns = scoreProbeVariableOrder.slice(
              0,
              Math.max(1, Math.min(n, autoScoreProbeCap)),
            );
            let scoreProbeEarlyExit = false;
            let scoreProbeExecutedEvaluations = 0;
            const scoreProbeEvalCache = new Map<string, number>();
            for (let probeIndex = 0; probeIndex < scoreProbeColumns.length; probeIndex++) {
              const col = scoreProbeColumns[probeIndex];
              const variable = { id: varIds[col], key: vars[col]?.key, value: currentX[col] };
              const step = finiteDifferenceStepForVar(variable);
              if (!Number.isFinite(step) || step <= 0) continue;
              // A clipped step at a box face can be just a few ulps. Do
              // not let it trigger a full trace or a false coordinate win.
              const probeAt = async (h:number) => {
                const shifted = clampToBounds(currentX.map((value,index)=>index===col ? value+h : value));
                if (Math.abs(shifted[col]-currentX[col]) <= step*1e-6) return currentX;
                return await feasibleTrial(shifted) ?? currentX;
              };
              const plusX = await probeAt(step);
              const minusX = await probeAt(-step);
              const plusKey = buildKktXKey(plusX);
              const minusKey = buildKktXKey(minusX);
              if (plusKey === currentXKey && minusKey === currentXKey) {
                continue;
              }

              const unresolvedBatchPoints: number[][] = [];
              const unresolvedBatchKeys: string[] = [];
              if (plusKey !== currentXKey && !scoreProbeEvalCache.has(plusKey)) {
                unresolvedBatchPoints.push(plusX);
                unresolvedBatchKeys.push(plusKey);
              }
              if (minusKey !== currentXKey && minusKey !== plusKey && !scoreProbeEvalCache.has(minusKey)) {
                unresolvedBatchPoints.push(minusX);
                unresolvedBatchKeys.push(minusKey);
              }
              if (unresolvedBatchPoints.length >= 2) {
                let batchBaseEvals: any[] | null = null;
                const batchResiduals = await evalAugmentedResidualsNativeBatch(
                  unresolvedBatchPoints,
                  lambdaVec,
                  mu,
                  currentMaxViol,
                  (baseEvals) => {
                    batchBaseEvals = Array.isArray(baseEvals) ? baseEvals : null;
                  },
                );
                if (Array.isArray(batchResiduals)
                  && batchResiduals.length === unresolvedBatchPoints.length
                  && Array.isArray(batchBaseEvals)
                  && batchBaseEvals.length === unresolvedBatchPoints.length) {
                  for (let batchIndex = 0; batchIndex < unresolvedBatchKeys.length; batchIndex++) {
                    const key = unresolvedBatchKeys[batchIndex];
                    const score = recoveryScore(batchBaseEvals[batchIndex]);
                    if (Number.isFinite(score)) {
                      scoreProbeEvalCache.set(key, score);
                      scoreProbeExecutedEvaluations += 1;
                    }
                  }
                  if (__profile?.counts) {
                    __profile.counts.kktSqpScoreProbeBatchPairs = (Number(__profile.counts.kktSqpScoreProbeBatchPairs) || 0) + 1;
                  }
                }
              }

              let plusScore = Number.NaN;
              let minusScore = Number.NaN;
              if (plusKey !== currentXKey) {
                if (scoreProbeEvalCache.has(plusKey)) {
                  plusScore = Number(scoreProbeEvalCache.get(plusKey));
                } else {
                  const probe = await tryOpticalStep(() => evalSQPAtX(plusX));
                  plusScore = probe ? recoveryScore(probe) : Number.NaN;
                  scoreProbeEvalCache.set(plusKey, plusScore);
                  scoreProbeExecutedEvaluations += 1;
                }
              }
              if (minusKey !== currentXKey) {
                if (scoreProbeEvalCache.has(minusKey)) {
                  minusScore = Number(scoreProbeEvalCache.get(minusKey));
                } else {
                  const probe = await tryOpticalStep(() => evalSQPAtX(minusX));
                  minusScore = probe ? recoveryScore(probe) : Number.NaN;
                  scoreProbeEvalCache.set(minusKey, minusScore);
                  scoreProbeExecutedEvaluations += 1;
                }
              }
              if (Core) {
                const [side, slope] = Core.recovery_probe(coordinateBestScore, plusScore, minusScore, step);
                scoreGradient[col] = slope;
                if (side !== 0) {
                  coordinateBestScore = side > 0 ? plusScore : minusScore;
                  coordinateBestX = side > 0 ? plusX : minusX;
                }
                bumpOptimizerProfileCount('rustRecoveryProbes');
              } else {
                if (Number.isFinite(plusScore) && plusScore < coordinateBestScore) {
                  coordinateBestScore = plusScore;
                  coordinateBestX = plusX;
                }
                if (Number.isFinite(minusScore) && minusScore < coordinateBestScore) {
                  coordinateBestScore = minusScore;
                  coordinateBestX = minusX;
                }
                if (Number.isFinite(plusScore) && Number.isFinite(minusScore)) {
                  scoreGradient[col] = (plusScore - minusScore) / (2 * step);
                }
              }
              const probesCompleted = probeIndex + 1;
              const scoreImprovement = Number.isFinite(coordinateBestScore) && Number.isFinite(score0)
                ? Math.max(0, score0 - coordinateBestScore)
                : 0;
              const relImproveThreshold = Number.isFinite(score0)
                ? Math.max(1e-12, Math.abs(score0) * kktSqpScoreProbeEarlyAcceptRelImprove)
                : Number.POSITIVE_INFINITY;
              const probeAbsDx = Number(scoreProbeRankedColumns[probeIndex]?.absDx) || 0;
              const probeRelDx = maxProbeAbsDx > 0 ? (probeAbsDx / maxProbeAbsDx) : 0;
              const canEarlyExit = probesCompleted >= kktSqpScoreProbeMinColumns && scoreImprovement > 0;
              const lowLeverageTail = canEarlyExit && probeRelDx <= kktSqpScoreProbeEarlyExitDxRatio;
              const confidentImprovement = canEarlyExit && scoreImprovement >= relImproveThreshold;
              if (lowLeverageTail || confidentImprovement) {
                scoreProbeEarlyExit = true;
                break;
              }
            }
            const scoreProbeDirection = buildSqpModelGradientFallbackDirection(
              scoreGradient,
              trustScales,
              trustRegionDeltaEff,
            );
            if (__profile && __profile.counts) {
              __profile.counts.kktSqpScoreProbeRecoveries = (Number(__profile.counts.kktSqpScoreProbeRecoveries) || 0) + 1;
              __profile.counts.kktSqpScoreProbeEvaluations = (Number(__profile.counts.kktSqpScoreProbeEvaluations) || 0) + scoreProbeExecutedEvaluations;
              if (scoreProbeEarlyExit) {
                __profile.counts.kktSqpScoreProbeEarlyExits = (Number(__profile.counts.kktSqpScoreProbeEarlyExits) || 0) + 1;
              }
            }
            if (coordinateBestX) {
              const aug1 = await evalAugmentedResiduals(coordinateBestX, lambdaVec, mu, currentMaxViol);
              accepted = true;
              nextX = coordinateBestX;
              acceptedCost = evaluateSqpFilterMerit(aug1.base, mu);
              acceptedScore = coordinateBestScore;
              acceptedAlpha = 1;
              acceptedDxStep = coordinateBestX.map((value, col) => value - currentX[col]);
              acceptedRho = 0;
              lastJ = null;
              lastX = null;
              lastR = null;
              forceJacobianRefreshNextIter = true;
              if (__profile && __profile.counts) {
                __profile.counts.kktSqpCoordinateProbeAccepts = (Number(__profile.counts.kktSqpCoordinateProbeAccepts) || 0) + 1;
              }
            }
            if (!accepted && scoreProbeDirection) {
              for (const alpha of recoveryAlphas) {
                const dxStep = scoreProbeDirection.map(value => alpha * value);
                const trialX = await feasibleTrial(currentX.map((value, col) => value + dxStep[col]));
                if (!trialX) continue;
                const trialKey = buildKktXKey(trialX);
                if (recoveryTriedKeys.has(trialKey)) {
                  if (__profile?.counts) {
                    __profile.counts.kktSqpRecoveryDedupSkips = (Number(__profile.counts.kktSqpRecoveryDedupSkips) || 0) + 1;
                  }
                  continue;
                }
                recoveryTriedKeys.add(trialKey);
                const aug1 = await tryOpticalStep(() => evalAugmentedResiduals(trialX, lambdaVec, mu, currentMaxViol));
                if (!aug1) continue;
                const score1 = recoveryScore(aug1.base);
                lastAlpha = alpha;
                if (Core ? !Core.lm_accept(score0 - 1e-12, score1) : !Number.isFinite(score1) || score1 >= score0 - 1e-12) continue;
                accepted = true;
                nextX = trialX;
                acceptedCost = evaluateSqpFilterMerit(aug1.base, mu);
                acceptedScore = score1;
                acceptedAlpha = alpha;
                acceptedDxStep = trialX.map((value, i) => value - currentX[i]);
                acceptedRho = 0;
                lastJ = null;
                lastX = null;
                lastR = null;
                forceJacobianRefreshNextIter = true;
                break;
              }
            }
          } else if (!accepted && (kktRejectStreak + 1) >= kktSqpScoreProbeRejectStreak && __profile?.counts) {
            __profile.counts.kktSqpScoreProbeSkipped = (Number(__profile.counts.kktSqpScoreProbeSkipped) || 0) + 1;
          }
        }
        
        // Once per stalled start, try to satisfy the non-pupil constraints
        // before solving the stop. Keep the original box and all hard limits.
        let stopSeed:number[]|undefined;
        if (!discrete && !accepted && !preFeasible && !triedStopSeed && allowLimits && apertureLimits.length
            && directLimits.some(({req})=>req.operand==='FNO_IMG' && req.op==='=')) {
          triedStopSeed=true;
          syncTrialMedia();
          if (canPrepareLimits) await projectLimits(currentX);
          stopSeed=trialLimits?.stopSeed(currentX,trustScales);
          if (stopSeed) {
            nextX=stopSeed;
            bumpOptimizerProfileCount('kktStopProposals');
          }
        }
        // Keep the Jacobian, backtracking and rejected probes on one
        // aperture. Recheck a proposed winner with its traced apertures
        // before recording it. This includes edge-thickness constraints.
        if ((accepted || stopSeed) && autoRadii) {
          // A step that passed with the last apertures can fail after tracing
          // the new clear diameters. Shorten the same feasible step before
          // discarding it. Every retry is a fresh projection and full reading.
          const direction = nextX.map((v,i)=>v-currentX[i]);
          const scale = acceptedAlpha;
          const retries = dynamicEdges && preFeasible ? Math.min(3, Math.max(0,backtrackLimit-1)) : 0;
          let invalidate = false;
          for (let attempt = 0; attempt <= retries; ++attempt) {
            const fraction = 2 ** -attempt;
            if (attempt) {
              bumpOptimizerProfileCount('kktApertureBacktracks');
              const shorter = await feasibleTrial(currentX.map((v,i)=>v+fraction*direction[i]));
              if (!shorter || buildKktXKey(shorter) === lineSearchCurrentXKey) continue;
              nextX = shorter;
            }
            applyXToDesignState(nextX);
            const stage = stageApertures();
            if (stage && !stage.changed && !attempt && !stopSeed) break;
            accepted = false;
            invalidate = true;
            try {
              if (!stage) continue;
              const projected = stopSeed ? await tryOpticalStep(()=>retraceStopSeed(nextX))
                : await correctApertureLimits(nextX);
              if (!projected || (discrete && !discrete.contains(projected))) {
                bumpOptimizerProfileCount('kktEdgeProjectionRejects');
                continue;
              }
              if (projected!==nextX) bumpOptimizerProfileCount('kktEdgeRepairs');
              nextX = projected;
              const measured = await tryOpticalStep(() =>
                evalSQPAtXUncached(nextX, null, { forceFullOperandEval: true }));
              if (!measured) continue;
              const {residuals} = buildAugmentedResidualsFromBase(measured, lambdaVec, mu, currentMaxViol);
              const cost = useKktSqp || projectedAl ? evaluateSqpFilterMerit(measured, mu)
                : 0.5 * residuals.reduce((sum, v) => sum + v * v, 0);
              const score = measured.requirementScore;
              const violation = Math.max(0, ...measured.constraints);
              if (!passesFilter(measured, cost, score, violation)) {
                bumpOptimizerProfileCount('kktApertureMeritRejects');
                continue;
              }
              accepted = true;
              acceptedCost = cost;
              acceptedScore = score;
              if (stopSeed) {
                noFeasibleStep=false;
                bumpOptimizerProfileCount('kktStopSeedAccepted');
              }
              acceptedMaxViolation = violation;
              acceptedBaseEval = measured;
              acceptedAlpha = scale * fraction;
              acceptedDxStep = nextX.map((value,i)=>value-currentX[i]);
              const pred = predictedReductionForStep(acceptedDxStep);
              acceptedRho = pred > 1e-30 ? (cost0 - cost) / pred : 0;
              kktEvalCache.clear();
              kktApproxEvalCache.clear();
              kktNeighborOperandCache.clear();
              if (attempt) bumpOptimizerProfileCount('kktApertureRecovered');
              break;
            } finally {
              if (!accepted) {
                stage?.rollback();
                applyXToDesignState(currentX);
              }
            }
          }
          if (invalidate) {
            forceJacobianRefreshNextIter = true;
            lastJ = lastX = lastR = null;
            resetSqpBfgsState();
          }
        }
        // 【修正】ステップが受け入れられたかどうかで、Nielsenの適応的ダンピングを行う
        bumpOptimizerProfileCount(accepted ? 'kktAcceptedSteps' : 'kktRejectedSteps');
        if (!accepted) {
          // 失敗：進まない。ダンピングを増やして次回はより安全な歩幅にする
          // A rejected edge correction restores the identical aperture set.
          // Only a full, unchanged linearization can be used for a retry.
          if (!kktApproxEvalCacheEnabled && ((rayNormal && singlePassSpots) ||
              (apertureLimits.length && mode===0 && !hasArithmetic && !multiScenario && !kktHasMtfResidualItems))) {
            retryModel = {x:currentX.slice(), r:r0.slice(), J, H:rayNormal, analytic:lastAnalytic};
          }
          kktRejectStreak++;  // 【追加】Consecutive rejection counter
          if (qconVariableFlags.some(Boolean)
            || (kktRejectStreak >= kktForceRefreshOnRejectStreak && jacobianReuseSinceRefresh >= 2)) {
            forceJacobianRefreshNextIter = true;
          }
          
          const rejectedDamping = adjustDamping(
            { damping: lmDamp, rejectMultiplier: lmDampRejectMultiplier },
            {
              accepted: false,
              gainRatio: 0,
              hessianScale: lmDampHessianScale,
            },
          );
          lmDamp = rejectedDamping.damping;
          lmDampRejectMultiplier = rejectedDamping.rejectMultiplier;
          applyXToDesignState(currentX);
          postEvalCached = preEval;
          iterAcceptedCompositeEval = kktEvaluationToComposite(preEval);
          
          // 【追加】リジェクト（失敗）時は歩幅の限界を狭めてより慎重にする
          const rejectedRadius = updateTrustRegionRadiusWithOptionalWasm({
            predictedReduction: predictedReductionForStep(dx),
            actualReduction: 0,
            currentRadius: trustRegionDeltaEff,
            minRadius: 0.01,
            maxRadius: 2.0,
            gammaDec: 0.5,
            gammaInc: 1.1
          });
          trustRegionDeltaEff = Number.isFinite(rejectedRadius)
            ? rejectedRadius
            : Math.max(0.01, trustRegionDeltaEff * 0.5);
          
          // Broyden状態をリセット（リジェクト時は有限差分から再計算）
          // lastJ is kept so next iteration can do partial finite-diff refresh.
          lastX = null;
          lastR = null;
          broydenSkipCount = 0;

          if (kktRejectStreak >= kktRollbackRejectStreak && Array.isArray(bestX)) {
            const shouldRollback = shouldRollbackRejectedSqpState(currentX, bestX, trustScales);
            if (shouldRollback) {
              currentX = bestX.slice();
              applyXToDesignState(currentX);
              trustRegionDeltaEff = Math.max(0.01, trustRegionDeltaEff * 0.5);
              const rollbackDamping = initializeAdaptiveSqpDamping(
                2e-4,
                lmDampHessianScale,
                2e-4,
              );
              lmDamp = rollbackDamping.damping;
              lmDampRejectMultiplier = rollbackDamping.rejectMultiplier;
            } else {
              lmDampRejectMultiplier = 2;
            }
            lastJ = null;
            lastX = null;
            lastR = null;
            resetSqpBfgsState();
            forceJacobianRefreshNextIter = true;
            if (__profile && __profile.counts) {
              const recoveryCounter = shouldRollback
                ? 'kktSqpRejectRollbacks'
                : 'kktSqpRejectAtBestRecoveries';
              __profile.counts[recoveryCounter] = (Number(__profile.counts[recoveryCounter]) || 0) + 1;
              if (shouldRollback) {
                __profile.counts.kktSqpDampingResets = (Number(__profile.counts.kktSqpDampingResets) || 0) + 1;
              }
            }
            if (shouldRollback) {
              kktRejectStreak = 0;
            }
            nonmonotoneAcceptStreak = 0;
          }
          
          // 【追加】Auto Soft-Restart: ダンピングをリセットして別の角度から再探索
          // ただし、μ と λ（制約の「壁の記憶」）はリセットしない。何度も同じ壁にぶつかるループを防ぐため
          const restartRejectThreshold = (currentMaxViol >= kktSoftRestartHighViolThreshold)
            ? Math.min(kktSoftRestartRejectStreak, kktSoftRestartRejectStreakHighViol)
            : kktSoftRestartRejectStreak;
          if (kktRejectStreak >= restartRejectThreshold) {
            consecutiveRestarts++;
            console.log(`[${constrainedLabel}] Auto soft-restart triggered at iter ${iter} (${kktRejectStreak} consecutive rejects, threshold=${restartRejectThreshold}, maxViol=${currentMaxViol.toExponential(2)}, restart #${consecutiveRestarts})`);

            const restartBestTolerance = Math.max(1e-10, Math.abs(bestScore) * 1e-10);
            const noGainSinceRestart = Number.isFinite(softRestartBestScore)
              && bestScore >= softRestartBestScore - restartBestTolerance;
            if (consecutiveRestarts >= 2 && noGainSinceRestart) {
              currentX = bestX.slice();
              applyXToDesignState(currentX);
              break;
            }
            softRestartBestScore = bestScore;
            
            // 【新機能】連続リスタートが3回を超えたら、μを減らして脱出を試みる
            if (consecutiveRestarts >= 3 && mu > 10) {
              const oldMu = mu;
              mu = Math.max(1, mu * 0.5);  // μを半分にする
              console.log(`[${constrainedLabel}] Too many restarts (${consecutiveRestarts}), reducing penalty: ${oldMu.toExponential(2)} -> ${mu.toExponential(2)}`);
            }
            
            // 【修正】mu と lambdaVec はリセットしない。壁の記憶を保ったまま、ダンピングだけ安全な値に
            // mu = Math.max(1, ...);  <-- 削除：ペナルティ記憶を保つ
            // lambdaVec = [];         <-- 削除：ラグランジュ乗数の蓄積を保つ
            
            lmDamp = 1e-1;  // 安全な初期ダンピング値
            lmDampRejectMultiplier = 2;
            kktRejectStreak = 0;
            violStagnationIter = 0;
            currentX = bestX.slice();  // 一番良かった場所から再開
            
            // 【重要】bestXを設計変数に設定（これがないと評価が正しくない）
            for (let k = 0; k < n; k++) {
              if (jointState && varIds && k < varIds.length) {
                setJointDesignVariableValue(jointState, varIds[k], bestX[k]);
              } else if (activeCfg && varIds && k < varIds.length) {
                setDesignVariableValue(activeCfg, varIds[k], bestX[k]);
              }
            }
            
            // Broyden状態もリセット（再スタート時は有限差分から再計算）
            lastJ = null;
            lastX = null;
            lastR = null;
            broydenSkipCount = 0;
            resetSqpBfgsState();
            forceJacobianRefreshNextIter = true;
            
            continue;
          }
        } else {
          kktRejectStreak = 0;  // 【追加】Reset counter on success
          consecutiveRestarts = 0;  // 【追加】受理されたら連続リスタートもリセット
          if (discrete && !discrete.contains(nextX)) throw Error('Outside allowed values / 許容値外');
          currentX = nextX;
          sqpBfgsUpdatePending = useBfgs
            && acceptedSqpModelStep
            && acceptedAlpha >= 0.5
            && Number.isFinite(acceptedRho)
            && acceptedRho >= kktJacobianPoorModelRho;
          nonmonotoneAcceptStreak = acceptedScore < (bestScore - 1e-12)
            ? 0
            : nonmonotoneAcceptStreak + 1;

          // A small accepted line-search factor means the current trust region
          // overestimates this local model. Start the next iteration near the
          // proven step rather than re-evaluating the same rejected full steps.
          if (acceptedAlpha < 0.5 && (!useKktSqp || kktSqpShrinkTrustOnBacktrack || (edgeSteps && blockedTrials>0))) {
            trustRegionDeltaEff = Math.max(0.01, trustRegionDeltaEff * acceptedAlpha);
          }

          const acceptedRelCostDrop = Math.abs(cost0 - acceptedCost) / Math.max(1, Math.abs(cost0));
          const invalidAcceptedModel = !Number.isFinite(acceptedRho) || acceptedRho <= 0;
          const poorModel = (invalidAcceptedModel || acceptedRho < kktJacobianPoorModelRho)
            && acceptedRelCostDrop < kktJacobianPoorModelRelImprove;
          if (poorModel) {
            poorModelStreak++;
          } else {
            poorModelStreak = 0;
          }
          if (invalidAcceptedModel || poorModelStreak >= kktJacobianPoorModelStreakForRefresh) {
            forceJacobianRefreshNextIter = true;
          } else {
            forceJacobianRefreshNextIter = false;
          }
          
          if (acceptedSqpModelStep && acceptedBaseEval && acceptedDxStep) {
            bumpOptimizerProfileCount('kktSqpModelStepAccepts');
            // A single Broyden correction is unreliable after a nonlinear
            // focus/stop correction. Reuse J only for a locally accurate model.
            const actual = acceptedBaseEval.residuals;
            if (enforceRequiredLimits && (Core
              ? Core.relinearize(Float64Array.from(r0), Float64Array.from(J.slice(0, actual.length).flat()),
                  Float64Array.from(acceptedDxStep), Float64Array.from(actual))
              : needsSqpRelinearization(r0, J, acceptedDxStep, actual))) {
              lastJ = null;
              forceJacobianRefreshNextIter = true;
              bumpOptimizerProfileCount('kktSqpRelinearizations');
            }
          }

          // 【追加】ステップがアクセプトされた時点で、実際に設計変数をセット
          // これにより、UIが現在値を認識できるようになる
          applyXToDesignState(currentX);
          
          const acceptedPredictedReduction = predictedReductionForStep(acceptedDxStep || dx.map(v => acceptedAlpha * v));
          const acceptedActualReduction = Number.isFinite(cost0) && Number.isFinite(acceptedCost)
            ? (cost0 - acceptedCost)
            : 0;
          if (acceptedRho > 0.75) {
              const expandedRadius = updateTrustRegionRadiusWithOptionalWasm({
                predictedReduction: acceptedPredictedReduction,
                actualReduction: acceptedActualReduction,
                currentRadius: trustRegionDeltaEff,
                minRadius: 0.01,
                maxRadius: 2.0,
                gammaDec: 0.9,
                gammaInc: 1.25
              });
              trustRegionDeltaEff = Number.isFinite(expandedRadius)
                ? expandedRadius
                : Math.min(2.0, trustRegionDeltaEff * 1.25);
          } else if (acceptedAlpha === 1 && acceptedRho > 0.25) {
            trustRegionDeltaEff = Math.min(2.0, trustRegionDeltaEff * 1.1);
          } else {
            const reducedRadius = updateTrustRegionRadiusWithOptionalWasm({
              predictedReduction: acceptedPredictedReduction,
              actualReduction: acceptedActualReduction,
              currentRadius: trustRegionDeltaEff,
              minRadius: 0.01,
              maxRadius: 2.0,
              gammaDec: 0.9,
              gammaInc: 1.1
            });
            trustRegionDeltaEff = Number.isFinite(reducedRadius)
              ? reducedRadius
              : Math.max(0.01, trustRegionDeltaEff * 0.9);
          }
          const acceptedDamping = adjustDamping(
            { damping: lmDamp, rejectMultiplier: lmDampRejectMultiplier },
            {
              accepted: true,
              gainRatio: acceptedRho,
              hessianScale: lmDampHessianScale,
            },
          );
          lmDamp = acceptedDamping.damping;
          lmDampRejectMultiplier = acceptedDamping.rejectMultiplier;

          // 【高速化】evalSQPAtX(currentX) を一度だけ計算し、ベスト更新ログ・bestMerit 計算で共有する
          // （以前は新ベスト達成時に同じ x で 2 回呼んでいた。kktEvalCache はあるが冗長を排除）
          const acceptedConstraintEval = (acceptedBaseEval && typeof acceptedBaseEval === 'object')
            ? acceptedBaseEval
            : await evalSQPAtX(currentX);
          postEvalCached = acceptedConstraintEval;
          const currentEval = kktEvaluationToComposite(acceptedConstraintEval);
          const currentScore = currentEval.score;
          iterAcceptedCompositeEval = currentEval;
          lastAcceptedScore = currentScore;

          const prevBestEval = getBestScoreEvalSoFar();
          const currentEvalWithSnapshot = snapshotAppliedDesign(currentEval);
          recordEval(currentEvalWithSnapshot);
          const prevBestScore = bestScore;
          const acceptedViolationVector = (acceptedConstraintEval.constraints || []).map(c => Math.max(0, c));
          const acceptedViolationNorm = Math.sqrt(acceptedViolationVector.reduce((acc, v) => acc + v * v, 0));
          const bestEvalNow = getBestScoreEvalSoFar();
          if (bestEvalNow) {
            bestScore = bestEvalNow.score;
            bestEval = bestEvalNow;
            if (bestEvalNow !== prevBestEval) {
              bestX = currentX.slice();
              bestScoreXSnapshot = currentX.slice();
            }
            
            if (bestScore < prevBestScore) {
              lastBestIter = iter;
              const improvement = prevBestScore - bestScore;
              const currentViolation = acceptedViolationNorm;
              const status = currentEvalWithSnapshot.feasible ? '✓FEAS' : `Viol:${currentViolation.toExponential(2)}`;
              if (onProgress) {
                try {
                  onProgress({
                    phase: 'accept',
                    iter,
                    current: currentScore,
                    best: bestScore,
                    method: constrainedMethod,
                    multiScenario,
                    requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
                    feasible: currentEvalWithSnapshot.feasible,
                    violationScore: currentEvalWithSnapshot.violationScore,
                    softPenalty: currentEvalWithSnapshot.softPenalty,
                    ...progressMeasurements(currentEvalWithSnapshot),
                    rows: buildOptimizerResultSnapshotForUi()?.opticalSystemRowsSnapshot ?? [],
                    alpha: lastAlpha,
                    rho: acceptedRho
                  });
                } catch (_) {}
              }
            }
          }

          if (catVars.length > 0 && (iter % kktCategoricalSweepInterval === 0)) {
            // A material sweep may take longer than the entire numeric
            // step. Show the committed numeric result before walking the
            // glass list, even if the user stops during the sweep.
            if (onProgress) {
              publishedBeforeGlass = true;
              await onProgress({
                phase: 'numeric-accepted', method: constrainedMethod, iter,
                current: currentScore, best: bestScore, accepted: true,
                feasible: currentEvalWithSnapshot.feasible,
                ...acceptedPrescription(), ...progressMeasurements(currentEvalWithSnapshot),
              });
              await nextFrame();
            }
            const bestEvalBeforeMaterialSweep = getBestScoreEvalSoFar();
            const sweep = await sweepMaterials({
              // Use the same RMS normalization, constraints and field/wavelength sampling as the accepted step.
              evalState: hasHeavyAsyncRequirementOperands
                ? (_id, _from, _to, incumbent) => measureGlass(currentX, incumbent)
                : evalStateKKT,
              iter,
              bestEval: bestEvalBeforeMaterialSweep || currentEval
            });

            if (sweep && sweep.bestEval) {
              recordEval(sweep.bestEval);
            }

            if (sweep && sweep.changed) {
              kktEvalCache.clear();
              kktApproxEvalCache.clear();
              kktNeighborOperandCache.clear();
              syncTrialMedia();
              postEvalCached = null;
              iterAcceptedCompositeEval = sweep.bestEval;
              forceJacobianRefreshNextIter = true;
              lastJ = null;
              lastX = null;
              lastR = null;
              broydenSkipCount = 0;
              resetSqpBfgsState();

              lastAcceptedScore = sweep.bestEval.score;

              const bestEvalAfterMaterialSweep = getBestScoreEvalSoFar();
              if (bestEvalAfterMaterialSweep) {
                bestScore = bestEvalAfterMaterialSweep.score;
                bestEval = bestEvalAfterMaterialSweep;
                if (!bestEvalBeforeMaterialSweep || compareEval(sweep.bestEval, bestEvalBeforeMaterialSweep)) {
                  bestX = currentX.slice();
                  bestScoreXSnapshot = currentX.slice();
                }
              }
            }
          }
          
          // bestMeritは参考値として計算（主にデバッグ用）
          // 【高速化】受理時に評価済みの acceptedConstraintEval / acceptedViolationNorm を再利用
          bestMerit = bestScore + acceptedViolationNorm * 10000;
        }

        // --- 5.5. Stagnation watchdog (auto soft-restart) ---
        // Manual Stop->Run often helps because AL state (damping / local linearization) gets reset.
        // Reproduce that behavior automatically when progress stalls for too long.
        if (accepted && Number.isFinite(lastAcceptedScore) && Number.isFinite(bestScore)) {
          const gap = Math.abs(lastAcceptedScore - bestScore);
          if (gap <= stagnationImproveEps) stagnationIter++;
          else stagnationIter = 0;
        } else {
          stagnationIter++;
        }

        if (stagnationIter >= stagnationIterLimit) {
          const jitterScale = Number.isFinite(Number(opts?.kktStagnationJitterScaled))
            ? Math.max(0, Math.min(0.2, Number(opts.kktStagnationJitterScaled)))
            : 0;
          const restartBase = bestX.slice();
          const qconColumns = qconVariableFlags
            .map((isQcon, index) => isQcon ? index : -1)
            .filter(index => index >= 0);
          const useQconOrthogonalRestart = opts?.kktQconOrthogonalRestart !== false
            && qconColumns.length > 1
            && qconColumns.length === n;
          const restartX = restartBase.slice();
          if (useQconOrthogonalRestart) {
            const mode = Math.floor(qconStagnationRestartIndex / 2) % qconColumns.length;
            const sign = (qconStagnationRestartIndex % 2 === 0) ? 1 : -1;
            const direction = qconColumns.map((_, order) => (
              Math.cos(Math.PI * (order + 0.5) * mode / qconColumns.length)
            ));
            const directionNorm = Math.max(...direction.map(value => Math.abs(value)), 1e-12);
            for (let order = 0; order < qconColumns.length; order++) {
              const col = qconColumns[order];
              const scale = Number.isFinite(varScales[col]) && varScales[col] > 0 ? varScales[col] : 1;
              restartX[col] += sign * direction[order] * scale / directionNorm;
            }
            qconStagnationRestartIndex++;
          } else {
            for (let i = 0; i < restartX.length; i++) {
              const scale = Number.isFinite(varScales[i]) && varScales[i] > 0 ? varScales[i] : 1;
              const sign = ((iter + i) % 2 === 0) ? 1 : -1;
              restartX[i] += sign * jitterScale * scale;
            }
          }

          currentX = discrete ? discrete.project(clampToBounds(restartX)) : clampToBounds(restartX);
          applyXToDesignState(currentX);
          // 【高速化】設計変数が変わったので受理時 composite キャッシュを無効化
          iterAcceptedCompositeEval = null;

          lmDamp = 2e-4;
          lmDampRejectMultiplier = 2;
          trustRegionDeltaEff = kktInitialTrustRegion;
          kktRejectStreak = 0;
          lastJ = null;
          lastX = null;
          lastR = null;
          broydenSkipCount = 0;
          resetSqpBfgsState();
          forceJacobianRefreshNextIter = true;
          stagnationIter = 0;

          if (onProgress) {
            try {
              onProgress({
                phase: 'restart',
                iter,
                current: lastAcceptedScore,
                best: bestScore,
                method: constrainedMethod,
                multiScenario,
                requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
                reason: useQconOrthogonalRestart ? 'qcon-orthogonal-restart' : 'stagnation-auto-restart'
              });
            } catch (_) {}
            await nextFrame();
          }

          if (__profile && __profile.counts) {
            __profile.counts.kktIterCount = (Number(__profile.counts.kktIterCount) || 0) + 1;
            __profile.counts.kktIterMs = (Number(__profile.counts.kktIterMs) || 0) + (nowMs() - __iterT0);
          }
        }
        
        // --- 6. Update Lagrange multipliers and penalty (Delayed Schedule) ---

        const post = postEvalCached || await evalSQPAtX(currentX);
        const c = post.constraints || [];
        if (lambdaVec.length !== c.length) lambdaVec = new Array(c.length).fill(0);
        
        let maxViol = 0;
        let activeViolations = 0;
        for (let i = 0; i < c.length; i++) {
          const ci = c[i];
          maxViol = Math.max(maxViol, ci);
          if (ci > 1e-6) activeViolations++;
        }

        // 【重要改善】ALM パラメータ（μ, λ）の遅延更新スケジュール
        // 失敗している（ストール中）時に地形を変えると、LM法の二次予測が永遠に外れるため、
        // 進捗がある時か定期的なイテレーションでのみ更新し、ストール中は地形を固定させる
        const costDiff = Math.abs(cost0 - acceptedCost);
        const relativeCostDiff = costDiff / Math.max(1e-10, cost0);
        const isProgressSlow = accepted && (relativeCostDiff < 1e-3);
        const kktAggressiveViolUpdateThreshold = Number.isFinite(Number(opts?.kktAggressiveViolUpdateThreshold))
          ? Math.max(0, Number(opts.kktAggressiveViolUpdateThreshold))
          : 30;
        const kktAggressiveViolUpdateInterval = Number.isFinite(Number(opts?.kktAggressiveViolUpdateInterval))
          ? Math.max(2, Math.floor(Number(opts.kktAggressiveViolUpdateInterval)))
          : 10;
        const severeViolation = maxViol > kktAggressiveViolUpdateThreshold;
        // 【修正】kktRejectStreak < 3 に緩和：完全に凍結すると無限ループに陥る
        const isTimeToUpdate = run
          ? run.al_due(isProgressSlow, severeViolation, kktAggressiveViolUpdateInterval, kktRejectStreak)
          : (isProgressSlow || (iter > 0 && iter % 15 === 0)
            || (severeViolation && iter > 0 && iter % kktAggressiveViolUpdateInterval === 0)) && kktRejectStreak < 3;

        if (useKktSqp && accepted && Array.isArray(sqpCandidateMultipliers)) {
          lambdaVec = sqpCandidateMultipliers.slice();
        }

        if (isTimeToUpdate) {
          // Check constraint violation trend for penalty scaling
          if (Math.abs(maxViol - lastMaxViol) < 1e-3 * Math.max(1, lastMaxViol)) {
            violStagnationIter++;
          } else {
            violStagnationIter = 0;
          }
          lastMaxViol = maxViol;

          if (Core) {
            const updated = Core.al_update(Float64Array.from(c), Float64Array.from(lambdaVec), mu, maxViol, violStagnationIter);
            if (!useKktSqp) lambdaVec = Array.from(updated.subarray(0, c.length));
            mu = updated[c.length];
            bumpOptimizerProfileCount('rustPenaltyUpdates');
          } else {
            if (!useKktSqp) lambdaVec = c.map((v, i) => Math.max(0, lambdaVec[i] + mu * v));
            let gain = maxViol < 0.01 ? 1 : maxViol > 100 ? 1.2 : maxViol > 20 ? 1.12
              : maxViol > 5 ? 1.08 : maxViol < 1 ? 1.1 : 1.2;
            if (violStagnationIter > 3) gain = Math.max(1.1, gain * 1.2);
            mu = Math.min(1e5, Math.max(1, mu * gain));
          }
          
          // ALM更新時はBroyden状態をリセット（地形が変わったため）
          // Keep lastJ for partial refresh, but disable rank-1 Broyden update across ALM changes.
          lastX = null;
          lastR = null;
          broydenSkipCount = 0;
        }

        if (maxViol > kktHighViolThreshold) {
          if (!Number.isFinite(highViolRef) || maxViol < highViolRef * kktHighViolImproveRatio) {
            highViolRef = maxViol;
            highViolStallIters = 0;
          } else {
            highViolStallIters++;
          }

          if (highViolStallIters >= kktHighViolStallWindow) {
            const highViolJitterScale = Number.isFinite(Number(opts?.kktHighViolJitterScaled))
              ? Math.max(0, Math.min(0.2, Number(opts.kktHighViolJitterScaled)))
              : 0;
            const restartBase = bestX.slice();
            const restartX = restartBase.map((v, i) => {
              const scale = Number.isFinite(varScales[i]) && varScales[i] > 0 ? varScales[i] : 1;
              const sign = ((iter + i) % 2 === 0) ? 1 : -1;
              return v + sign * highViolJitterScale * scale;
            });
            currentX = discrete ? discrete.project(clampToBounds(restartX)) : clampToBounds(restartX);
            applyXToDesignState(currentX);
            lmDamp = Math.max(1e-3, lmDamp);
            mu = Math.max(1, mu * 0.5);
            forceJacobianRefreshNextIter = true;
            lastX = null;
            lastR = null;
            broydenSkipCount = 0;
            resetSqpBfgsState();
            highViolRef = maxViol;
            highViolStallIters = 0;
          }
        } else {
          highViolRef = maxViol;
          highViolStallIters = 0;
        }

        const divergenceScoreRatio = Number.isFinite(bestScore) && Math.abs(bestScore) > 1e-12
          ? (Math.max(0, lastAcceptedScore) / Math.max(1e-12, Math.abs(bestScore)))
          : 1;
        const shouldRollbackToBest = Number.isFinite(divergenceScoreRatio)
          && divergenceScoreRatio > 50
          && maxViol > 20
          && iter > 20;
        if (shouldRollbackToBest) {
          currentX = bestX.slice();
          applyXToDesignState(currentX);
          mu = Math.max(1, mu * 0.3);
          lmDamp = Math.max(1e-3, lmDamp);
          forceJacobianRefreshNextIter = true;
          lastX = null;
          lastR = null;
          broydenSkipCount = 0;
          resetSqpBfgsState();
        }

        // Convergence check: feasible + stable for multiple iterations
        const currentConvCost = cost0;
        const costChange = Number.isFinite(prevConvCost)
          ? Math.abs(prevConvCost - currentConvCost)
          : Number.POSITIVE_INFINITY;
        prevConvCost = currentConvCost;

        if (maxViol <= 1e-6 && accepted && iter >= 5) {
          if (costChange < 1e-6) {
            feasibleConvStreak++;
          } else {
            feasibleConvStreak = 0;
          }

          if (feasibleConvStreak >= 3) {
            break;
          }
        } else {
          feasibleConvStreak = 0;
        }

        if (kktStopWhenBestLeq !== null
          && iter >= kktStopWhenBestLeqMinIter
          && Number.isFinite(bestScore)
          && bestScore <= kktStopWhenBestLeq) {
          break;
        }

        if (Number.isFinite(bestScore)) {
          bestScoreHistory.push(bestScore);

          const noBestRelImprove = (noBestImproveRef - bestScore) / Math.max(1, Math.abs(noBestImproveRef));
          if (noBestRelImprove > kktNoBestImproveRelEps) {
            noBestImproveRef = bestScore;
            noBestImproveIters = 0;
          } else {
            noBestImproveIters++;
          }

          const tailRelImprove = (tailBestRef - bestScore) / Math.max(1, Math.abs(tailBestRef));
          if (tailRelImprove > kktTailStopBestRelImproveEps) {
            tailBestRef = bestScore;
            tailNoImproveIters = 0;
          } else {
            tailNoImproveIters++;
          }

          const relImprove = (plateauBestRef - bestScore) / Math.max(1, Math.abs(plateauBestRef));
          const violImprove = (Number.isFinite(plateauViolRef) ? (plateauViolRef - maxViol) : Number.POSITIVE_INFINITY);
          if (relImprove > kktPlateauBestRelImproveEps || violImprove > kktPlateauViolImproveEps) {
            plateauBestRef = bestScore;
            plateauViolRef = maxViol;
            plateauNoImproveIters = 0;
          } else {
            plateauNoImproveIters++;
          }

          const strictPlateauStop = (iter >= kktPlateauStopMinIter
            && plateauNoImproveIters >= kktPlateauStopWindow
            && maxViol <= kktPlateauMaxViol);
          const relaxedPlateauStop = (iter >= kktPlateauRelaxedMinIter
            && plateauNoImproveIters >= kktPlateauStopWindow
            && maxViol <= kktPlateauRelaxedMaxViol);
          const tailStop = (iter >= kktTailStopMinIter
            && tailNoImproveIters >= kktTailStopWindow
            && maxViol <= kktTailStopMaxViol);
          let windowTailStop = false;
          let windowTailRelImprove = Number.POSITIVE_INFINITY;
          if ((iter - windowTailRefIter) >= kktWindowTailStopWindow) {
            windowTailRelImprove = (windowTailRefBest - bestScore) / Math.max(1, Math.abs(windowTailRefBest));
            if (iter >= kktWindowTailStopMinIter
              && windowTailRelImprove < kktWindowTailStopRelImproveEps
              && maxViol <= kktWindowTailStopMaxViol) {
              windowTailStop = true;
            }
            windowTailRefIter = iter;
            windowTailRefBest = bestScore;
          }

          let windowNoGainStop = false;
          let windowNoGainRelImprove = Number.POSITIVE_INFINITY;
          if (iter >= kktWindowNoGainMinIter && bestScoreHistory.length > kktWindowNoGainWindow) {
            const pastBest = Number(bestScoreHistory[bestScoreHistory.length - 1 - kktWindowNoGainWindow]);
            if (Number.isFinite(pastBest)) {
              windowNoGainRelImprove = (pastBest - bestScore) / Math.max(1, Math.abs(pastBest));
              if (windowNoGainRelImprove < kktWindowNoGainRelImproveEps && maxViol <= kktWindowNoGainMaxViol) {
                windowNoGainStop = true;
              }
            }
          }

          let goodEnoughStop = false;
          let goodEnoughRecentRelImprove = Number.POSITIVE_INFINITY;
          if (iter >= kktGoodEnoughStopMinIter && bestScoreHistory.length > kktGoodEnoughStopWindow) {
            const pastBest = Number(bestScoreHistory[bestScoreHistory.length - 1 - kktGoodEnoughStopWindow]);
            if (Number.isFinite(pastBest)) {
              goodEnoughRecentRelImprove = (pastBest - bestScore) / Math.max(1, Math.abs(pastBest));
              if (goodEnoughRecentRelImprove < kktGoodEnoughStopRecentRelImproveEps && maxViol <= kktGoodEnoughStopMaxViol) {
                goodEnoughStop = true;
              }
            }
          }

          const noBestImproveStop = (
            iter >= kktNoBestImproveMinIter
            && noBestImproveIters >= kktNoBestImproveWindow
            && maxViol <= kktNoBestImproveMaxViol
          );
          const postBestDivergenceStop = (
            iter >= kktPostBestDivergenceMinIter
            && noBestImproveIters >= kktPostBestNoImproveWindow
            && divergenceScoreRatio >= kktPostBestDivergenceRatio
            && maxViol >= kktPostBestDivergenceMaxViol
          );
          const postBestPatienceStop = (
            iter >= kktPostBestPatienceMinIter
            && (iter - lastBestIter) >= kktPostBestPatienceWindow
            && noBestImproveIters >= kktPostBestPatienceWindow
            && ((initialScore - bestScore) / Math.max(1e-12, Math.abs(initialScore)) * 100) >= kktPostBestRequiredImprovePct
            && maxViol <= kktPostBestPatienceMaxViol
          );

          if (kktAutoStopEnabled && (strictPlateauStop || relaxedPlateauStop || tailStop || windowTailStop || windowNoGainStop || goodEnoughStop || noBestImproveStop || postBestDivergenceStop || postBestPatienceStop)) {
            break;
          }
        }

        // 【高速化】受理時に評価した composite を再利用（設計変数が同じ場合）。
        // null（リジェクト時 or stagnation auto-restart 後）の場合のみ再評価する。
        const iterCompositeEval = iterAcceptedCompositeEval ?? evalCompositeFromRequirementsProfiled();
        const requirementScore = Number(iterCompositeEval?.requirementScore);
        const acceptedSnapshot = accepted && onProgress ? buildOptimizerResultSnapshotForUi() : null;

        if (onProgressKKT) {
          const displayScore = accepted ? lastAcceptedScore : bestScore;
          const currentDisplayScore = Number.isFinite(requirementScore)
            ? requirementScore
            : (iterCompositeEval?.score ?? displayScore);
          await onProgressKKT({
            iter: iter,
            current: currentDisplayScore,
            best: bestScore,
            feasible: iterCompositeEval?.feasible ?? post.feasible,
            violationScore: iterCompositeEval?.violationScore,
            softPenalty: iterCompositeEval?.softPenalty,
            alpha: lastAlpha,
            rho: acceptedRho,
            mu: mu,
            maxViol: maxViol,
            lmDamp: lmDamp,
            dampingFactor: lmDamp,
            requirementScore
          });
        }

        // Report progress for UI update
        if (onProgress) {
          try {
            const progressCurrentScore = Number.isFinite(requirementScore)
              ? requirementScore
              : (iterCompositeEval?.score ?? bestScore);
            await onProgress({
              phase: 'iter',
              iter: iter,
              current: progressCurrentScore,
              best: bestScore,
              method: constrainedMethod,
              multiScenario,
              requirementCount: Array.isArray(expandedRequirements) ? expandedRequirements.length : 0,
              feasible: iterCompositeEval?.feasible ?? post.feasible,
              violationScore: iterCompositeEval?.violationScore,
              softPenalty: iterCompositeEval?.softPenalty,
              accepted,
              publishedBeforeGlass,
              rows: acceptedSnapshot?.opticalSystemRowsSnapshot ?? [],
              acceptedSystemConfig: acceptedSnapshot?.systemConfigSnapshot,
              activeViolations: activeViolations,
              maxViolation: maxViol,
              alpha: lastAlpha,
              rho: acceptedRho,
              lmDamp: lmDamp,
              dampingFactor: lmDamp,
              requirementScore,
              ...(accepted ? progressMeasurements(iterCompositeEval) : {}),
              mu: mu
            });
          } catch (_) {}
          await nextFrame();
        }
        if (noFeasibleStep) {
          bumpOptimizerProfileCount('kktNoFeasibleStep');
          break;
        }
        } finally {
          if (__profile && __profile.counts) {
            __profile.counts.kktIterCount = (Number(__profile.counts.kktIterCount) || 0) + 1;
            __profile.counts.kktIterMs = (Number(__profile.counts.kktIterMs) || 0) + (nowMs() - __iterT0);
          }
        }
      }

      if (catVars.length > 0 && hasHeavyAsyncRequirementOperands && !shouldStopKKT() && completedIterations > 0) {
        applyXToDesignState(bestScoreXSnapshot);
        const sweep = await sweepMaterials({
          evalState: evaluateGlassAtBest,
          glassGeometry: {
            apply: ({glassX}) => applyXToDesignState(glassX),
            restore: () => applyXToDesignState(bestScoreXSnapshot),
            measure: async ({glassX}) => ({
              ...kktEvaluationToComposite(await evalSQPAtXUncached(glassX, null, {forceFullOperandEval: true})),
              glassX,
            }),
          },
          commitTrial: ({glassX, ...result}) => {
            applyXToDesignState(glassX);
            bestScoreXSnapshot = glassX.slice();
            bestX = glassX.slice();
            const candidate = snapshotAppliedDesign(result);
            recordEval(candidate);
            return candidate;
          },
          iter: completedIterations,
          bestEval: getBestScoreEvalSoFar()
        });
        if (sweep.changed) {
          bestEval = getBestScoreEvalSoFar();
          bestScore = bestEval.score;
        }
      }


      // Verify the precise saved combination against the current material
      // and apertures before touching the persisted project.
      if (discrete && shouldStopKKT() && enforceRequiredLimits && !getBestScoreEvalSoFar()?.feasible)
        return {ok:true,aborted:true,feasible:false,method:constrainedMethod,iterations:completedIterations,
          reason:'停止しました。必須制約を満たす候補がないため設計を維持しました。 / Stopped before finding a feasible point.'};
      if (discrete && !shouldStopKKT()) {
        const selected=getBestScoreEvalSoFar();
        if (!selected?.blocksSnapshot || (enforceRequiredLimits && !selected.feasible))
          return {ok:false,method:constrainedMethod,reason:'必須制約を満たす許容値が見つかりません。 / No feasible combination found.'};
        checkAllowedSnapshot(selected.blocksSnapshot,selected.assemblySnapshot);
        restoreGroupsByConfigId(groupsByConfigId,snapshotGroupsByConfigId(selected.blocksSnapshot));
        if (selected.assemblySnapshot) restoreAssemblyByConfigId(assemblyByConfigId,selected.assemblySnapshot);
        const point=varIds.map(id=>Number(getJointCurrentValue(jointState,id)));
        applyXToDesignState(point);
        if (autoRadii && !stageApertures()) throw Error('Unable to verify apertures / 自動開口を検証できません。');
        const verified=await evalSQPAtXStrict(point);
        if (!Number.isFinite(verified.requirementScore) || (enforceRequiredLimits && !verified.feasible)
            || !verified.residuals.every(v=>Number.isFinite(v) && Math.abs(v)<1e8))
          throw Error('Unable to verify allowed values / 許容値を検証できません。');
        checkAllowedSnapshot();
        bestX=bestScoreXSnapshot=point;
        bestEval=bestScoreEval=snapshotAppliedDesign(kktEvaluationToComposite(verified));
        bestScore=bestEval.score;
        countKkt('discreteFinalChecks');
      }
      const totalImprovement = initialScore - bestScore;
      const improvementPercent = (totalImprovement / Math.max(1e-10, initialScore)) * 100;
      const t1 = nowMs();
      let restoredBestFinalEval: any = null;
      
      // 【修正】LMメソッドと同じパターン：bestX を手動で適用せず、
      // recordEval() で保存された blocksSnapshot を直接復元する
      // これにより、Stop時も確実にベスト解が復元される
      try {
        const bestFinalEval = getBestScoreEvalSoFar();
        if (bestFinalEval) {
          restoredBestFinalEval = restoreBestStateAndPersist(bestFinalEval);
          try {
            const latestUiSnapshot = buildOptimizerResultSnapshotForUi();
            if (latestUiSnapshot) {
              __lastOptimizerResultSnapshotForUi = latestUiSnapshot;
            }
          } catch (_) {}
        }
      } catch (e) {
        if (discrete) throw e;
        console.error(`[${constrainedLabel}] Error restoring/persisting best state:`, e);
      }

      if (shouldStopKKT()) {
        const stoppedFinalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
        const stoppedBestScore = Number.isFinite(stoppedFinalEval?.score) ? stoppedFinalEval.score : bestScore;
        const stoppedUiSnapshot = buildOptimizerResultSnapshotForUi() || __lastOptimizerResultSnapshotForUi || {};
        return {
          ok: true,
          aborted: true,
          before: savedPupilBefore ?? initialScore,
          best: stoppedBestScore,
          iterations: completedIterations,
          variables: vars.length + catVars.length,
          method: constrainedMethod,
          feasible: stoppedFinalEval?.feasible ?? false,
          violationScore: Number.isFinite(stoppedFinalEval?.violationScore) ? stoppedFinalEval.violationScore : stoppedBestScore,
          softPenalty: Number.isFinite(stoppedFinalEval?.softPenalty) ? stoppedFinalEval.softPenalty : 0,
          objectiveScore: stoppedBestScore,
          hardViolations: stoppedFinalEval?.hardViolations ?? [],
          softViolations: stoppedFinalEval?.softViolations ?? [],
          ...stoppedUiSnapshot
        };
      }

      restorePreOptimizationGlobalsForUiSync();
      publishLatestSystemConfigForUiSync();

      // Final sync to tables - this is critical to reflect values in UI
      try {
        if (!__persistedOptimizerResultForUi && window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
          await window.ConfigurationManager.loadActiveConfigurationToTables({
            applyToUI: true,
            suppressOpticalSystemDataChanged: true,
          });
        }
      } catch (_) {}


      try {
        if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
          recalculateMeritIfSurfaceRangesValid();
        }
      } catch (_) {}

      // Do not run a final System Requirements re-evaluation here. The AL path has
      // just restored/persisted the tracked best snapshot; re-evaluating from the
      // ambient UI table can overwrite that best Req snapshot with the last/host
      // state before the result snapshot is returned to App.tsx.

      // Get final best evaluation for fallback decision (objective-space)
      const bestFinalEval = restoredBestFinalEval || getBestScoreEvalSoFar();
      const finalScore = bestFinalEval ? bestFinalEval.score : bestScore;
      const noKktImprovement = Number.isFinite(finalScore)
        && Number.isFinite(initialScore)
        && finalScore >= (initialScore - 1e-12);
      const kktRelativeImprove = (Number.isFinite(initialScore) && Number.isFinite(finalScore))
        ? ((initialScore - finalScore) / Math.max(1, Math.abs(initialScore)))
        : Number.POSITIVE_INFINITY;
      const disableKktNoImproveFallback = opts?.__disableKktNoImproveFallback === true;
      const kktNoImproveFallbackIterations = Number.isFinite(Number(opts?.kktNoImproveFallbackIterations))
        ? Math.max(1, Math.floor(Number(opts.kktNoImproveFallbackIterations)))
        : Math.min(maxIterations, 20);
      const kktNoImproveFallbackMinRelImprove = Number.isFinite(Number(opts?.kktNoImproveFallbackMinRelImprove))
        ? Math.max(0, Number(opts.kktNoImproveFallbackMinRelImprove))
        : 0.0025;
      const shouldTryCdFallback = !shouldStopKKT()
        && (noKktImprovement || kktRelativeImprove < kktNoImproveFallbackMinRelImprove);
      if (shouldTryCdFallback) {
        console.warn(`[${constrainedLabel}] Improvement is insufficient. Keeping constrained optimizer result.`, {
          iterations: kktNoImproveFallbackIterations,
          variables: vars.length + catVars.length,
          relativeImprove: kktRelativeImprove,
          fallbackEnabled: !disableKktNoImproveFallback,
        });
      }

      // Re-evaluate after best snapshot restore can be non-deterministic for high-field
      // chief-ray solve fallbacks. Prefer the restored best eval if available.
      const finalCompositeEval = restoredBestFinalEval
        || (hasHeavyAsyncRequirementOperands ? bestFinalEval : evalCompositeFromRequirementsProfiled());
      let strictValidation: any = null;
      let strictFinalCompositeEval: any = null;
      if (kktStrictRefineAcceptedCandidates) {
        try {
          const strictTargetX = Array.isArray(bestScoreXSnapshot) && bestScoreXSnapshot.length === currentX.length
            ? bestScoreXSnapshot
            : bestX;
          // The spherical worker kernel owns its launch seeds. At high fields
          // the last trial can leave a different intercept within the aiming
          // tolerance. Verify the winner once with the editor's wavelength
          // batches and fresh launch angles. Freeform requests share the
          // exact stop solver and do not reuse previous launch angles.
          const checkEditorRms = rmsWeight > 0 && !commonSpots && sqpSpotPool && !sqpSpotPool.closed;
          if (checkEditorRms) sqpSpotPool.dispose();
          const strictBaseEval = checkEditorRms
            ? await withTemporaryMeritSampling({ imageHeightAngleSeeds: null }, () => evalSQPAtXStrict(strictTargetX))
            : await evalSQPAtXStrict(strictTargetX);
          captureResiduals('strictConditions', strictBaseEval);
          strictFinalCompositeEval = kktEvaluationToComposite(strictBaseEval);
          strictValidation = {
            executed: true,
            score: Number(strictFinalCompositeEval?.score),
            feasible: !!strictFinalCompositeEval?.feasible,
            violationScore: Number(strictFinalCompositeEval?.violationScore),
            spotRayCount: kktStrictSpotRayCount,
            mtfSamplingSize: kktStrictMtfSamplingSize,
            rayGridSize: kktStrictRayGridSize,
          };
          if (__profile?.counts) {
            __profile.counts.kktStrictFinalVerificationCalls = (Number(__profile.counts.kktStrictFinalVerificationCalls) || 0) + 1;
          }
        } catch (error) {
          strictValidation = {
            executed: false,
            error: String(error instanceof Error ? error.message : error),
            spotRayCount: kktStrictSpotRayCount,
            mtfSamplingSize: kktStrictMtfSamplingSize,
            rayGridSize: kktStrictRayGridSize,
          };
          if (__profile?.counts) {
            __profile.counts.kktStrictFinalVerificationErrors = (Number(__profile.counts.kktStrictFinalVerificationErrors) || 0) + 1;
          }
        }
      }

      const verificationEval = strictFinalCompositeEval || finalCompositeEval;
      const finalViolationScore = Number.isFinite(verificationEval?.violationScore)
        ? verificationEval.violationScore
        : (bestFinalEval?.violationScore ?? 0);
      const finalSoftPenalty = Number.isFinite(verificationEval?.softPenalty)
        ? verificationEval.softPenalty
        : (bestFinalEval?.softPenalty ?? 0);
      const finalFeasible = (verificationEval?.feasible !== undefined)
        ? !!verificationEval.feasible
        : (bestFinalEval?.feasible ?? false);
      const finalBestScore = Number.isFinite(verificationEval?.score)
        ? Number(verificationEval.score)
        : (Number.isFinite(bestFinalEval?.score)
        ? bestFinalEval.score
        : bestScore);
      const finalObjectiveScore = Number.isFinite(finalBestScore)
        ? finalBestScore
        : (Number.isFinite(verificationEval?.score)
          ? verificationEval.score
          : finalScore);

      if (onProgress) {
        try {
          onProgress({
            phase: 'done',
            iter: completedIterations,
            current: finalObjectiveScore,
            best: finalBestScore,
            ms: Math.round(t1 - t0),
            method: constrainedMethod,
            multiScenario,
            feasible: finalFeasible,
            violationScore: finalViolationScore,
            softPenalty: finalSoftPenalty
          });
        } catch (_) {}
      }

      const doneUiSnapshot = buildOptimizerResultSnapshotForUi() || __lastOptimizerResultSnapshotForUi || {};

      return {
        ok: true,
        aborted: shouldStopKKT(),
        before: savedPupilBefore ?? initialScore,
        best: finalBestScore,
        iterations: completedIterations,
        variables: vars.length + catVars.length,
        method: constrainedMethod,
        feasible: finalFeasible,
        violationScore: finalViolationScore,
        softPenalty: finalSoftPenalty,
        objectiveScore: finalObjectiveScore,
        rawRequirementScore: verificationEval?.requirementScore ?? bestFinalEval?.requirementScore,
        unpenalizedCost: verificationEval?.unpenalizedCost ?? bestFinalEval?.unpenalizedCost,
        escapePenalty: verificationEval?.escapePenalty,
        hardViolations: bestFinalEval?.hardViolations ?? [],
        softViolations: bestFinalEval?.softViolations ?? [],
        strictValidation,
        ...((noFeasibleStep || apertureLimits.length > 0) && !finalFeasible && !shouldStopKKT() ? {
          termination:'no-feasible-step',
          stopRadiusHint:!multiScenario && targetConfigIds.length===1
            && groupsByConfigId[limitConfig]?.length===1 && groupsByConfigId[limitConfig][0].id==='sequential'
            ? residualItems.flatMap(({req},i)=>isRequirementLimit(req) && req.operand==='FNO_IMG'
              && req.op==='=' && !Number(req.tol) && verificationEval?.readings?.[2*i+1]>0
              ? [stopRadiusHint(groupsByConfigId[limitConfig][0].rows,verificationEval.readings[2*i],Number(req.target))] : []
            ).find(Boolean) : undefined,
          unmetOperands:Array.from(new Set(residualItems.filter(({req},i)=>
            isRequirementLimit(req) && verificationEval?.readings?.[2*i+1] > 0).map(({req})=>req.operand))),
        } : {}),
        ...doneUiSnapshot
      };
    } catch (e: any) {
      if (e?.__cooptStop) {
        // Stop was requested mid-Jacobian. Restore/persist the best snapshot before
        // returning so the host optical system and requirement tables stay aligned.
        let stoppedFinalEval = getBestScoreEvalSoFar() || getBestEvalSoFar();
        if (hasDiscrete && (!stoppedFinalEval || (enforceRequiredLimits && !stoppedFinalEval.feasible)))
          return {ok:true,aborted:true,feasible:false,method:constrainedMethod,iterations:completedIterations,
            reason:'停止しました。採択可能な候補がないため設計を維持しました。 / No verified combination before Stop.'};
        try {
          stoppedFinalEval = restoreBestStateAndPersist?.(stoppedFinalEval) || stoppedFinalEval;
        } catch (error) { if (hasDiscrete) throw error; }
        const stoppedBestScore = Number.isFinite(stoppedFinalEval?.score) ? stoppedFinalEval.score : bestScore;
        const emergencyStoppedUiSnapshot = buildOptimizerResultSnapshotForUi() || __lastOptimizerResultSnapshotForUi || {};
        return {
          ok: true,
          aborted: true,
          before: savedPupilBefore ?? initialScore,
          best: stoppedBestScore,
          iterations: completedIterations,
          variables: vars.length + catVars.length,
          method: constrainedMethod,
          feasible: stoppedFinalEval?.feasible ?? false,
          violationScore: Number.isFinite(stoppedFinalEval?.violationScore) ? stoppedFinalEval.violationScore : stoppedBestScore,
          softPenalty: Number.isFinite(stoppedFinalEval?.softPenalty) ? stoppedFinalEval.softPenalty : 0,
          objectiveScore: stoppedBestScore,
          hardViolations: stoppedFinalEval?.hardViolations ?? [],
          softViolations: stoppedFinalEval?.softViolations ?? [],
          ...emergencyStoppedUiSnapshot
        };
      }
      console.error(`[${constrainedLabel}] Fatal optimizer error:`, e);
      return {
        ok: false,
        reason: `${constrainedLabel} optimization error: ${String(e)}`
      };
    }
  }

  // Coordinate descent: variable IDs remain stable as the editor refreshes.


  const t0 = nowMs();
  // Multi-scenario CD uses its existing worst-scenario-per-condition score.
  const cdResiduals = hasHeavyAsyncRequirementOperands && !multiScenario ? createResidualEvaluator() : null;
  const evalStateCD = async () => cdResiduals
    ? (await cdResiduals()).composite
    : evalCompositeFromRequirementsProfiled();

  // If a previous run ever set material(V)=AIR, fix it up before starting CD.
  await sanitizeAirMaterialsInDesignIntent({
    activeCfg,
    systemConfig,
    jointState,
    categoricalVars: catVars,
    evalState: evalStateCD,
    onProgress,
    shouldStop,
    multiScenario,
    method: 'cd'
  });

  // If there are only categorical vars, we can still optimize via discrete sweep.
  if (vars.length === 0) {
    const before0Eval = await evalStateCD();
    recordEval(before0Eval);
    const before0 = before0Eval.score;
    let best0 = (getBestEvalSoFar() || before0Eval).score;
    let stall0 = 0;
    let completed0 = 0;

    if (onProgress) {
      try { onProgress({ phase: 'start', iter: 0, current: before0, requirementScore: before0Eval.tableScore, ...progressMeasurements(before0Eval), best: best0, multiScenario, method: 'cd', feasible: before0Eval.feasible, violationScore: before0Eval.violationScore, softPenalty: before0Eval.softPenalty }); } catch (_) {}
      await nextFrame();
    }

    for (const { index, run } of iterations(Core, maxIterations)) {
      const iter = index + 1;
      if (run) bumpOptimizerProfileCount('rustIterations');
      if (shouldStop && shouldStop()) break;
      completed0 = iter;

      const sweep = await sweepMaterials({
        evalState: evalStateCD,
        iter,
        bestEval: getBestEvalSoFar() || before0Eval
      });
      if (sweep && sweep.bestEval) {
        recordEval(sweep.bestEval);
        best0 = (getBestEvalSoFar() || sweep.bestEval).score;
        stall0 = 0;
      } else {
        stall0++;
        if (!runUntilStopped && stall0 >= stallLimit) break;
      }
    }

    const aborted0 = shouldStop ? !!shouldStop() : false;
    const finalEval = getBestEvalSoFar();
    // Ensure final state first, then sync UI/tables from restored best snapshot.
    try {
      restoreBestSnapshotAndPersist({ finalEval, jointState, systemConfig, configsById, targetConfigIds });
    } catch (_) {}

    restorePreOptimizationGlobalsForUiSync();
    publishLatestSystemConfigForUiSync();

    // Final sync to tables
    try {
      if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
        await window.ConfigurationManager.loadActiveConfigurationToTables({
          applyToUI: true,
          suppressOpticalSystemDataChanged: true,
        });
      }
    } catch (_) {}


    try {
      if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
        recalculateMeritIfSurfaceRangesValid();
      }
    } catch (_) {}
    try {
      if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
        window.systemRequirementsEditor.evaluateAndUpdateNow();
      }
    } catch (_) {}
    return {
      ok: true,
      aborted: aborted0,
      before: before0,
      best: best0,
      iterations: completed0,
      variables: catVars.length,
      method: 'cd',
      feasible: finalEval ? finalEval.feasible : true,
      violationScore: finalEval ? finalEval.violationScore : 0,
      softPenalty: finalEval ? finalEval.softPenalty : 0,
      hardViolations: finalEval ? finalEval.hardViolations : [],
      softViolations: finalEval ? finalEval.softViolations : []
    };
  }

  const beforeEval = await evaluateBoxStart(evalStateCD, state => state.score);
  const stepById = new Map();
  for (const v of vars) {
    stepById.set(v.id, initialStepForValue(getJointCurrentValue(jointState, v.id), stepFraction, minStep));
  }
  recordEval(beforeEval);
  const before = beforeEval.score;
  let best = (getBestEvalSoFar() || beforeEval).score;

  if (onProgress) {
    try {
      onProgress({ phase: 'start', iter: 0, current: before, requirementScore: beforeEval.tableScore, ...progressMeasurements(beforeEval), best, multiScenario, feasible: beforeEval.feasible, violationScore: beforeEval.violationScore, softPenalty: beforeEval.softPenalty });
    } catch (_) {}
    await nextFrame();
  }

  let stall = 0;
  let completedIterations = 0;

  if (shouldStop && shouldStop()) {
    if (onProgress) {
      try { onProgress({ phase: 'stopped', iter: 0, current: before, best, multiScenario }); } catch (_) {}
      await nextFrame();
    }
    const finalEval = getBestEvalSoFar();
    return {
      ok: true,
      aborted: true,
      before,
      best,
      iterations: 0,
      variables: vars.length + catVars.length,
      method: 'cd',
      feasible: finalEval ? finalEval.feasible : true,
      violationScore: finalEval ? finalEval.violationScore : 0,
      softPenalty: finalEval ? finalEval.softPenalty : 0,
      hardViolations: finalEval ? finalEval.hardViolations : [],
      softViolations: finalEval ? finalEval.softViolations : []
    };
  }

  for (const { index, run } of iterations(Core, maxIterations)) {
    const iter = index + 1;
    if (run) bumpOptimizerProfileCount('rustIterations');
    if (shouldStop && shouldStop()) {
      if (onProgress) {
        try { onProgress({ phase: 'stopped', iter, current: best, best, multiScenario }); } catch (_) {}
        await nextFrame();
      }
      break;
    }

    completedIterations = iter;

    let improvedThisIter = false;

    // Discrete sweep for Material variables (if any)
    if (catVars && catVars.length > 0) {
      const sweep = await sweepMaterials({
        evalState: evalStateCD,
        iter,
        bestEval: getBestEvalSoFar() || beforeEval
      });
      if (sweep && sweep.changed && sweep.bestEval) {
        recordEval(sweep.bestEval);
        best = (getBestEvalSoFar() || sweep.bestEval).score;
        improvedThisIter = true;
      }
    }

    // Refresh variable list each outer iter (in case user toggled flags mid-run)
    const curJointVars = enumerateJointVariables({ targetConfigIds, groupsByConfigId, assemblyByConfigId, activeConfigId });
    const curVars = (Array.isArray(curJointVars.numeric) ? curJointVars.numeric : [])
      .map(coerceBlankAsphereToZero)
      .filter(v => v && typeof v.value === 'number' && Number.isFinite(v.value));
    // The retained candidate is the next coordinate's exact baseline.
    // Discard this one-entry cache at every new sweep (including glass edits).
    let retained: typeof beforeEval | undefined;
    for (const v of curVars) {
      if (shouldStop && shouldStop()) {
        if (onProgress) {
          try { onProgress({ phase: 'stopped', iter, variableId: v.id, current: best, best, multiScenario }); } catch (_) {}
          await nextFrame();
        }
        break;
      }

      const step0 = stepById.has(v.id) ? stepById.get(v.id) : initialStepForValue(v.value, stepFraction, minStep);
      let step = step0;

      const baseValue = v.value;
      let bestLocalValue = baseValue;
      const baseEvalVar = retained ?? await evalStateCD();
      if (retained) bumpOptimizerProfileCount('cdBaselineReuses');
      let bestLocalEval = baseEvalVar;

      const candidates = Core ? Core.cd_candidates(baseValue, step, stepFraction, minStep)
        : [baseValue + step, baseValue - step];
      if (Core) bumpOptimizerProfileCount('rustCoordinatePairs');
      for (const cand of candidates) {
        if (shouldStop && shouldStop()) {
          if (onProgress) {
            try { onProgress({ phase: 'stopped', iter, variableId: v.id, current: best, best, multiScenario }); } catch (_) {}
            await nextFrame();
          }
          break;
        }

        if (!Number.isFinite(cand)) continue;

        const okSet = setJointDesignVariableValue(jointState, v.id, cand);
        if (!okSet) continue;

        const actual = Number(getJointCurrentValue(jointState, v.id));
        if (actual === baseValue) continue;
        let e;
        try { e = await evalStateCD(); }
        catch (error) {
          if (!rejectOpticalProbe(error)) throw error;
          continue;
        } finally {
          setJointDesignVariableValue(jointState, v.id, baseValue);
        }

        if (onProgress) {
          try {
            onProgress({
              phase: 'candidate',
              iter,
              variableId: v.id,
              baseValue,
              candidateValue: actual,
              current: e.score,
              best,
              multiScenario,
              feasible: e.feasible,
              violationScore: e.violationScore,
              softPenalty: e.softPenalty
            });
          } catch (_) {}
          await nextFrame();
        }

        if (Core) bumpOptimizerProfileCount('rustTrialChecks');
        if (compareEval(e, bestLocalEval)) {
          bestLocalEval = e;
          bestLocalValue = actual;
        }
      }

      if (shouldStop && shouldStop()) {
        // Break out after candidate loop
        break;
      }

      if (autoRadii && compareEval(bestLocalEval, baseEvalVar)) {
        setJointDesignVariableValue(jointState, v.id, bestLocalValue);
        const stage = stageApertures();
        if (!stage) bestLocalEval = baseEvalVar;
        else if (stage.changed) {
          bestLocalEval = await evalStateCD().catch(error => {
            if (!rejectOpticalProbe(error)) throw error;
            return baseEvalVar;
          });
          if (!compareEval(bestLocalEval, baseEvalVar)) stage.rollback();
        }
        if (!compareEval(bestLocalEval, baseEvalVar)) setJointDesignVariableValue(jointState, v.id, baseValue);
      }
      if (compareEval(bestLocalEval, baseEvalVar)) {
        // Accept improvement
        const applied = setJointDesignVariableValue(jointState, v.id, bestLocalValue);
        retained = applied && Number(getJointCurrentValue(jointState,v.id)) === bestLocalValue
          ? bestLocalEval : undefined;

        recordEval(bestLocalEval);
        best = (getBestEvalSoFar() || bestLocalEval).score;
        improvedThisIter = true;

        if (onProgress) {
          try {
            await onProgress({
              phase: 'accept',
              ...(autoRadii ? acceptedPrescription() : {}),
              iter,
              variableId: v.id,
              acceptedValue: bestLocalValue,
              requirementScore: bestLocalEval.tableScore ?? bestLocalEval.requirementScore,
              ...progressMeasurements(bestLocalEval),
              current: best,
              best,
              multiScenario,
              feasible: bestLocalEval.feasible,
              violationScore: bestLocalEval.violationScore,
              softPenalty: bestLocalEval.softPenalty
            });
          } catch (_) {}
          await nextFrame();
        }
        // Keep step (or slightly grow later if desired)
      } else {
        // Restore and shrink step
        const restored = setJointDesignVariableValue(jointState, v.id, baseValue);
        retained = restored && Number(getJointCurrentValue(jointState,v.id)) === baseValue
          ? baseEvalVar : undefined;

        step = Core ? Core.cd_shrink(step0, stepDecay, minStep) : Math.max(minStep, step0 * stepDecay);
        stepById.set(v.id, step);

        if (onProgress) {
          try {
            onProgress({
              phase: 'reject',
              iter,
              variableId: v.id,
              current: best,
              best,
              multiScenario,
              feasible: baseEvalVar.feasible,
              violationScore: baseEvalVar.violationScore,
              softPenalty: baseEvalVar.softPenalty
            });
          } catch (_) {}
          await nextFrame();
        }
      }
    }

    if (shouldStop && shouldStop()) {
      break;
    }

    if (improvedThisIter) {
      stall = 0;
    } else {
      stall++;
      if (!runUntilStopped) {
        const steps = Float64Array.from(stepById.values());
        const done = Core ? Core.cd_done(steps, minStep, stall, stallLimit)
          : stall >= stallLimit || steps.every(s => s <= minStep * 1.01);
        if (done) break;
      }
    }
  }

  // Final sync to tables (expanded surface table etc.)
  try {
    const finalEval = getBestEvalSoFar();
    restoreBestSnapshotAndPersist({ finalEval, jointState, systemConfig, configsById, targetConfigIds });
  } catch (_) {}

  restorePreOptimizationGlobalsForUiSync();
  publishLatestSystemConfigForUiSync();

  try {
    if (window.ConfigurationManager && typeof window.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
      await window.ConfigurationManager.loadActiveConfigurationToTables({
        applyToUI: true,
        suppressOpticalSystemDataChanged: true,
      });
    }
  } catch (_) {}


  try {
    // Update UI once at the end
    if (window.meritFunctionEditor && typeof window.meritFunctionEditor.calculateMerit === 'function') {
      recalculateMeritIfSurfaceRangesValid();
    }
  } catch (_) {}
  try {
    if (window.systemRequirementsEditor && typeof window.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
      window.systemRequirementsEditor.evaluateAndUpdateNow();
    }
  } catch (_) {}

  const t1 = nowMs();

  const finalEval = getBestEvalSoFar();
  const finalCompositeEval = cdResiduals && finalEval ? finalEval : evalCompositeFromRequirementsProfiled();
  const finalViolationScore = Number.isFinite(finalCompositeEval?.violationScore)
    ? finalCompositeEval.violationScore
    : (finalEval ? finalEval.violationScore : 0);
  const finalSoftPenalty = Number.isFinite(finalCompositeEval?.softPenalty)
    ? finalCompositeEval.softPenalty
    : (finalEval ? finalEval.softPenalty : 0);
  const finalFeasible = (finalCompositeEval?.feasible !== undefined)
    ? !!finalCompositeEval.feasible
    : (finalEval ? finalEval.feasible : true);
  const finalBestScore = Number.isFinite(finalEval?.score)
    ? finalEval.score
    : best;
  const finalObjectiveScore = Number.isFinite(finalBestScore)
    ? finalBestScore
    : (Number.isFinite(finalCompositeEval?.score)
      ? finalCompositeEval.score
      : best);

  if (onProgress) {
    try {
      onProgress({ phase: 'done', iter: completedIterations, current: finalObjectiveScore, best: finalBestScore, multiScenario, ms: Math.round(t1 - t0), feasible: finalFeasible, violationScore: finalViolationScore, softPenalty: finalSoftPenalty });
    } catch (_) {}
    await nextFrame();
  }

  const aborted = shouldStop ? !!shouldStop() : false;
  return {
    ok: true,
    aborted,
    before,
    best: finalBestScore,
    iterations: completedIterations,
    variables: vars.length + catVars.length,
    method: 'cd',
    feasible: finalFeasible,
    violationScore: finalViolationScore,
    softPenalty: finalSoftPenalty,
    objectiveScore: finalObjectiveScore,
    ...buildOptimizerResultSnapshotForUi(),
    hardViolations: finalEval ? finalEval.hardViolations : [],
    softViolations: finalEval ? finalEval.softViolations : []
  };
  } finally {
    // Always restore global overrides, even on early return/errors.
    try {
      setPrescriptionOverrideGlobal(__persistedOptimizerResultForUi ? undefined : __prevPrescriptionOverride);
    } catch (_) {}
    try {
      setAssemblyOverrideGlobal(__persistedOptimizerResultForUi ? undefined : __prevAssemblyOverride);
    } catch (_) {}
    try {
      if (typeof globalThis !== 'undefined') {
        if (__persistedOptimizerResultForUi) {
          try { delete globalThis.__cooptOpticalSystemRowsOverride; } catch (_) {
            globalThis.__cooptOpticalSystemRowsOverride = null;
          }
        } else {
          globalThis.__cooptOpticalSystemRowsOverride = __prevOpticalRowsOverride;
        }
      }
    } catch (_) {}
    try {
      setScenarioOverrideGlobal((__prevScenarioOverride && typeof __prevScenarioOverride === 'object') ? __prevScenarioOverride : null);
    } catch (_) {}
    if (taStopTimer !== undefined) clearInterval(taStopTimer);
    taPool?.dispose();
    sqpSpotPool?.dispose();

    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevMeritFastMode !== undefined) globalThis.__cooptMeritFastMode = __prevMeritFastMode;
        else {
          try { delete globalThis.__cooptMeritFastMode; } catch (_) {}
        }
      }
    } catch (_) {}

    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevDisableRayTraceDebug !== undefined) globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG = __prevDisableRayTraceDebug;
        else {
          try { delete globalThis.__COOPT_DISABLE_RAYTRACE_DEBUG; } catch (_) {}
        }
      }
    } catch (_) {}

    // Always restore operand evaluator hook.
    try {
      if (__prevCalcOperandValue && editor && typeof editor.calculateOperandValue === 'function') {
        editor.calculateOperandValue = __prevCalcOperandValue;
      }
    } catch (_) {}

    // Always restore the profile context.
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevOptimizerProfileContext !== undefined) globalThis.__cooptOptimizerProfileContext = __prevOptimizerProfileContext;
        else {
          try { delete globalThis.__cooptOptimizerProfileContext; } catch (_) {}
        }
      }
    } catch (_) {}

    // Restore persisted fallback toggle.
    try {
      if (typeof globalThis !== 'undefined') {
        if (__prevDisablePersistedTableFallback !== undefined) (globalThis as any).__cooptDisablePersistedTableFallback = __prevDisablePersistedTableFallback;
        else {
          try { delete (globalThis as any).__cooptDisablePersistedTableFallback; } catch (_) {}
        }

        if (__prevTaEvalRunId !== undefined) (globalThis as any).__cooptTaEvalRunId = __prevTaEvalRunId;
        else {
          try { delete (globalThis as any).__cooptTaEvalRunId; } catch (_) {}
        }

        try { delete (globalThis as any).__cooptEvalXKey; } catch (_) {}
        try { delete (globalThis as any).__cooptEvalXKeyApproxTa; } catch (_) {}
      }
    } catch (_) {}

    // Persist + print profile summary.
    try {
      const aborted = shouldStop ? !!shouldStop() : false;
      if (!__profileEmitted) __emitProfileSummary({ ok: true, aborted });
    } catch (_) {
      try { if (!__profileEmitted) __emitProfileSummary(null); } catch (_) {}
    }
  }
  });
}

// Global entrypoint (console-driven)
if (typeof window !== 'undefined') {
  window['OptimizationMVP'] = {
    run: runOptimizationMVP,
    profileRun: profileOptimizationRun,
    compareWasmPilot: compareWasmPilotBenchmark,
    compareMatrixFree: compareMatrixFreeBenchmark,
    compareTsVsNative: compareTsVsNativeOptimizerBenchmark,
    compareKktAnalyticEq: compareKktAnalyticEqBenchmark,
    compareGlobalVsKkt: compareGlobalVsKktBenchmark,
    exportBenchmarkCsv: exportWasmPilotBenchmarkCsv,
    exportMatrixFreeCsv: exportMatrixFreeBenchmarkCsv,
    exportMatrixFreeJson: exportMatrixFreeBenchmarkJson,
    exportGlobalVsKktJson: exportGlobalVsKktBenchmarkJson,
    exportEscapeSnapshotsArchive,
    listEscapeSnapshots,
    getLastProfile: getLastOptimizeProfile,
    pickAnalyticCandidates: pickAnalyticDerivativeCandidates,
    stop: () => {
      __optimizerStopRequested = true;
      try {
        if (typeof globalThis !== 'undefined') {
          globalThis.__stopOptimization = true;
        }
      } catch (_) {}
      try {
        void requestOptimizerStop().catch(() => {});
      } catch (_) {}
    }
  };
}
