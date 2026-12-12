import { useSyncExternalStore } from 'react';
import type { Configuration } from '../../data/table-configuration';

type LensConfiguration = Pick<Configuration, 'id' | 'opticalSubsystems'>;
export type LensPreviewUpdate =
  | { runId: string; phase: 'start' | 'end' }
  | { runId: string; phase: 'accepted'; configurations: LensConfiguration[] };

export const lensPreviewEvent = 'coopt:optimizer-lens-preview';
let activeRun: string | null = null;
let accepted: LensConfiguration[] = [];
const listeners = new Set<() => void>();

export function receiveLensPreview(update: LensPreviewUpdate) {
  if (update.phase === 'start') activeRun = update.runId;
  if (update.runId !== activeRun) return;
  if (update.phase === 'end') activeRun = null;
  accepted = update.phase === 'accepted' ? update.configurations : [];
  for (const listener of listeners) listener();
}

window.addEventListener(lensPreviewEvent, event => receiveLensPreview((event as CustomEvent<LensPreviewUpdate>).detail));
window.addEventListener('coopt:project-replaced', () => {
  if (activeRun) receiveLensPreview({ runId: activeRun, phase: 'end' });
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAcceptedLensConfiguration(configId?: Configuration['id']) {
  return useSyncExternalStore(subscribe, () => accepted.find(config => config.id === configId));
}
