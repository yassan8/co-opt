import '../../data/glass.ts';
import { acquireMeridionalScan, type MeridionalScanRequest } from '../../analysis/meridional-camera-scan';
import { getRustRayTracingWasmSync } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { measureConnectedScan } from '../../analysis/connected-scan-metrics';

self.addEventListener('message', async (event: MessageEvent<MeridionalScanRequest | {metrics:MeridionalScanRequest}>) => {
  try {
    const progress = (done:number,total:number) => {
      self.postMessage({ type: 'progress', done, total });
    };
    const result = 'metrics' in event.data ? await measureConnectedScan(event.data.metrics,progress) : await acquireMeridionalScan(event.data,progress);
    self.postMessage({ type: 'result', result, engine: getRustRayTracingWasmSync()?.project_scan_band ? 'wasm' : 'ts' });
  } catch (cause) {
    self.postMessage({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) });
  }
});
