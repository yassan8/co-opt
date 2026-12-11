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

// Keep the mode for this optimization even when another tab edits the preference.
export async function withOptimizerWorkerMode<T>(run: () => Promise<T>): Promise<T> {
  if (runMode !== undefined) return run();
  runMode = readOpticalWorkerMode();
  try { return await run(); } finally { runMode = undefined; }
}
