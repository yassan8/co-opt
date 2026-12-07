type ResultListener = (name: string, value: unknown) => void;

export function recordAnalysisResult(name: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  (window as Window & { __cooptAnalysisReceive?: ResultListener }).__cooptAnalysisReceive?.(name, value);
}

/** Let a command caller await the same operation submitted from the analysis window. */
export function trackAnalysisRun<T>(operation: Promise<T>): void {
  (window as Window & { __cooptAnalysisTrack?: (operation: Promise<T>) => void }).__cooptAnalysisTrack?.(operation);
}