import { storageGetItem } from '../../utils/local-storage-gateway.ts';
import { useSyncExternalStore } from 'react';
import { COMMAND_MODEL_EVENT, readCommandDocument } from './browser-command-host.ts';
import { newLensDocument } from './command-engine.ts';

type Snapshot = ReturnType<typeof readCommandDocument>;
let snapshot: Snapshot;
let signature: string | null;
const listeners = new Set<() => void>();
const getSnapshot = () => {
  if (!snapshot) {
    try { snapshot = readCommandDocument(); }
    catch { snapshot = { configId: '', owned: false, surfaceCount: 0, document: newLensDocument() }; }
  }
  return snapshot;
};
export function refreshCommandSnapshot() {
  try {
    const next = readCommandDocument();
    signature = storageGetItem('systemConfigurations');
    if (JSON.stringify(snapshot) !== JSON.stringify(next)) {
      snapshot = next;
      listeners.forEach(listener => listener());
    }
  } catch { /* Configuration tables can still be initializing. */ }
  return getSnapshot();
}
let stopWatching: (() => void) | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stopWatching) {
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === 'systemConfigurations') refreshCommandSnapshot();
    };
    window.addEventListener(COMMAND_MODEL_EVENT, refreshCommandSnapshot);
    window.addEventListener('coopt:system-configurations-updated', refreshCommandSnapshot);
    window.addEventListener('storage', onStorage);
    // Some legacy editors persist asynchronously without a same-window event.
    const timer = window.setInterval(() => {
      if (storageGetItem('systemConfigurations') !== signature) refreshCommandSnapshot();
    }, 1200);
    stopWatching = () => {
      clearInterval(timer);
      window.removeEventListener(COMMAND_MODEL_EVENT, refreshCommandSnapshot);
      window.removeEventListener('coopt:system-configurations-updated', refreshCommandSnapshot);
      window.removeEventListener('storage', onStorage);
    };
    refreshCommandSnapshot();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { stopWatching?.(); stopWatching = undefined; }
  };
}
export const useCommandSnapshot = () => useSyncExternalStore(subscribe, getSnapshot);
