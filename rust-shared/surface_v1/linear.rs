//! First variation about the aimed reference ray. The input and output
//! coordinates are physical transverse positions and local direction slopes.
//! Their first variations carry design duals, so each ABCD entry has its
//! own sensitivity. This is not an axisymmetric EFL approximation.
use super::{
    aim::Layout,
    design::{finite, invalid, only, Output},
    forward::{add, cross, dot, scale, sub, Dual as D, V},
    intersect::{Action, Ray},
    issue,
    shape::{Base, Component},
    spatial::Jet2,
    train::{Path, System},
    Result,
};
use serde_json::{json, Value};

pub fn read(v: &Value, chief: bool) -> Result<Option<f64>> {
    let Some(entry) = v.get("firstOrder") else {
        return Ok(None);
    };
    only(entry, &["azimuthRad"])?;
    if !chief {
        return Err(invalid("A first-order map requires includeReference"));
    }
    Ok(Some(finite(&entry["azimuthRad"], "azimuthRad")?))
}

fn regular<const N: usize>(v: D<N>) -> Result<D<N>> {
    if !v.x.is_finite() || v.x.abs() < 1e-10 {
        Err(issue(
            "SINGULAR_DERIVATIVE",
            "Grazing reference ray in first-order map",
        ))
    } else {
        Ok(v)
    }
}

// Compute the normal derivative from the first and second fundamental forms
// in the native chart, including vertical XYZ patches. u*,v* are reciprocal
// tangent vectors. The result is independent of the choice of chart.
struct Bending<const N: usize> {
    u: V<N>,
    v: V<N>,
    a: D<N>,
    b: D<N>,
    c: D<N>,
}
impl<const N: usize> Bending<N> {
    fn read(q: [Jet2<N>; 3], n: V<N>) -> Result<Self> {
        if !q.iter().all(|a| a.hess_ok()) {
            return Err(issue(
                "NONSMOOTH",
                "The chief ray needs a C2 surface for a first-order map",
            ));
        }
        let u = q.map(|a| a.x);
        let v = q.map(|a| a.y);
        let w = cross(u, v);
        let det = dot(w, w);
        if !(det.x > 1e-24 * dot(u, u).x * dot(v, v).x) {
            return Err(issue("SINGULAR_DERIVATIVE", "Degenerate patch tangents"));
        }
        Ok(Self {
            u: cross(v, w).map(|a| a / det),
            v: cross(w, u).map(|a| a / det),
            a: dot(n, q.map(|a| a.xx)),
            b: dot(n, q.map(|a| a.xy)),
            c: dot(n, q.map(|a| a.yy)),
        })
    }
    fn normal_change(&self, p: V<N>) -> V<N> {
        let du = dot(p, self.u);
        let dv = dot(p, self.v);
        add(
            scale(self.u, -(self.a * du + self.b * dv)),
            scale(self.v, -(self.b * du + self.c * dv)),
        )
    }
}

