use super::{
    json,
    polarization::Stokes,
    sensor::Sensor,
    source::{Point, Source},
    Value,
};
use num_complex::Complex64 as C;
use std::f64::consts::TAU;

// Weighted Welford moments avoid subtracting two large image heights when
// the actual footprint is only a few micrometres wide.
#[derive(Default, Clone)]
pub struct Moments {
    pub stokes: Stokes,
    pub count: usize,
    pub center: [f64; 2],
    m2: [f64; 2],
    harmonic: [C; 2],
    sum2: f64,
}
impl Moments {
    pub fn add(&mut self, xy: [f64; 2], s: Stokes, freq: f64) {
        self.count += 1;
        if s[0] <= 0. {
            return;
        }
        for j in 0..4 {
            self.stokes[j] += s[j];
        }
        self.sum2 += s[0] * s[0];
        for j in 0..2 {
            let dx = xy[j] - self.center[j];
            self.center[j] += dx * s[0] / self.stokes[0];
            self.m2[j] += s[0] * dx * (xy[j] - self.center[j]);
            self.harmonic[j] += C::from_polar(s[0], TAU * xy[j] * freq);
        }
    }
    fn variance(&self) -> [f64; 2] {
        self.m2.map(|x| (x / self.stokes[0]).max(0.))
    }
    pub fn rms(&self) -> Option<f64> {
        let [x, y] = self.variance();
        (self.stokes[0] > 0.).then(|| (x + y).sqrt() * 1000.)
    }
    pub fn mtf(&self, pixel: [f64; 2]) -> Option<[f64; 2]> {
        (self.stokes[0] > 0.).then(|| {
            std::array::from_fn(|i| (self.harmonic[i].norm() / self.stokes[0]).min(1.) * pixel[i])
        })
    }
    pub fn json(&self, sensor: &Sensor) -> Value {
        let lit = self.stokes[0] > 0.;
        json!({"count":self.count,"powerMw":self.stokes[0],"centerMm":lit.then_some(self.center),
         "rmsUm":self.rms(),"d4SigmaMm":lit.then(||self.variance().map(|v|4.*v.sqrt())),
         "geometricMtf":self.mtf(sensor.pixel_mtf()),"effectiveSamples":lit.then(||self.stokes[0].powi(2)/self.sum2)})
    }
}

/// Fit an affine mapping only when the illuminated grid spans two axes.
/// Missing points are counted separately. Distortion excludes registration,
/// magnification, shear and rotation, but not perspective or field curvature.
pub fn projection(source: &Source, points: &[Point], hits: &[Moments], sensor: &Sensor) -> Value {
    let mut a = [0.; 2];
    let mut b = [0.; 2];
    let mut lit = 0;
    let mut rows = vec![];
    let mut min_mtf = 1f64;
    let mut worst = 0f64;
    for (p, h) in points.iter().zip(hits) {
        let mut m = h.json(sensor);
        m["sourceId"] = json!(p.id);
        m["objectMm"] = json!(p.xy);
        rows.push(m);
        if let Some([x, y]) = h.mtf(sensor.pixel_mtf()) {
            min_mtf = min_mtf.min(x).min(y);
            worst = worst.max(h.rms().unwrap());
            lit += 1;
            for i in 0..2 {
                a[i] += p.xy[i];
                b[i] += h.center[i];
            }
        }
    }
    let mut result = json!({"lit":lit,"points":points.len(),"samples":rows,"minimumMtf":(lit>0).then_some(min_mtf),
         "worstRmsUm":(lit>0).then_some(worst),"complete":lit==points.len()});
    if lit < 3 {
        return result;
    }
    for j in 0..2 {
        a[j] /= lit as f64;
        b[j] /= lit as f64;
    }
    let mut xx = 0.;
    let mut xy = 0.;
    let mut yy = 0.;
    let mut cross = [[0.; 2]; 2];
    for (p, h) in points.iter().zip(hits) {
        if h.stokes[0] <= 0. {
            continue;
        }
        let (x, y) = (p.xy[0] - a[0], p.xy[1] - a[1]);
        xx += x * x;
        xy += x * y;
        yy += y * y;
        for j in 0..2 {
            cross[j][0] += x * (h.center[j] - b[j]);
            cross[j][1] += y * (h.center[j] - b[j]);
        }
    }
    let det = xx * yy - xy * xy;
    if det <= 1e-12 * xx * yy {
        return result;
    }
    let mat = cross.map(|[x, y]| [(yy * x - xy * y) / det, (xx * y - xy * x) / det]);
    let w = source.width_mm * mat[0][0].hypot(mat[1][0]);
    let h = source.height_mm * mat[0][1].hypot(mat[1][1]);
    let radius = 0.5 * w.hypot(h);
    if radius <= 1e-12 {
        return result;
    }
    let mut peak = 0f64;
    for (idx, (p, h)) in points.iter().zip(hits).enumerate() {
        if h.stokes[0] <= 0. {
            continue;
        }
        let fit: [f64; 2] = std::array::from_fn(|j| {
            b[j] + mat[j][0] * (p.xy[0] - a[0]) + mat[j][1] * (p.xy[1] - a[1])
        });
        let err = (fit[0] - h.center[0]).hypot(fit[1] - h.center[1]) / radius * 100.;
        result["samples"][idx]["residualPercent"] = json!(err);
        peak = peak.max(err);
    }
    result["affine"] = json!(mat);
    result["widthMm"] = json!(w);
    result["heightMm"] = json!(h);
    result["distortionPercent"] = json!(peak);
    result
}
