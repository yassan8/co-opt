import { trackAnalysisRun } from '../shared/analysis-result';
import { uiText } from '../shared/ui-language';

interface Props {
  busy: boolean;
  run: () => Promise<unknown>;
  disabled?: boolean;
  active?: boolean;
  title?: string;
  label?: string;
  stop?: () => void;
}

/** Keep the same primary control mounted during a run. Only offer Stop for
 * an adapter that can actually interrupt the work or discard a late result. */
export function AnalysisRunButton({ busy, disabled, active = true, title, label, run, stop }: Props) {
  return <>
    <button type="button" className="analysis-window-primary-action"
      data-coopt-action={active ? 'calculate' : undefined} title={title}
      onClick={() => trackAnalysisRun(run)} disabled={busy || disabled}>
      {busy ? uiText('Calculating…') : label ?? uiText('Show')}
    </button>
    {busy && stop && <button type="button" className="analysis-window-stop" onClick={stop}>
      {uiText('Stop')}
    </button>}
  </>;
}
