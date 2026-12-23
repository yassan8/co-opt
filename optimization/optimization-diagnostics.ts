// Keep only numerical diagnostics. An accepted design can carry its entire
// optical prescription, so never retain progress events in the UI history.
export type RunInfo = {
  method: string;
  grid?: number;
  spokes?: number;
  limit: number;
  variables?: number;
  requirements?: number;
  hardLimits?: boolean;
  autoDiff?: boolean;
};
type Counts = Record<string, number>;
type Decision = 'start' | 'accept' | 'reject' | 'restart' | 'finish' | 'stop' | 'error';
export type DiagnosticRow = {
  step: number;
  round: number;
  decision: Decision;
  elapsedMs?: number;
  evaluations?: number;
  score?: number;
  improvement?: number;
  feasible?: boolean;
  violation?: number;
  alpha?: number;
  damping?: number;
  rho?: number;
};
export type RunReport = {
  id: string;
  at: number;
  sequence: number;
  info: RunInfo;
  status: 'running' | 'done' | 'stopped' | 'error';
  phase: string;
  elapsedMs: number;
  iteration: number;
  accepted: number;
  rejected: number;
  score?: number;
  best?: number;
  initial?: number;
  counters?: Counts;
  rows: DiagnosticRow[];
  omitted: number;
  reason?: string;
  engine?: string;
};

const finite = (x: unknown): number | undefined =>
  typeof x === 'number' && Number.isFinite(x) ? x : undefined;

const keys = [
  'evaluations', 'evaluationMs', 'spotRequirementBatchCalls', 'spotRequirementBatchMs', 'spotBatchTimings',
  'kktAdJacobianCalls', 'kktAdJacobianMs', 'kktAdFallbacks', 'kktMixedJacobianCalls',
  'kktJacobianReuseCalls', 'kktAdRetryReuses', 'kktFiniteDiffJacobianCalls',
  'kktFiniteDiffJacobianMs', 'kktFiniteDiffColumnsEffective', 'kktLineSearchBacktracks',
  'kktEvalCacheHits', 'kktEvalCacheApproxHits', 'kktUntraceableTrials', 'kktChiefChecks', 'kktChiefCheckMs',
  'sharedDistortionRows', 'skippedSpotFields', 'nativeOperandReuses',
  'nativeSpotRequests', 'nativeSpotSubmittedFields', 'nativeSpotFailedBatches', 'nativeSpotFailedKernelMs',
  'untraceableProbes', 'untraceableGlassTrials', 'kktMtfBatchJobs', 'kktMtfBatchMs', 'kktMtfBatchCalls',
  'nextFrameCalls', 'nextFrameMs', 'onProgressCalls', 'onProgressMs',
  'cdBaselineReuses', 'kktRepeatedChiefBlocks', 'kktStrictSpotReuses',
  'rustSqpRecoveryDirections', 'rustSqpRecoveryAccepts', 'rustBoundedAlCalls',
  'oxideAimBatches', 'oxideAimedRays', 'oxideTracedRays', 'oxideDifferentiatedRays', 'oxideOpdRays', 'cubeclOpdRays',
  'cubeclAimBatches', 'cubeclAimedRays', 'cubeclTracedRays', 'cubeclDifferentiatedRays',
  'nativeSpotRayonCalls','nativeSpotSerialCalls','nativeSpotTimed','nativeSpotPrepareMs','nativeSpotKernelMs','nativeSpotWaitMs',
  'rustGlobalProposals', 'globalTraces', 'globalUsableStarts', 'globalSelectedStarts',
  'rustEscapeGradients', 'rustEscapeEvaluations', 'rustEscapeDepartures',
  'lmJacobianMs', 'lmJacobianCalls', 'lmColumns', 'kktDirectLimitTrials',
  'rustTrialRestores', 'rustRestoreFallbacks',
  'glassSurfaceSweeps', 'glassCandidateTrials', 'glassAcceptedChanges',
  'glassRankedSurfaces', 'glassRankedCandidates', 'glassRankedSelected', 'glassRankingFallbacks',
  'glassApertureRetries', 'glassApertureRecoveries', 'glassMatchedExtras', 'glassBoundaryExtras', 'glassReserveTrials',
  'kktGlassEvaluations', 'kktGlassLimitRejections', 'glassFullEvaluations', 'glassEvaluationMs',
  'glassPowerRejections', 'glassFanRejections', 'kktTaRefinedColumns', 'kktTaRefinementMisses',
  'glassUntraceableSeeds', 'glassSeedRecoveries', 'glassInvalidEdgeSeeds', 'kktEdgeBatches',
  'glassProjectionChanges', 'glassProjectionChecks', 'glassProjectionCalls', 'glassProjectionMs',
  'kktTaBatchPrefetchCalls', 'kktTaBatchPrefetchMs', 'kktTaBatchPrefetchSeededValues',
  'autoApertureChecks', 'autoApertureMs', 'kktApertureBacktracks', 'kktApertureRecovered',
  'kktApertureMeritRejects', 'kktEdgeProjectionRejects',
  'rustTrialBatches', 'rustTrialPoints', 'rustTrialRetries', 'kktCollapsedPupils', 'kktLimitProjectionFallbacks',
] as const;

