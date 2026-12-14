import {lastKernelEngine} from '../desktop/ipc/kernel-runtime';
import { ensureSurfaceOriginsModuleLoaded } from '../../rust-wasm/ts/surface-origins-loader';

export interface IlluminationRequest {
  lines: { wavelength: number; weight: number; rows: string }[];
  heights: number[];
  samples: number;
  stopRadius: number | null;
}

self.onmessage = async ({data}: MessageEvent<IlluminationRequest>) => {
  try {
    const kernel = await ensureSurfaceOriginsModuleLoaded();
    if (!kernel?.relative_illumination) throw Error('Relative illumination kernel unavailable');
    await kernel.default();
    const { relative_illumination } = kernel;
    const heights = Float64Array.from(data.heights);
    const scales = data.stopRadius === null ? [1] : [1, Math.SQRT1_2, 0.5];
    const curves = scales.map(() => new Float64Array(heights.length));
    // Sum irradiance over the source spectrum BEFORE normalizing each stop.
    for (const [i, line] of data.lines.entries()) {
      for (const [step, curve] of curves.entries()) {
        const flux = relative_illumination(line.rows, line.wavelength, heights, data.samples, step);
        for (let j = 0; j < curve.length; j++) curve[j] += flux[j] * line.weight;
        self.postMessage({progress: (i * curves.length + step + 1) / (data.lines.length * curves.length)});
      }
    }
    const series = curves.map((curve, step) => {
      if (!(curve[0] > 0) || !curve.every(Number.isFinite)) throw Error('No light reaches the centre.');
      return {
        step, radiusMm: data.stopRadius === null ? null : data.stopRadius * scales[step],
        percent: Array.from(curve, v => 100 * v / curve[0]),
        centreVsDesign: curve[0] / curves[0][0],
      };
    });
    self.postMessage({series,engine:lastKernelEngine()});
  } catch (e) {
    self.postMessage({error: e instanceof Error ? e.message : String(e)});
  }
};
