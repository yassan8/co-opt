//! Area statistics, peak search and reference-sphere refits are deliberately
//! independent. No shop-specific limits are assumed.
use super::{
    design::*,
    extrema::{self, Disk, Metric, Pt},
    fit::{Datum, Fit},
    forward::{dot, unit, Dual as D},
    geometry::{angle, Chart, Geometry},
    issue,
    pupil::Rule,
    shape::{Base, Shape},
    spatial::{Jet2, Scalar},
    weighted::Sum,
    Result,
};
use serde_json::{json, Value};
enum Reference {
    Base(Shape),
    Fixed(f64, f64, f64),
    Refit(Fit),
}
pub struct Survey {
    shape: Shape,
    area: Disk,
    reference: Reference,
    rule: Rule,
    piston: bool,
    peaks: bool,
    limits: Vec<Limit>,
}
struct Limit {
    id: String,
    value: f64,
    scale: f64,
    weight: f64,
    below: bool,
}
impl Limit {
    fn read(v: &Value) -> Result<Vec<Self>> {
        let Some(q) = v.get("limits") else {
            return Ok(vec![]);
        };
        let mut a = vec![];
        for t in q
            .as_array()
            .ok_or_else(|| invalid("Expected limits array"))?
        {
            only(t, &["id", "lower", "upper", "scale", "weight"])?;
            let id = ident(t, "id")?.to_owned();
            let below = t.get("lower").is_some();
            if below == t.get("upper").is_some() {
                return Err(invalid("Specify either lower or upper"));
            }
            let value = finite(&t[if below { "lower" } else { "upper" }], "limit")?;
            let scale = finite(&t["scale"], "scale")?;
            let weight = number(t, "weight", 1.)?;
            if scale <= 0. || weight < 0. {
                return Err(invalid("Invalid penalty scale or weight"));
            }
            a.push(Limit {
                id,
                value,
                scale,
                weight,
                below,
            })
        }
        Ok(a)
    }
}
const METRICS: [Metric; 8] = [
    Metric::new("sagMin", true, "mm"),
    Metric::new("sagMax", false, "mm"),
    Metric::new("departureMin", true, "mm"),
    Metric::new("departureMax", false, "mm"),
    Metric::new("maxSlope", false, "rad"),
    Metric::new("maxNormalAngle", false, "rad"),
    Metric::new("maxAbsCurvature", false, "1/mm"),
    Metric::new("minAreaElement", true, "1"),
];
fn flag(v: &Value, k: &str, default: bool) -> Result<bool> {
    v.get(k).map_or(Ok(default), |s| {
        s.as_bool().ok_or_else(|| invalid(format!("Invalid {k}")))
    })
}
impl Survey {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let shape = Shape::compile(v, b)?;
        let mut area = Disk::read(v)?;
        area.knots(&shape)?;
        let a = &v["reference"];
        let reference = match a["kind"].as_str() {
            Some("base") => {
                only(a, &["kind"])?;
                if matches!(shape.base, Base::Patch(_)) {
                    return Err(issue(
                        "REFERENCE_UNAVAILABLE",
                        "XYZ patches have no underlying base",
                    ));
                }
                Reference::Base(Shape {
                    id: shape.id.clone(),
                    base: shape.base.clone(),
                    comps: vec![],
                })
            }
            Some("sphere" | "conic") => {
                let k = if a["kind"] == "sphere" {
                    only(a, &["kind", "c", "vertexMm"])?;
                    0.
                } else {
                    only(a, &["kind", "c", "k", "vertexMm"])?;
                    finite(&a["k"], "k")?
                };
                Reference::Fixed(finite(&a["c"], "c")?, k, number(a, "vertexMm", 0.)?)
            }
            Some("fitSphere") => Reference::Refit(Fit::read(a)?),
            _ => {
                return Err(issue(
                    "REFERENCE_UNAVAILABLE",
                    "Specify base, sphere, conic or fitSphere",
                ))
            }
        };
        let integration = v.get("integration").cloned().unwrap_or_else(|| json!({}));
        only(&integration, &["rings", "spokes", "phaseRad"])?;
        let mut a = integration;
        a["kind"] = json!("gaussDisk");
        a["version"] = json!(1);
        if a.get("rings").is_none() {
            a["rings"] = json!(8)
        }
        a["innerRatio"] = json!(area.inner / area.outer);
        let rule = Rule::parse(&a)?;
        Ok(Self {
            shape,
            area,
            reference,
            rule,
            piston: flag(v, "removePiston", true)?,
            peaks: flag(v, "extrema", true)?,
            limits: Limit::read(v)?,
        })
    }
}
#[derive(Clone, Copy)]
struct Ref<'a, const N: usize> {
    base: Option<&'a Shape>,
    c: D<N>,
    k: f64,
    h: D<N>,
}
impl<'a, const N: usize> Ref<'a, N> {
    fn at(self, p: Pt, x: &[D<N>]) -> Result<Jet2<N>> {
        let [a, b] = p.map(D::constant);
        if let Some(s) = self.base {
            return s.spatial(a, b, x);
        }
        let r2 = Jet2::x(a).sq() + Jet2::y(b).sq();
        let c = Jet2::constant(self.c);
        let u = (Jet2::one() - r2 * c.sq() * Jet2::c(1. + self.k)).sqrt()?;
        Ok(Jet2::constant(self.h) + r2 * c / (Jet2::one() + u))
    }
    fn shrink(self) -> Ref<'a, 0> {
        Ref {
            base: self.base,
            c: D::constant(self.c.x),
            k: self.k,
            h: D::constant(self.h.x),
        }
    }
}
struct Sample<const N: usize> {
    p: Pt,
    w: D<N>,
    z: Jet2<N>,
    sign: f64,
}
impl<const N: usize> Sample<N> {
    fn read(chart: &Chart, p: Pt, x: &[D<N>], w: f64, actual: bool) -> Result<Self> {
        let (z, sign) = chart.point(p, x)?;
        let scale = if actual {
            (z.x.sq() + z.y.sq() + 1.).sqrt()
        } else {
            D::constant(1.)
        };
        Ok(Self {
            p,
            w: scale * w,
            z,
            sign,
        })
    }
    fn values(&self, r: Ref<N>, x: &[D<N>]) -> Result<[D<N>; 8]> {
        let s = r.at(self.p, x)?;
        let z = self.z.v;
        let d = z - s.v;
        let nan = D::constant(f64::NAN);
        if !self.z.grad_ok() {
            return Ok([z, z, d, d, nan, nan, nan, nan]);
        }
        let g = Geometry::graph(self.p, self.z, self.sign)?;
        let diff = if s.grad_ok() {
            angle(g.n, unit([-s.x, -s.y, D::constant(1.)])?).0
        } else {
            nan
        };
        let [a, b] = g.k;
        let k = if a.x.abs() >= b.x.abs() { a } else { b };
        let k = if k.x < 0. { -k } else { k };
        Ok([z, z, d, d, g.slope, diff, k, g.area])
    }
}
fn rms<const N: usize>(out: &mut Output<N>, id: &str, v: D<N>, unit: &str) {
    out.add(id, if v.x == 0. { D::default() } else { v.sqrt() }, unit);
    if v.x == 0. {
        out.flag(issue("NONSMOOTH", "Zero RMS"))
    }
}
impl Problem for Survey {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let chart = Chart::new(&self.shape, x)?;
        let rule = &self.rule;
        let actual = self.area.spec["measure"] == "actual";
        let mut pts = Vec::with_capacity(rule.count());
        let mut sum = Sum::default();
        for q in rule.samples(
            D::<0>::constant(rule.inner_ratio),
            D::constant(rule.phase_rad),
        )? {
            let p = self.area.xy(q.uv.map(|c| c.x));
            let t =
                Sample::read(&chart, p, x, q.weight, actual).map_err(|e| e.at("xyMm", json!(p)))?;
            if !t.z.grad_ok() {
                return Err(
                    issue("NONSMOOTH", "A quadrature node has no surface normal")
                        .at("xyMm", json!(p)),
                );
            }
            sum.add(t.w);
            pts.push(t);
        }
        let total = sum.value();
        let mut out = Output::new(
            json!({"surfaceId":self.shape.id,"domain":self.area.spec,"removePiston":self.piston,
            "measure":if actual{"actual"}else{"projected"},"integration":{"kind":rule.kind,"rings":rule.rings,"spokes":rule.spokes,"phaseRad":rule.phase_rad,"count":rule.count()}}),
        );
        let mut reference = Ref {
            base: None,
            c: D::default(),
            k: 0.,
            h: D::default(),
        };
        let meta = match &self.reference {
            Reference::Base(s) => {
                reference.base = Some(s);
                json!({"kind":"base"})
            }
            Reference::Fixed(c, k, h) => {
                reference.c = D::constant(*c);
                reference.h = D::constant(*h);
                reference.k = *k;
                json!({"kind":"fixedConic","c":c,"k":k,"vertexMm":h})
            }
            Reference::Refit(f) => {
                let points = pts
                    .iter()
                    .map(|p| Datum {
                        r2: p.p[0] * p.p[0] + p.p[1] * p.p[1],
                        w: p.w,
                        z: p.z.v,
                    })
                    .collect::<Vec<_>>();
                let c = self.area.center;
                let a = f.solve(&points, self.area.outer + c[0].hypot(c[1]), tape)?;
                reference.c = a.c;
                reference.h = a.h;
                out.add("fitC", a.c, "1/mm");
                out.add("fitVertex", a.h, "mm");
                a.meta
            }
        };
        out.meta["reference"] = meta;
        let mut mean = Sum::default();
        let mut slope = Sum::default();
        let mut angle_sum = Sum::default();
        let mut rows = vec![];
        let mut vertical = false;
        for p in &pts {
            let s = reference.at(p.p, x)?;
            if !s.grad_ok() {
                return Err(issue("SINGULAR_DERIVATIVE", "Reference tangent undefined"));
            }
            let d = p.z.v - s.v;
            let g = Geometry::graph(p.p, p.z, p.sign)?;
            let r = unit([-s.x, -s.y, D::constant(1.)])?;
            vertical |= dot(g.n, r).x.abs() <= 1e-14;
            mean.add(p.w * d);
            slope.add(p.w * g.slope_sq);
            angle_sum.add(p.w * angle(g.n, r).1);
            rows.push(d)
        }
        let piston = mean.value() / total;
        let mut sum = Sum::default();
        for (&d, p) in rows.iter().zip(&pts) {
            let q = if self.piston { d - piston } else { d };
            sum.add(p.w * q.sq())
        }
        let ms = sum.value() / total;
        out.add(
            "areaMm2",
            total * (std::f64::consts::PI * (self.area.outer.powi(2) - self.area.inner.powi(2))),
            "mm^2",
        );
        out.add("piston", piston, "mm");
        out.add("departureMeanSquare", ms, "mm^2");
        rms(&mut out, "departureRms", ms, "mm");
        out.add("slopeMeanSquare", slope.value() / total, "rad^2");
        rms(&mut out, "slopeRms", slope.value() / total, "rad");
        rms(&mut out, "normalAngleRms", angle_sum.value() / total, "rad");
        if vertical {
            out.flag(issue("NONSMOOTH", "Orthogonal reference normal"))
        }

