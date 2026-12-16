//! Signed separation measured along a specified common axis. This is not
//! the shortest Euclidean distance between arbitrarily oriented surfaces.
use super::{
    design::*,
    extrema::{self, Disk, Metric, Pt},
    forward::{values, Dual as D},
    intersect::{Range, Ray},
    issue,
    shape::{Base, Shape},
    train::{Frame, Placement},
    Issue, Result,
};
use serde_json::{json, Value};
struct Side {
    shape: Shape,
    pose: Placement,
    r: Range,
}
impl Side {
    fn read(b: &mut Book, v: &Value, r: f64) -> Result<Self> {
        only(v, &["surfaceId", "shape", "pose", "range"])?;
        let shape = Shape::compile(v, b)?;
        let pose = Placement::read(b, &shape.id, &v["pose"], [0.; 3])?;
        let range = if v.get("range").is_some() {
            Range::read(v, r)?
        } else {
            Range {
                lo: -1e5,
                hi: 1e5,
                scale: r,
            }
        };
        Ok(Self {
            shape,
            pose,
            r: range,
        })
    }
}
const METRICS: [Metric; 4] = [
    Metric::new("minimumThickness", true, "mm"),
    Metric::new("maximumThickness", false, "mm"),
    Metric::edge("minimumRimThickness", true),
    Metric::edge("maximumRimThickness", false),
];
pub struct Thickness {
    ends: [Side; 2],
    axis: Placement,
    disk: Disk,
    extra: Vec<Pt>,
    scan: bool,
}
struct Line<const N: usize> {
    t: D<N>,
    invalid: Option<Issue>,
    multi: Option<Value>,
}
impl Thickness {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let mut disk = Disk::read(v)?;
        if disk.spec["measure"] == "actual" {
            return Err(invalid("Thickness uses the projected footprint"));
        }
        let ends = [
            Side::read(b, &v["front"], disk.outer)?,
            Side::read(b, &v["back"], disk.outer)?,
        ];
        let axis = Placement::read(b, "measurement", &v["axisPose"], [0.; 3])?;
        for (end, k) in ends.iter().zip(["front", "back"]) {
            if v[k].get("pose").is_none() && v.get("axisPose").is_none() {
                disk.knots(&end.shape)?
            }
        }
        let extra = if let Some(z) = v.get("xyMm") {
            z.as_array()
                .filter(|p| p.len() <= 4096)
                .ok_or_else(|| invalid("Expected an array of XY points"))?
                .iter()
                .map(|p| fixed(p, "xyMm"))
                .collect::<Result<_>>()?
        } else {
            vec![]
        };
        let scan = match v.get("extrema") {
            None => true,
            Some(t) => t.as_bool().ok_or_else(|| invalid("Invalid extrema"))?,
        };
        Ok(Self {
            ends,
            axis,
            disk,
            extra,
            scan,
        })
    }
    fn frames<const N: usize>(&self, x: &[D<N>]) -> [Frame<N>; 3] {
        [
            self.axis.frame(x),
            self.ends[0].pose.frame(x),
            self.ends[1].pose.frame(x),
        ]
    }
    fn line<const N: usize>(
        &self,
        p: Pt,
        f: &[Frame<N>; 3],
        x: &[D<N>],
        tape: &mut Tape,
    ) -> Result<Line<N>> {
        let ray = Ray {
            o: f[0].world([D::constant(p[0]), D::constant(p[1]), D::default()]),
            d: f[0].axes[2],
        };
        let mut t = D::default();
        let mut invalid = None;
        let mut multi = None;
        for (i, s) in self.ends.iter().enumerate() {
            let local = f[i + 1].ray(ray);
            let e = s
                .shape
                .intersect(local, s.r, x, tape)
                .map_err(|q| q.at("xyMm", json!(p)).at("surfaceId", s.shape.id.as_str()))?;
            t = t + e.t * (if i == 0 { -1. } else { 1. });
            if let Some(q) = e.singular {
                invalid = Some(q.at("surfaceId", s.shape.id.as_str()))
            }
            let lo = e.t.x + s.r.tol(e.t.x) * 16.;
            if !tape.replay
                && lo < s.r.hi
                && (matches!(s.shape.base, Base::Patch(_))
                    || local.d[0].x != 0.
                    || local.d[1].x != 0.)
            {
                // Confirm whether the same measurement line meets another
                // branch. A second root is a diagnostic, never a replacement.
                let checkpoint = tape.records.len();
                let again = s.shape.intersect(local, Range { lo, ..s.r }, x, tape);
                tape.records.truncate(checkpoint);
                match again {
                    Ok(other) => {
                        multi = Some(
                            json!({"surfaceId":s.shape.id,"xyMm":p,"first":e.t.x,"second":other.t.x}),
                        )
                    }
                    Err(q) if q.code == "NO_HIT" || q.code == "OUTSIDE_DOMAIN" => (),
                    Err(q) => return Err(q.at("xyMm", json!(p))),
                }
            }
        }
        let blocked = if tape.replay {
            tape.take()?[0] != 0.
        } else {
            tape.push([u8::from(multi.is_some()) as f64, 0., 0., 0.]);
            multi.is_some()
        };
        if blocked {
            invalid = Some(
                issue(
                    "AMBIGUOUS_HIT",
                    "More than one hit along the measurement axis",
                )
                .at("xyMm", json!(p)),
            )
        }
        Ok(Line { t, invalid, multi })
    }
}
impl Problem for Thickness {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let f = self.frames(x);
        let mut o = Output::new(
            json!({"direction":values(f[0].axes[2]),"metric":"signedAxial","domain":self.disk.spec,"centerMm":self.disk.center,"xyMm":self.extra}),
        );
        let mut negative = vec![];
        let mut multiple = vec![];
        let mut neg_count = 0;
        let mut mult_count = 0;
        let mut report = |p: Pt, v: f64, m: Option<Value>| {
            if let Some(d) = m {
                mult_count += 1;
                if multiple.len() < 64 {
                    multiple.push(d)
                }
            }
            if v < 0. {
                neg_count += 1;
                if negative.len() < 64 {
                    negative.push(json!({"xyMm":p,"mm":v}))
                }
            }
        };
        for (i, p) in std::iter::once(self.disk.center)
            .chain(self.extra.iter().copied())
            .enumerate()
        {
            let q = self.line(p, &f, x, tape)?;
            report(p, q.t.x, q.multi);
            o.add(
                if i == 0 {
                    "centerThickness".into()
                } else {
                    format!("thickness.{}", i - 1)
                },
                q.t,
                "mm",
            );
            if let Some(e) = q.invalid {
                o.flag(e)
            }
        }
        if self.scan {
            let x0 = x.iter().map(|v| D::<0>::constant(v.x)).collect::<Vec<_>>();
            let f0 = self.frames(&x0);
            let mut tmp = Tape::default();
            let (pk, details) = extrema::search(tape, &self.disk, METRICS, |p| {
                tmp.records.clear();
                let q = self.line(p, &f0, &x0, &mut tmp)?;
                report(p, q.t.x, q.multi);
                Ok([q.t.x; 4])
            })?;
            o.meta["extrema"] = details;
            let ambiguity = if tape.replay {
                tape.take()?[0] != 0.
            } else {
                tape.push([u8::from(mult_count > 0) as f64, 0., 0., 0.]);
                mult_count > 0
            };
            for (p, m) in pk.iter().zip(METRICS) {
                let q = self.line(p.p, &f, x, tape)?;
                extrema::emit(&mut o, m, p, q.t);
                if let Some(e) = q.invalid {
                    o.flag(e)
                }
                if ambiguity {
                    o.flag(issue(
                        "AMBIGUOUS_HIT",
                        "Thickness estimates are for first contacts only",
                    ))
                }
            }
        }
        o.meta["negativeSamples"] = json!(negative);
        o.meta["negativeCount"] = json!(neg_count);
        o.meta["multipleIntersections"] = json!(multiple);
        o.meta["multipleCount"] = json!(mult_count);
        Ok(o)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let task = Thickness::read(&mut b, v)?;
    solve(&b, &task, v)
}
#[cfg(test)]
mod tests {
    use super::super::shape::tests::{call, check_gradients, close, metric};
    use super::*;
    fn model() -> Value {
        let plane = json!({"kind":"graph","version":1,"base":{"kind":"plane"}});
        json!({"version":1,"op":"thickness","domain":{"kind":"mechanical","outerRadiusMm":2},
            "front":{"surfaceId":"F","shape":plane},"back":{"surfaceId":"B","shape":plane,"pose":{"originMm":[0.,0.,3.]}},
            "xyMm":[[1.,0.],[-1.,0.]]})
    }
    #[test]
    fn constant_and_tilt() {
        let mut v = model();
        let a = call(&v);
        for k in METRICS {
            close(&metric(&a, k.id)["value"], 3., 1e-10);
            assert_eq!(metric(&a, k.id)["issue"]["code"], "NONSMOOTH")
        }
        v["back"]["pose"]["anglesRad"] = json!([0., 0.1, 0.]);
        v["gradient"] = json!({"mode":"adRequired","variables":["B.rotation.y","F.origin.z"]});
        let a = call(&v);
        let k = metric(&a, "minimumThickness");
        close(&k["value"], 3. - 2. * 0.1f64.tan(), 1e-9);
        close(&k["derivatives"][0], -2. / 0.1f64.cos().powi(2), 1e-8);
        close(&k["derivatives"][1], -1., 1e-10);
        v["extrema"] = json!(false);
        check_gradients(
            &mut v,
            vec![
                "B.rotation.y".into(),
                "F.origin.z".into(),
                "measurement.rotation.y".into(),
            ],
            vec![0.1, 1., 0.1],
            &["thickness.0", "centerThickness"],
        );
        v["back"]["pose"]["originMm"][2] = json!(-1.);
        assert_eq!(call(&v)["negativeCount"], 3)
    }
    #[test]
    fn multiple_axes() {
        let mut v = model();
        v["extrema"] = json!(false);
        v["xyMm"] = json!([]);
        v["domain"]["centerMm"] = json!([0.25, 0.5]);
        v["back"]["shape"] = json!({"version":1,"kind":"nurbsPatch","degreeU":2,"degreeV":1,"orientation":1,
            "U":[0,0,0,1,1,1],"V":[0,0,1,1],"points":[[[1,0,0,1],[-1,0,0.5,1],[1,0,1,1]],[[1,1,0,1],[-1,1,0.5,1],[1,1,1,1]]]});
        let a = call(&v);
        assert_eq!(a["multipleCount"], 1);
        assert_eq!(
            metric(&a, "centerThickness")["issue"]["code"],
            "AMBIGUOUS_HIT"
        );
    }
}
