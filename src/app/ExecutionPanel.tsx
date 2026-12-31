import { useSyncExternalStore } from 'react';
import { executionSnapshot, subscribeExecution, type Engine, type ExecutionReport, type ExecutionStatus } from '../shared/execution';
import { uiText as t } from '../shared/ui-language';
import './ExecutionPanel.css';

const labels: Record<Engine, string> = {
  'native-rust': 'Native Rust',
  'rust-wasm': 'Rust-WASM',
  javascript: 'JavaScript',
};

const status: Record<ExecutionStatus, string> = {
  idle: 'Not run', running: 'Running', completed: 'Completed',
  failed: 'Failed', partial: 'Partial result', cancelled: 'Cancelled',
};

function usage(value: boolean | null) {
  return t(value === null ? 'Unconfirmed' : value ? 'Used' : 'Not used');
}

/** Keep the concise receipt visible. Details remain keyboard accessible and
 * neither move focus nor obscure the result when the calculation completes. */
export function ExecutionPanel({ operation }: { operation?: string }) {
  const report = useSyncExternalStore(subscribeExecution, executionSnapshot, executionSnapshot);
  return <ExecutionDetails operation={operation} report={report} />;
}

export function ExecutionDetails({ operation, report }: { operation?: string; report: ExecutionReport }) {
  const { steps, nativeRust, rustWasm, rayon, cubecl, cuda, rayonWorkersObserved, webWorkersObserved } = report;
  const hasResult = steps.length > 0;
  const computeDevices=[...new Set(steps.flatMap(step=>step.computeDevice?[step.computeDevice]:[]))];
  const oxide = cuda === null ? null : steps.some(s=>s.accelerator==='cuda-oxide');
  const cufft = steps.some(s=>s.accelerator==='cuda-cufft');
  const reused = report.reused.length > 0;
  const engines = (Object.keys(labels) as Engine[]).filter(e => steps.some(s => s.engine === e));
  const summary = engines.map(e => labels[e]).join(' + ');
  const phase = t(status[report.status]);
  const state = (value: boolean | null) => value === null ? 'unknown' : String(value);
  const data = [
    ['Native Rust', usage(nativeRust)], ['Rust-WASM', usage(rustWasm)],
    ['Rayon', rayon ? t('Used') + ' × ' + rayonWorkersObserved : usage(rayon)],
    ['Web Workers', webWorkersObserved || usage(report.status === 'completed' && hasResult ? false : null)],
    ['CubeCL', usage(cubecl)], ['cuda-oxide', usage(oxide)], ['CUDA', usage(cuda)],
  ];
  return <details className="execution-panel" data-execution={report.status}
    data-operation={report.operation || operation}>
    <summary aria-label={t('Computation')} title={t('Calculation details')}>
      <span className="execution-title">{t('Computation')}</span>
      <span className="execution-receipt" role="status" aria-atomic="true" data-coopt-compute=""
        data-device={hasResult ? (cuda || computeDevices.length ? 'CPU+GPU' : 'CPU') : report.status === 'idle' ? 'idle' : 'unknown'}
        data-native-rust={state(nativeRust)} data-rust-wasm={state(rustWasm)}
        data-rayon={state(rayon)} data-rayon-workers={rayonWorkersObserved}
        data-web-workers={webWorkersObserved} data-cubecl={state(cubecl)} data-cuda-oxide={state(oxide)} data-cuda={state(cuda)}>
        {report.status !== 'completed' && <span className="execution-state">{phase}</span>}
        {hasResult ? <>
          <strong>{cuda||computeDevices.length ? 'CPU + GPU' : 'CPU'} · {summary}</strong>
          {!!computeDevices.length && <span data-compute-device={computeDevices.join(',')}>{computeDevices.join(' + ')}</span>}
          <span>Rayon {rayon ? '× ' + rayonWorkersObserved : usage(rayon)}</span>
          {webWorkersObserved > 0 && <span>Web Workers × {webWorkersObserved}</span>}
          {cuda ? <span>{[cubecl && 'CubeCL',oxide && 'cuda-oxide',cufft && 'cuFFT'].filter(Boolean).join(' + ')} · CUDA</span>
            : <span>CubeCL / CUDA {usage(cuda)}</span>}
        </> : report.status === 'completed' && !reused ? <span>{t('Unconfirmed')}</span> : null}
        {reused && <span>{report.reused.map(stage=>t(stage)).join(', ')} · {t('Reused')}</span>}
      </span>
    </summary>
    <div className="execution-details">
      <dl className="execution-tools">
        {data.map(([name,value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      {hasResult && <dl className="execution-steps">
        {steps.map(({stage, engine, accelerator, computeDevice, rayonWorkersObserved: r, webWorkersObserved: w}) =>
          <div key={stage + engine + (accelerator ?? '') + (computeDevice ?? '')}><dt>{t(stage)}</dt>
            <dd>{labels[engine]}{computeDevice?' · '+computeDevice:''}{accelerator === 'cuda-cufft' ? ' · cuFFT (CUDA)' : accelerator === 'cuda-oxide' ? ' · cuda-oxide (CUDA)' : accelerator ? ' · CubeCL (CUDA)' : ''}{r ? ' · Rayon × ' + r : ''}{w ? ' · Web Workers × ' + w : ''}</dd>
          </div>)}
      </dl>}
      {reused && <p>{t('Cached results do not count as a new calculation.')}</p>}
      {(hasResult || !reused) && <p>{t(hasResult ? 'Worker counts show the largest number observed in one batch. Graphics are excluded.'
        : 'Run a calculation to see which kernels returned results.')}</p>}
    </div>
  </details>;
}
