//! Differential geometry in a fixed surface chart. Whiten the first
//! fundamental form with the two tangent vectors before diagonalizing II.
use super::{
    bezier::Cell,
    design::*,
    forward::{cross, dot, unit, values, Dual as D, V},
    issue,
    shape::{Base, Shape},
    spatial::Jet2,
    Result,
};
use serde_json::{json, Value};

pub struct Chart<'a> {
    pub shape: &'a Shape,
    cells: Vec<Cell>,
}
impl<'a> Chart<'a> {
    pub fn new<const N: usize>(shape: &'a Shape, x: &[D<N>]) -> Result<Self> {
        Ok(Self {
            shape,
            cells: if let Base::Patch(n) = &shape.base {
                n.cells(x)?
            } else {
                vec![]
            },
        })
    }
    pub fn point<const N: usize>(&self, xy: [f64; 2], x: &[D<N>]) -> Result<(Jet2<N>, f64)> {
        let [a, b] = xy.map(D::constant);
        match &self.shape.base {
            Base::Patch(n) => n.project_on(a, b, x, &self.cells),
            _ => Ok((self.shape.spatial(a, b, x)?, 1.)),
        }
    }
}
pub struct Geometry<const N: usize> {
    pub p: V<N>,
    pub n: V<N>,
    pub area: D<N>,
    pub k: [D<N>; 2],
    pub repeated: bool,
    pub slope: D<N>,
    pub slope_sq: D<N>,
}
fn nonnegative<const N: usize>(x: D<N>) -> D<N> {
    if x.x < 0. {
        -x
    } else {
        x
    }
}
fn safe_sqrt<const N: usize>(s: D<N>) -> D<N> {
    if s.x == 0. {
        D::default()
    } else {
        s.sqrt()
    }
}
pub fn angle<const N: usize>(a: V<N>, b: V<N>) -> (D<N>, D<N>) {
    let u = cross(a, b);
    let d = nonnegative(dot(a, b));
    let s = dot(u, u);
    let z = safe_sqrt(s);
    if d.x < 1e-15 {
        let v = D::constant(std::f64::consts::FRAC_PI_2);
        return (v, v.sq());
    }
    let r = (z / d).atan();
    (r, if s.x < 1e-16 { s } else { r.sq() })
}
impl<const N: usize> Geometry<N> {
    pub fn graph(xy: [f64; 2], z: Jet2<N>, sign: f64) -> Result<Self> {
        Self::new(
            [Jet2::x(D::constant(xy[0])), Jet2::y(D::constant(xy[1])), z],
            sign,
        )
    }
    pub fn new(q: [Jet2<N>; 3], sign: f64) -> Result<Self> {
        if q.iter().any(|a| !a.grad_ok()) {
            return Err(issue("NONSMOOTH", "Undefined tangent plane"));
        }
        let (u, v) = (q.map(|a| a.x), q.map(|a| a.y));
        let w = cross(u, v);
        let area = dot(w, w).sqrt();
        let n = unit(w)?.map(|d| d * sign);
        let (e, f) = (dot(u, u), dot(u, v));
        let a = dot(n, q.map(|z| z.xx));
        let b = dot(n, q.map(|z| z.xy));
        let c = dot(n, q.map(|z| z.yy));
        let aa = a / e;
        let bb = (b - aa * f) / area;
        let cc = (c - f / e * (b * 2. - f * aa)) * e / area.sq();
        let mean = (aa + cc) * 0.5;
        let split = safe_sqrt(((aa - cc) * 0.5).sq() + bb.sq());
        let repeated = split.x <= 1e-13 * (1. + mean.x.abs());
        let (slope, slope_sq) = angle(n, [D::default(), D::default(), D::constant(1.)]);
        Ok(Self {
            p: q.map(|a| a.v),
            n,
            area,
            k: [mean + split, mean - split],
            repeated,
            slope,
            slope_sq,
        })
    }
    pub fn emit(&self, o: &mut Output<N>, uv: bool) {
        o.vector("point", self.p, "mm");
        o.vector("normal", self.n, "1");
        o.add("areaElement", self.area, if uv { "mm^2" } else { "1" });
        o.add("slope", self.slope, "rad");
        if self.slope.x == 0. || self.n[2].x.abs() <= 1e-15 {
            o.flag(issue(
                "NONSMOOTH",
                "Slope angle at a flat or vertical tangent",
            ))
        }
        o.add("slopeSquared", self.slope_sq, "rad^2");
        if self.n[2].x.abs() <= 1e-15 {
            o.flag(issue("NONSMOOTH", "Vertical tangent"))
        }
        let mut radii = vec![];
        for (i, &k) in self.k.iter().enumerate() {
            let reason = if !k.x.is_finite() {
                Some(issue("NONSMOOTH", "No common second derivative at knot"))
            } else if self.repeated {
                Some(issue("NONSMOOTH", "Coincident principal curvatures"))
            } else {
                None
            };
            o.add(format!("kappa{}", i + 1), k, "1/mm");
            if let Some(e) = reason.clone() {
                o.flag(e)
            }
            if !k.x.is_finite() {
                radii.push(json!({"state":"undefined"}))
            } else if k.x == 0. {
                radii.push(json!({"state":"infinite"}))
            } else {
                let radius = D::constant(1.) / nonnegative(k);
                o.add(format!("radius{}", i + 1), radius, "mm");
                if let Some(e) = reason {
                    o.flag(e)
                }
                radii.push(json!({"state":"finite","mm":radius.x}))
            }
        }
        o.meta["principalRadii"] = json!(radii);
        o.meta["pointMm"] = json!(values(self.p));
        o.meta["normal"] = json!(values(self.n));
    }
}
pub struct Local {
    pub shape: Shape,
    pub point: [f64; 2],
    pub uv: bool,
}
impl Local {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let shape = Shape::compile(v, b)?;
        let uv = v.get("uv").is_some();
        if uv == v.get("xyMm").is_some() {
            return Err(invalid("Specify either uv or xyMm"));
        }
        let k = if uv { "uv" } else { "xyMm" };
        Ok(Self {
            shape,
            point: fixed(&v[k], k)?,
            uv,
        })
    }
}
impl Problem for Local {
    fn run<const N: usize>(&self, x: &[D<N>], _: &mut Tape) -> Result<Output<N>> {
        let mut out = Output::new(
            json!({"surfaceId":self.shape.id,"chart":if self.uv{"uv"}else{"xyMm"},"coordinates":self.point}),
        );
        let g = if self.uv {
            let Base::Patch(n) = &self.shape.base else {
                return Err(invalid("uv requires an XYZ surface"));
            };
            let [a, b] = self.point.map(D::constant);
            Geometry::new(n.spatial(a, b, x)?, n.orientation)?
        } else {
            let (z, sign) = Chart::new(&self.shape, x)?.point(self.point, x)?;
            Geometry::graph(self.point, z, sign)?
        };
        g.emit(&mut out, self.uv);
        Ok(out)
    }
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    let m = Local::read(&mut b, v)?;
    solve(&b, &m, v).map_err(|e| e.at("surfaceId", m.shape.id.as_str()))
}

