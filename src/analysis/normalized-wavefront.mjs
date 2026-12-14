// Monochromatic metrics for centered, rotationally symmetric systems at
// infinity in air. No prescription edits, best focus, tilt fit or ray aiming.
import { fitFringe37 } from '../../evaluation/wavefront/zernike-fitting.ts';

// Trace in bounded batches so that 1024 hexapolar rings fit on a laptop.
export function pupilField(core, surfaces, aperture, angle, wavelengthUm, obscuration = 0) {
  const rows = JSON.stringify(surfaces);
  const theta = angle * Math.PI / 180;
  const sin = Math.sin(theta), cos = Math.cos(theta);
  const r = aperture.epd / 2, start = -Math.max(aperture.epd, 5);
  const offset = (start - aperture.enpp) * Math.tan(theta);
  function trace(x, y, count = x.length) {
    const input = new Float64Array(6 * count);
    for (let i = 0; i < count; i++) {
      const j = 6 * i;
      input[j] = x[i] * r;
      input[j+1] = y[i] * r + offset;
      input[j+2] = start;
      input[j+4] = sin;
      input[j+5] = cos;
    }
    const result = core.trace_sequential_group_with_rows_json(rows, input, count, wavelengthUm, 1, 'front', 1);
    if (result.length !== 8 * count || !result.every(Number.isFinite)) throw Error('Incomplete ray batch');
    for (let i = 0; i < count; i++) if (result[i * 8] !== 1) throw Error('Lost pupil ray at ' + [x[i], y[i]]);
    return result;
  }
  const chief = trace([0], [0]);
  const imageVertex = surfaces.slice(0,-1).reduce((z, s) => z + s.thickness, 0);
  // This benchmark explicitly defines a chief-centered sphere through the
  // paraxial pupil. Never use this as a fallback for a saved reference radius.
  const radius = Math.hypot(chief[2], chief[3], chief[4] - imageVertex - aperture.expp);
  function wave(x, y, count = x.length) {
    const rays = trace(x, y, count);
    const out = new Float64Array(count);
    for (let i=0, j=0; i<count; i++, j+=8) {
      const dx = rays[j+2]-chief[2], dy = rays[j+3]-chief[3], dz = rays[j+4]-chief[4];
      const dot = dx*rays[j+5] + dy*rays[j+6] + dz*rays[j+7];
      const d = dot + Math.sqrt(radius**2 + dot**2 - dx**2 - dy**2 - dz**2);
      // Project the fixed-z launch points onto a common incident phase plane.
      out[i] = (chief[1] - rays[j+1] + 1000 * (d - radius - y[i]*r*sin)) / wavelengthUm;
    }
    if (!out.every(Number.isFinite)) throw Error('Invalid wavefront');
    return out;
  }
  return { chief, trace, wave, radius, blocked: obscuration / r, wavelengthUm };
}

export function wavefrontRms(field, rings, fit = false) {
  if (!Number.isInteger(rings) || rings < 1 || rings > 1024) throw Error('Invalid number of rings');
  const x = new Float64Array(32768), y = new Float64Array(x.length);
  let used = 1; // Include geometric centre for the published full-pupil reduction.
  let count = 0, mean = 0, sum = 0, total = 0, fullMean = 0, fullSum = 0;
  const samples = [];
  const flush = () => {
    if (!used) return;
    const values = field.wave(x, y, used);
    for (let i=0; i<used; i++) {
      const d = values[i] - fullMean;
      fullMean += d / ++total;
      fullSum += d * (values[i] - fullMean);
      if (Math.hypot(x[i], y[i]) < field.blocked) continue;
      const delta = values[i] - mean;
      mean += delta / ++count;
      sum += delta * (values[i] - mean);
      if (fit) samples.push([x[i], y[i], values[i]]);
    }
    used = 0;
  };
  for (let j=1; j<=rings; j++) {
    const radius = j / rings;
    for (let k=0; k<6*j; k++) {
      const a = k * Math.PI / (3*j);
      x[used] = radius * Math.cos(a);
      y[used] = radius * Math.sin(a);
      if (++used === x.length) flush();
    }
  }
  flush();
  if (count < 1) throw Error('No valid wavefront samples');
  return { metrics: [total, field.radius, Math.sqrt(fullSum / total)],
    illuminated: [count, field.radius, Math.sqrt(sum / count)], fringe: fit ? fitFringe37(samples) : undefined };
}

