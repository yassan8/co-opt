export interface IlluminationRequest {
  lines: { wavelength: number; weight: number; rows: string }[];
  heights: number[];
  samples: number;
  stopRadius: number | null;
}

type Integrate = (rows: string, wavelength: number, heights: Float64Array,
  samples: number, step: number) => Float64Array | Promise<Float64Array>;

export async function illuminationSeries(data: IlluminationRequest, integrate: Integrate, progress: (value: number) => void) {
  const heights = Float64Array.from(data.heights);
  const scales = data.stopRadius === null ? [1] : [1, Math.SQRT1_2, 0.5];
  const curves = scales.map(() => new Float64Array(heights.length));
  // Sum irradiance over the source spectrum BEFORE normalizing each stop.
  for (const [i, line] of data.lines.entries()) {
    for (const [step, curve] of curves.entries()) {
      const flux = await integrate(line.rows, line.wavelength, heights, data.samples, step);
      for (let j = 0; j < curve.length; j++) curve[j] += flux[j] * line.weight;
      progress((i * curves.length + step + 1) / (data.lines.length * curves.length));
    }
  }
  return curves.map((curve, step) => {
    if (!(curve[0] > 0) || !curve.every(Number.isFinite)) throw Error('No light reaches the centre.');
    return {
      step, radiusMm: data.stopRadius === null ? null : data.stopRadius * scales[step],
      percent: Array.from(curve, v => 100 * v / curve[0]),
      centreVsDesign: curve[0] / curves[0][0],
    };
  });
}