#[cfg(test)]
mod tests {
    use super::super::{
        nurbs::tests::n1,
        shape::tests::{call, check_gradients, close, graph, metric},
    };
    use super::*;
    #[test]
    fn fundamental_forms() {
        let mut v = graph(json!({"kind":"plane"}), json!([]), 0., 0.);
        v["op"] = json!("localGeometry");
        v["xyMm"] = json!([1, 2]);
        let a = call(&v);
        for k in 0..2 {
            assert_eq!(a["principalRadii"][k]["state"], "infinite")
        }
        close(&metric(&a, "normal.z")["value"], 1., 0.);
        for c in [0.1, -0.1] {
            v["shape"]["base"] = json!({"kind":"conic","k":0,"c":c});
            let a = call(&v);
            for k in ["kappa1", "kappa2"] {
                close(&metric(&a, k)["value"], c, 1e-11);
                assert_eq!(metric(&a, k)["issue"]["code"], "NONSMOOTH")
            }
        }
        v["shape"]["base"] = json!({"kind":"biconic","cx":0.1,"cy":0,"kx":0,"ky":0});
        let a = call(&v);
        close(&metric(&a, "kappa1")["value"], 0.1, 1e-12);
        close(&metric(&a, "kappa2")["value"], 0., 1e-12);
        v["shape"]["base"]["cy"] = json!(-0.07);
        check_gradients(
            &mut v,
            vec!["S07.base.cx".into(), "S07.base.ky".into()],
            vec![0.01, 1.],
            &["kappa1", "kappa2", "areaElement", "slope", "slopeSquared"],
        );
    }
    #[test]
    fn uv_and_oriented_xy() {
        let mut v = n1();
        v["op"] = json!("localGeometry");
        v["shape"]["orientation"] = json!(-1);
        let a = call(&v);
        check_gradients(
            &mut v,
            vec!["F.patch.1.1.z".into(), "F.patch.1.1.logW".into()],
            vec![1., 1.],
            &["kappa1", "kappa2", "areaElement", "slope"],
        );
        v.as_object_mut().unwrap().remove("uv");
        v["xyMm"] = json!([1.2, 1.2]);
        let b = call(&v);
        for k in ["kappa1", "kappa2", "normal.z", "slope"] {
            close(
                &metric(&b, k)["value"],
                metric(&a, k)["value"].as_f64().unwrap(),
                1e-10,
            )
        }
        let mut v = n1();
        v["op"] = json!("localGeometry");
        v["shape"]["points"] = json!([
            [
                [1, 0, 0, 1],
                [1, 1, 0, std::f64::consts::FRAC_1_SQRT_2],
                [0, 1, 0, 1]
            ],
            [
                [1, 0, 1, 1],
                [1, 1, 1, std::f64::consts::FRAC_1_SQRT_2],
                [0, 1, 1, 1]
            ]
        ]);
        v["shape"]["U"] = json!([0, 0, 0, 1, 1, 1]);
        v["shape"]["degreeU"] = json!(2);
        let a = call(&v);
        close(&metric(&a, "kappa1")["value"], 0., 1e-12);
        close(&metric(&a, "kappa2")["value"], -1., 1e-12)
    }
}
