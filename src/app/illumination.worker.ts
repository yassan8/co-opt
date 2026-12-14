import {lastKernelEngine} from '../desktop/ipc/kernel-runtime';
import { ensureSurfaceOriginsModuleLoaded } from '../../rust-wasm/ts/surface-origins-loader';

import {illuminationSeries, type IlluminationRequest} from '../../analysis/illumination-series';

self.onmessage = async ({data}: MessageEvent<IlluminationRequest>) => {
  try {
    const kernel = await ensureSurfaceOriginsModuleLoaded();
    if (!kernel?.relative_illumination) throw Error('Relative illumination kernel unavailable');
    await kernel.default();
    const series = await illuminationSeries(data, kernel.relative_illumination,
      progress => self.postMessage({progress}));
    self.postMessage({series,engine:lastKernelEngine()});
  } catch (e) {
    self.postMessage({error: e instanceof Error ? e.message : String(e)});
  }
};
