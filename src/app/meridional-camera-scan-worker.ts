import '../../data/glass.ts';
import { acquireMeridionalScan, type MeridionalScanRequest } from '../../analysis/meridional-camera-scan';
import { beginExecution, executionSnapshot } from '../shared/execution';
import { measureConnectedScan } from '../../analysis/connected-scan-metrics';

self.addEventListener('message', async (event: MessageEvent<MeridionalScanRequest | {metrics:MeridionalScanRequest}>) => {
  try {
    const progress = (done:number,total:number) => {
      self.postMessage({ type: 'progress', done, total });
    };
    const run = beginExecution('camera-scan');
    const result = 'metrics' in event.data ? await measureConnectedScan(event.data.metrics,progress) : await acquireMeridionalScan(event.data,progress);
    run.finish();
    const report = executionSnapshot();
    self.postMessage({ type: 'result', result, engine: report.rustWasm ? 'wasm' : 'ts', steps: report.steps });
  } catch (cause) {
    self.postMessage({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) });
  }
});