fn evaluate<const N: usize>(
    sys: &System,
    x: &[D<N>],
    l: &Layout<N>,
    ray: Ray<N>,
    c: &Path<N>,
    angle: f64,
    boundary: &mut Option<super::Issue>,
) -> Result<[D<N>; 8]> {
    if let Some(id) = &c.blocked {
        return Err(issue(
            "REFERENCE_UNAVAILABLE",
            "An obscured ray cannot define the first-order map",
        )
        .at("surfaceId", id.as_str()));
    }
    if let Some(e) = &c.singular {
        return Err(e.clone());
    }
    let (s, a) = angle.sin_cos();
    let e = l
        .plane
        .dir_world([D::constant(a), D::constant(s), D::default()]);
    let mut d = ray.d;
    let dz = regular(l.plane.dir_local(d)[2])?;
    // For finite object rays the traced segment starts before the pupil.
    let mut offset = -l.plane.local(ray.o)[2] / dz;
    let dd = scale(sub(e, scale(d, dot(d, e))), dz);
    let mut tangents = [(e, [D::default(); 3]), ([D::default(); 3], dd)];
    let mut index = x[sys.index];
    for ((face, f), hit) in sys.faces.iter().zip(&l.f).zip(&c.tracked) {
        let id = &face.shape.id;
        let at = |err: super::Issue| err.at("surfaceId", id.as_str());
        let dz = regular(dot(d, hit.n)).map_err(at)?;
        let end = regular(dot(hit.d, hit.n)).map_err(at)?;
        let next = face.nout.map(|i| x[i]).unwrap_or(index);
        let ratio = index / next;
        let element = face.physical.as_ref().and_then(|e| e.diffraction.as_ref());
        let bend = if face.action == Action::Pass && element.is_none() {
            None
        } else {
            let n = f.dir_local(hit.n);
            let chart = if let Base::Patch(net) = &face.shape.base {
                let [u, v] = hit.uv.ok_or_else(|| invalid("Missing patch coordinates"))?;
                net.spatial(u, v, x).map_err(at)?
            } else {
                let p = f.local(hit.p);
                let mut z = face.shape.spatial(p[0], p[1], x).map_err(at)?;
                // The Hessian of r^3 is zero at the origin, but along
                // p=h*w it scales as |h|. Its derivative exists only for
                // stationary hits or when the total cubic term vanishes.
                if p[0].x == 0. && p[1].x == 0. && (face.action == Action::Reflect || ratio.x != 1.)
                {
                    let mut cubic = 0.;
                    for comp in &face.shape.comps {
                        if let Component::Radial(terms) = comp {
                            for &(power, key) in terms {
                                if power == 3 {
                                    cubic += x[key].x;
                                }
                            }
                        }
                    }
                    if cubic != 0. {
                        *boundary = Some(
                            at(issue(
                                "NONSMOOTH",
                                "No third derivative of r^3 at a moving apex",
                            ))
                            .at("rayId", "chief"),
                        );
                        for k in 0..N {
                            if p[0].d[k] != 0. || p[1].d[k] != 0. {
                                z.xx.d[k] = f64::NAN;
                                z.xy.d[k] = f64::NAN;
                                z.yy.d[k] = f64::NAN;
                            }
                        }
                    }
                }
                [Jet2::x(p[0]), Jet2::y(p[1]), z]
            };
            Some(Bending::read(chart, n).map_err(at)?)
        };
        for (pos, slope) in &mut tangents {
            let q = add(*pos, scale(*slope, hit.t - offset));
            *pos = sub(q, scale(d, dot(q, hit.n) / dz));
            // Snell and reflection share d2 = ratio*d1 + lambda*n.
            // Enforce d2·delta_d2 = 0 to eliminate delta_lambda.
            if let Some(h) = &bend {
                let dn = f.dir_world(h.normal_change(f.dir_local(*pos)));
                let mut u = add(scale(*slope, ratio), scale(dn, end - ratio * dz));
                if let Some(doe) = element {
                    let p = f.local(hit.p);
                    let g = f.dir_world(doe.phase(p).1);
                    let dg = f.dir_world(doe.slope_change(p, f.dir_local(*pos)));
                    let factor = D::constant(doe.order as f64 * sys.wavelength * 1e-6) / next;
                    u = add(u, scale(sub(dg, scale(dn, dot(hit.n, g))), factor));
                }
                *slope = sub(u, scale(hit.n, dot(u, hit.d) / end));
            }
        }
        d = hit.d;
        index = next;
        offset = D::default();
    }
    let last = c
        .tracked
        .last()
        .ok_or_else(|| invalid("Missing first-order trace"))?;
    let z = regular(c.dir[2])?;
    let t = -l.det.local(last.p)[2] / z;
    let mut abcd = [D::default(); 8];
    for (col, (p, d)) in tangents.into_iter().enumerate() {
        let q = l.det.dir_local(add(p, scale(d, t)));
        let p = sub(q, scale(c.dir, q[2] / z));
        let u = l.det.dir_local(d);
        let slope = sub(u, scale(c.dir, u[2] / z)).map(|w| w / z);
        for (i, w) in [p, slope].into_iter().enumerate() {
            abcd[2 * i + col] = w[0] * a + w[1] * s;
            abcd[4 + 2 * i + col] = w[1] * a - w[0] * s;
        }
    }
    Ok(abcd)
}

