export type OpticalWorkerMode = 'auto' | 'off';

const key = 'coopt.opticalWorkerMode';
let sessionMode: OpticalWorkerMode = 'auto';
let runMode: OpticalWorkerMode | undefined;

export function readOpticalWorkerMode(): OpticalWorkerMode {
  try { return localStorage.getItem(key) === 'off' ? 'off' : 'auto'; }
  catch { return sessionMode; }
}

export function setOpticalWorkerMode(mode: OpticalWorkerMode) {
  sessionMode = mode;
  try { localStorage.setItem(key, mode); } catch { /* Keep the selection for this session. */ }
  window.dispatchEvent(new Event(key));
}

export function subscribeOpticalWorkerMode(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) listener();
  };
  window.addEventListener(key, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(key, listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function opticalWorkersEnabled(): boolean {
  return (runMode ?? readOpticalWorkerMode()) === 'auto' && typeof Worker !== 'undefined';
}

// Each optical Worker loads its own WASM heap and catalog. The processor count
// alone can overcommit a tab. When memory is not reported (e.g. WebKit),
// two lanes kept the 21-field MTF stable even with other windows running.
// Treat the device estimate only as an upper bound, never as free RAM.
export function opticalWasmWorkerLimit(maxWorkers: number): number {
  const memory = typeof navigator === 'undefined' ? NaN :
    Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory);
  const limit = Number.isFinite(memory) && memory > 0 ? Math.floor(memory) : 2;
  return Math.max(1, Math.min(maxWorkers, limit));
}

// Keep the mode for this optimization even when another tab edits the preference.
export async function withOptimizerWorkerMode<T>(run: () => Promise<T>): Promise<T> {
  if (runMode !== undefined) return run();
  runMode = readOpticalWorkerMode();
  try { return await run(); } finally { runMode = undefined; }
}
