import { detectorPhase, type DetectorRequest } from '../../analysis/interferogram-detector';

self.addEventListener('message', ({data}: MessageEvent<DetectorRequest>) => {
  try { self.postMessage({grid:detectorPhase(data)}); }
  catch (error) { self.postMessage({error:error instanceof Error ? error.message : String(error)}); }
});