export function edgeMetrics(field, aperture, angle, delta) {
  // Transport the paraxial chief height back to the prescribed image plane.
  const scale = aperture.efl * aperture.expp / (aperture.expp - aperture.bfp);
  const ideal = scale * Math.tan(angle * Math.PI / 180);
  const distortion = 100 * (field.chief[3] / ideal - 1);
  const rays = field.trace([0,0,-delta,delta], [-delta,delta,0,0]);
  const shift = (a, axis) => {
    const b = a + 8, u = rays[a+axis+3] / rays[a+7], v = rays[b+axis+3] / rays[b+7];
    return (rays[b+axis]-rays[a+axis] + v*(rays[a+4]-rays[b+4])) / (u-v);
  };
  return [distortion, shift(0,3), shift(16,2)];
}

// Apply the same RustFFT entry point as the browser. The second transform
// gives the OTF magnitude. No FFT shift is needed when only magnitudes are used.
function fftMagnitude(core, instance, n, real, imag) {
  const len=n*n, bytes=len*8;
  const base = instance.__wbindgen_malloc(bytes*4, 8);
  try {
    new Float64Array(instance.memory.buffer, base, len).set(real);
    new Float64Array(instance.memory.buffer, base+bytes, len).set(imag);
    core.fft_2d_forward(base, base+bytes, n, n, base+bytes*2, base+bytes*3);
    const out = new Float64Array(len);
    const data = new Float64Array(instance.memory.buffer, base+bytes*2, 2*len);
    for (let i=0; i<len; i++) out[i] = Math.hypot(data[i], data[len+i]);
    return out;
  } finally {
    instance.__wbindgen_free(base, bytes*4, 8);
  }
}

export function diffractionMtf(core, instance, field, angle, frequencies, pupil, grid) {
  if (![pupil, grid].every(Number.isInteger) || pupil < 4 || grid < 2*pupil || grid > 2048) throw Error('Invalid FFT grid');
  const x = [], y = [], indices = [];
  for (let j=0; j<pupil; j++) for (let i=0; i<pupil; i++) {
    const px = 2*i/(pupil-1)-1, py = 2*j/(pupil-1)-1;
    if (px*px + py*py > 1 || Math.hypot(px,py) < field.blocked) continue;
    x.push(px); y.push(py); indices.push(j*grid+i);
  }
  const opd = field.wave(x,y);
  const re = new Float64Array(grid*grid), im = new Float64Array(re.length);
  indices.forEach((j,i) => {
    const phase = -2 * Math.PI * opd[i];
    re[j] = Math.cos(phase);
    im[j] = Math.sin(phase);
  });
  const psf = fftMagnitude(core,instance,grid,re,im).map(a => a*a);
  const mtf = fftMagnitude(core,instance,grid,psf,im.fill(0));
  const rim = field.trace([0,0,1,-1],[1,-1,0,0]);
  // Flat image planes. The public telescope case has no MTF target.
  function sample(index, stride, frequency) {
    const width = Math.hypot(rim[index+5]-rim[index+13], rim[index+6]-rim[index+14]);
    const step = width / ((pupil - 1) * field.wavelengthUm * 1e-3);
    const t = frequency / step, a = Math.floor(t);
    if (!(t >= 0 && t < grid/2-1 && mtf[0] > 0)) throw Error('MTF sample outside grid');
    return (mtf[a*stride] * (1-t+a) + mtf[(a+1)*stride] * (t-a)) / mtf[0];
  }
  return frequencies.map(f => [angle, f, sample(0,grid,f), sample(16,1,f)]);
}
