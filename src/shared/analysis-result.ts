import { beginExecution, computationFailed, currentExecution } from './execution';

type ResultListener = (name: string, value: unknown) => void;

export function recordAnalysisResult(name: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  (window as Window & { __cooptAnalysisReceive?: ResultListener }).__cooptAnalysisReceive?.(name, value);
}

/** The view and its API caller observe the same scoped operation, including
 * synchronous setup. No cross-window global "last used engine" is consulted. */
export function trackAnalysisRun<T>(start: () => Promise<T>, operationName?: string, method?:string): void {
  const kind = operationName || new URLSearchParams(location.search).get('coopt_analysis')
    || document.querySelector<HTMLElement>('[data-analysis-kind]')?.dataset.analysisKind
    || (document.querySelector('.optimize-progress-page') ? 'optimize' : 'render');
  // One active calculation owns this view's result and progress controls.
  if (currentExecution()) return;
  const run = beginExecution(kind, method);
  const operation = (async () => {
    try {
      return await start();
    } catch (error) {
      computationFailed(error, run);
      throw error;
    } finally {
      run.finish();
    }
  })();
  trackViewCompletion(operation);
}

// Render redraws can be triggered by the model as well as by button clicks.
// There the draw request owns the receipt and the action only needs to wait.
export function trackViewCompletion<T>(operation: Promise<T>) {
  (window as Window & { __cooptAnalysisTrack?: (operation: Promise<T>) => void }).__cooptAnalysisTrack?.(operation);
}