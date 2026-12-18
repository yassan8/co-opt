import {useSyncExternalStore} from 'react';
import {isTauriRuntime} from '../desktop/runtime';
import {OptimizationDiagnostics, type RunInfo, type RunReport} from '../../optimization/optimization-diagnostics';

const key = 'coopt.optimization.debug';
const event = 'coopt:optimizer-diagnostic';
let memory = false;
let latest: RunReport | null = null;
const listeners = new Set<() => void>();

export function readDebugMode() {
  try { return localStorage.getItem(key) === '1'; }
  catch { return memory; }
}

export function setDebugMode(value: boolean) {
  memory = value;
  try { localStorage.setItem(key, value ? '1' : '0'); }
  catch { /* Allow session use with storage disabled. */ }
  window.dispatchEvent(new Event(key));
}

function subscribeMode(listener: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === key || e.key === null) listener();
  };
  window.addEventListener(key, listener);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(key, listener);
    window.removeEventListener('storage', storage);
  };
}
export const useDebugMode = () => useSyncExternalStore(subscribeMode, readDebugMode);

function subscribeReport(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useRunReport = () => useSyncExternalStore(subscribeReport, () => latest);

function publish(value: RunReport | null) {
  latest = value;
  for (const listener of listeners) listener();
}

export function receiveDiagnostics(value: RunReport) {
  if (!value?.id || !readDebugMode()) return;
  if (latest && (value.id === latest.id ? value.sequence <= latest.sequence : value.at < latest.at)) return;
  publish(value);
}

// Listen in the host, even with the pane closed. Only the pane subscribes to
// per-step changes. No scores, optical parameters or history in localStorage.
export function installDiagnostics() {
  const receive = (e: Event) => receiveDiagnostics((e as CustomEvent<RunReport>).detail);
  window.addEventListener(event, receive);
  return () => {
    window.removeEventListener(event, receive);
    publish(null);
  };
}

export function beginDiagnostics(host: Window, id: string, info: RunInfo) {
  if (!readDebugMode()) return;
  return new OptimizationDiagnostics(id, info, report => {
    if (host === window && isTauriRuntime()) {
      void import('@tauri-apps/api/event').then(({emitTo}) =>
        emitTo('main', 'coopt-optimize-progress', {ts:crypto.randomUUID(), diagnostics:report})
      ).catch(() => {});
    } else {
      host.dispatchEvent(new CustomEvent(event, {detail:report}));
    }
  });
}
