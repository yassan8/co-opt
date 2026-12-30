//! Axisymmetric LED radiant intensity. Interpolate linearly in
//! u = 1 - cos(theta) so dOmega = 2 pi du. Invert the integrated piecewise
//! linear profile once per ray, with no additional power weight or cosine.
//! Relative values describe the shape. Total emitted power is source.powerMw.
use super::{invalid, Result};

#[derive(Default, Clone)]
pub(super) struct Profile(Vec<[f64; 3]>);
impl Profile {
    pub fn from_table(data: &[[f64; 2]]) -> Result<Self> {
        if !(2..=1024).contains(&data.len()) || data[0][0] != 0. {
            return Err(invalid("LED intensity table: 2..1024 angle / relative intensity pairs, starting at 0 degrees"));
        }
        let mut knots = Vec::with_capacity(data.len());
        let peak = data.iter().map(|r| r[1]).fold(0., f64::max);
        if peak <= 0. {
            return Err(invalid("The LED distribution has zero power"));
        }
        let (mut prev, mut v, mut sum) = (0., 0., 0.);
        for &[angle, value] in data {
            let u = 2. * (angle.to_radians() / 2.).sin().powi(2);
            if !(0.0..=90.).contains(&angle) || (!knots.is_empty() && u <= prev) || value < 0. {
                return Err(invalid("LED distribution: increasing polar angles 0..90 degrees and nonnegative intensities"));
            }
            let w = value / peak;
            sum += (u - prev) * 0.5 * (v + w);
            knots.push([u, w, sum]);
            prev = u;
            v = w;
        }
        if !(sum > 0.) {
            return Err(invalid("The LED distribution has zero power"));
        }
        Ok(Self(knots))
    }
    pub fn radial(&self, q: f64) -> Result<f64> {
        let table = &self.0;
        let last = table
            .last()
            .ok_or_else(|| invalid("Missing LED intensity table"))?;
        if q >= 1. {
            return Ok((last[0] * (2. - last[0])).max(0.).sqrt());
        }
        let x = q * last[2];
        let k = table
            .partition_point(|r| r[2] <= x)
            .clamp(1, table.len() - 1);
        let [a, v, prev] = table[k - 1];
        let [b, w, _] = table[k];
        let area = (x - prev).max(0.) / (b - a);
        let delta = (v * v + 2. * (w - v) * area).max(0.).sqrt();
        let t = if area > 0. {
            2. * area / (v + delta)
        } else {
            0.
        };
        let u = a + (b - a) * t.clamp(0., 1.);
        Ok((u * (2. - u)).max(0.).sqrt())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn solid_angle_normalization() {
        let a = 17f64.to_radians();
        let lambert = Profile::from_table(&[[0., 100.], [17., 100. * a.cos()]]).unwrap();
        let cone = Profile::from_table(&[[0., 3.], [6., 3.], [17., 3.]]).unwrap();
        for i in 0..=100 {
            let q = i as f64 / 100.;
            assert!((lambert.radial(q).unwrap() - q.sqrt() * a.sin()).abs() < 1e-12);
            let c = 1. - q * (1. - a.cos());
            assert!((cone.radial(q).unwrap() - (1. - c * c).sqrt()).abs() < 1e-12);
        }
        let dark_center =
            Profile::from_table(&[[0., 0.], [10., 0.], [20., 1.], [30., 0.]]).unwrap();
        assert!((dark_center.radial(0.).unwrap() - 10f64.to_radians().sin()).abs() < 1e-12);
        for rows in [
            [[0., 0.], [10., 0.]],
            [[0., 1.], [0., 1.]],
            [[0., 1.], [10., -1.]],
            [[1., 1.], [10., 1.]],
        ] {
            assert!(Profile::from_table(&rows).is_err());
        }
    }
}
