import { getUsageHost } from './usage-channel';
import { usagePacket } from './usage-schema';

/** Per-view trace. Only successful optical kernels can add evidence. Environment,
 * availability, settings, attempted calls and graphics are deliberately ignored. */
export type Engine = 'native-rust' | 'rust-wasm' | 'javascript';
export type ExecutionStatus = 'idle' | 'running' | 'completed' | 'partial' | 'cancelled' | 'failed';
export type Evidence = {
  stage: string; engine: Engine;
  computeDevice?: 'Metal' | 'Vulkan' | 'WebGPU';
  accelerator?: 'cubecl-cuda' | 'cuda-oxide' | 'cuda-cufft';
  rayonWorkersObserved?: number; webWorkersObserved?: number;
};
export type ExecutionReport = {
  operation: string; status: ExecutionStatus; steps: Evidence[]; reused: readonly string[];
  nativeRust: boolean | null; rustWasm: boolean | null; rayon: boolean | null;
  rayonWorkersObserved: number; webWorkersObserved: number;
  cubecl: boolean | null; cuda: boolean | null;
};

type Listener = () => void;
const listeners = new Set<Listener>();
let active: Execution | undefined;
let synchronousOwner: Execution | undefined;
const idle: ExecutionReport = {
  operation: '', status: 'idle', steps: [], reused: Object.freeze([]), nativeRust: null, rustWasm: null,
  rayon: null, rayonWorkersObserved: 0, webWorkersObserved: 0, cubecl: null, cuda: null,
};
Object.freeze(idle.steps);
let snapshot: ExecutionReport = Object.freeze(idle);

export function executionSnapshot() { return snapshot; }
export function currentExecution() { return synchronousOwner ?? active; }

/** An iframe can call a calculation on the model-owning window. Carry its
 * observer only over synchronous work. A Promise never holds the host scope.
 * Async adapters must capture the owner at dispatch and report on success. */
export function withExecution<T>(owner: Execution | undefined, fn: () => T): T {
  if (!owner || owner === currentExecution()) return fn();
  const previous = synchronousOwner;
  synchronousOwner = owner;
  try { return fn(); } finally { synchronousOwner = previous; }
}

/** Discard the old view's receipt when its output is removed. */
export function resetExecution() {
  if (active || snapshot === idle) return;
  publish(idle);
}