// A global search may create more than one local solver. Fold the counters
// from completed solvers once, without retaining their buffers or profiles.
function readCounts(previous: Counts, live: Counts) {
  const result: Counts = {};
  for (const key of keys) result[key] = (previous[key] ?? 0) + (finite(live[key]) ?? 0);
  result.evaluations += (live.evalResidualsNowCalls || 0) + (live.evalCompositeCalls || 0);
  result.evaluationMs += (live.evalResidualsNowMs || 0) + (live.evalCompositeMs || 0);
  return result;
}

export class OptimizationDiagnostics {
  private live?: Counts;
  private previous: Counts = {};
  private last = -Infinity;
  private start = performance.now();
  private round = 1;
  private hasFeasible = false;
  private lastConfirmed?: number;
  private report: RunReport;

  constructor(id: string, info: RunInfo, private send: (report: RunReport) => void) {
    this.report = {id, sequence:0, at: Date.now(), info, status:'running', phase:'start', elapsedMs:0,
      iteration:0, accepted:0, rejected:0, omitted:0, rows:[]};
    this.flush();
  }

  bind = (counts: Counts) => {
    if (this.live && counts !== this.live) this.previous = readCounts(this.previous, this.live);
    this.live = counts;
  };

  private flush() {
    const r = this.report;
    r.elapsedMs = this.last = Math.max(0, performance.now() - this.start);
    if (this.live) r.counters = readCounts(this.previous, this.live);
    r.sequence++;
    try { this.send({...r, info:{...r.info}, rows:r.rows.slice()}); }
    catch { /* Closing a diagnostics pane must never interrupt a calculation. */ }
  }

  private record(decision: Decision, ev: Record<string, any>, value?: number) {
    const r = this.report;
    const score = finite(value);
    const accepted = decision === 'accept';
    const improvement = accepted && this.lastConfirmed != null && score != null
      ? this.lastConfirmed - score : undefined;
    const feasible = typeof ev.feasible === 'boolean' ? ev.feasible : undefined;
    if (score != null && decision !== 'reject') {
      r.initial ??= score;
      r.score = this.lastConfirmed = score;
      // Prefer a feasible design even when the penalty-free score increases.
      const valid = !r.info.hardLimits || feasible === true;
      if (valid && !this.hasFeasible) r.best = score;
      else if (valid || !this.hasFeasible) r.best = Math.min(r.best ?? Infinity, score);
      this.hasFeasible ||= valid;
    }
    if (accepted) r.accepted++;
    if (decision === 'reject') r.rejected++;
    if (r.rows.length === 500) { r.rows.shift(); r.omitted++; }
    r.rows.push({
      step:r.iteration, round:this.round, decision, elapsedMs:ev.replayed ? undefined : performance.now()-this.start,
      evaluations:this.live ? readCounts(this.previous, this.live).evaluations : undefined,
      score:decision === 'reject' ? this.lastConfirmed : score, improvement, feasible,
      violation:finite(ev.maxViolation), alpha:finite(ev.alpha), rho:finite(ev.rho),
      damping:finite(ev.dampingFactor ?? ev.lambda),
    });
    // Keep all decisions even when CD advances faster than a screen refresh.
    if (r.status !== 'running' || decision === 'start' || performance.now() - this.start - this.last >= 100)
      this.flush();
  }

