//! Weighted spatial moments. Inputs in mm. No element in the integral doubles
//! as a reference. Input and transmitted fluxes have distinct denominators.
use super::{forward::Dual as D, issue, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Reference {
    #[default]
    Chief,
    Centroid,
}

#[derive(Clone, Copy)]
pub struct Hit<const N: usize> {
    pub id: usize,
    pub xy: Option<[D<N>; 2]>,
    pub input: D<N>,
    pub transmission: D<N>,
}
impl<const N: usize> Hit<N> {
    pub fn weight(&self) -> D<N> {
        if self.xy.is_some() {
            self.input * self.transmission
        } else {
            D::default()
        }
    }
}
pub struct Metrics<const N: usize> {
    pub centre: [D<N>; 2],
    pub reference: [D<N>; 2],
    pub ms: D<N>,
    pub rms: D<N>,
    pub input: D<N>,
    pub flux: D<N>,
    pub throughput: D<N>,
    pub passed: usize,
    pub blocked: usize,
    pub mask: u64,
}
impl<const N: usize> Metrics<N> {
    pub fn details(&self) -> Value {
        json!({"inputWeight":self.input.x,"passedWeight":self.flux.x,
            "throughput":self.throughput.x,"passed":self.passed,"blocked":self.blocked,"failed":0,
            "centroidMm":self.centre.map(|q|q.x),"referenceMm":self.reference.map(|q|q.x),
            "spotMeanSquareUm2":self.ms.x,"spotRmsUm":self.rms.x,
            "activeSetId":format!("{:016x}",self.mask),"fixedActiveSet":true})
    }
}
#[derive(Default)]
pub struct Sum<const N: usize>(D<N>, D<N>);
impl<const N: usize> Sum<N> {
    pub fn add(&mut self, x: D<N>) {
        let z = x - self.1;
        let t = self.0 + z;
        self.1 = (t - self.0) - z;
        self.0 = t
    }
    pub fn value(&self) -> D<N> {
        self.0
    }
}
pub fn reduce<const N: usize>(
    hits: &[Hit<N>],
    mode: Reference,
    chief: Option<[D<N>; 2]>,
) -> Result<Metrics<N>> {
    let (mut input, mut flux, mut sum) = (
        Sum::default(),
        Sum::default(),
        [Sum::default(), Sum::default()],
    );
    let mut passed = 0;
    let mut mask = 0xcbf29ce484222325u64;
    let offset = hits.iter().find_map(|v| v.xy).unwrap_or_default();
    for ray in hits {
        if !ray.input.finite()
            || ray.input.x < 0.
            || !ray.transmission.finite()
            || !(0.0..=1.0).contains(&ray.transmission.x)
        {
            return Err(issue("INVALID_SAMPLING", "Invalid physical weight").at("rayId", ray.id));
        }
        input.add(ray.input);
        mask =
            (mask ^ ((ray.id as u64) << 1) ^ ray.xy.is_some() as u64).wrapping_mul(0x100000001b3);
        if let Some(p) = ray.xy {
            if !p.iter().all(|x| x.x.is_finite()) {
                return Err(issue("FAILED_RAY", "Invalid detector hit").at("rayId", ray.id));
            }
            passed += 1;
            let a = ray.weight();
            flux.add(a);
            for i in 0..2 {
                sum[i].add(a * (p[i] - offset[i]))
            }
        }
    }
    let input = input.value();
    let flux = flux.value();
    if !(input.x > 0. && flux.x > 0. && input.x.is_finite() && flux.x.is_finite()) {
        return Err(
            issue("NO_VALID_WEIGHT", "Zero or invalid input/transmitted flux")
                .at("passed", passed)
                .at("blocked", hits.len() - passed)
                .at("failed", 0),
        );
    }
    let centre = std::array::from_fn(|i| offset[i] + sum[i].value() / flux);
    let reference = match mode {
        Reference::Centroid => centre,
        Reference::Chief => chief.ok_or_else(|| {
            issue(
                "REFERENCE_UNAVAILABLE",
                "A chief ray is required for this spot reference",
            )
        })?,
    };
    let mut moment = Sum::default();
    for ray in hits {
        if let Some(p) = ray.xy {
            let dx = (p[0] - reference[0]) * 1000.;
            let dy = (p[1] - reference[1]) * 1000.;
            moment.add(ray.weight() * (dx.sq() + dy.sq()));
        }
    }
    let ms = moment.value() / flux;
    if !ms.x.is_finite() || ms.x < 0. {
        return Err(issue("INVALID_SAMPLING", "Non-finite variance"));
    }
    let rms = if ms.x == 0. {
        D {
            x: 0.,
            d: [f64::NAN; N],
        }
    } else {
        ms.sqrt()
    };
    Ok(Metrics {
        centre,
        reference,
        ms,
        rms,
        input,
        flux,
        throughput: flux / input,
        passed,
        blocked: hits.len() - passed,
        mask,
    })
}

fn one() -> f64 {
    1.
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Row {
    id: usize,
    xy_mm: Option<[f64; 2]>,
    weight: f64,
    #[serde(default)]
    status: Option<String>,
    #[serde(default = "one")]
    intensity: f64,
    #[serde(default = "one")]
    transmission: f64,
    #[serde(default = "one")]
    area_jacobian: f64,
    #[serde(default)]
    d_xy_mm: [f64; 2],
    #[serde(default)]
    d_weight: f64,
    #[serde(default)]
    d_intensity: f64,
    #[serde(default)]
    d_transmission: f64,
    #[serde(default)]
    d_area_jacobian: f64,
}
fn seed(x: f64, d: f64) -> D<1> {
    D { x, d: [d] }
}
pub fn api(v: &Value) -> Result<Value> {
    let read = |e: serde_json::Error| issue("INVALID_SAMPLING", e.to_string());
    let samples: Vec<Row> = serde_json::from_value(v["samples"].clone()).map_err(read)?;
    if samples.len() > 65536 {
        return Err(issue("INVALID_SAMPLING", "Too many pupil samples"));
    }
    let mode: Reference = serde_json::from_value(v["spotReference"].clone()).map_err(read)?;
    let chief = match v.get("chiefMm") {
        None | Some(Value::Null) => None,
        Some(c) => {
            let xy: [f64; 2] = serde_json::from_value(c.clone()).map_err(read)?;
            let d: [f64; 2] =
                serde_json::from_value(v.get("dChiefMm").cloned().unwrap_or(json!([0, 0])))
                    .map_err(read)?;
            Some(std::array::from_fn(|i| seed(xy[i], d[i])))
        }
    };
    let mut rays = Vec::with_capacity(samples.len());
    let mut ids = std::collections::BTreeSet::new();
    for s in samples {
        if !ids.insert(s.id) || s.weight < 0. || s.intensity < 0. || s.area_jacobian < 0. {
            return Err(
                issue("INVALID_SAMPLING", "Duplicate ID or negative weight factor")
                    .at("rayId", s.id),
            );
        }
        let xy = match (s.status.as_deref().unwrap_or("pass"), s.xy_mm) {
            ("pass", Some(p)) => Some(std::array::from_fn(|i| seed(p[i], s.d_xy_mm[i]))),
            ("blocked", _) => None,
            _ => {
                return Err(issue(
                    "FAILED_RAY",
                    "Missing or failed sample cannot be integrated",
                )
                .at("rayId", s.id)
                .at("failed", 1))
            }
        };
        rays.push(Hit {
            id: s.id,
            xy,
            input: seed(s.weight, s.d_weight)
                * seed(s.intensity, s.d_intensity)
                * seed(s.area_jacobian, s.d_area_jacobian),
            transmission: seed(s.transmission, s.d_transmission),
        })
    }
    let m = reduce(&rays, mode, chief)?;
    let mut result = m.details();
    result["spotReference"] = json!(mode);
    result["directional"] = json!({"method":"forward","referenceMm":m.reference.map(|v|v.d[0]),
        "spotMeanSquareUm2":m.ms.d[0],"spotRmsUm":m.rms.d[0],"throughput":m.throughput.d[0],
        "spotRmsStatus":if m.ms.x>0.{"OK"}else{"NONSMOOTH"}});
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn w1_moves_both_rays_and_weights() {
        let data = super::super::tests::cases();
        let w = &data["weighted"];
        let f = |k: &str, i: usize| w[k][i].as_f64().unwrap();
        let rows:Vec<_>=(0..3).map(|i|json!({"id":i,"xyMm":[f("x",i)/1000.,0.],"dXyMm":[f("dx",i)/1000.,0.],"weight":f("w",i),"dWeight":f("dw",i)})).collect();
        for (kind, key) in [("chief", "chiefRelative"), ("centroid", "centroid")] {
            let out=api(&json!({"samples":rows,"chiefMm":[0.001,0.],"dChiefMm":[0.002,0.],"spotReference":kind})).unwrap();
            let d = &out["directional"];
            for (v, name) in [
                (out["referenceMm"][0].as_f64().unwrap() * 1000., "reference"),
                (d["referenceMm"][0].as_f64().unwrap() * 1000., "dReference"),
                (out["spotMeanSquareUm2"].as_f64().unwrap(), "ms"),
                (d["spotMeanSquareUm2"].as_f64().unwrap(), "dMs"),
                (out["spotRmsUm"].as_f64().unwrap(), "rms"),
                (d["spotRmsUm"].as_f64().unwrap(), "dRms"),
            ] {
                assert!(
                    (v - w[key][name].as_f64().unwrap()).abs() < 1e-13,
                    "{kind} {name} {v}"
                );
            }
            println!("W1 {kind} = {out}");
        }
    }
    #[test]
    fn physical_weight_invalid_rays_and_zero_spot() {
        let mut v = json!({"spotReference":"centroid","samples":[
           {"id":7,"weight":0.25,"intensity":2.,"areaJacobian":1.5,"transmission":0.5,"dTransmission":0.3,"xyMm":[1.,2.]},
           {"id":9,"weight":0.75,"status":"blocked"}
        ]});
        let a = api(&v).unwrap();
        assert_eq!(a["inputWeight"], 1.5);
        assert_eq!(a["throughput"], 0.25);
        assert!((a["directional"]["throughput"].as_f64().unwrap() - 0.15).abs() < 1e-13);
        assert_eq!(a["spotRmsUm"], 0.);
        assert!(a["directional"]["spotRmsUm"].is_null());
        assert_eq!(a["directional"]["spotMeanSquareUm2"], 0.);
        v["spotReference"] = json!("chief");
        assert_eq!(api(&v).unwrap_err().code, "REFERENCE_UNAVAILABLE");
        v["samples"][0]["status"] = json!("blocked");
        assert_eq!(api(&v).unwrap_err().code, "NO_VALID_WEIGHT");
        v["samples"][0]["status"] = json!("failed");
        assert_eq!(api(&v).unwrap_err().code, "FAILED_RAY");
        v["samples"][0]["status"] = json!("pass");
        v["samples"][0]["intensity"] = json!(0);
        v["samples"][1]["intensity"] = json!(0);
        assert_eq!(api(&v).unwrap_err().code, "NO_VALID_WEIGHT");
        v["samples"][1]["id"] = json!(7);
        assert_eq!(api(&v).unwrap_err().code, "INVALID_SAMPLING");
    }
}
