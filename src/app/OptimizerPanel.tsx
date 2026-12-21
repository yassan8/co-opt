import { type ReactNode, useEffect, useRef, useState } from 'react';
import { formatRequirementScore as objective } from '../../optimization/requirement-score';
import { uiText as t } from '../shared/ui-language';
import { ExecutionPanel } from './ExecutionPanel';
import { formatOptimizeElapsed } from './optimize-console-format';
import { optimizerViewEvent, optimizerStatusEvent } from './mdi-layout';
import './OptimizerPanel.css';

type Props = {
  method: string;
  grid: number;
  spokes?: number;
  readOnly?: boolean;
  running: boolean;
  stopping: boolean;
  state: string;
  status: string;
  percent: number;
  completed: number;
  limit: number;
  score: number;
  best: number;
  accepted: number;
  rejected: number;
  glass?: { accepted: number; rejected: number; lastChange?: string };
  elapsed: number | null;
  issue?: string;
  limitsUnmet?: boolean;
  onRun: () => void;
  onStop: () => void;
  settings: ReactNode;
  children: ReactNode;
};

// Keep the timer local. Re-rendering the editor on every tick also updates its tables.
function RunTime({ running, elapsed }: Pick<Props, 'running' | 'elapsed'>) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    setMs(0);
    const timer = window.setInterval(() => setMs(performance.now() - start), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const text = formatOptimizeElapsed(running ? ms : elapsed ?? 0).split('.')[0];
  return <time title={t('Elapsed')} aria-label={t('Elapsed') + ' ' + text}>{text}</time>;
}

const names: Record<string, string> = {
  slsqp: 'SLSQP', 'kkt-sqp': 'KKT-SQP', kkt: 'AL + GN', 'global-sqp': 'SQP + Escape', 'global-al': 'Global AL',
  'global-lm': 'Global LM', lm: 'LM', cd: 'CD',
};

export function OptimizerPanel(p: Props) {
  const [compact, setCompact] = useState(false);
  const unmet = p.state === 'done' && p.limitsUnmet;
  const body = useRef<HTMLDivElement>(null);
  // Notify only this workspace on state changes, even when the panel is folded.
  useEffect(() => {
    window.frameElement?.dispatchEvent(new CustomEvent(optimizerStatusEvent, { bubbles: true, detail: p.state }));
  }, [p.state]);
  useEffect(() => {
    const area = body.current;
    const panel = area?.querySelector<HTMLDetailsElement>('.execution-panel');
    if (!compact || !area || !panel) return;
    // Give the details the whole scrollport. Closing them restores the readout.
    const reveal = () => {
      area.scrollTop = panel.open ? area.scrollTop + panel.getBoundingClientRect().top - area.getBoundingClientRect().top : 0;
    };
    panel.addEventListener('toggle', reveal);
    return () => panel.removeEventListener('toggle', reveal);
  }, [compact]);
  const toggle = () => {
    // Only the local MDI host resizes. Do not move an external tab, replace
    // the iframe, restart a run, or save display state into the lens file.
    const next = !compact;
    if (body.current) body.current.scrollTop = 0;
    setCompact(next);
    window.frameElement?.dispatchEvent(new CustomEvent(optimizerViewEvent, { bubbles: true, detail: next }));
  };
  const progress = Math.round(p.percent);
  const method = p.method==='global-search' ? t('Global Search (KKT-SQP)') : p.method==='shape-sqp' ? t('KKT-SQP (coefficient trial)') : names[p.method] || p.method;
  return <div className="analysis-window-page optimize-progress-page" data-analysis-kind="optimize"
    data-optimizer-view={compact ? 'monitor' : 'settings'}>
    <div className="optimize-toolbar">
      <button className="optimize-view" type="button" data-coopt-action="toggle-monitor"
        onClick={toggle} title={t(compact ? 'Return to optimization settings' : 'Switch to compact monitoring')}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
          strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
          <path d={compact ? 'M2 7V2H7M9 14H14V9M2 2L7 7M9 9L14 14'
            : 'M7 2V7H2M9 14V9H14M2 2L7 7M9 9L14 14'} />
        </svg>
        {t(compact ? 'Show settings' : 'Compact monitor')}
      </button>
      {compact && <span className="optimize-method">{method}<span> · {p.grid} × {p.spokes ?? p.grid}</span></span>}
      <div className="optimize-progress-actions">
        <button type="button" className="analysis-window-primary-action" disabled={p.running || p.readOnly}
          data-coopt-action="calculate" onClick={p.onRun}>{t('Run')}</button>
        <button type="button" className="analysis-window-stop" disabled={!p.running || p.stopping}
          data-coopt-action="stop" onClick={p.onStop}>{t('Stop')}</button>
      </div>
    </div>
    <div className="optimize-body" ref={body}>
      <div hidden={compact}>{p.settings}</div>
      <header className="optimize-progress-header">
        <div className="optimize-progress-heading">
          <h1>{t('Optimize Progress')}</h1>
          <span role="status" data-optimize-state={p.state}
            className={'optimize-progress-status' + (p.state === 'error' || unmet ? ' is-error' : p.state === 'done' ? ' is-complete' : '')}>
            {unmet ? t('Constraints unmet') : p.status}
          </span>
          <span className="optimize-iterations" title={t('Completed iterations / limit')}>
            {t('Iteration')} <b>{p.completed} / {p.limit}</b>
          </span>
          <RunTime running={p.running} elapsed={p.elapsed} />
          <span className="optimize-progress-percent">{progress}%</span>
        </div>
        <div className="optimize-progress-track" role="progressbar" aria-label={t('Optimization progress')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
          <div className="optimize-progress-track-value" style={{ width: progress + '%' }} />
        </div>
        <dl className="optimize-progress-metrics" aria-label={t('Optimization summary')}>
          <div><dt>{t('Score')}</dt><dd title={Number.isFinite(p.score) ? String(p.score) : undefined}>{objective(p.score)}</dd></div>
          <div><dt>{t('Best')}</dt><dd title={Number.isFinite(p.best) ? String(p.best) : undefined}>{objective(p.best)}</dd></div>
          <div>
            <dt>{t('Accept / Reject')}</dt>
            <dd>{p.glass && <span>{t('Numeric')} </span>}{p.accepted} / {p.rejected}</dd>
          </div>
          {p.glass && (
            <div className="optimize-glass-decisions">
              <dt title={t('Last accepted glass change')}>{p.glass.lastChange || t('No glass change')}</dt>
              <dd title={t('Glass decisions count one comparison per variable, including all its candidates.')}>
                <span>{t('Glass')} </span>{p.glass.accepted} / {p.glass.rejected}
              </dd>
            </div>
          )}
        </dl>
      </header>
      {p.issue && p.issue !== '-' && p.issue !== 'Stopped by user' &&
        <div className="optimize-notice" role={p.state === 'error' ? 'alert' : 'status'}>{p.issue}</div>}
      <ExecutionPanel operation="optimize" />
      <div hidden={compact}>{p.children}</div>
    </div>
  </div>;
}