  update(ev: Record<string, any>) {
    const r = this.report;
    if (r.status !== 'running') return;
    const phase = String(ev.phase ?? '');
    const sqp = ev.method === 'kkt' || ev.method === 'kkt-sqp';
    const discrete = ev.kind === 'categorical';
    // KKT sends an early 'accept' hint and then the actual decision. In LM
    // the 'iter' notification comes before the trial. Count each decision once.
    const kktDecision = sqp && phase === 'iter' && typeof ev.accepted === 'boolean';
    const otherDecision = (!sqp || discrete || ev.nativeStep) && (phase === 'accept' || phase === 'reject');
    this.round = finite(ev.escapeLoop) ?? this.round;
    r.phase = phase;
    r.info.limit = finite(ev.escapeProgress?.limit) ?? r.info.limit;
    r.info.variables ??= finite(ev.cols) ?? finite(ev.variableCount);
    r.info.requirements = finite(ev.requirementCount) ?? r.info.requirements;
    if (phase === 'escape-restart') {
      this.lastConfirmed = undefined;
      return this.record('restart',ev);
    }
    const index = (finite(ev.escapeProgress?.offset) ?? 0) + (finite(ev.iter) ?? 0);
    if (kktDecision || otherDecision) {
      r.iteration = Math.max(r.iteration, index + (kktDecision ? 1 : 0));
      const accept = kktDecision ? ev.accepted : phase === 'accept';
      return this.record(accept ? 'accept' : 'reject', ev, finite(ev.requirementScore));
    }
    if (phase === 'start' && this.lastConfirmed == null && finite(ev.requirementScore) != null) {
      return this.record('start',ev,ev.requirementScore);
    }
    if (performance.now() - this.start - this.last >= 150) this.flush();
  }

  // The Web worker streams individual decisions. Native returns the same
  // history in a single response with no timestamps for individual steps.
  shapeStep(step: {iterations: number; accepted: number; cost: number}) {
    const r = this.report;
    if (r.status !== 'running' || step.iterations < r.iteration) return;
    r.iteration = step.iterations;
    r.phase = 'iter';
    const decision = step.iterations === 0 ? 'start' : step.accepted > r.accepted ? 'accept' : 'reject';
    this.record(decision, {}, step.cost);
  }

  completeShape(result: {initialCost: number; cost: number; iterations: number; stopReason: string;
      history: {cost: number; accepted: boolean; factor?: number; damping?: number; constraintViolation?: number}[]},
      engine: string) {
    const r = this.report;
    if (r.status !== 'running') return;
    if (!r.rows.length) this.record('start', {replayed:true}, result.initialCost);
    for (let i = 0; i < result.history.length; i++) {
      const h = result.history[i];
      if (i >= r.iteration) {
        r.iteration = i + 1;
        this.record(h.accepted ? 'accept' : 'reject', {replayed:true}, h.cost);
      }
      const j = i + 1 - r.omitted;
      if (r.rows[j]) r.rows[j] = {...r.rows[j], alpha:finite(h.factor), damping:finite(h.damping),
        violation:finite(h.constraintViolation)};
    }
    this.finish('done', result.cost, {iterations:result.iterations, reason:result.stopReason, engine});
  }

  finish(status: 'done' | 'stopped' | 'error', score?: number,
         result: {reason?: string; variables?: number; iterations?: number; engine?: string; feasible?: boolean} = {}) {
    const r = this.report;
    if (r.status !== 'running') return;
    r.status = status;
    r.phase = status;
    r.reason = result.reason;
    r.engine = result.engine;
    r.info.variables = finite(result.variables) ?? r.info.variables;
    r.iteration = finite(result.iterations) ?? r.iteration;
    this.record(status === 'error' ? 'error' : status === 'stopped' ? 'stop' : 'finish',
      result, finite(score) ?? this.lastConfirmed);
    this.live = undefined;
  }
}