        if self.peaks {
            let val = x.iter().map(|q| D::<0>::constant(q.x)).collect::<Vec<_>>();
            let zero = Chart::new(&self.shape, &val)?;
            let (peaks, meta) = extrema::search(tape, &self.area, METRICS, |p| {
                Ok(Sample::read(&zero, p, &val, 1., false)?
                    .values(reference.shrink(), &val)?
                    .map(|q| q.x))
            })?;
            out.meta["extrema"] = meta;
            let mut pv = D::default();
            let mut tied = false;
            for (j, (m, w)) in METRICS.iter().zip(peaks).enumerate() {
                let t = Sample::read(&chart, w.p, x, 1., false)?;
                let a = if w.ok {
                    t.values(reference, x)?[j]
                } else {
                    D::constant(f64::NAN)
                };
                extrema::emit(&mut out, *m, &w, a);
                if j == 6 && t.z.grad_ok() {
                    let geo = Geometry::graph(t.p, t.z, t.sign)?;
                    if geo.repeated || (geo.k[0].x.abs() - geo.k[1].x.abs()).abs() < 1e-13 {
                        out.flag(issue("NONSMOOTH", "Equal absolute curvatures"))
                    }
                }
                if j == 2 || j == 3 {
                    pv = pv + a * (if j == 2 { -1. } else { 1. });
                    tied |= w.tie
                }
                if (j == 4 || j == 5) && (a.x == 0. || a.x >= std::f64::consts::FRAC_PI_2 - 1e-14) {
                    out.flag(issue("NONSMOOTH", "Extreme normal angle"))
                }
            }
            out.add("departurePV", pv, "mm");
            if tied {
                out.flag(issue("NONSMOOTH", "Tied departure extrema"))
            }
        }
        super::smooth::append(&self.shape, x, &mut out)?;
        if !self.limits.is_empty() {
            let mut limits = vec![];
            for (i, limit) in self.limits.iter().enumerate() {
                let q = out
                    .rows
                    .iter()
                    .find(|r| r.id == limit.id)
                    .ok_or_else(|| invalid("Unknown limit metric"))?;
                let d = (q.v - limit.value) * (if limit.below { -1. } else { 1. }) / limit.scale;
                if !d.x.is_finite() {
                    return Err(issue("NONSMOOTH", "Undefined manufacturing constraint"));
                }
                let a = if d.x > 0. {
                    d.sq() * limit.weight
                } else {
                    D::default()
                };
                let invalid = q.invalid.clone();
                limits.push(json!({"id":limit.id,"unit":q.unit,"relation":if limit.below{"min"}else{"max"},"value":limit.value,
                    "scale":limit.scale,"weight":limit.weight,"penalty":a.x,"satisfied":d.x<=0.}));
                out.add(format!("penalty.{i}"), a, "1");
                if d.x > 0. {
                    if let Some(e) = invalid {
                        out.flag(e)
                    }
                }
            }
            out.meta["limits"] = json!(limits)
        }
        Ok(out)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let task = Survey::read(&mut b, v)?;
    solve(&b, &task, v).map_err(|e| e.at("surfaceId", task.shape.id.as_str()))
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close, graph, metric},
    };
    use super::*;
    pub fn disk() -> Value {
        let mut v = graph(
            json!({"kind":"conic","c":0.01,"k":-1}),
            json!([{"kind":"xy","id":"a","Lx":3.,"Ly":3.,"terms":[{"i":1,"j":0,"a":0.03},{"i":0,"j":1,"a":0.04}]}]),
            0.,
            0.,
        );
        v["op"] = json!("manufacturing");
        v["domain"] = json!({"kind":"mechanical","outerRadiusMm":3.});
        v["reference"] = json!({"kind":"base"});
        v
    }
    #[test]
    fn linear_departure_and_peaks() {
        let mut v = disk();
        v["gradient"] = json!({"mode":"adRequired","variables":["S07.a.xy.1.0","S07.a.xy.0.1"]});
        v["limits"] = json!([{"id":"departurePV","upper":0.08,"scale":0.01,"weight":2}]);
        let a = call(&v);
        close(&metric(&a, "departureRms")["value"], 0.025, 1e-11);
        close(&metric(&a, "departurePV")["value"], 0.1, 1e-10);
        close(&metric(&a, "departurePV")["derivatives"][0], 1.2, 1e-5);
        close(&metric(&a, "departurePV")["derivatives"][1], 1.6, 1e-5);
        close(&metric(&a, "penalty.0")["value"], 8., 1e-7);
        close(
            &metric(&a, "areaMm2")["value"],
            std::f64::consts::PI * 9.,
            1e-10,
        );
        let p = &a["extrema"]["metrics"]["departureMax"]["xyMm"];
        close(&p[0], 1.8, 1e-5);
        close(&p[1], 2.4, 1e-5);
        v["domain"]["innerRadiusMm"] = json!(0.9);
        v["extrema"] = json!(false);
        v.as_object_mut().unwrap().remove("limits");
        close(
            &metric(&call(&v), "departureRms")["value"],
            0.025 * 1.09f64.sqrt(),
            1e-11,
        )
    }
    #[test]
    fn fit_stationarity_and_gradients() {
        let mut v = disk();
        v["reference"] = json!({"kind":"fitSphere","variables":["c","vertexMm"]});
        v["extrema"] = json!(false);
        v["integration"] = json!({"rings":3,"spokes":16});
        v["domain"]["measure"] = json!("actual");
        v["shape"]["base"] = json!({"kind":"conic","c":0.05,"k":0.});
        v["shape"]["deformations"] = json!([]);
        let a = call(&v);
        close(&metric(&a, "fitC")["value"], 0.05, 1e-11);
        close(&metric(&a, "departureRms")["value"], 0., 1e-11);
        v["shape"]["deformations"] =
            json!([{"id":"d","kind":"radial","terms":[{"p":4,"a":0.0002}]}]);
        check_gradients(
            &mut v,
            vec!["S07.base.c".into(), "S07.d.radial.4".into()],
            vec![0.01, 1e-4],
            &[
                "fitC",
                "fitVertex",
                "departureRms",
                "slopeRms",
                "normalAngleRms",
                "areaMm2",
            ],
        );
    }
    #[test]
    fn height_continuity_and_grid_penalty() {
        let mut v = disk();
        v["extrema"] = json!(false);
        v["shape"]["deformations"] = json!([{"id":"net","kind":"nurbsHeight","xmin":-3.,"xmax":3.,"ymin":-3.,"ymax":3.,
            "U":[0,0,0.5,1,1],"V":[0,0,1,1],"degreeU":1,"degreeV":1,"points":vec![vec![[0.,1.],[1.,1.],[0.,1.]];2]}]);
        v["integration"] = json!({"rings":2,"spokes":8,"phaseRad":0.1});
        let a = call(&v);
        assert_eq!(a["controlNets"][0]["knots"][0]["continuity"], 0);
        close(
            &metric(&a, "net.0.controlSecondDifference")["value"],
            4.,
            1e-12,
        );
        assert!(metric(&a, "net.0.maxNormalJump")["value"].as_f64().unwrap() > 0.6);
        v["domain"]["outerRadiusMm"] = json!(4.);
        assert_eq!(execute(&v)["error"]["code"], "OUTSIDE_DOMAIN");
    }
}
