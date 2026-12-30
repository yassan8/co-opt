//! Passive, isotropic coherent films, ordered from the incident medium.
//! E ~ exp(i k z - i omega t), N = n + i kappa. The reflected p basis
//! reverses its tangential component at normal incidence (p = s cross k).
use super::{invalid, Result};
use num_complex::Complex64 as C;
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

fn default_n() -> f64 {
    1.5
}
fn max_nm() -> f64 {
    5000.
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Layer {
    #[serde(default)]
    pub name: String,
    pub n: f64,
    #[serde(default)]
    pub k: f64,
    pub thickness_nm: f64,
    /// Optional linearly interpolated triples (wavelength nm, n, k).
    #[serde(
        default,
        deserialize_with = "dispersion",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub dispersion: Vec<[f64; 3]>,
    #[serde(default)]
    pub variable: bool,
    #[serde(default)]
    pub min_nm: f64,
    #[serde(default = "max_nm")]
    pub max_nm: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Film {
    #[serde(default)]
    pub name: String,
    pub layers: Vec<Layer>,
    /// Only for a reflecting face. The next propagating medium of a mirror
    /// is the incident medium, not this semi-infinite substrate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backing: Option<Backing>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Backing {
    #[serde(default = "default_n")]
    pub n: f64,
    #[serde(default)]
    pub k: f64,
    #[serde(
        default,
        deserialize_with = "dispersion",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub dispersion: Vec<[f64; 3]>,
}

// The imaginary component of the forward longitudinal wave number must
// be nonnegative. This selects the decaying evanescent wave as well.
fn normal(n: C, beta2: f64) -> C {
    let z = (n * n - beta2).sqrt();
    if z.im < 0. || (z.im == 0. && z.re < 0.) {
        -z
    } else {
        z
    }
}
fn check_index(n: f64, k: f64) -> Result<()> {
    if n > 0. && n <= 1000. && (0.0..=1000.).contains(&k) {
        Ok(())
    } else {
        Err(invalid(
            "A passive medium requires 0 < n <= 1000, 0 <= k <= 1000",
        ))
    }
}
// Check a tabulation only once, when reading the file. A coating export can
// contain thousands of samples per layer and many angle sweeps reuse it.
fn dispersion<'de, D: serde::Deserializer<'de>>(
    reader: D,
) -> std::result::Result<Vec<[f64; 3]>, D::Error> {
    let table = Vec::<[f64; 3]>::deserialize(reader)?;
    if table.len() > 4096 {
        return Err(serde::de::Error::custom(
            "At most 4096 dispersion points per layer or substrate",
        ));
    }
    let mut prev = 0.;
    for &[w, n, k] in &table {
        if !(w > prev && w.is_finite()) {
            return Err(serde::de::Error::custom(
                "Film wavelengths must increase strictly",
            ));
        }
        check_index(n, k)
            .map_err(|_| serde::de::Error::custom("Invalid passive dispersion n, k"))?;
        prev = w;
    }
    Ok(table)
}
fn index_at(n: f64, k: f64, a: &[[f64; 3]], name: &str, nm: f64) -> Result<C> {
    check_index(n, k)?;
    if a.is_empty() {
        return Ok(C::new(n, k));
    }
    let j = a.partition_point(|p| p[0] < nm);
    if j < a.len() && a[j][0] == nm {
        return Ok(C::new(a[j][1], a[j][2]));
    }
    if j == 0 || j >= a.len() {
        // Roundoff in µm -> nm conversion may move a boundary by an ulp.
        let row = a[if j == 0 { 0 } else { a.len() - 1 }];
        if (row[0] - nm).abs() <= 4. * f64::EPSILON * nm {
            return Ok(C::new(row[1], row[2]));
        }
        return Err(invalid(format!(
            "{name}: {nm} nm outside measured film spectrum"
        )));
    }
    let [w, n0, k0] = a[j - 1];
    let [w1, n1, k1] = a[j];
    let fraction = (nm - w) / (w1 - w);
    Ok(C::new(n0 + fraction * (n1 - n0), k0 + fraction * (k1 - k0)))
}
impl Layer {
    fn index(&self, nm: f64) -> Result<C> {
        index_at(self.n, self.k, &self.dispersion, &self.name, nm)
    }
}
impl Backing {
    pub(super) fn index(&self, nm: f64) -> Result<C> {
        index_at(self.n, self.k, &self.dispersion, "mirror substrate", nm)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Amplitude {
    pub r: [C; 2], // s,p
    pub t: [C; 2], // power-normalized
}
impl Amplitude {
    pub fn transmission(self) -> [f64; 2] {
        self.t.map(|z| z.norm_sqr())
    }
    pub fn reflection(self) -> [f64; 2] {
        self.r.map(|z| z.norm_sqr())
    }
}

#[derive(Clone)]
pub struct Stack {
    pub(super) indices: Vec<C>,
    pub(super) phase: Vec<f64>,
}
impl Film {
    pub fn at(&self, nm: f64, n_in: f64, n_out: f64, k_out: f64) -> Result<Stack> {
        check_index(n_in, 0.)?;
        check_index(n_out, k_out)?;
        if !(0.01..=1.0e8).contains(&nm) || self.layers.len() > 128 {
            return Err(invalid(
                "Expected a positive optical wavelength in nm and <= 128 layers",
            ));
        }
        let mut indices = Vec::with_capacity(self.layers.len() + 2);
        let mut phase = Vec::with_capacity(self.layers.len() + 2);
        indices.push(C::new(n_in, 0.));
        phase.push(0.);
        for layer in &self.layers {
            if !(0.0..=1.0e7).contains(&layer.thickness_nm) {
                return Err(invalid("Film thickness must be in 0..10000000 nm"));
            }
            if layer.thickness_nm == 0. {
                continue;
            }
            indices.push(layer.index(nm)?);
            phase.push(TAU * layer.thickness_nm / nm);
        }
        indices.push(C::new(n_out, k_out));
        phase.push(0.);
        Ok(Stack { indices, phase })
    }
}

impl Stack {
    pub fn coefficients(&self, cosine: f64) -> Result<Amplitude> {
        if !(1e-12..=1.0 + 1e-10).contains(&cosine) {
            return Err(invalid(
                "Grazing incidence has no defined incident normal flux",
            ));
        }
        let c = cosine.min(1.);
        let ni = self.indices[0].re;
        let q0 = ni * c;
        let beta2 = ni * ni * (1. - c * c);
        let ns = *self.indices.last().unwrap();
        let qs = normal(ns, beta2);
        // (a,b) are continuous tangential E and H for unit outgoing
        // field in the substrate. Propagate both back toward the source.
        let mut a = [C::ONE, qs / ns];
        let mut b = [qs, ns];
        let flux = [qs.re, (a[1] * ns.conj()).re];
        let mut factor = C::ONE;
        for j in (1..self.indices.len() - 1).rev() {
            let n = self.indices[j];
            let q = normal(n, beta2);
            let h = self.phase[j];
            let u = C::I * h * q;
            // Premultiply each layer by exp(i delta). No growing exponential
            // even inside a thick metal. sin(delta)/q has a finite limit.
            let forward = u.exp();
            let e2 = forward * forward;
            let mean = (1. + e2) * 0.5;
            let slope = if u.norm_sqr() < 1e-12 {
                -C::I * h * (C::ONE + u + u * u * (2. / 3.))
            } else {
                (1. - e2) * 0.5 / q
            };
            let q2 = q * q;
            let n2 = n * n;
            (a, b) = (
                [
                    mean * a[0] + slope * b[0],
                    mean * a[1] + slope * q2 / n2 * b[1],
                ],
                [
                    mean * b[0] + slope * q2 * a[0],
                    mean * b[1] + slope * n2 * a[1],
                ],
            );
            factor *= forward;
        }
        let mut r = [C::ZERO; 2];
        let mut t = [C::ZERO; 2];
        for i in 0..2 {
            let (x, y) = if i == 0 {
                (q0 * a[i], b[i])
            } else {
                (c * b[i], ni * a[i])
            };
            let den = x + y;
            r[i] = (x - y) / den;
            t[i] = 2. * q0 * factor / den * (flux[i].max(0.) / q0).sqrt();
            let power = r[i].norm_sqr() + t[i].norm_sqr();
            if !power.is_finite() || power > 1. + 1e-7 {
                return Err(invalid(
                    "Unstable coating response, check optical constants",
                ));
            }
        }
        Ok(Amplitude { r, t })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn layer(n: f64, k: f64, d: f64) -> Film {
        serde_json::from_value(json!({"layers":[{"n":n,"k":k,"thicknessNm":d}]})).unwrap()
    }
    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 2e-12, "{a} vs {b}")
    }
    #[test]
    fn bare_brewster_and_power() {
        let s = Film::default().at(550., 1., 1.5, 0.).unwrap();
        let normal = s.coefficients(1.).unwrap();
        close(normal.r[0].re, -0.2);
        close(normal.r[1].re, 0.2);
        close(normal.transmission()[0], 0.96);
        let brewster = s.coefficients(1.5_f64.atan().cos()).unwrap();
        close(brewster.reflection()[1], 0.);
        for a in 0..89 {
            let r = s.coefficients((a as f64).to_radians().cos()).unwrap();
            for p in 0..2 {
                close(r.transmission()[p] + r.reflection()[p], 1.)
            }
        }
    }
    #[test]
    fn quarter_wave_ar_and_metal() {
        let n = 1.5_f64.sqrt();
        let ar = layer(n, 0., 550. / (4. * n))
            .at(550., 1., 1.5, 0.)
            .unwrap()
            .coefficients(1.)
            .unwrap();
        for p in 0..2 {
            close(ar.reflection()[p], 0.);
            close(ar.t[p].im, 1.);
        }
        let abs = layer(0.2, 4., 1.0e6)
            .at(500., 1., 1.5, 0.)
            .unwrap()
            .coefficients(1.)
            .unwrap();
        close(abs.transmission()[1], 0.);
        close(abs.reflection()[0], (0.64 + 16.) / (1.44 + 16.));
    }
    #[test]
    fn tir_and_critical_spacer() {
        let tir = Film::default()
            .at(550., 1.5, 1., 0.)
            .unwrap()
            .coefficients(0.5)
            .unwrap();
        for p in 0..2 {
            close(tir.transmission()[p], 0.);
            close(tir.reflection()[p], 1.)
        }
        let gap = layer(1., 0., 100.).at(550., 1.5, 1.5, 0.).unwrap();
        for c in [(5_f64).sqrt() / 3., 0.5, 0.81] {
            let a = gap.coefficients(c).unwrap();
            for p in 0..2 {
                close(a.reflection()[p] + a.transmission()[p], 1.);
                assert!(a.transmission()[p] > 0.);
            }
        }
    }
    #[test]
    fn bragg_stack_and_polarization() {
        let (h, l, ns, n) = (2.18_f64, 1.46_f64, 1.52_f64, 8);
        let mut mirror = Film::default();
        for _ in 0..n {
            for index in [h, l] {
                mirror
                    .layers
                    .extend(layer(index, 0., 550. / (4. * index)).layers);
            }
        }
        let s = mirror.at(550., 1., ns, 0.).unwrap();
        let normal = s.coefficients(1.).unwrap();
        let adm = ns * (h / l).powi(2 * n);
        close(normal.reflection()[1], ((adm - 1.) / (adm + 1.)).powi(2));
        let tilt = s.coefficients(0.7).unwrap();
        assert!(tilt.reflection()[0] > tilt.reflection()[1]);
        for p in 0..2 {
            close(tilt.reflection()[p] + tilt.transmission()[p], 1.);
        }
        // The sign of reflected p belongs to its reversed transverse basis.
        close(normal.r[0].re, -normal.r[1].re);
    }
    #[test]
    fn mirror_backing_dispersion_is_strict_and_retained() {
        let mut f = serde_json::json!({"layers":[],"backing":{"n":1.5,"dispersion":[[450.,1.6,0.02],[650.,1.4,0.]]}});
        let film: Film = serde_json::from_value(f.clone()).unwrap();
        let backing = film.backing.as_ref().unwrap();
        let n = backing.index(550.).unwrap();
        close(n.re, 1.5);
        close(n.im, 0.01);
        assert!(backing.index(750.).is_err());
        assert!(backing.index(450. - 1e-13).is_ok());
        let encoded = serde_json::to_value(&film).unwrap();
        assert_eq!(encoded["backing"]["dispersion"], f["backing"]["dispersion"]);
        for bad in [
            serde_json::json!([[650., 1., 0.], [450., 1., 0.]]),
            serde_json::json!([[450., 1., -0.2]]),
        ] {
            f["backing"]["dispersion"] = bad;
            assert!(serde_json::from_value::<Film>(f.clone()).is_err());
        }
    }
    #[test]
    fn tabulated_constants() {
        let mut f = layer(1., 0., 100.);
        f.layers[0].dispersion = vec![[450., 1.6, 0.02], [650., 1.4, 0.]];
        let n = f.layers[0].index(550.).unwrap();
        close(n.re, 1.5);
        close(n.im, 0.01);
        assert!(f.at(700., 1., 1., 0.).is_err());
    }
}
