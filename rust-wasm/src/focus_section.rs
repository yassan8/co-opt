//! Through-focus meridional intensity. Coordinates are µm in the local detector
//! frame. The plane follows only the reference chief, never each colour's peak.
use num_complex::Complex64 as C;
use serde_json::{json, Value};
use std::f64::consts::TAU;

const NZ: usize = 321;
const NY: usize = 241;

pub(super) struct Section {
    index: f64,
    sign: f64,
    wavelength: f64,
    slope: [f64; 2],
    delta: [f64; 2],
    z: f64,
    y: f64,
    reference: [f64; 4],
}

impl Section {
    pub fn new(config: &Value, chief: [f64; 2], dir: [f64; 2], wave: f64) -> Result<Self, String> {
        let axis: [f64; 3] = serde_json::from_value(config["axis"].clone())
            .map_err(|_| "Missing chief direction")?;
        let index = config["index"].as_f64().ok_or("Missing image index")?;
        let z = config["zUm"].as_f64().unwrap_or_default();
        let y = config["yUm"].as_f64().unwrap_or_default();
        if z <= 0. || y <= 0. || wave <= 0. || index <= 0. || axis[2].abs() < 1e-8 {
            return Err("Invalid focus range".into());
        }
        let reference = if config["reference"].is_null() {
            [chief[0], chief[1], axis[0] / axis[2], axis[1] / axis[2]]
        } else {
            serde_json::from_value(config["reference"].clone())
                .map_err(|_| "Missing focus reference")?
        };
        let rotate = |x: f64, y: f64| [x * dir[1] - y * dir[0], x * dir[0] + y * dir[1]];
        Ok(Self {
            index,
            sign: axis[2].signum(),
            wavelength: wave,
            slope: rotate(reference[2], reference[3]),
            delta: rotate(
                1000. * (reference[0] - chief[0]),
                1000. * (reference[1] - chief[1]),
            ),
            z,
            y,
            reference,
        })
    }

    // Size the integration mesh for the largest propagation phase increment.
    // Interpolate unwrapped OPD, not the wrapped phasor, before propagation.
    pub fn mesh(&self, lo: [f64; 2], hi: [f64; 2], n: usize) -> Result<usize, String> {
        let mut size = n;
        for k in 0..2 {
            let max_angle = lo[k].abs().max(hi[k].abs()) / self.index;
            let tilt = max_angle / (1. - max_angle * max_angle).max(1e-8).sqrt();
            let span = self.delta[k].abs()
                + if k == 1 { self.y } else { 0. }
                + self.z * (tilt + self.slope[k].abs());
            let needed = (2.4 * (hi[k] - lo[k]) * span / self.wavelength).ceil();
            if needed > 4095. {
                return Err("Reduce the focus range".into());
            }
            size = size.max(1 + needed as usize);
        }
        Ok(size)
    }

    pub fn render(
        &self,
        mut pupil: Vec<C>,
        n: usize,
        lo: [f64; 2],
        step: [f64; 2],
        dc: f64,
    ) -> Result<Value, String> {
        // Propagate the sampled angular spectrum at constant Δz. Collapse the
        // sagittal dimension once per plane, then transform only the cut.
        let k = TAU / self.wavelength;
        let dz = 2. * self.z / (NZ - 1) as f64;
        let dy = 2. * self.y / (NY - 1) as f64;
        let mut advances = vec![C::default(); pupil.len()];
        let mut ranges = vec![(n, 0); n];
        for (i, p) in pupil.iter_mut().enumerate() {
            if p.norm_sqr() == 0. {
                continue;
            }
            let row = i / n;
            let col = i % n;
            let x = lo[0] + step[0] * col as f64;
            let y = lo[1] + step[1] * row as f64;
            let nz2 = self.index * self.index - x * x - y * y;
            if nz2 < -1e-10 {
                return Err("Invalid pupil angle".into());
            }
            let kz = self.sign * (nz2.max(0.).sqrt() - self.index)
                + self.slope[0] * x
                + self.slope[1] * y;
            *p *= C::from_polar(
                1. / dc,
                k * (x * self.delta[0] + y * self.delta[1] - self.z * kz),
            );
            advances[i] = C::from_polar(1., k * dz * kz);
            ranges[row].0 = ranges[row].0.min(col);
            ranges[row].1 = ranges[row].1.max(col + 1);
        }
        let factors: Vec<_> = (0..NY)
            .map(|j| C::from_polar(1., k * step[1] * (j as f64 * dy - self.y)))
            .collect();
        let mut sums = vec![C::default(); n];
        let mut pixels = vec![0.0; NZ * NY];
        let mut peak = (0., 0, 0);
        for z in 0..NZ {
            for (row, &(a, b)) in ranges.iter().enumerate() {
                let mut sum = C::default();
                for i in (row * n + a)..(row * n + b) {
                    sum += pupil[i];
                    pupil[i] *= advances[i];
                }
                sums[row] = sum;
            }
            for (j, &f) in factors.iter().enumerate() {
                let mut amp = C::default();
                for &s in sums.iter().rev() {
                    amp = amp * f + s;
                }
                let intensity = amp.norm_sqr();
                if intensity > peak.0 {
                    peak = (intensity, z, j);
                }
                pixels[(NY - 1 - j) * NZ + z] = intensity;
            }
        }
        if !peak.0.is_finite() || peak.0 <= 0. {
            return Err("Invalid focus intensity".into());
        }
        Ok(
            json!({"width":NZ,"height":NY,"intensity":pixels,"reference":self.reference,
            "peak":[peak.1 as f64*dz-self.z,peak.2 as f64*dy-self.y],"mesh":n}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_lateral_and_axial_displacements_in_the_same_frame() {
        let w = 0.55;
        let n = 41;
        let s = Section::new(
            &json!({"axis":[0,0,1],"reference":[0,0,0,0],"index":1,"zUm":120,"yUm":30}),
            [0., 0.004],
            [0., 1.],
            w,
        )
        .unwrap();
        let mut p = Vec::new();
        for i in 0..n * n {
            let x = (i % n) as f64 * 0.005 - 0.1;
            let y = (i / n) as f64 * 0.005 - 0.1;
            p.push(C::from_polar(
                1.,
                -TAU * 30. * ((1. - x * x - y * y).sqrt() - 1.) / w,
            ));
        }
        let result = s
            .render(p, n, [-0.1; 2], [0.005; 2], (n * n) as f64)
            .unwrap();
        assert_eq!(result["peak"], json!([30., 4.]));
    }
}