pub fn append<const N: usize>(
    sys: &System,
    x: &[D<N>],
    l: &Layout<N>,
    ray: Ray<N>,
    c: &Path<N>,
    angle: f64,
    out: &mut Output<N>,
) {
    let mut boundary = None;
    let (a, err) = match evaluate(sys, x, l, ray, c, angle, &mut boundary) {
        Ok(m) => (m, None),
        Err(e) => ([D::constant(f64::NAN); 8], Some(e.at("rayId", "chief"))),
    };
    if let Some(e) = &err {
        out.diagnostics.push(e.clone())
    }
    out.meta["firstOrder"] = json!({"azimuthRad":angle,"input":"pupilPlane","output":"detector",
        "coordinates":["positionMm","slope"],"reference":"chief","valid":err.is_none(),
        "along":[[a[0].x,a[1].x],[a[2].x,a[3].x]],"across":[[a[4].x,a[5].x],[a[6].x,a[7].x]]});
    for (i, key) in ["A", "B", "C", "D", "crossA", "crossB", "crossC", "crossD"]
        .iter()
        .enumerate()
    {
        out.add(
            format!("firstOrder.{key}"),
            a[i],
            ["1", "mm", "mm^-1", "1"][i % 4],
        );
        out.rows.last_mut().unwrap().boundary = boundary.clone().map(Box::new);
        if let Some(e) = &err {
            out.flag(e.clone())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close, metric},
        train::tests::e1,
    };
    use serde_json::json;
    #[test]
    fn moving_cubic_apex_keeps_valid_columns_and_spot() {
        let mut v = e1();
        v["firstOrder"] = json!({"azimuthRad":0.});
        v["surfaces"][0]["shape"]["deformations"][0]["terms"] = json!([{"p":3,"a":0.00001}]);
        for mode in ["adRequired", "finiteDifferenceCheck"] {
            v["gradient"] =
                json!({"mode":mode,"variables":["S1.base.c","S1.origin.x"],"scales":[0.01,1.]});
            let a = call(&v);
            let r = metric(&a, "firstOrder.C");
            close(&r["value"], -0.04 / 3., 1e-13);
            close(&r["derivatives"][0], -1. / 3., 1e-9);
            assert!(r["derivatives"][1].is_null());
            assert_eq!(r["issue"]["surfaceId"], "S1");
            assert_eq!(r["issue"]["rayId"], "chief");
            assert_eq!(r["issue"]["code"], "NONSMOOTH");
            assert_eq!(a["gradient"]["columns"][1]["issue"]["code"], "NONSMOOTH");
            assert!(metric(&a, "spotRmsUm")["derivatives"][1].is_number());
        }
    }

    #[test]
    fn directional_biconic_and_image_space_coupling() {
        let mut v = e1();
        v["firstOrder"] = json!({"azimuthRad":0.});
        let e = call(&v);
        for (id, val) in [
            ("A", 0.2),
            ("B", 42.),
            ("C", -0.04 / 3.),
            ("D", 1.6 / 3.),
            ("crossA", 0.),
        ] {
            close(
                &metric(&e, &format!("firstOrder.{id}"))["value"],
                val,
                1e-12,
            )
        }
        close(
            &metric(&e, "firstOrder.C")["derivatives"][0],
            -1. / 3.,
            1e-12,
        );
        close(&metric(&e, "firstOrder.C")["derivatives"][1], 0., 1e-12);
        v["surfaces"][0]["shape"] = json!({"version":1,"kind":"graph","base":{"kind":"biconic",
            "cx":0.04,"cy":0.02,"kx":-0.4,"ky":-0.1}});
        v["firstOrder"]["azimuthRad"] = json!(std::f64::consts::FRAC_PI_4);
        v["gradient"] = json!({"mode":"valueOnly"});
        let b = call(&v);
        close(&metric(&b, "firstOrder.C")["value"], -0.01, 1e-12);
        close(&metric(&b, "firstOrder.crossC")["value"], 0.02 / 6., 1e-12);
        v["field"] = json!({"kind":"parallel","direction":[0.01,0.03,1.]});
        v["surfaces"][0]["pose"] = json!({"anglesRad":[0.01,0.03,-0.01]});
        check_gradients(
            &mut v,
            vec![
                "S1.base.cx".into(),
                "S1.base.ky".into(),
                "S1.rotation.x".into(),
                "S1.nOut".into(),
                "field.direction.y".into(),
            ],
            vec![0.01, 0.1, 0.001, 0.1, 0.01],
            &[
                "firstOrder.A",
                "firstOrder.B",
                "firstOrder.C",
                "firstOrder.D",
                "firstOrder.crossA",
                "firstOrder.crossB",
                "firstOrder.crossC",
                "firstOrder.crossD",
            ],
        );
    }
    #[test]
    fn directional_patch_finite_object_and_reflection() {
        let mut v = e1();
        v["firstOrder"] = json!({"azimuthRad":0.});
        v["surfaces"][0]["interaction"] = json!("reflect");
        v["surfaces"][0].as_object_mut().unwrap().remove("nOut");
        v["detectorZMm"] = json!(-50.);
        let a = call(&v);
        close(&metric(&a, "firstOrder.C")["value"], -0.08, 1e-12);
        close(&metric(&a, "firstOrder.A")["value"], 5., 1e-12);
        let mut v = e1();
        v["firstOrder"] = json!({"azimuthRad":0.7});
        v["field"] = json!({"kind":"object","objectMm":[0.4,0.2,-110.]});
        v["surfaces"][0]["shape"] = json!({"version":1,"kind":"nurbsPatch","degreeU":1,"degreeV":1,
            "U":[0.,0.,1.,1.],"V":[0.,0.,1.,1.],"orientation":1,
            "points":[[[-6.,-6.,0.1,1.],[6.,-6.,0.,1.]], [[-6.,6.,0.,1.],[6.,6.,0.1,1.04]]]});
        let ids = vec![
            "S1.patch.1.1.x".into(),
            "S1.patch.1.1.z".into(),
            "S1.patch.1.1.logW".into(),
        ];
        check_gradients(
            &mut v,
            ids,
            vec![0.1; 3],
            &[
                "firstOrder.A",
                "firstOrder.B",
                "firstOrder.C",
                "firstOrder.D",
                "firstOrder.crossC",
            ],
        );
        v["includeReference"] = json!(false);
        v["spotReference"] = json!("centroid");
        assert_eq!(execute(&v)["ok"], false);
        v.as_object_mut().unwrap().remove("firstOrder");
        assert_eq!(execute(&v)["ok"], true);
    }
}