function publish(report: ExecutionReport) {
  // UI events and diagnostics must not abort the optical calculation.
  snapshot = Object.freeze(report);
  try {
    if (typeof window !== 'undefined') (window as any).__cooptExecutionReport = snapshot;
  } catch { /* A locked-down host may reject diagnostic properties. */ }
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.error('Execution listener failed', error); }
  }
}
export function subscribeExecution(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const workers = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;

export class Execution {
  private steps = new Map<string, Evidence>();
  private reused = new Set<string>();
  private status: ExecutionStatus = 'running';
  private outcome?: 'failed' | 'cancelled' | 'partial';

  private readonly sendUsage = getUsageHost()?.capture();
  private readonly startedAt = this.sendUsage ? performance.now() : 0;
  constructor(readonly operation: string, private readonly method?:string) {}

  /** A late worker or a stale popup must never update the next calculation. */
  add = (evidence: Evidence) => {
    if (active !== this || this.status !== 'running') return;
    const { stage, engine } = evidence;
    if (!stage || !['native-rust', 'rust-wasm', 'javascript'].includes(engine)) return;
    const accelerator = engine === 'native-rust' &&
      (evidence.accelerator === 'cubecl-cuda' || evidence.accelerator === 'cuda-oxide' || evidence.accelerator === 'cuda-cufft')
      ? evidence.accelerator : undefined;
    const computeDevice = engine==='native-rust' && ['Metal','Vulkan'].includes(evidence.computeDevice ?? '')
      ? evidence.computeDevice : undefined;
    const id = engine + '/' + stage + '/' + (accelerator ?? '') + '/' + (computeDevice ?? '');
    const previous = this.steps.get(id);
    const rayon = workers(evidence.rayonWorkersObserved);
    const web = workers(evidence.webWorkersObserved);
    if (previous && rayon <= (previous.rayonWorkersObserved || 0) && web <= (previous.webWorkersObserved || 0)) return;
    this.steps.set(id, Object.freeze({ stage, engine, ...(accelerator && { accelerator }), ...(computeDevice && { computeDevice }),
      rayonWorkersObserved: Math.max(previous?.rayonWorkersObserved || 0, rayon),
      webWorkersObserved: Math.max(previous?.webWorkersObserved || 0, web),
    }));
    this.publish();
  };

  // For responses returned across a view boundary. Use the producer's identifier,
  // never a command name (several runNative... functions also implement WASM).
  response = (stage: string, value: any) => {
    if (!value || value.error || value.ok === false) return;
    const backend = String(value.backend ?? '');
    const engine = backend === 'web-typescript' ? 'javascript'
      : /^(?:web-|tauri-)?rust-wasm(?:$|[-+:])/.test(backend) ? 'rust-wasm'
      : /^native-rust(?:$|[-+:])/.test(backend) ? 'native-rust' : null;
    if (!engine) return;
    this.add({ stage, engine, accelerator: value.accelerator, rayonWorkersObserved: value.rayonWorkersObserved,
      webWorkersObserved: value.webWorkersObserved });
  };

  reuse(stage: string) {
    if (active !== this || this.status !== 'running' || this.reused.has(stage)) return;
    this.reused.add(stage);
    this.publish();
  }

  mark(outcome: 'failed' | 'cancelled' | 'partial') {
    if (outcome !== 'partial' || !this.outcome) this.outcome = outcome;
  }

  finish() {
    if (active !== this || this.status !== 'running') return;
    this.status = this.outcome ?? 'completed';
    this.publish();
    if (active === this) active = undefined;
    if (this.sendUsage) {
      try {
        const packet=usagePacket(this.operation, this.method, this.status,
          performance.now()-this.startedAt, Array.from(this.steps.values()));
        if(packet) this.sendUsage(packet);
      } catch { /* Optional usage reporting must not interfere with a result. */ }
    }
  }

  publish() {
    if (active !== this) return;
    publish(executionReport(this.operation, this.status, Array.from(this.steps.values()), Array.from(this.reused)));
  }
}

// Inline MDI analyses have their own worker lifetimes but share the page.
// Their evidence must not replace a concurrent workspace operation.
export function executionReport(operation: string, status: ExecutionStatus, steps: Evidence[], reused: string[] = []): ExecutionReport {
  const rayonWorkersObserved = Math.max(0, ...steps.map(s => s.rayonWorkersObserved || 0));
  const webWorkersObserved = Math.max(0, ...steps.map(s => s.webWorkersObserved || 0));
  const absent = steps.length && status === 'completed' ? false : null;
  Object.freeze(steps);
  return {
    operation, status, steps, rayonWorkersObserved, webWorkersObserved,
    reused: Object.freeze(reused),
    nativeRust: steps.some(s => s.engine === 'native-rust') || absent,
    rustWasm: steps.some(s => s.engine === 'rust-wasm') || absent,
    rayon: rayonWorkersObserved > 0 || absent,
    cubecl: steps.some(s => s.accelerator === 'cubecl-cuda') || absent,
    cuda: steps.some(s => !!s.accelerator) || absent,
  };
}

export function beginExecution(operation: string, method?:string) {
  active = new Execution(operation, method);
  active.publish();
  return active;
}

export function computationFailed(error?: unknown, owner = currentExecution()) {
  const cancelled = (error as any)?.name === 'AbortError' || (error as any)?.code === 'CANCELLED'
    || /cancelled|canceled|aborted|中止/i.test(String(error));
  owner?.mark(cancelled ? 'cancelled' : 'failed');
}
