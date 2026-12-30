//! Geometrical receiver. Pixels in a display bin are represented by their
//! mean signal, not by a fictitious larger pixel. No Monte Carlo noise is
//! added to an exposure, so the same calculation is usable as an operand.
use super::super::{
    forward::{add, Dual as D},
    train::Frame,
};
use super::{invalid, json, polarization::Stokes, Result, Value};
use serde::Deserialize;
const HC: f64 = 6.62607015e-34 * 299792458.;
const MAX_CELLS: usize = 262144;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Sensor {
    pub width_mm: f64,
    pub height_mm: f64,
    pub pixels_x: usize,
    pub pixels_y: usize,
    pub bins_x: usize,
    pub bins_y: usize,
    pub shift_x_mm: f64,
    pub shift_y_mm: f64,
    pub defocus_mm: f64,
    pub tilt_x_deg: f64,
    pub tilt_y_deg: f64,
    pub roll_deg: f64,
    pub acceptance_deg: f64,
    pub qe: f64,
    pub qe_curve: Vec<[f64; 2]>,
    pub fill_factor: f64,
    pub exposure_ms: f64,
    pub full_well_e: f64,
    pub dark_e_s: f64,
    pub read_noise_e: f64,
    pub bits: u32,
    pub gain_dn_e: f64,
    pub bias_dn: f64,
    pub roi: f64,
    pub frequency_lp_mm: f64,
}
impl Default for Sensor {
    fn default() -> Self {
        Self {
            width_mm: 12.,
            height_mm: 9.,
            pixels_x: 1200,
            pixels_y: 900,
            bins_x: 64,
            bins_y: 48,
            shift_x_mm: 0.,
            shift_y_mm: 0.,
            defocus_mm: 0.,
            tilt_x_deg: 0.,
            tilt_y_deg: 0.,
            roll_deg: 0.,
            acceptance_deg: 90.,
            qe: 0.65,
            qe_curve: vec![],
            fill_factor: 1.,
            exposure_ms: 1.,
            full_well_e: 30000.,
            dark_e_s: 0.2,
            read_noise_e: 2.,
            bits: 12,
            gain_dn_e: 0.1,
            bias_dn: 0.,
            roi: 1.,
            frequency_lp_mm: 10.,
        }
    }
}
impl Sensor {
    pub fn check(&self) -> Result<()> {
        if self.width_mm < 1e-6
            || self.height_mm < 1e-6
            || self.width_mm > 1e6
            || self.height_mm > 1e6
            || self.pixels_x == 0
            || self.pixels_y == 0
            || self.pixels_x > 1_000_000
            || self.pixels_y > 1_000_000
            || self.bins_x == 0
            || self.bins_y == 0
            || self.bins_x > 1024
            || self.bins_y > 1024
            || self.bins_x > self.pixels_x
            || self.bins_y > self.pixels_y
            || self.bins_x * self.bins_y > MAX_CELLS
        {
            return Err(invalid("Sensor size, pixels or analysis bins invalid (maximum 262144 bins, no finer than physical pixels)"));
        }
        if self.roi <= 0.
            || self.roi > 1.
            || self.acceptance_deg <= 0.
            || self.acceptance_deg > 90.
            || self.tilt_x_deg.abs() >= 90.
            || self.tilt_y_deg.abs() >= 90.
            || !(0.0..=1.).contains(&self.qe)
            || !(0.0..=1.).contains(&self.fill_factor)
            || !(1..=24).contains(&self.bits)
            || self.exposure_ms <= 0.
            || self.full_well_e <= 0.
            || self.dark_e_s < 0.
            || self.read_noise_e < 0.
            || self.gain_dn_e <= 0.
            || self.bias_dn < 0.
            || self.frequency_lp_mm < 0.
            || self.qe_curve.len() > 4096
        {
            return Err(invalid(
                "Check ROI, angular acceptance, QE, exposure and digitizer limits",
            ));
        }
        let mut last = 0.;
        for &[nm, q] in &self.qe_curve {
            if nm <= last || !(0.0..=1.).contains(&q) {
                return Err(invalid(
                    "QE table requires increasing wavelengths and efficiencies in [0,1]",
                ));
            }
            last = nm;
        }
        Ok(())
    }
    pub fn quantum_efficiency(&self, nm: f64) -> Result<f64> {
        let data = &self.qe_curve;
        if data.is_empty() {
            return Ok(self.qe);
        }
        let j = data.partition_point(|p| p[0] < nm);
        if j < data.len() && data[j][0] == nm {
            return Ok(data[j][1]);
        }
        if j == 0 || j == data.len() {
            return Err(invalid(format!("Sensor QE data do not cover {nm} nm")));
        }
        let [w, q] = data[j - 1];
        let [w1, q1] = data[j];
        Ok(q + (q1 - q) * (nm - w) / (w1 - w))
    }
    pub fn detector(&self, mut frame: Frame<0>) -> Frame<0> {
        let offset = [self.shift_x_mm, self.shift_y_mm, self.defocus_mm].map(D::constant);
        frame.origin = add(frame.origin, frame.dir_world(offset));
        if self.roll_deg != 0. || self.tilt_x_deg != 0. || self.tilt_y_deg != 0. {
            let (sx, cx) = self.tilt_x_deg.to_radians().sin_cos();
            let (sy, cy) = self.tilt_y_deg.to_radians().sin_cos();
            let (sz, cz) = self.roll_deg.to_radians().sin_cos();
            let axes = [
                [cz * cy, sz * cy, -sy],
                [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
                [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx],
            ];
            frame.axes = axes.map(|a| frame.dir_world(a.map(D::constant)));
            frame.aligned = false;
        }
        frame
    }
    pub fn index(&self, xy: [f64; 2], cosine: f64) -> Option<usize> {
        if cosine.abs() + 1e-12 < self.acceptance_deg.to_radians().cos() {
            return None;
        }
        // Half-open cells, increasing right/down. Perfect foci can land
        // exactly on an edge. FP64 trig on wasm vs native can then flip a
        // whole bundle. Snap only for indexing, never change intersections,
        // centroids or OPD. The tolerance is at most 1e-7 of a cell.
        let bin = |pos: f64, span: f64, count: usize| {
            let n = count as f64;
            let t = (pos / span + 0.5) * n;
            let edge = t.round();
            let eps = ((64. * f64::EPSILON + 1e-12 / span) * n).min(1e-7);
            let t = if (t - edge).abs() <= eps { edge } else { t };
            (0.0..n).contains(&t).then_some(t as usize)
        };
        let col = bin(xy[0], self.width_mm, self.bins_x)?;
        let row = bin(-xy[1], self.height_mm, self.bins_y)?;
        Some(row * self.bins_x + col)
    }
    pub fn pitch(&self) -> [f64; 2] {
        [
            self.width_mm / self.pixels_x as f64,
            self.height_mm / self.pixels_y as f64,
        ]
    }
    pub fn pixel_mtf(&self) -> [f64; 2] {
        self.pitch().map(|p| {
            let x = std::f64::consts::PI * p * self.fill_factor.sqrt() * self.frequency_lp_mm;
            if x.abs() < 1e-9 {
                1.
            } else {
                (x.sin() / x).abs()
            }
        })
    }
    pub fn electrons_per_mw(&self, nm: f64) -> Result<f64> {
        Ok(self.exposure_ms
            * 1e-6
            * (nm * 1e-9 / HC)
            * self.quantum_efficiency(nm)?
            * self.fill_factor)
    }
}

#[derive(Default, Clone, Copy)]
pub struct Bin {
    pub s: Stokes,
    pub electrons: f64,
    pub count: u32,
}
pub fn polar(s: Stokes) -> Value {
    let [i, q, u, v] = s;
    if i <= 1e-30 {
        return json!({"stokes":s,"normalized":null,"dop":null,"dolp":null,"azimuthDeg":null,"ellipticityDeg":null});
    }
    let l = q.hypot(u);
    let p = l.hypot(v);
    json!({"stokes":s,"normalized":[q/i,u/i,v/i],"dop":(p/i).min(1.),"dolp":(l/i).min(1.),
      "azimuthDeg":(l>i*1e-12).then(||0.5*u.atan2(q).to_degrees()),
      "ellipticityDeg":(p>i*1e-12).then(||0.5*v.atan2(l).to_degrees())})
}

pub fn report(sensor: &Sensor, bins: &[Bin], include_maps: bool) -> Value {
    let (nx, ny) = (sensor.bins_x, sensor.bins_y);
    let area = sensor.width_mm * sensor.height_mm / bins.len() as f64;
    let pixels = (sensor.pixels_x * sensor.pixels_y) as f64 / bins.len() as f64;
    let mut total = [0.; 4];
    let mut sum = 0.;
    let mut peak = 0_f64;
    let mut low = f64::INFINITY;
    let mut sum2 = 0.;
    let mut roi_count = 0;
    let mut roi_empty = 0;
    let mut max_e = 0_f64;
    let mut saturated = 0;
    let dark = sensor.dark_e_s * sensor.exposure_ms * 0.001;
    let limit = ((1 << sensor.bits) - 1) as f64;
    let noise_var = dark + sensor.read_noise_e.powi(2) + 1. / (12. * sensor.gain_dn_e.powi(2));
    let snr = |signal: f64| signal / (signal + noise_var).sqrt();
    let mut maps: [Vec<f64>; 8] = std::array::from_fn(|_| Vec::new());
    let mut cells_with_hits = 0;
    let mut peak_full = 0_f64;
    for (index, b) in bins.iter().enumerate() {
        for j in 0..4 {
            total[j] += b.s[j];
        }
        if b.count > 0 {
            cells_with_hits += 1;
        }
        let e = b.electrons / pixels;
        let adc = (e + dark).min(sensor.full_well_e) * sensor.gain_dn_e + sensor.bias_dn;
        saturated += usize::from(e + dark >= sensor.full_well_e || adc >= limit);
        max_e = max_e.max(e);
        let [i, q, u, v] = b.s;
        let irradiance = i * 1000. / area;
        peak_full = peak_full.max(irradiance);
        let x = (index % nx) as f64 + 0.5;
        let y = (index / nx) as f64 + 0.5;
        if (2. * x - nx as f64).abs() <= (nx as f64 * sensor.roi).max(1.)
            && (2. * y - ny as f64).abs() <= (ny as f64 * sensor.roi).max(1.)
        {
            sum += irradiance;
            sum2 += irradiance * irradiance;
            low = low.min(irradiance);
            peak = peak.max(irradiance);
            roi_count += 1;
            if b.count == 0 {
                roi_empty += 1;
            }
        }
        if include_maps {
            let inv = if i > 0. { 1. / i } else { 0. };
            for (m, v) in maps.iter_mut().zip([
                irradiance,
                e,
                adc.min(limit).round(),
                snr(e),
                q * inv,
                u * inv,
                v * inv,
                b.count as f64,
            ]) {
                m.push(v);
            }
        }
    }
    let avg = sum / roi_count as f64;
    let mut result = json!({
        "receivedMw":total[0],"polarization":polar(total),"peakWm2":peak_full,"meanWm2":avg,
        "minWm2":low,"roiMaxWm2":peak,"roiBins":roi_count,"emptyBins":roi_empty,
        "uniformity":(avg>0.).then(||low/avg),
        "coefficientOfVariation":(avg>0.).then(||(sum2/roi_count as f64-avg*avg).max(0.).sqrt()/avg),
        "pitchUm":sensor.pitch().map(|v|v*1000.),
        "nyquistLpMm":sensor.pitch().map(|v|0.5/v),
        "peakElectrons":max_e,"peakSnr":snr(max_e),"saturatedBins":saturated,
        "saturatedFraction":saturated as f64/bins.len() as f64,"populatedBins":cells_with_hits,
        "pixelMtf":sensor.pixel_mtf(),"frequencyLpMm":sensor.frequency_lp_mm,
        "pixelsPerBin":pixels,"binsX":nx,"binsY":ny,"widthMm":sensor.width_mm,"heightMm":sensor.height_mm
    });
    if include_maps {
        let [i, e, d, s, q, u, v, c] = maps;
        result["maps"] =
            json!({"irradiance":i,"electrons":e,"dn":d,"snr":s,"q":q,"u":u,"v":v,"count":c});
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn half_open_cell_edges_are_stable_at_a_geometrical_focus() {
        let p = Sensor {
            width_mm: 0.4,
            height_mm: 0.3,
            bins_x: 64,
            bins_y: 48,
            ..Sensor::default()
        };
        for d in [-2e-15, 0., 2e-15] {
            assert_eq!(p.index([d, -d], 1.), Some(24 * 64 + 32));
            assert_eq!(p.index([-0.2 + d, 0.15 - d], 1.), Some(0));
            assert_eq!(p.index([0.2 + d, 0.], 1.), None);
            assert_eq!(p.index([0., -0.15 + d], 1.), None);
        }
        assert_eq!(p.index([-1e-10, 1e-10], 1.), Some(23 * 64 + 31));
        assert_eq!(p.index([0.2 - 1e-10, -0.15 + 1e-10], 1.), Some(48 * 64 - 1));
        assert_eq!(p.index([f64::NAN, 0.], 1.), None);
    }
    #[test]
    fn photons_noise_and_saturation() {
        let p = Sensor {
            width_mm: 2.,
            height_mm: 1.,
            pixels_x: 2,
            pixels_y: 1,
            bins_x: 2,
            bins_y: 1,
            exposure_ms: 1.,
            qe_curve: vec![[400., 0.3], [600., 0.7]],
            fill_factor: 1.,
            full_well_e: 120.,
            bits: 10,
            gain_dn_e: 2.,
            bias_dn: 10.,
            read_noise_e: 3.,
            dark_e_s: 0.,
            ..Sensor::default()
        };
        p.check().unwrap();
        assert_eq!(p.quantum_efficiency(500.).unwrap(), 0.5);
        assert!(p.quantum_efficiency(380.).is_err());
        let mw = 200. * HC / 500e-9 * 1e6;
        let e = mw * p.electrons_per_mw(500.).unwrap();
        assert!((e - 100.).abs() < 1e-10);
        let bins = [
            Bin {
                s: [mw, 0., 0., 0.],
                electrons: e,
                count: 1,
            },
            Bin {
                s: [2. * mw, 0., 0., 0.],
                electrons: 2. * e,
                count: 1,
            },
        ];
        let r = report(&p, &bins, true);
        assert_eq!(r["maps"]["dn"], json!([210., 250.]));
        assert_eq!(r["saturatedBins"], 1);
        assert!((r["uniformity"].as_f64().unwrap() - 2. / 3.).abs() < 1e-12);
        assert!(
            (r["maps"]["snr"][0].as_f64().unwrap() - 100. / (109. + 1. / 48_f64).sqrt()).abs()
                < 1e-12
        );
    }
}
