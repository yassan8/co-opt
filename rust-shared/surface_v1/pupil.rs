//! Product quadrature on a disk with uniform measure in squared radius.
//! Legendre recurrence and derivative from DLMF 18.9, weights from 3.5.
//! The chief and diagnostic rays are never part of this iterator.
use super::{forward::Dual as D, issue, version, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    f64::consts::{PI, TAU},
    sync::OnceLock,
};

type Nodes = Vec<(f64, f64)>;
static TABLE: [OnceLock<Nodes>; 64] = [const { OnceLock::new() }; 64];
fn invalid(msg: &str) -> super::Issue {
    issue("INVALID_SAMPLING", msg)
}
fn legendre(n: usize, x: f64) -> (f64, f64) {
    let (mut p, mut y) = (1., x);
    for k in 2..=n {
        let k = k as f64;
        (p, y) = (y, ((2. * k - 1.) * x * y - (k - 1.) * p) / k);
    }
    (y, n as f64 * (p - x * y) / ((1. - x) * (1. + x)))
}
pub(super) fn nodes(n: usize) -> Result<&'static [(f64, f64)]> {
    let cell = &TABLE[n - 1];
    if let Some(v) = cell.get() {
        return Ok(v);
    }
    let mut entries = vec![(0., 0.); n];
    for k in 0..n.div_ceil(2) {
        let mut x = (PI * (k as f64 + 0.75) / (n as f64 + 0.5)).cos();
        for _ in 0..32 {
            let (p, dx) = legendre(n, x);
            let step = p / dx;
            x -= step;
            if step.abs() < 2e-16 {
                break;
            }
        }
        if k == n - 1 - k {
            x = 0.
        }
        let (p, dx) = legendre(n, x);
        let w = 1. / ((1. - x) * (1. + x) * dx * dx);
        if !(p.abs() <= 1e-12 && w > 0. && w.is_finite()) {
            return Err(invalid("Legendre node failed validation"));
        }
        entries[k] = ((1. - x) * 0.5, w);
        entries[n - 1 - k] = ((1. + x) * 0.5, w);
    }
    if entries.windows(2).any(|p| p[0].0 >= p[1].0)
        || (entries.iter().map(|p| p.1).sum::<f64>() - 1.).abs() > 1e-13
    {
        return Err(invalid("Invalid node order or weight sum"));
    }
    Ok(cell.get_or_init(|| entries))
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Boundary {
    #[default]
    Fixed,
    Transmitted,
}
impl Boundary {
    fn fixed(&self) -> bool {
        *self == Self::Fixed
    }
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RadialVariable {
    #[default]
    SquaredRadius,
    Radius,
}
impl RadialVariable {
    fn area(&self) -> bool {
        *self == Self::SquaredRadius
    }
}
pub(super) fn default_scan() -> usize {
    16
}
fn is_default_scan(n: &usize) -> bool {
    *n == default_scan()
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub version: u8,
    pub kind: String,
    pub rings: usize,
    pub spokes: usize,
    pub phase_rad: f64,
    pub inner_ratio: f64,
    pub domain: String,
    pub normalization: String,
    pub illumination: String,
    #[serde(default, skip_serializing_if = "Boundary::fixed")]
    pub boundary: Boundary,
    #[serde(default = "default_scan", skip_serializing_if = "is_default_scan")]
    pub radial_scan: usize,
    #[serde(default, skip_serializing_if = "RadialVariable::area")]
    pub radial_variable: RadialVariable,
}
impl Rule {
    pub fn parse(input: &Value) -> Result<Self> {
        version(input, "pupilRule", "INVALID_SAMPLING")?;
        let mut v = input.clone();
        let obj = v
            .as_object_mut()
            .ok_or_else(|| invalid("Expected pupilRule"))?;
        let n = obj
            .get("rings")
            .and_then(Value::as_u64)
            .filter(|n| (1..=64).contains(n))
            .ok_or_else(|| invalid("rings must be an integer in 1..64"))?;
        for (key, value) in [
            ("spokes", json!(4 * (n + 1))),
            ("innerRatio", json!(0.)),
            ("phaseRad", json!(0.)),
            ("domain", json!("entrance")),
            ("normalization", json!("mean")),
            ("illumination", json!("uniform")),
        ] {
            obj.entry(key).or_insert(value);
        }
        let r: Self = serde_json::from_value(v).map_err(|e| invalid(&e.to_string()))?;
        if r.kind != "gaussDisk"
            || !matches!(r.domain.as_str(), "entrance" | "stop")
            || r.normalization != "mean"
            || r.illumination != "uniform"
        {
            return Err(issue(
                "UNSUPPORTED_SAMPLING",
                "Expected gaussDisk with entrance or stop area measure and mean normalization",
            ));
        }
        if r.boundary.fixed() && !r.radial_variable.area() {
            return Err(invalid("Radius integration requires boundary=transmitted"));
        }
        if !(4..=256).contains(&r.radial_scan)
            || (r.boundary.fixed() && r.radial_scan != default_scan())
        {
            return Err(invalid(
                "radialScan requires transmitted boundaries and must be in 4..256",
            ));
        }
        if !(1..=4096).contains(&r.spokes)
            || r.rings * r.spokes > 65536
            || !(0.0..1.0).contains(&r.inner_ratio)
            || !r.phase_rad.is_finite()
        {
            return Err(invalid(
                "Invalid spokes, point budget, innerRatio or phaseRad",
            ));
        }
        Ok(r)
    }
    pub fn transmitted(&self) -> bool {
        self.boundary == Boundary::Transmitted
    }
    pub fn count(&self) -> usize {
        self.rings * self.spokes
    }
    pub fn degree(&self) -> usize {
        (4 * self.rings).min(self.spokes) - 1
    }
    pub fn samples<const N: usize>(
        &self,
        epsilon: D<N>,
        phase: D<N>,
    ) -> Result<impl Iterator<Item = Point<N>> + '_> {
        if self.transmitted() {
            return Err(issue(
                "UNSUPPORTED_SAMPLING",
                "Transmitted boundaries require an optical system. Use traceWithJacobian",
            ));
        }
        if !(0.0..1.0).contains(&epsilon.x) || !phase.x.is_finite() {
            return Err(invalid("Invalid annulus or phase"));
        }
        let m = self.spokes;
        let unit = (0..m)
            .map(|j| {
                let angle = phase + TAU * (j as f64) / (m as f64);
                [angle.cos(), angle.sin()]
            })
            .collect::<Vec<_>>();
        let rings = nodes(self.rings)?
            .iter()
            .map(|&(q, w)| ((epsilon.sq() * (1. - q) + q).sqrt(), w / (m as f64)))
            .collect::<Vec<_>>();
        Ok((0..self.count()).map(move |id| {
            let (rho, weight) = rings[id / m];
            Point {
                id,
                uv: unit[id % m].map(|a| a * rho),
                weight,
            }
        }))
    }
}
#[derive(Clone, Copy)]
pub struct Point<const N: usize> {
    pub id: usize,
    pub uv: [D<N>; 2],
    pub weight: f64,
}
pub fn check_usage(v: &Value) -> Result<Rule> {
    let r = Rule::parse(&v["pupilRule"])?;
    if v.get("pupilSamplingMode").is_some_and(|p| p != &r.domain)
        || v.get("samplingTarget").is_some_and(|p| {
            !matches!(
                p.as_str(),
                Some("spot" | "opd-rms" | "throughput" | "surface")
            )
        })
    {
        return Err(issue("UNSUPPORTED_SAMPLING","Incompatible pupil measure or target (FFT, fans, ghosts and edge scans have their own sampling)"));
    }
    Ok(r)
}
pub fn sample(v: &Value) -> Result<Value> {
    let rule = check_usage(v)?;
    let radius = v
        .get("radiusMm")
        .map_or(Some(1.), Value::as_f64)
        .filter(|r| *r > 0. && r.is_finite())
        .ok_or_else(|| invalid("Expected a positive radiusMm"))?;
    let centre: [f64; 2] = match v.get("centerMm") {
        Some(x) => serde_json::from_value(x.clone()).map_err(|_| invalid("Invalid centerMm"))?,
        None => [0., 0.],
    };
    let (r, e, phi) = (
        D::<3>::seed(radius, 0),
        D::seed(rule.inner_ratio, 1),
        D::seed(rule.phase_rad, 2),
    );
    let area = (D::constant(1.) - e.sq()) * r.sq() * PI;
    if !area.finite() || area.x <= 0. {
        return Err(invalid("Invalid physical area"));
    }
    let mut rays = Vec::with_capacity(rule.count());
    let derivatives = v
        .get("derivatives")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    for p in rule.samples(e, phi)? {
        let xy = [p.uv[0] * r + centre[0], p.uv[1] * r + centre[1]];
        if !xy.iter().all(|a| a.finite()) {
            return Err(invalid("Invalid pupil point"));
        }
        let mut row = json!({"id":p.id,"role":"integration","uv":p.uv.map(|a|a.x),"xyMm":xy.map(|a|a.x),"weight":p.weight});
        if derivatives {
            row["derivatives"] = json!(xy.map(|x| x.d))
        }
        rays.push(row);
    }
    let aux = if v["includeReference"] == false {
        vec![]
    } else {
        vec![json!({"id":"chief","role":"reference","xyMm":centre,"uv":[0.,0.],"weight":0.})]
    };
    Ok(
        json!({"pupilRule":rule,"centerMm":centre,"radiusMm":radius,"areaMm2":area.x,"areaFraction":1.-rule.inner_ratio.powi(2),
        "variables":["radiusMm","innerRatio","phaseRad"],"areaDerivatives":area.d,"points":rays,"auxiliary":aux,
        "exactTotalDegree":rule.degree(),"warnings":if rule.spokes<4*rule.rings{vec!["UNDER_SAMPLED_AZIMUTH"]}else{Vec::<&str>::new()}}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    fn rule(n: usize, m: usize, e: f64) -> Rule {
        Rule::parse(&json!({"kind":"gaussDisk","version":1,"rings":n,"spokes":m,"innerRatio":e}))
            .unwrap()
    }
    fn close(x: f64, y: f64) {
        assert!((x - y).abs() < 1e-13, "{x} vs {y}")
    }
    #[test]
    fn g1_moments_and_placement() {
        let r = rule(3, 16, 0.);
        let cases = super::super::tests::cases();
        let c = &cases["gauss"];
        let p: Vec<_> = r
            .samples(D::<0>::constant(0.), D::default())
            .unwrap()
            .collect();
        assert_eq!(p.len(), 48);
        let moment = |a, b| {
            p.iter()
                .map(|s| s.weight * s.uv[0].x.powi(a) * s.uv[1].x.powi(b))
                .sum::<f64>()
        };
        for (k, s) in p.iter().enumerate() {
            assert_eq!(s.id, k);
            close(
                s.uv[0].x.powi(2) + s.uv[1].x.powi(2),
                c["q"][k / 16].as_f64().unwrap(),
            );
            close(s.weight, c["weightPerRay"][k / 16].as_f64().unwrap());
        }
        for i in 0..=11 {
            for j in 0..=11 - i {
                let mut expected = if i % 2 == 1 || j % 2 == 1 {
                    0.
                } else {
                    1. / (1. + (i + j) as f64 * 0.5)
                };
                for a in (2..=i).step_by(2) {
                    expected *= (a - 1) as f64 / (a + j) as f64
                }
                for b in (2..=j).step_by(2) {
                    expected *= (b - 1) as f64 / b as f64
                }
                close(moment(i, j), expected);
            }
        }
        for (power, exact) in [(5, 1. / 6.), (6, 1. / 7. - 1. / 2800.)] {
            close(
                p.iter()
                    .map(|s| s.weight * (s.uv[0].x.powi(2) + s.uv[1].x.powi(2)).powi(power))
                    .sum(),
                exact,
            )
        }
        let annulus = r
            .samples(D::<1>::seed(0.3, 0), D::default())
            .unwrap()
            .fold(D::default(), |v, p| {
                v + (p.uv[0].sq() + p.uv[1].sq()) * p.weight
            });
        close(annulus.x, 0.545);
        close(annulus.d[0], 0.3);
        let mut req = json!({"pupilRule":r,"derivatives":true});
        let a = sample(&req).unwrap();
        req["includeReference"] = json!(false);
        let b = sample(&req).unwrap();
        assert_eq!(a["points"], b["points"]);
        assert_eq!(a["auxiliary"][0]["weight"], 0.);
        assert_eq!(b["auxiliary"].as_array().unwrap().len(), 0);
        assert_eq!(a["exactTotalDegree"], 11);
    }
    #[test]
    fn nodes_all_orders_and_limits() {
        for n in 1..=64 {
            let ns = nodes(n).unwrap();
            assert_eq!(ns.len(), n);
            close(ns.iter().map(|a| a.1).sum(), 1.)
        }
        let mut r = json!({"version":1,"kind":"gaussDisk","rings":3});
        assert_eq!(Rule::parse(&r).unwrap().spokes, 16);
        assert_eq!(
            check_usage(&json!({"pupilRule":r,"samplingTarget":"fft"}))
                .unwrap_err()
                .code,
            "UNSUPPORTED_SAMPLING"
        );
        for (key, value) in [
            ("rings", json!(0)),
            ("innerRatio", json!(1)),
            ("spokes", json!(4097)),
            ("spokes", json!(2.5)),
        ] {
            let mut v = r.clone();
            v[key] = value;
            assert_eq!(Rule::parse(&v).unwrap_err().code, "INVALID_SAMPLING");
        }
        r["rings"] = json!(64);
        r["spokes"] = json!(1025);
        assert!(Rule::parse(&r).is_err());
    }
}
