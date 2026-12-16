//! Monochromatic signed optical path on an explicit reference surface.
//! Removing fitted modes is a weighted QR problem on the actual ray mask.
use super::{
    basis,
    design::*,
    forward::{dot, sub, values, Dual as D, V},
    issue,
    train::Path,
    weighted::Sum,
    Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
enum Ref {
    Plane,
    Sphere {
        center: Option<[Key; 3]>,
        radius: Key,
        far: bool,
    },
}
pub struct Wave {
    base: Ref,
    remove: Vec<(usize, i32)>,
    sign: f64,
}
pub struct Origin<const N: usize> {
    center: V<N>,
    medium: D<N>,
    opl: D<N>,
    delta: D<N>,
    scale: f64,
}
pub struct Data<const N: usize> {
    pub id: usize,
    pub w: D<N>,
    pub uv: [D<N>; 2],
    pub opd: D<N>,
}
fn missing(msg: &str) -> super::Issue {
    issue("REFERENCE_UNAVAILABLE", msg)
}
impl Wave {
    pub fn read(b: &mut Book, v: &Value) -> Result<Option<Self>> {
        let Some(a) = v.get("wavefront") else {
            return Ok(None);
        };
        only(a, &["reference", "remove", "sign"])?;
        let r = &a["reference"];
        let base = match r["kind"].as_str() {
            Some("detector") => {
                only(r, &["kind"])?;
                Ref::Plane
            }
            Some("sphere") => {
                only(r, &["kind", "radiusMm", "centerMm", "branch"])?;
                let radius = finite(&r["radiusMm"], "radiusMm")
                    .map_err(|_| missing("Provide the reference radius for this wavelength"))?;
                if radius <= 0. {
                    return Err(missing("Sphere radius must be positive"));
                }
                let far = match r["branch"].as_str() {
                    Some("near") => false,
                    Some("far") => true,
                    _ => {
                        return Err(missing(
                            "Select sphere branch near or far along the signed ray",
                        ))
                    }
                };
                let center = if r["centerMm"] == "chief" {
                    None
                } else {
                    let c = fixed(&r["centerMm"], "centerMm").map_err(|_| {
                        missing("Specify sphere center in the detector frame, or chief")
                    })?;
                    Some(super::intersect::vec_keys(b, "wavefront.center", c, "mm")?)
                };
                Ref::Sphere {
                    center,
                    radius: b.add("wavefront.radius", radius, "mm")?,
                    far,
                }
            }
            _ => return Err(missing("Explicit detector plane or sphere required")),
        };
        let sign = match a.get("sign") {
            None => 1.,
            Some(e) if e == "rayMinusChief" => 1.,
            Some(e) if e == "chiefMinusRay" => -1.,
            _ => return Err(invalid("Expected rayMinusChief or chiefMinusRay")),
        };
        let mut seen = BTreeSet::new();
        let mut remove = vec![];
        if let Some(q) = a.get("remove") {
            let arr = q
                .as_array()
                .filter(|f| f.len() <= 64)
                .ok_or_else(|| invalid("Expected at most 64 removal modes"))?;
            for t in arr {
                let pair = match t.as_str() {
                    Some("piston") => (0, 0),
                    Some("tiltX") => (1, 1),
                    Some("tiltY") => (1, -1),
                    Some("defocus") => (2, 0),
                    None => {
                        only(t, &["n", "m"])?;
                        let n = integer(t, "n", 12)?;
                        let m = t["m"]
                            .as_i64()
                            .filter(|m| {
                                m.unsigned_abs() <= n as u64
                                    && (n - m.unsigned_abs() as usize) % 2 == 0
                            })
                            .ok_or_else(|| invalid("Invalid Zernike n,m"))?;
                        (n, m as i32)
                    }
                    _ => return Err(invalid("Unknown mode")),
                };
                if !seen.insert(pair) {
                    return Err(invalid("Duplicate removal mode"));
                }
                remove.push(pair);
            }
        }
        Ok(Some(Self { base, remove, sign }))
    }
    fn distance<const N: usize>(&self, x: &[D<N>], p: &Path<N>, center: V<N>) -> Result<D<N>> {
        let Ref::Sphere { radius, far, .. } = self.base else {
            return Ok(D::default());
        };
        let [a, b] = p.xy.ok_or_else(|| missing("No intercept at detector"))?;
        let v = sub([a, b, D::default()], center);
        let h = dot(v, p.dir);
        let negative_perp = h.sq() - dot(v, v);
        let f = negative_perp + x[radius].sq();
        if !(x[radius].x > 0. && f.x >= 0.) {
            return Err(missing("Ray misses the reference sphere"));
        }
        if f.x <= 1e-20 * x[radius].x.powi(2) {
            return Err(issue(
                "SINGULAR_DERIVATIVE",
                "Ray tangent to reference sphere",
            ));
        }
        let s = f.sqrt();
        // Subtract the same signed radius from both ray distances.
        let corr = negative_perp / (s + x[radius]);
        Ok(if far { -h + corr } else { -h - corr })
    }
    pub fn origin<const N: usize>(
        &self,
        x: &[D<N>],
        p: Option<&Path<N>>,
        medium: D<N>,
        lambda_nm: f64,
    ) -> Result<Origin<N>> {
        let p = p.ok_or_else(|| missing("OPD requires the independent reference ray"))?;
        let [a, b] = p.xy.ok_or_else(|| missing("Reference ray blocked"))?;
        let center = match self.base {
            Ref::Sphere {
                center: Some(c), ..
            } => c.map(|k| x[k]),
            _ => [a, b, D::default()],
        };
        let delta = self.distance(x, p, center)?;
        Ok(Origin {
            center,
            medium,
            opl: p.phase,
            delta,
            scale: self.sign * 1e6 / lambda_nm,
        })
    }
    pub fn opd<const N: usize>(&self, x: &[D<N>], p: &Path<N>, o: &Origin<N>) -> Result<D<N>> {
        let t = self.distance(x, p, o.center)?;
        Ok((p.phase - o.opl + o.medium * (t - o.delta)) * o.scale)
    }
    pub fn fit<const N: usize>(
        &self,
        x: &[D<N>],
        o: &Origin<N>,
        data: &[Data<N>],
        out: &mut Output<N>,
        details: bool,
    ) -> Result<()> {
        if self.remove.len() * data.len() > 524_288 {
            return Err(issue(
                "UNSUPPORTED_SAMPLING",
                "Reduce number of fitted modes or rays",
            ));
        }
        let reference = match self.base {
            Ref::Plane => json!({"kind":"detector"}),
            Ref::Sphere {
                radius,
                far,
                center,
            } => {
                json!({"kind":"sphere","centerMm":values(o.center),"movesWithChief":center.is_none(),"radiusMm":x[radius].x,"branch":if far{"far"}else{"near"}})
            }
        };
        let n = self.remove.len();
        let mut q: Vec<Vec<D<N>>> = Vec::with_capacity(n);
        let mut weights = Sum::default();
        for a in data {
            weights.add(a.w)
        }
        let total = weights.value();
        if !(total.x > 0.) {
            return Err(issue("NO_VALID_WEIGHT", "No wavefront samples"));
        }
        let inner = |a: &[D<N>], b: &[D<N>]| {
            // Diagonal metric QR: keep the basis unscaled and apply both
            // sqrt(w) factors in one product so zero intensities stay regular.
            let mut sum = Sum::default();
            for (i, f) in data.iter().enumerate() {
                sum.add(f.w * a[i] * b[i])
            }
            sum.value() / total
        };
        let mut r = vec![vec![D::default(); n]; n];
        let mut rc = 1_f64;
        for (j, &(degree, m)) in self.remove.iter().enumerate() {
            let mut col = data
                .iter()
                .map(|p| basis::zernike(degree, m, p.uv))
                .collect::<Vec<_>>();
            let original = inner(&col, &col).x.sqrt();
            for _ in 0..2 {
                for (i, b) in q.iter().enumerate() {
                    let alpha = inner(&col, b);
                    r[i][j] = r[i][j] + alpha;
                    for (c, &v) in col.iter_mut().zip(b) {
                        *c = *c - v * alpha
                    }
                }
            }
            let mag = inner(&col, &col);
            if !mag.x.is_finite() || mag.x <= 1e-24 * original.max(1.).powi(2) {
                return Err(
                    issue("RANK_DEFICIENT", "Dependent wavefront modes after masking")
                        .at("rank", j)
                        .at("mode", json!([degree, m])),
                );
            }
            let norm = mag.sqrt();
            rc = rc.min(norm.x / original);
            r[j][j] = norm;
            for c in &mut col {
                *c = *c / norm
            }
            q.push(col)
        }
        let mut z = data.iter().map(|p| p.opd).collect::<Vec<_>>();
        let mut beta = vec![D::default(); n];
        for (j, col) in q.iter().enumerate() {
            let t = inner(&z, col);
            beta[j] = t;
            for (a, &b) in z.iter_mut().zip(col) {
                *a = *a - b * t
            }
        }
        for j in (0..n).rev() {
            for k in j + 1..n {
                beta[j] = beta[j] - r[j][k] * beta[k]
            }
            beta[j] = beta[j] / r[j][j];
        }
        let mut modes = vec![];
        for (&val, &(n, m)) in beta.iter().zip(&self.remove) {
            out.add(format!("removed.{n}.{m}"), val, "waves");
            modes.push(json!({"n":n,"m":m,"waves":val.x}))
        }
        let ms = inner(&z, &z);
        let rms = if ms.x > 0. { ms.sqrt() } else { D::default() };
        out.add("waveMeanSquare", ms, "waves^2");
        out.add("waveRms", rms, "waves");
        if ms.x == 0. {
            out.flag(issue("NONSMOOTH", "Wave RMS zero"))
        }
        out.meta["waveRms"] = json!(rms.x);
        out.meta["wavefront"] = json!({"reference":reference,"sign":if self.sign>0.{"rayMinusChief"}else{"chiefMinusRay"},"coordinates":"detector","removed":modes,"rank":n,"relativePivot":rc,"fit":"weightedQR","modes":"realRMS","weight":total.x});
        if details {
            out.meta["wavefront"]["samples"]=json!(data.iter().zip(z).map(|(a,r)|json!({"id":a.id,"weight":a.w.x,"opdWaves":a.opd.x,"residualWaves":r.x})).collect::<Vec<_>>())
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close, metric},
        train::tests::e1,
    };
    use super::*;
    fn wave() -> Value {
        let mut v = e1();
        v["wavefront"] = json!({"reference":{"kind":"sphere","centerMm":"chief","radiusMm":52.0,"branch":"near"},"remove":["piston","tiltX","tiltY","defocus"]});
        v
    }
    #[test]
    fn sphere_and_weighted_fit() {
        let mut v = wave();
        v["traceRayIds"] = json!([13]);
        v["field"] = json!({"kind":"parallel","direction":[0.05,0.025,1.]});
        v["pupilRule"]["innerRatio"] = json!(0.18);
        v["intensity"] = json!((0..48).map(|i| 0.4 + 0.01 * i as f64).collect::<Vec<_>>());
        v["surfaces"][0]["aperture"] = json!({"centerMm":[0.5,-0.3],"outerRadiusMm":3.8});
        v["returnRays"] = json!(true);
        let a = call(&v);
        assert!(a["blocked"].as_u64().unwrap() > 0);
        let mut residual = [0.; 4];
        for s in a["wavefront"]["samples"].as_array().unwrap() {
            let i = s["id"].as_u64().unwrap() as usize;
            let x = a["rays"][i]["uv"][0].as_f64().unwrap();
            let y = a["rays"][i]["uv"][1].as_f64().unwrap();
            for (k, z) in [1., x, y, x * x + y * y].into_iter().enumerate() {
                residual[k] +=
                    s["weight"].as_f64().unwrap() * z * s["residualWaves"].as_f64().unwrap()
            }
        }
        assert!(residual.iter().all(|a| a.abs() < 1e-12));
        v["returnRays"] = json!(false);
        check_gradients(
            &mut v,
            vec![
                "wavefront.radius",
                "S1.base.c",
                "S1.a.radial.4",
                "pupil.innerRatio",
                "weight.13.intensity",
                "field.direction.x",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            vec![1., 0.01, 1e-5, 0.1, 0.1, 0.01],
            &["waveRms", "ray.13.opd", "removed.2.0"],
        );
        let a = call(&v);
        let q = metric(&a, "ray.13.opd")["value"].as_f64().unwrap();
        v["wavefront"]["sign"] = json!("chiefMinusRay");
        close(&metric(&call(&v), "ray.13.opd")["value"], -q, 1e-11);
    }
    #[test]
    fn spherical_phase_and_rank_failures() {
        let mut v = wave();
        v["surfaces"][0] =
            json!({"surfaceId":"P","shape":{"version":1,"kind":"graph","base":{"kind":"plane"}}});
        v["gradient"] = Value::Null;
        v["field"] = json!({"kind":"object","objectMm":[0,0,-100]});
        v["wavefront"] = json!({"reference":{"kind":"sphere","centerMm":[0,0,-160],"radiusMm":110.,"branch":"far"}});
        let a = call(&v);
        close(&a["waveRms"], 0., 2e-10);
        v["wavefront"]["reference"] = json!({"kind":"detector"});
        v["traceRayIds"] = json!([2]);
        let a = call(&v);
        let rho2 = (1. - 0.6_f64.sqrt()) / 2.;
        let sag = 160. * ((1. + 16. * rho2 / 8100.).sqrt() - 1.);
        close(&metric(&a, "ray.2.opd")["value"], sag / 0.00055, 1e-9);
        v["pupilRule"]["rings"] = json!(1);
        v["wavefront"]["remove"] = json!(["piston", "defocus"]);
        assert_eq!(execute(&v)["error"]["code"], "RANK_DEFICIENT");
        v["wavefront"]["reference"] = json!({"kind":"sphere","centerMm":"chief","branch":"near"});
        assert_eq!(execute(&v)["error"]["code"], "REFERENCE_UNAVAILABLE");
        let mut v = wave();
        v["includeReference"] = json!(false);
        assert_eq!(execute(&v)["error"]["code"], "REFERENCE_UNAVAILABLE");
    }
}
