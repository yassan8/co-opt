import { planeSignal, type PlaneSignalInput } from '../../analysis/plane-wave-signal';

self.addEventListener('message', async ({ data }: MessageEvent<PlaneSignalInput>) => {
  try {
    const result = await planeSignal(data);
    self.postMessage({ result }, { transfer: [result.image.buffer] });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
});
