import { useSyncExternalStore } from 'react';
import type { Configuration } from '../../data/table-configuration';
import type { RequirementSnapshot } from '../../optimization/requirement-snapshot';

type LensConfiguration = Pick<Configuration, 'id' | 'opticalSubsystems'>;
export type LensPreviewUpdate =
  | { runId: string; phase: 'start' | 'end' }
  | { runId: string; phase: 'evaluation'; requirements: RequirementSnapshot[] }
  | { runId: string; phase: 'accepted'; configurations: LensConfiguration[]; requirements?: RequirementSnapshot[] };

export const lensPreviewEvent = 'coopt:optimizer-lens-preview';
let activeRun: string | null = null;
let accepted: LensConfiguration[] = [];
let measurements: ReadonlyMap<string, RequirementSnapshot> | undefined;
const listeners = new Set<() => void>();

export function receiveLensPreview(update: LensPreviewUpdate) {
  if (update.phase === 'start') activeRun = update.runId;
  if (update.runId !== activeRun) return;
  if (update.phase === 'end') activeRun = null;
  if (update.phase !== 'evaluation') accepted = update.phase === 'accepted' ? update.configurations : [];
  const rows = 'requirements' in update ? update.requirements : undefined;
  measurements = rows?.length ? new Map(rows.map(row => [String(row.id), row])) : undefined;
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

// The preview never changes saved requirements, undo data or later evaluations.
export function useLensOptimizationRunning() {
  return useSyncExternalStore(subscribe, () => activeRun!==null);
}

// The table and status bar must apply exactly the same accepted measurements.
export function useVisibleRequirements(rows: Record<string, any>[]) {
  const preview = useSyncExternalStore(subscribe, () => measurements);
  const measurement = (row: Record<string, any>) => {
    const item = preview?.get(String(row.id));
    return item && item.operand === row.operand && row.enabled !== false && Number(row.weight ?? 1) > 0 ? item : undefined;
  };
  const visibleRows = preview ? rows.map(row => {
    const item = measurement(row);
    return item ? {...row, current: item.current, status: item.ok && item.amount === 0 ? 'OK' : 'NG',
      _violation: item.amount, _contribution: item.contribution} : row;
  }) : rows;
  return {preview, visibleRows, measurement};
}

export function useAcceptedLensConfiguration(configId?: Configuration['id']) {
  return useSyncExternalStore(subscribe, () => accepted.find(config => config.id === configId));
}
