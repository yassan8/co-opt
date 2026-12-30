//! Deterministic bundles. Pupil illumination uses the active field and stop.
//! Projected points launch equal power into a disk at the first vertex.
//! Illumination launches physical emitters and includes aperture losses.
use super::super::{
    forward::{unit, Dual as D},
    intersect::Ray,
};
use super::{
    invalid,
    polarization::{validate, Stokes},
    Result,
};
use serde::Deserialize;
use std::f64::consts::TAU;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Pupil,
    Illumination,
    Projection,
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Profile {
    Point,
    Disk,
    Rectangle,
    Gaussian,
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Angular {
    Parallel,
    Lambertian,
    Tabulated,
    Cone,
    Gaussian,
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pattern {
    Dots,
    Checker,
    Bars,
    Custom,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Source {
    pub mode: Mode,
    pub power_mw: f64,
    pub stokes: Stokes,
    /// Pupil or illumination bundle size; per point in projection mode.
    pub samples: usize,
    pub profile: Profile,
    pub angular: Angular,
    pub intensity_table: Vec<[f64; 2]>,
    #[serde(skip)]
    distribution: super::intensity::Profile,
    pub half_angle_deg: f64,
    pub width_mm: f64,
    pub height_mm: f64,
    pub distance_mm: f64,
    pub x_mm: f64,
    pub y_mm: f64,
    pub tilt_x_deg: f64,
    pub tilt_y_deg: f64,
    pub pattern: Pattern,
    pub columns: usize,
    pub rows: usize,
    pub pattern_values: Vec<f64>,
}
impl Default for Source {
    fn default() -> Self {
        Self {
            mode: Mode::Pupil,
            power_mw: 1.,
            stokes: [1., 0., 0., 0.],
            samples: 4096,
            profile: Profile::Point,
            angular: Angular::Lambertian,
            intensity_table: Vec::new(),
            distribution: Default::default(),
            half_angle_deg: 10.,
            width_mm: 4.,
            height_mm: 3.,
            distance_mm: 50.,
            x_mm: 0.,
            y_mm: 0.,
            tilt_x_deg: 0.,
            tilt_y_deg: 0.,
            pattern: Pattern::Dots,
            columns: 5,
            rows: 3,
            pattern_values: vec![],
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Point {
    pub id: usize,
    pub xy: [f64; 2],
    pub fraction: f64,
}

fn radical(mut i: usize, base: usize) -> f64 {
    let inv = 1. / base as f64;
    let mut f = inv;
    let mut x = 0.;
    while i != 0 {
        x += f * (i % base) as f64;
        i /= base;
        f *= inv;
    }
    x
}
pub fn pupil(i: usize, n: usize) -> [f64; 2] {
    if n == 1 {
        return [0.; 2];
    }
    let r = ((i as f64 + 0.5) / n as f64).sqrt();
    let (s, c) = (i as f64 * 2.399963229728653).sin_cos();
    [r * c, r * s]
}
impl Source {
    pub fn prepare(&mut self) -> Result<()> {
        if self.mode == Mode::Illumination && self.angular == Angular::Tabulated {
            self.distribution = super::intensity::Profile::from_table(&self.intensity_table)?;
        }
        Ok(())
    }

    pub fn coherent(&self) -> bool {
        self.mode != Mode::Illumination
            || (self.angular == Angular::Parallel
                && self.profile != Profile::Point
                && self.width_mm > 0.
                && self.height_mm > 0.)
    }

    // A parallel Gaussian uses a uniform-area pupil through 2.5 waists.
    // Intensity weights are normalized as a finite geometric series. This
    // avoids sampling flux as amplitude in a coherent sum. Lost incident
    // tail (before normalization) is exp(-12.5).
    pub fn gaussian_weights(&self) -> Option<Vec<f64>> {
        if self.mode != Mode::Illumination
            || self.angular != Angular::Parallel
            || self.profile != Profile::Gaussian
        {
            return None;
        }
        let n = self.samples as f64;
        let rate = 2. * 2.5_f64.powi(2);
        let scale = n * (-rate / n).exp_m1() / (-rate).exp_m1();
        Some(
            (0..self.samples)
                .map(|i| scale * (-rate * i as f64 / n).exp())
                .collect(),
        )
    }

    pub fn points(&self) -> Result<Vec<Point>> {
        validate(self.stokes)?;
        if !(self.samples > 0
            && self.samples <= 1_048_576
            && self.power_mw > 0.
            && self.power_mw <= 1e12)
            || (self.stokes[0] - 1.).abs() > 1e-10
        {
            return Err(invalid(
                "Set Stokes I=1, positive power in mW and 1..1048576 samples",
            ));
        }
        if self.mode != Mode::Pupil
            && (self.width_mm < 0.
                || self.height_mm < 0.
                || self.distance_mm <= 0.
                || !(0.0..90.).contains(&self.half_angle_deg)
                || self.tilt_x_deg.abs() >= 90.
                || self.tilt_y_deg.abs() >= 90.)
        {
            return Err(invalid("Check source dimensions, distance and direction"));
        }
        if self.mode == Mode::Illumination
            && self.profile != Profile::Point
            && (self.width_mm <= 0. || self.height_mm <= 0.)
        {
            return Err(invalid(
                "An extended emitter needs positive width and height",
            ));
        }
        if self.mode != Mode::Projection {
            return Ok(vec![Point {
                id: 0,
                xy: [self.x_mm, self.y_mm],
                fraction: 1.,
            }]);
        }
        let nx = self.columns;
        let ny = self.rows;
        if !(2..=128).contains(&nx)
            || !(2..=128).contains(&ny)
            || self.width_mm <= 0.
            || self.height_mm <= 0.
            || (self.pattern == Pattern::Custom && self.pattern_values.len() != nx * ny)
        {
            return Err(invalid("Set positive projection dimensions and 2..128 points per axis; a custom pattern needs one weight per point"));
        }
        let mut points = vec![];
        let mut sum = 0.;
        for j in 0..ny {
            for i in 0..nx {
                let id = j * nx + i;
                let weight = match self.pattern {
                    Pattern::Dots => 1.,
                    Pattern::Checker => ((i + j + 1) % 2) as f64,
                    Pattern::Bars => ((i + 1) % 2) as f64,
                    Pattern::Custom => self.pattern_values[id],
                };
                if weight < 0. || weight > 1e12 {
                    return Err(invalid("Pattern weights must lie in [0,1e12]"));
                }
                if weight == 0. {
                    continue;
                }
                let xy = [
                    self.x_mm + self.width_mm * (i as f64 / (nx - 1) as f64 - 0.5),
                    self.y_mm + self.height_mm * (0.5 - j as f64 / (ny - 1) as f64),
                ];
                points.push(Point {
                    id,
                    xy,
                    fraction: weight,
                });
                sum += weight;
            }
        }
        if sum == 0. {
            return Err(invalid("Empty projection pattern"));
        }
        for p in &mut points {
            p.fraction /= sum;
        }
        Ok(points)
    }

    pub fn ray(
        &self,
        source: Point,
        pupil_radius: f64,
        i: Option<usize>,
        uv: [f64; 2],
    ) -> Result<Ray<0>> {
        let z = -self.distance_mm;
        let [x, y] = source.xy;
        if self.mode == Mode::Projection {
            let origin = [x, y, z].map(D::constant);
            let dir = [pupil_radius * uv[0] - x, pupil_radius * uv[1] - y, -z].map(D::constant);
            return Ok(Ray {
                o: origin,
                d: unit(dir)?,
            });
        }
        let [dx, dy] = if self.angular == Angular::Parallel && self.profile == Profile::Gaussian {
            uv.map(|v| 2.5 * v)
        } else if self.angular == Angular::Parallel && self.profile == Profile::Disk {
            uv
        } else if let Some(i) = i {
            let (r, t) = (radical(i + 1, 2), radical(i + 1, 3));
            let (s, c) = (TAU * t).sin_cos();
            match self.profile {
                Profile::Point => [0., 0.],
                Profile::Disk => [r.sqrt() * c, r.sqrt() * s],
                Profile::Rectangle => [2. * r - 1., 2. * t - 1.],
                // width and height are full 1/e^2 intensity diameters.
                Profile::Gaussian => {
                    let rho = (-0.5 * r.ln()).sqrt();
                    [rho * c, rho * s]
                }
            }
        } else {
            [0., 0.]
        };
        let o = [
            x + 0.5 * dx * self.width_mm,
            y + 0.5 * dy * self.height_mm,
            z,
        ]
        .map(D::constant);
        let a = self.half_angle_deg.to_radians();
        let [r, s] = uv;
        let rho = r.hypot(s).min(1.);
        let radial = match self.angular {
            Angular::Parallel => 0.,
            Angular::Lambertian => a.sin() * rho,
            Angular::Tabulated => self.distribution.radial(rho * rho)?,
            Angular::Cone => {
                let cos = 1. - (1. - a.cos()) * rho * rho;
                (1. - cos * cos).max(0.).sqrt()
            }
            Angular::Gaussian => (a.tan() * (-0.5 * (1. - rho * rho).max(1e-15).ln()).sqrt())
                .atan()
                .sin(),
        };
        let f = if rho > 0. { radial / rho } else { 0. };
        let (x, y, z) = (r * f, s * f, (1. - radial * radial).max(0.).sqrt());
        let (sx, cx) = self.tilt_x_deg.to_radians().sin_cos();
        let (sy, cy) = self.tilt_y_deg.to_radians().sin_cos();
        let t = -sy * y + cy * z;
        let d = [cx * x + sx * t, cy * y + sy * z, -sx * x + cx * t].map(D::constant);
        Ok(Ray { o, d })
    }
}
