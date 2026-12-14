//! Detector-space kernels. Work in f64 except the linear-light source planes,
//! which match the Float32 input to the browser's PSF convolution.
use crate::{wire, KernelError};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

fn srgb_linear(x: u8) -> f64 {
    let v = x as f64 / 255.;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}
fn encode(v: f64) -> u8 {
    let v = v.clamp(0., 1.);
    let s = if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    };
    (s * 255.).round() as u8
}
fn interpolate(x: f64, y: f64, width: usize, height: usize, read: impl Fn(usize) -> f64) -> f64 {
    let x = x.clamp(0., (width - 1) as f64);
    let y = y.clamp(0., (height - 1) as f64);
    let (i, j) = (x as usize, y as usize);
    let k = (i + 1).min(width - 1);
    let l = (j + 1).min(height - 1);
    let (u, v) = (x - i as f64, y - j as f64);
    let row = |r: usize| read(r * width + i) * (1. - u) + read(r * width + k) * u;
    row(j) * (1. - v) + row(l) * v
}

/// Invert the measured displacement field at every detector pixel. Bounds are
/// grid (left,bottom,width,height), raster (left,top,width,height) in mm.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn warp_detector(
    width: usize,
    height: usize,
    rgba: &[u8],
    grid: usize,
    dx: &[f64],
    dy: &[f64],
    bounds: &[f64],
) -> Vec<u8> {
    if width == 0
        || height == 0
        || width.checked_mul(height).and_then(|n| n.checked_mul(4)) != Some(rgba.len())
        || grid == 0
        || grid.checked_mul(grid) != Some(dx.len())
        || dy.len() != dx.len()
        || bounds.len() != 8
        || bounds.iter().any(|n| !n.is_finite())
    {
        return vec![];
    }
    let [gx, gy, gw, gh, rx, ry, rw, rh] = <[f64; 8]>::try_from(bounds).unwrap();
    if gw <= 0. || gh <= 0. || rw <= 0. || rh <= 0. {
        return vec![];
    }
    let span = (grid - 1) as f64;
    let delta = |x: f64, y: f64| {
        let (u, v) = ((x - gx) / gw * span, (y - gy) / gh * span);
        (
            interpolate(u, v, grid, grid, |i| dx[i]),
            interpolate(u, v, grid, grid, |i| dy[i]),
        )
    };
    let ex = (gw / span.max(1.) * 1e-4).max(1e-9);
    let ey = (gh / span.max(1.) * 1e-4).max(1e-9);
    let tol = (rw.min(rh) * 1e-10).max(1e-10);
    let mut output = vec![0; rgba.len()];
    crate::parallel::records(&mut output, 4, 4096, |i, px| {
        let x = rx + (i % width) as f64 / (width - 1).max(1) as f64 * rw;
        let y = ry - (i / width) as f64 / (height - 1).max(1) as f64 * rh;
        let (mut a, mut b) = (x, y);
        for _ in 0..10 {
            let (u, v) = delta(a, b);
            let (f, g) = (a + u - x, b + v - y);
            if f.hypot(g) <= tol {
                break;
            }
            let (xp, xm, yp, ym) = (
                delta(a + ex, b),
                delta(a - ex, b),
                delta(a, b + ey),
                delta(a, b - ey),
            );
            let j00 = 1. + (xp.0 - xm.0) / (2. * ex);
            let j01 = (yp.0 - ym.0) / (2. * ey);
            let j10 = (xp.1 - xm.1) / (2. * ex);
            let j11 = 1. + (yp.1 - ym.1) / (2. * ey);
            let det = j00 * j11 - j01 * j10;
            if !det.is_finite() || det.abs() <= 1e-10 {
                a = x - u;
                b = y - v;
                continue;
            }
            a -= ((j11 * f - j01 * g) / det).clamp(-gw * 0.5, gw * 0.5);
            b -= ((-j10 * f + j00 * g) / det).clamp(-gh * 0.5, gh * 0.5);
        }
        let sx = (a - rx) / rw * (width - 1) as f64;
        let sy = (ry - b) / rh * (height - 1) as f64;
        for (c, value) in px.iter_mut().enumerate() {
            *value = interpolate(sx, sy, width, height, |p| rgba[p * 4 + c] as f64).round() as u8;
        }
    });
    output
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct DetectorConvolution {
    width: usize,
    height: usize,
    plane: Vec<[f32; 3]>,
    prefix: [Vec<[f64; 3]>; 2],
    out: Vec<u8>,
}

impl DetectorConvolution {
    // Build only the integral planes needed by horizontal or vertical line-spread functions.
    fn prepare_prefix(&mut self, axis: usize) {
        if !self.prefix[axis].is_empty() {
            return;
        }
        let (n, m) = if axis == 0 {
            (self.width, self.height)
        } else {
            (self.height, self.width)
        };
        let mut prefix = vec![[0.; 3]; m * (n + 1)];
        for line in 0..m {
            let mut sum = [0.; 3];
            for j in 0..n {
                let v = self.plane[if axis == 0 {
                    line * n + j
                } else {
                    j * m + line
                }];
                for c in 0..3 {
                    sum[c] += v[c] as f64;
                }
                prefix[line * (n + 1) + j + 1] = sum;
            }
        }
        self.prefix[axis] = prefix;
    }
    fn sample(&self, x: usize, y: usize, c: usize, kernel: &[f64]) -> f64 {
        let mut sum = 0.;
        if kernel[0] == 0. {
            for k in kernel[1..].chunks_exact(3) {
                let sx = (x as i64 - k[0] as i32 as i64).clamp(0, self.width as i64 - 1) as usize;
                let sy = (y as i64 - k[1] as i32 as i64).clamp(0, self.height as i64 - 1) as usize;
                sum += self.plane[sy * self.width + sx][c] as f64 * k[2];
            }
        } else {
            let axis = if kernel[0] == 1. { 0 } else { 1 };
            let (pos, line, n, start, stride) = if axis == 0 {
                (x, y, self.width, y * self.width, 1)
            } else {
                (y, x, self.height, x, self.width)
            };
            let offset = line * (n + 1);
            let prefix = &self.prefix[axis];
            for k in kernel[1..].chunks_exact(3) {
                let lo = pos as i64 - k[1] as i32 as i64;
                let hi = pos as i64 - k[0] as i32 as i64 + 1;
                if hi <= lo {
                    continue;
                }
                let s = lo.clamp(0, n as i64);
                let e = hi.clamp(0, n as i64);
                let mut total = prefix[offset + e as usize][c] - prefix[offset + s as usize][c];
                if lo < 0 {
                    total += (hi.min(0) - lo) as f64 * self.plane[start][c] as f64;
                }
                if hi > n as i64 {
                    total += (hi - lo.max(n as i64)) as f64
                        * self.plane[start + (n - 1) * stride][c] as f64;
                }
                sum += total / (hi - lo) as f64 * k[2];
            }
        }
        sum
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl DetectorConvolution {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(
        width: usize,
        height: usize,
        rgba: &[u8],
    ) -> Result<DetectorConvolution, KernelError> {
        if width == 0
            || height == 0
            || width.checked_mul(height).and_then(|n| n.checked_mul(4)) != Some(rgba.len())
        {
            return Err(wire::error("Invalid detector dimensions"));
        }
        let lut: [f32; 256] = std::array::from_fn(|c| srgb_linear(c as u8) as f32);
        let plane = rgba
            .chunks_exact(4)
            .map(|p| [lut[p[0] as usize], lut[p[1] as usize], lut[p[2] as usize]])
            .collect();
        Ok(Self {
            width,
            height,
            plane,
            prefix: Default::default(),
            out: vec![255; rgba.len()],
        })
    }
    /// Kernels: tag 0 + (dx,dy,weight) or tag 1/2 + (start,end,weight).
    /// Empty G and B share the R kernel. One call per tile, not per pixel.
    pub fn tile(
        &mut self,
        x0: usize,
        y0: usize,
        x1: usize,
        y1: usize,
        red: &[f64],
        green: &[f64],
        blue: &[f64],
    ) -> Result<(), KernelError> {
        if self.out.is_empty() || x0 >= x1 || y0 >= y1 || x1 > self.width || y1 > self.height {
            return Err(wire::error("Invalid tile"));
        }
        let kernels = [
            red,
            if green.is_empty() { red } else { green },
            if blue.is_empty() { red } else { blue },
        ];
        for k in kernels {
            if k.len() % 3 != 1 || ![0., 1., 2.].contains(&k[0]) {
                return Err(wire::error("Invalid PSF kernel"));
            }
            if k[0] != 0. {
                self.prepare_prefix(k[0] as usize - 1);
            }
        }
        // One PSF per wavelength is the common imaging case. Resolve each
        // offset once per tile and share pixel addressing across RGB.
        let stride = self.width;
        let mut output = std::mem::take(&mut self.out);
        let tile = &mut output[y0 * stride * 4..y1 * stride * 4];
        let work = (x1 - x0) * (y1 - y0) * red.len();
        let threshold = if work >= 100_000 { 8 } else { usize::MAX };
        if green.is_empty() && blue.is_empty() && red[0] == 0. {
            let cols = x1 - x0;
            let taps: Vec<_> = red[1..]
                .chunks_exact(3)
                .map(|p| (p[0] as i32 as i64, p[1] as i32 as i64, p[2]))
                .collect();
            crate::parallel::records(tile, stride * 4, threshold, |line, dst| {
                let y = line + y0;
                let mut sums = vec![[0.; 3]; cols];
                for &(dx, dy, weight) in &taps {
                    let sy = (y as i64 - dy).clamp(0, self.height as i64 - 1) as usize;
                    let row = &self.plane[sy * stride..(sy + 1) * stride];
                    let start = x0 as i64 - dx;
                    for (i, sum) in sums.iter_mut().enumerate() {
                        let p = row[(start + i as i64).clamp(0, stride as i64 - 1) as usize];
                        for c in 0..3 {
                            sum[c] += p[c] as f64 * weight;
                        }
                    }
                }
                for (i, sum) in sums.iter().enumerate() {
                    let index = 4 * (x0 + i);
                    for c in 0..3 {
                        dst[index + c] = encode(sum[c]);
                    }
                }
            });
        } else {
            crate::parallel::records(tile, stride * 4, threshold, |line, dst| {
                let y = line + y0;
                for x in x0..x1 {
                    let index = 4 * x;
                    for (c, k) in kernels.iter().enumerate() {
                        dst[index + c] = encode(self.sample(x, y, c, k));
                    }
                }
            });
        }
        self.out = output;
        Ok(())
    }
    pub fn finish(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.out)
    }
}

/// Absolute channel differences and their percentage of the full RGB range.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn detector_difference(original: &[u8], simulated: &[u8], output: &mut [u8], gain: f64) -> f64 {
    if original.len() != simulated.len()
        || output.len() != original.len()
        || output.len() % 4 != 0
        || output.is_empty()
    {
        return f64::NAN;
    }
    let mut sum = 0u64;
    for (i, pixel) in output.chunks_exact_mut(4).enumerate() {
        for c in 0..3 {
            let diff = original[4 * i + c].abs_diff(simulated[4 * i + c]);
            sum += diff as u64;
            pixel[c] = (diff as f64 * gain).round_ties_even() as u8;
        }
        pixel[3] = 255;
    }
    sum as f64 / (output.len() / 4 * 3) as f64 / 255. * 100.
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn mix_spectral_rgba(layers: &[u8], weights: &[f64]) -> Vec<u8> {
    if weights.is_empty() || weights.len() % 3 != 0 || layers.len() % (weights.len() / 3) != 0 {
        return vec![];
    }
    let len = layers.len() / (weights.len() / 3);
    if len == 0 || len % 4 != 0 {
        return vec![];
    }
    let lut: [f64; 256] = std::array::from_fn(|i| srgb_linear(i as u8));
    let mut out = vec![255; len];
    let totals: [f64; 3] = std::array::from_fn(|c| weights.chunks_exact(3).map(|v| v[c]).sum());
    crate::parallel::records(&mut out, 4, 16384, |i, pixel| {
        for c in 0..3 {
            let sum: f64 = layers
                .chunks_exact(len)
                .zip(weights.chunks_exact(3))
                .map(|(p, w)| lut[p[i * 4 + c] as usize] * w[c])
                .sum();
            pixel[c] = if totals[c] > 0. {
                encode(sum / totals[c])
            } else {
                0
            };
        }
    });
    out
}

// Intersection of a rotated source cell with a detector pixel.
// A convex quadrilateral gains at most one vertex per clipping plane.
fn covered_area(corners: &[[f64; 2]; 4], bounds: [f64; 4]) -> f64 {
    let mut src = [[0.; 2]; 8];
    let mut dst = src;
    src[..4].copy_from_slice(corners);
    let mut len = 4;
    for (i, boundary) in bounds.into_iter().enumerate() {
        if len < 3 {
            return 0.;
        }
        let axis = i / 2;
        let inside = |p: [f64; 2]| {
            if i % 2 == 0 {
                p[axis] >= boundary - 1e-12
            } else {
                p[axis] <= boundary + 1e-12
            }
        };
        let mut prev = src[len - 1];
        let mut was = inside(prev);
        let mut n = 0;
        for &p in &src[..len] {
            let now = inside(p);
            let d = p[axis] - prev[axis];
            if now != was && d.abs() > 1e-15 {
                let t = (boundary - prev[axis]) / d;
                dst[n] = [
                    prev[0] + (p[0] - prev[0]) * t,
                    prev[1] + (p[1] - prev[1]) * t,
                ];
                n += 1;
            }
            if now {
                dst[n] = p;
                n += 1;
            }
            prev = p;
            was = now;
        }
        std::mem::swap(&mut src, &mut dst);
        len = n;
    }
    if len < 3 {
        return 0.;
    }
    let mut area = 0.;
    for i in 0..len {
        let (p, q) = (src[i], src[(i + 1) % len]);
        area += p[0] * q[1] - q[0] * p[1];
    }
    area.abs() * 0.5
}

/// Integrate PSF energy by cell overlap. Keep the FFT origin at floor(N/2)
/// and preserve the detector's Float32 accumulation order across backends.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn rebin_psf(
    psf: &[f64],
    columns: usize,
    size: usize,
    pitch: f64,
    px: f64,
    py: f64,
    cos: f64,
    sin: f64,
) -> Vec<f32> {
    if columns == 0
        || psf.is_empty()
        || psf.len() % columns != 0
        || !(3..=2049).contains(&size)
        || size % 2 == 0
        || ![pitch, px, py].iter().all(|&v| v > 0. && v.is_finite())
        || !cos.is_finite()
        || !sin.is_finite()
    {
        return vec![];
    }
    let rows = psf.len() / columns;
    let mut data = vec![0f32; size * size];
    let center = (size / 2) as f64;
    let half = pitch * 0.5;
    let area = pitch * pitch;
    for (idx, &energy) in psf.iter().enumerate() {
        if energy <= 0. || !energy.is_finite() {
            continue;
        }
        let cx = ((idx % columns) as f64 - (columns / 2) as f64) * pitch;
        let cy = ((idx / columns) as f64 - (rows / 2) as f64) * pitch;
        let corners = [
            [cx - half, cy - half],
            [cx + half, cy - half],
            [cx + half, cy + half],
            [cx - half, cy + half],
        ]
        .map(|[x, y]| [cos * x + sin * y, -sin * x + cos * y]);
        let span = |axis: usize, step: f64| {
            let lo = corners
                .iter()
                .map(|p| p[axis])
                .fold(f64::INFINITY, f64::min);
            let hi = corners
                .iter()
                .map(|p| p[axis])
                .fold(f64::NEG_INFINITY, f64::max);
            let first = (lo / step + center - 0.5 - 1e-12).ceil() as usize;
            let end = ((hi / step + center + 0.5 + 1e-12).floor() + 1.) as usize;
            first..end.min(size)
        };
        let xrange = span(0, px);
        for y in span(1, py) {
            let top = (y as f64 - center - 0.5) * py;
            for x in xrange.clone() {
                let left = (x as f64 - center - 0.5) * px;
                let a = covered_area(&corners, [left, left + px, top, top + py]);
                if a > 1e-15 {
                    let bin = &mut data[y * size + x];
                    *bin = (*bin as f64 + energy * a / area) as f32;
                }
            }
        }
    }
    let sum = data.iter().map(|&v| v as f64).sum::<f64>();
    if sum <= 0. || !sum.is_finite() {
        return vec![];
    }
    for v in &mut data {
        *v = (*v as f64 / sum) as f32;
    }
    data
}

#[test]
fn rebin_keeps_center_and_rotates_an_off_axis_cell() {
    let mut psf = vec![0.; 16];
    psf[10] = 1.;
    psf[11] = 3.;
    let out = rebin_psf(&psf, 4, 5, 1., 1., 1., 0., 1.);
    assert_eq!((out[12], out[7]), (0.25, 0.75));
    let k = std::f64::consts::FRAC_1_SQRT_2;
    let out = rebin_psf(&psf, 4, 11, 1., 0.55, 1.2, k, k);
    assert!((out.iter().sum::<f32>() - 1.).abs() < 1e-6);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inverse_detector_and_line_convolution() {
        let input = [0, 0, 0, 255, 255, 255, 255, 255];
        let result = warp_detector(
            2,
            1,
            &input,
            2,
            &[0.5; 4],
            &[0.; 4],
            &[0., 0., 1., 1., 0., 1., 1., 1.],
        );
        assert_eq!(result, [0, 0, 0, 255, 128, 128, 128, 255]);
        let mut conv = DetectorConvolution::new(2, 1, &input).unwrap();
        conv.tile(
            0,
            0,
            2,
            1,
            &[1., -1., 1., 1.],
            &[0., 0., 0., 1.],
            &[2., -1., 1., 1.],
        )
        .unwrap();
        assert_eq!(conv.finish(), [156, 0, 0, 255, 213, 255, 255, 255]);
        assert_eq!(
            mix_spectral_rgba(&input, &[1., 0., 1., 1., 1., 0.]),
            [188, 255, 0, 255]
        );
    }
}
